import test from 'node:test'
import assert from 'node:assert/strict'
import { JdbcSession, oceanbaseOracleDialect } from '../../../src/host/data-sources/oceanbase-oracle/driver.mjs'
import { read } from '../../../src/host/data-sources/oceanbase-oracle/catalog.mjs'
import { authorize } from '../../../src/host/data-sources/oceanbase-oracle/policy.mjs'
import { privileges } from '../../../src/host/data-sources/oceanbase-oracle/maintenance.mjs'
import { DRIVER_TIMEOUTS } from '../../../src/host/request-timeouts.mjs'
import { createDmlPlan } from '../../../src/host/dml-plan.mjs'

function privilegeDb(direct, roles, rolePrivileges, inherited, failures = {}) {
  return { execute: async (sql, params = []) => {
    if (failures[sql]) throw failures[sql]
    if (/all_tab_privs/i.test(sql)) return { rows: direct.map(privilege => [privilege]) }
    if (sql === 'SELECT role FROM session_roles') return { rows: roles.map(role => [role]) }
    if (/role_tab_privs/i.test(sql)) return { rows: (rolePrivileges[params[2]] || []).map(privilege => [privilege]) }
    if (/role_role_privs/i.test(sql)) return { rows: (inherited[params[0]] || []).map(role => [role]) }
    throw new Error(`unexpected SQL: ${sql}`)
  } }
}

test('OB manual commit uses the same unlimited deadline as manual execution', async () => {
  const calls = []
  const session = new JdbcSession({ request: async (op, _input, timeout) => { calls.push([op, timeout]) } }, '1', 'fixture')
  session.callTimeout = 0
  await session.commit()
  await session.close()
  assert.deepEqual(calls, [['commit', Infinity], ['close', 2000]])
})

test('OB preserves character values and column type metadata', async () => {
  const values = [' 2026-10-28T12:00:00.1200Z ', '中文\n ', null, '90071992547409931234567890']
  const client = { request: async op => op === 'execute'
    ? { columns: values.map((_, i) => 'C' + i), columnMeta: values.map(() => ({ jdbcType: 12, typeName: 'VARCHAR2' })) }
    : op === 'fetch' ? { rows: [values], done: true } : {} }
  const result = await new JdbcSession(client, '1', 'test').execute('SELECT X')
  assert.deepEqual(result.rows[0], values)
  assert.equal(result.metaData[0].jdbcType, 12)
})

test('OB catalog never changes session default timeout', async () => {
  const db = { callTimeout: 25000, client: { closed: false }, execute: async () => ({ rows: [], metaData: [] }) }
  await read(db, { kind: 'columns', schema: 'APP', table: 'T' })
  assert.equal(db.callTimeout, 25000)
})

test('OB catalog uses the metadata timeout during a read and restores it afterwards', async () => {
  const seen = []
  const db = { callTimeout: 25000, client: { closed: false }, execute: async () => { seen.push(db.callTimeout); return { rows: [], metaData: [] } } }
  await read(db, { kind: 'columns', schema: 'APP', table: 'T' })
  assert.deepEqual(seen, [DRIVER_TIMEOUTS.metadata])
  assert.equal(db.callTimeout, 25000)
})

test('OB optional dictionary timeout degrades to unavailable and retires the session', async () => {
  const calls = []
  const db = { callTimeout: 5000, client: { closed: false }, execute: async sql => {
    calls.push(sql)
    if (sql.startsWith('SELECT c.column_name')) return { metaData: [{ name: 'NAME' }, { name: 'TYPE' }], rows: [['ID', 'NUMBER']] }
    throw Object.assign(new Error('JDBC 操作超时；正在隔离对应会话，已派发写入需要核验。'), { code: 'OB_BRIDGE_TIMEOUT', category: 'network' })
  } }
  const result = await read(db, { kind: 'table', schema: 'APP', table: 'T' })
  assert.equal(result.columns[0].name, 'ID')
  assert.equal(result.indexes.status, 'unavailable')
  assert.equal(result.constraints.status, 'unavailable')
  assert.match(result.indexes.reason, /预算已用完/)
  assert.equal(calls.length, 2)
  assert.equal(db.retired, true)
  assert.equal(oceanbaseOracleDialect.isHealthy(db), false)
})

