import test from 'node:test'
import assert from 'node:assert/strict'
import { JdbcSession } from '../../../src/host/data-sources/oceanbase-oracle/driver.mjs'
import { read } from '../../../src/host/data-sources/oceanbase-oracle/catalog.mjs'
import { privileges } from '../../../src/host/data-sources/oceanbase-oracle/maintenance.mjs'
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

test('OB optional dictionaries propagate a native transport failure', async () => {
  const db = { closed: false, client: { closed: false }, execute: async sql => {
    if (sql.startsWith('SELECT c.column_name')) return { metaData: [{ name: 'NAME' }, { name: 'TYPE' }], rows: [['ID', 'NUMBER']] }
    throw Object.assign(new Error('native timeout'), { code: 'OB_BRIDGE_TIMEOUT', category: 'network' })
  } }
  await assert.rejects(read(db, { kind: 'table', schema: 'APP', table: 'T' }), error => error.code === 'OB_BRIDGE_TIMEOUT')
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