test('OB generated column probe is cached per connection and bypassed by refresh', async () => {
  let generatedCalls = 0
  const db = { callTimeout: 5000, client: { closed: false }, execute: async sql => {
    if (/FROM all_tab_columns/i.test(sql)) return { metaData: [{ name: 'NAME' }, { name: 'TYPE' }], rows: [['ID', 'NUMBER']] }
    if (/FROM all_tab_cols/i.test(sql)) {
      generatedCalls += 1
      return { metaData: [{ name: 'COLUMN_NAME' }, { name: 'VIRTUAL_COLUMN' }, { name: 'HIDDEN_COLUMN' }], rows: [['ID', 'NO', 'NO']] }
    }
    return { metaData: [], rows: [] }
  } }
  await read(db, { kind: 'table', schema: 'APP', table: 'T' })
  await read(db, { kind: 'table', schema: 'APP', table: 'T' })
  assert.equal(generatedCalls, 1, '同连接重复打开表详情复用生成列探测结果')
  await read(db, { kind: 'table', schema: 'APP', table: 'T', refresh: true })
  assert.equal(generatedCalls, 2, '显式 refresh 重新探测')
  let otherCalls = 0
  const other = { callTimeout: 5000, client: { closed: false }, execute: async sql => {
    if (/FROM all_tab_columns/i.test(sql)) return { metaData: [{ name: 'NAME' }, { name: 'TYPE' }], rows: [['ID', 'NUMBER']] }
    if (/FROM all_tab_cols/i.test(sql)) { otherCalls += 1; return { metaData: [], rows: [] } }
    return { metaData: [], rows: [] }
  } }
  await read(other, { kind: 'table', schema: 'APP', table: 'T' })
  assert.equal(otherCalls, 1, '不同连接缓存互不串数据')
})

test('OB catalog DESC preview returns a quick field skeleton without unverified extras', async () => {
  const calls = []
  const db = { callTimeout: 5000, client: { closed: false }, sessionUser: 'APP', execute: async (sql, params, options) => {
    calls.push({ sql, params, options })
    return {
      metaData: [{ name: 'FIELD' }, { name: 'TYPE' }, { name: 'NULL' }, { name: 'KEY' }, { name: 'DEFAULT' }, { name: 'EXTRA' }],
      rows: [['ID', 'NUMBER(38)', 'N', 'PRI', null, ''], ['NAME', 'VARCHAR2(200)', 'YES', '', null, '']],
    }
  } }
  const result = await read(db, { kind: 'table', schema: 'APP', table: 'T', detailScope: 'preview' })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].sql, 'DESC "APP"."T"')
  assert.deepEqual(calls[0].params, [])
  assert.deepEqual(result.columns, [
    { name: 'ID', type: 'NUMBER(38)', nullable: 'N', key: 'PRI', defaultValue: null, extra: '' },
    { name: 'NAME', type: 'VARCHAR2(200)', nullable: 'Y', key: '', defaultValue: null, extra: '' },
  ])
  assert.deepEqual(result.primaryKeys, ['ID'])
  assert.equal(result.detailScope, 'preview')
  assert.equal(result.preview, true)
  assert.equal(result.indexes, undefined)
  assert.equal(result.constraints, undefined)
})

test('OB primary dictionary timeout still fails the catalog read', async () => {
  const db = { callTimeout: 5000, client: { closed: false }, execute: async () => {
    throw Object.assign(new Error('JDBC 操作超时；正在隔离对应会话，已派发写入需要核验。'), { code: 'OB_BRIDGE_TIMEOUT', category: 'network' })
  } }
  await assert.rejects(read(db, { kind: 'columns', schema: 'APP', table: 'T' }), error => error.code === 'OB_BRIDGE_TIMEOUT')
  assert.equal(db.callTimeout, 5000)
})

test('OB optional dictionaries propagate a native transport failure', async () => {
  const db = { closed: false, client: { closed: false }, execute: async sql => {
    if (sql.startsWith('SELECT c.column_name')) return { metaData: [{ name: 'NAME' }, { name: 'TYPE' }], rows: [['ID', 'NUMBER']] }
    throw Object.assign(new Error('JDBC bridge 已退出，数据库会话已失效。'), { code: 'OB_BRIDGE_CLOSED', category: 'network' })
  } }
  await assert.rejects(read(db, { kind: 'table', schema: 'APP', table: 'T' }), error => error.code === 'OB_BRIDGE_CLOSED')
})

test('OB policy accepts DESC/DESCRIBE only for table inspection', async () => {
  for (const [sql, table] of [
    ['DESC APP.T', 'T'],
    ['desc t', 'T'],
    ['DESCRIBE "APP"."T"', 'T'],
    ['DESCRIBE APP.T COL', 'T'],
  ]) {
    const result = await authorize(sql, 'APP')
    assert.equal(result.kind, 'select', sql)
    assert.ok(result.tables.includes(table), sql)
  }
  for (const sql of ['DESCRIBE SELECT 1 FROM DUAL', 'DESC APP.T DROP TABLE X', 'DESCRIBE FROM APP.T']) {
    await assert.rejects(authorize(sql, 'APP'), sql)
  }
})

test('OB policy accepts SHOW CREATE TABLE and rejects other SHOW forms', async () => {
  for (const [sql, table] of [['SHOW CREATE TABLE APP.T', 'T'], ['show create table "T"', 'T']]) {
    const result = await authorize(sql, 'APP')
    assert.equal(result.kind, 'show', sql)
    assert.ok(result.tables.includes(table), sql)
  }
  for (const sql of ['SHOW VARIABLES', 'SHOW CREATE DATABASE APP', 'SHOW CREATE TABLE APP.T EXTRA', 'SHOW TABLES']) {
    await assert.rejects(authorize(sql, 'APP'), sql)
  }
})

test('OB policy accepts ALTER SESSION SET and DBMS_STATS GATHER_TABLE_STATS as writes', async () => {
  for (const sql of [
    'ALTER SESSION SET ob_query_timeout = 30000000',
    "ALTER SESSION SET CURRENT_SCHEMA = \"APP\"",
    "CALL DBMS_STATS.GATHER_TABLE_STATS('APP','T')",
    "CALL SYS.DBMS_STATS.GATHER_TABLE_STATS('SYS','ALL_VIRTUAL_CORE_ALL_TABLE')",
  ]) {
    const result = await authorize(sql, 'APP')
    assert.equal(result.kind, 'write', sql)
    assert.equal(result.sql, sql)
  }
  for (const sql of [
    'ALTER TABLE T ADD X NUMBER',
    "ALTER SESSION SET ob_query_timeout = 1; DROP TABLE T",
    "CALL DBMS_PIPE.SEND_MESSAGE('x')",
    "CALL DBMS_STATS.GATHER_TABLE_STATS('APP','T'); DROP TABLE T",
        "CALL DBMS_STATS.GATHER_TABLE_STATS('APP','T') EXTRA",
  ]) await assert.rejects(authorize(sql, 'APP'), sql)
})

test('OB write receipt accepts ALTER SESSION and DBMS_STATS CALL', async () => {
  assert.equal(await oceanbaseOracleDialect.executeWrite({ execute: async () => ({ rows: [] }) }, "CALL DBMS_STATS.GATHER_TABLE_STATS('APP','T')"), 0)
  assert.equal(await oceanbaseOracleDialect.executeWrite({ execute: async () => ({ rowsAffected: 0, rows: [] }) }, 'ALTER SESSION SET ob_query_timeout = 30000000'), 0)
  await assert.rejects(oceanbaseOracleDialect.executeWrite({ execute: async () => ({ rows: [] }) }, 'UPDATE T SET X = 1'), /影响行数/)
})

test('OB catalog uses USER_* dictionaries when the table owner is the session user', async () => {
  const calls = []
  const db = { callTimeout: 5000, client: { closed: false }, sessionUser: 'APP', execute: async (sql, params = []) => {
    calls.push([sql, params])
    if (/FROM user_tab_cols c/i.test(sql)) return { metaData: [{ name: 'NAME' }, { name: 'TYPE' }, { name: 'VIRTUAL_COLUMN' }, { name: 'HIDDEN_COLUMN' }], rows: [['ID', 'NUMBER', 'NO', 'NO'], ['V', 'NUMBER', 'YES', 'NO']] }
    if (/FROM user_indexes/i.test(sql)) return { metaData: [{ name: 'INDEX_NAME' }, { name: 'UNIQUENESS' }, { name: 'INDEX_TYPE' }, { name: 'COLUMN_NAME' }, { name: 'COLUMN_POSITION' }], rows: [['PK_T', 'UNIQUE', 'NORMAL', 'ID', '1']] }
    if (/FROM user_constraints/i.test(sql)) return { metaData: [{ name: 'CONSTRAINT_NAME' }, { name: 'CONSTRAINT_TYPE' }, { name: 'STATUS' }, { name: 'COLUMN_NAME' }, { name: 'POSITION' }], rows: [['PK_T', 'P', 'ENABLED', 'ID', '1']] }
    return { metaData: [], rows: [] }
  } }
  const result = await read(db, { kind: 'table', schema: 'APP', table: 'T' })
  assert.match(calls[0][0], /FROM user_tab_cols c LEFT JOIN user_col_comments m/i)
  assert.doesNotMatch(calls[0][0], /c\.owner/i)
  assert.match(calls[0][0], /c\.hidden_column='NO'/)
  assert.deepEqual(calls[0][1], ['T'])
  assert.equal(calls.filter(([sql]) => /FROM user_tab_cols/i.test(sql)).length, 1, '列与生成列状态一次查询完成')
  assert.ok(!calls.some(([sql]) => /FROM user_tab_columns/i.test(sql)))
  assert.deepEqual(result.columns.map(column => column.extra), ['', 'generated'])
  const indexes = calls.find(([sql]) => /FROM user_indexes/i.test(sql))
  assert.ok(indexes, '索引字典应使用 user_indexes')
  assert.deepEqual(indexes[1], ['T'])
  const constraints = calls.find(([sql]) => /FROM user_constraints/i.test(sql))
  assert.ok(constraints, '约束字典应使用 user_constraints')
  assert.deepEqual(constraints[1], ['T'])
  assert.equal(result.indexes.status, 'actual')
  assert.equal(result.constraints.status, 'actual')
})

test('OB catalog falls back to ALL_* dictionaries when a USER_* view is missing', async () => {
  const calls = []
  const missing = Object.assign(new Error('ORA-00942: table or view does not exist'), { vendorCode: 942, sqlState: '42000', category: 'database-rejection' })
  const db = { callTimeout: 5000, client: { closed: false }, sessionUser: 'APP', execute: async (sql, params = []) => {
    calls.push([sql, params])
    if (/FROM user_(?:tab_columns|tab_cols|indexes|constraints)/i.test(sql)) throw missing
    if (/FROM all_tab_columns/i.test(sql)) return { metaData: [{ name: 'NAME' }, { name: 'TYPE' }], rows: [['ID', 'NUMBER']] }
    if (/FROM all_tab_cols/i.test(sql)) return { metaData: [{ name: 'COLUMN_NAME' }, { name: 'VIRTUAL_COLUMN' }, { name: 'HIDDEN_COLUMN' }], rows: [['ID', 'NO', 'NO']] }
    if (/FROM all_indexes/i.test(sql)) return { metaData: [{ name: 'INDEX_NAME' }, { name: 'UNIQUENESS' }, { name: 'INDEX_TYPE' }, { name: 'COLUMN_NAME' }, { name: 'COLUMN_POSITION' }], rows: [['PK_T', 'UNIQUE', 'NORMAL', 'ID', '1']] }
    if (/FROM all_constraints/i.test(sql)) return { metaData: [{ name: 'CONSTRAINT_NAME' }, { name: 'CONSTRAINT_TYPE' }, { name: 'STATUS' }, { name: 'COLUMN_NAME' }, { name: 'POSITION' }], rows: [['PK_T', 'P', 'ENABLED', 'ID', '1']] }
    return { metaData: [], rows: [] }
  } }
  const result = await read(db, { kind: 'table', schema: 'APP', table: 'T' })
  assert.equal(result.columns[0].name, 'ID')
  assert.equal(result.columns[0].extra, '', '回退后仍由 all_tab_cols 探测清掉 unverified')
  assert.equal(result.indexes.status, 'actual')
  assert.equal(result.constraints.status, 'actual')
  assert.ok(calls.some(([sql]) => /FROM all_tab_columns/i.test(sql)))
  assert.ok(calls.some(([sql]) => /FROM all_indexes/i.test(sql)))
  assert.ok(calls.some(([sql]) => /FROM all_constraints/i.test(sql)))
})

test('OB catalog keeps ALL_* dictionaries for other owners', async () => {
  const calls = []
  const db = { callTimeout: 5000, client: { closed: false }, sessionUser: 'APP', execute: async (sql, params = []) => {
    calls.push([sql, params])
    if (/FROM all_tab_columns/i.test(sql)) return { metaData: [{ name: 'NAME' }, { name: 'TYPE' }], rows: [['ID', 'NUMBER']] }
    return { metaData: [], rows: [] }
  } }
  await read(db, { kind: 'table', schema: 'OTHER', table: 'T' })
  assert.match(calls[0][0], /FROM all_tab_columns c LEFT JOIN all_col_comments m/i)
  assert.deepEqual(calls[0][1], ['OTHER', 'T'])
  const probe = calls.find(([sql]) => /FROM all_tab_cols/i.test(sql))
  assert.deepEqual(probe[1], ['OTHER', 'T'])
})

test('OB catalog reads only DBMS_METADATA DDL for definition scope', async () => {
  const ddl = 'CREATE TABLE "T" ("ID" NUMBER)'
  const calls = []
  const db = { callTimeout: 5000, client: { closed: false }, sessionUser: 'APP', execute: async (sql, params = []) => {
    calls.push([sql, params])
    return { metaData: [{ name: 'DDL' }], rows: [[ddl]] }
  } }
  const result = await read(db, { kind: 'table', schema: 'APP', table: 'T', detailScope: 'definition' })
  assert.equal(calls.length, 1)
  assert.match(calls[0][0], /DBMS_METADATA\.GET_DDL\('TABLE',:1,:2\)/)
  assert.deepEqual(calls[0][1], ['T', 'APP'])
  assert.equal(result.detailScope, 'definition')
  assert.equal(result.definition.status, 'actual')
  assert.equal(result.definition.values[0].ddl, ddl)
  assert.equal(result.columns, undefined)
  assert.equal(db.callTimeout, 5000)

  const denied = { callTimeout: 5000, client: { closed: false }, execute: async () => {
    throw Object.assign(new Error('ORA-00942: table or view does not exist'), { vendorCode: 942, category: 'database-rejection', sqlState: '42000' })
  } }
  const unavailable = await read(denied, { kind: 'table', schema: 'APP', table: 'T', detailScope: 'definition' })
  assert.equal(unavailable.definition.status, 'unavailable')
  assert.match(unavailable.definition.reason, /无权读取建表语句/)
})

test('OB catalog reads only indexes for the indexes scope', async () => {
  const calls = []
  const db = { callTimeout: 5000, client: { closed: false }, sessionUser: 'APP', execute: async (sql, params = []) => {
    calls.push([sql, params])
    return { metaData: [{ name: 'INDEX_NAME' }, { name: 'UNIQUENESS' }, { name: 'INDEX_TYPE' }, { name: 'COLUMN_NAME' }, { name: 'COLUMN_POSITION' }], rows: [['PK_T', 'UNIQUE', 'NORMAL', 'ID', '1']] }
  } }
  const result = await read(db, { kind: 'indexes', schema: 'APP', table: 'T' })
  assert.equal(calls.length, 1)
  assert.match(calls[0][0], /FROM user_indexes/i)
  assert.deepEqual(calls[0][1], ['T'])
  assert.equal(result.indexes.status, 'actual')
  assert.equal(result.indexes.values[0].name, 'PK_T')
})

test('OB rejects protected columns including NULL assignments', () => {
  for (const extra of ['generated', 'virtual', 'hidden', 'unverified']) for (const value of ['1', null])
    assert.throws(() => createDmlPlan('oceanbase-oracle', 'APP', 'T', { kind: 'insert', values: { V: value } }, { columns: [{ name: 'V', type: 'NUMBER', extra }] }))
})

test('OB maintenance privileges include direct, PUBLIC, role and inherited role grants', async () => {
  const cases = [
    ['direct', privilegeDb(['INSERT', 'UPDATE', 'DELETE'], [], {}, {}), { insert: true, update: true, delete: true }],
    ['PUBLIC', privilegeDb(['INSERT', 'UPDATE', 'DELETE'], [], {}, {}), { insert: true, update: true, delete: true }],
    ['role', privilegeDb([], ['APP_ROLE'], { APP_ROLE: ['INSERT', 'UPDATE', 'DELETE'] }, {}), { insert: true, update: true, delete: true }],
    ['inherited role', privilegeDb([], ['APP_ROLE'], { BASE_ROLE: ['INSERT', 'UPDATE', 'DELETE'] }, { APP_ROLE: ['BASE_ROLE'] }), { insert: true, update: true, delete: true }],
    ['none', privilegeDb([], [], {}, {}), { insert: false, update: false, delete: false }],
  ]
  for (const [name, db, expected] of cases) {
    const actual = await privileges(db, 'APP', 'T', { username: 'reader' })
    assert.equal(actual.insert, expected.insert, name)
    assert.equal(actual.update, expected.update, name)
    assert.equal(actual.delete, expected.delete, name)
  }
  assert.deepEqual(await privileges(privilegeDb([], [], {}, {}), 'APP', 'T', { username: 'APP' }), { insert: true, update: true, delete: true })
})

test('OB direct privilege query includes USER and PUBLIC and preserves PUBLIC grants', async () => {
  const db = { execute: async sql => {
    if (sql === 'SELECT role FROM session_roles') return { rows: [] }
    assert.match(sql, /grantee IN \(USER,'PUBLIC'\)/)
    assert.match(sql, /privilege IN \('INSERT','UPDATE','DELETE'\)/)
    return { rows: [['DELETE']] }
  } }
  assert.deepEqual(await privileges(db, 'APP', 'T', { username: 'reader' }), { insert: false, update: false, delete: true })
})

test('OB privilege dictionary failures follow Oracle unknown semantics', async () => {
  const error = Object.assign(new Error('dictionary unreadable'), { category: 'network', sqlState: '08006' })
  const actual = await privileges({ execute: async () => { throw error } }, 'OTHER', 'T', { username: 'APP' })
  assert.deepEqual(actual, { insert: 'unknown', update: 'unknown', delete: 'unknown', reason: '无法读取直接授予或 PUBLIC 对象权限，维护权限暂无法确认。' })
})

test('OB unreadable privilege dictionaries remain unknown rather than false', async () => {
  const scenarios = [
    [{ 'SELECT privilege FROM role_tab_privs WHERE owner=:1 AND table_name=:2 AND role=:3 AND privilege IN (\'INSERT\',\'UPDATE\',\'DELETE\')': new Error('denied') }, ['INSERT']],
    [{ 'SELECT role FROM session_roles': new Error('denied') }, []],
    [{ 'SELECT privilege FROM role_tab_privs WHERE owner=:1 AND table_name=:2 AND role=:3 AND privilege IN (\'INSERT\',\'UPDATE\',\'DELETE\')': new Error('denied') }, []],
    [{ 'SELECT granted_role FROM role_role_privs WHERE role=:1': new Error('denied') }, ['INSERT']],
  ]
  for (const [failures, direct] of scenarios) {
    const actual = await privileges(privilegeDb(direct, ['APP_ROLE'], {}, {}, failures), 'APP', 'T', { username: 'reader' })
    assert.equal(actual.insert, direct.includes('INSERT') ? true : 'unknown')
    assert.equal(actual.update, 'unknown')
    assert.equal(actual.delete, 'unknown')
    assert.match(actual.reason, /无法确认/)
  }
})
