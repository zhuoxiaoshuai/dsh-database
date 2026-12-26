import test from 'node:test'
import assert from 'node:assert/strict'
import { analyzeQueryMaintenance, finalizeMaintenanceCapability } from '../../../../src/host/maintenance-capability.mjs'
import { Maintenance, assertExpectedAffectedRows } from '../../../../src/host/maintenance.mjs'
import { privileges as mysqlPrivileges } from '../../../../src/host/data-sources/mysql/maintenance.mjs'
import { privileges as oraclePrivileges } from '../../../../src/host/data-sources/oracle/maintenance.mjs'
import { createSqlTextExecution } from '../../../../src/host/data-sources/sql-execution.ts'
import { mysqlDialect } from '../../../../src/host/data-sources/mysql/driver.mjs'
import { oracleDialect } from '../../../../src/host/data-sources/oracle/driver.mjs'
import { oceanbaseOracleDialect } from '../../../../src/host/data-sources/oceanbase-oracle/driver.mjs'
import { statement as oracleStatement } from '../../../../src/host/data-sources/oracle/catalog-statement.mjs'
import { statement as oceanbaseStatement } from '../../../../src/host/data-sources/oceanbase-oracle/catalog-statement.mjs'

// ---- maintenance-capability.test.mjs ----
{
const metadata = {
  columns: [
    { name: 'id', type: 'bigint', key: 'PRI', extra: 'auto_increment' },
    { name: 'name', type: 'varchar(100)' },
    { name: 'status', type: 'int' },
  ],
  indexes: { status: 'actual', values: [] },
  constraints: { status: 'actual', values: [] },
}

test('dialect comments cannot introduce JOIN or aggregation into maintenance analysis', async () => {
  for (const sql of ['SELECT id FROM t # JOIN t2', 'SELECT id FROM t /* UNION SELECT id FROM t2 */', 'SELECT id FROM t -- JOIN t2\n']) {
    const shape = await analyzeQueryMaintenance('mysql', sql, ['id'])
    assert.equal(shape.table, 't', sql)
  }
  const joined = await analyzeQueryMaintenance('mysql', 'SELECT t.id FROM t JOIN t2 ON t.id=t2.id', ['id'])
  assert.equal(joined.canEnable, false)
})

test('simple single-table query maps direct and aliased columns', async () => {
  const shape = await analyzeQueryMaintenance('mysql', 'SELECT id, name AS display_name, status FROM app.user WHERE status=1', ['id', 'display_name', 'status'])
  assert.equal(shape.table, 'user')
  assert.equal(shape.schema, 'app')
  assert.deepEqual(shape.columns.map(column => column.sourceColumn), ['id', 'name', 'status'])
  const capability = finalizeMaintenanceCapability({ source: 'query', schema: 'app', table: 'user', dialect: 'mysql', metadata, shape })
  assert.equal(capability.canInsert, true)
  assert.equal(capability.canUpdate, true)
  assert.equal(capability.canDelete, true)
  assert.equal(capability.columns[0].editable, false)
})

test('computed columns stay read-only while rows remain locatable', async () => {
  // id 为自增列不可编辑，name 为表达式不可编辑；但结果仍含完整主键，因此允许定位删除。
  const shape = await analyzeQueryMaintenance('mysql', 'SELECT id, UPPER(name) AS name FROM user', ['id', 'name'])
  const capability = finalizeMaintenanceCapability({ source: 'query', schema: 'app', table: 'user', dialect: 'mysql', metadata, shape })
  assert.equal(capability.canInsert, false)
  assert.equal(capability.canDelete, true)
  assert.equal(capability.canUpdate, false)
  assert.equal(capability.canEnable, true)
  assert.match(capability.columns[1].reason, /表达式/)
})

test('unsafe query shapes are rejected with concrete reasons', async () => {
  const cases = [
    ['SELECT u.id FROM user u JOIN role r ON r.id=u.role_id', /JOIN/],
    ['SELECT status, COUNT(*) n FROM user GROUP BY status', /聚合/],
    ['SELECT id FROM user UNION SELECT id FROM old_user', /集合/],
    ['WITH x AS (SELECT * FROM user) SELECT * FROM x', /CTE/],
    ['SELECT * FROM (SELECT * FROM user) x', /派生表/],
  ]
  for (const [sql, reason] of cases) {
    const capability = await analyzeQueryMaintenance('mysql', sql, ['id'])
    assert.equal(capability.canEnable, false)
    assert.match(capability.reason, reason)
  }
})

test('keyless tables allow inserts only and block update/delete', () => {
  const capability = finalizeMaintenanceCapability({
    source: 'table', schema: 'app', table: 'logs', dialect: 'mysql',
    metadata: { ...metadata, columns: metadata.columns.map(column => ({ ...column, key: '' })) },
  })
  assert.equal(capability.canEnable, true)
  assert.equal(capability.canInsert, true)
  assert.equal(capability.canUpdate, false)
  assert.equal(capability.canDelete, false)
  assert.match(capability.updateReason, /主键或唯一键/)
  assert.match(capability.deleteReason, /主键或唯一键/)
  assert.deepEqual(capability.locatorKeys, [])
  assert.deepEqual(capability.resultLocatorKeys, [])
  assert.deepEqual(capability.insertColumns, ['name', 'status'])
})

test('operation privileges downgrade independently', () => {
  const capability = finalizeMaintenanceCapability({
    source: 'table', schema: 'app', table: 'user', dialect: 'mysql', metadata,
    privileges: { insert: false, update: true, delete: false },
  })
  assert.equal(capability.canInsert, false)
  assert.equal(capability.canUpdate, true)
  assert.equal(capability.canDelete, false)
})

test('unknown privileges stay conservative without changing the boolean UI contract', () => {
  const partial = finalizeMaintenanceCapability({
    source: 'table', schema: 'app', table: 'user', dialect: 'mysql', metadata,
    privileges: { insert: true, update: 'unknown', delete: false },
  })
  assert.equal(partial.canInsert, true)
  assert.equal(partial.canUpdate, false)
  assert.equal(partial.canDelete, false)
  assert.equal(partial.canEnable, true)
  assert.match(partial.updateReason, /无法确认.*UPDATE/)

  const unknown = finalizeMaintenanceCapability({
    source: 'table', schema: 'app', table: 'user', dialect: 'mysql', metadata,
    privileges: { insert: 'unknown', update: 'unknown', delete: 'unknown' },
  })
  assert.equal(unknown.canEnable, false)
  assert.equal(unknown.canInsert, false)
  assert.equal(unknown.canUpdate, false)
  assert.equal(unknown.canDelete, false)
  assert.match(unknown.reason, /无法确认/)
  assert.doesNotMatch(unknown.reason, /没有目标表的写入权限/)
})

test('Oracle direct projections use the same conservative mapping', async () => {
  const shape = await analyzeQueryMaintenance('oracle', 'SELECT ID, NAME AS DISPLAY_NAME FROM USERS WHERE STATUS=1', ['ID', 'DISPLAY_NAME'])
  assert.equal(shape.table, 'USERS')
  assert.deepEqual(shape.columns.map(column => column.sourceColumn), ['ID', 'NAME'])
})

test('query missing the complete primary key cannot guess by comparable fields', async () => {
  const shape = await analyzeQueryMaintenance('mysql', 'SELECT name, status FROM user', ['name', 'status'])
  const capability = finalizeMaintenanceCapability({ source: 'query', schema: 'app', table: 'user', dialect: 'mysql', metadata, shape })
  assert.equal(capability.canEnable, true)
  assert.equal(capability.canInsert, true)
  assert.equal(capability.canUpdate, false)
  assert.equal(capability.canDelete, false)
  assert.match(capability.updateReason, /主键或唯一键/)
  assert.deepEqual(capability.resultLocatorKeys, [])
})

test('unique keys locate rows when the result omits the primary key', async () => {
  const metadata = {
    columns: [
      { name: 'id', type: 'bigint', key: 'PRI' },
      { name: 'tenant_id', type: 'bigint' },
      { name: 'email', type: 'varchar(160)' },
      { name: 'name', type: 'varchar(100)' },
    ],
    indexes: { status: 'actual', values: [
      { name: 'PRIMARY', unique: true, type: 'PRIMARY', columns: ['id'] },
      { name: 'uk_email', unique: true, type: 'UNIQUE', columns: ['tenant_id', 'email'] },
    ] },
    constraints: { status: 'actual', values: [] },
  }
  const shape = await analyzeQueryMaintenance('mysql', 'SELECT email, name FROM user', ['email', 'name'])
  const omitted = finalizeMaintenanceCapability({ source: 'query', schema: 'app', table: 'user', dialect: 'mysql', metadata, shape })
  assert.equal(omitted.canInsert, true)
  assert.equal(omitted.canUpdate, false)
  assert.equal(omitted.canDelete, false)
  assert.deepEqual(omitted.locatorKeys, [{ kind: 'primary', columns: ['id'] }, { kind: 'unique', name: 'uk_email', columns: ['tenant_id', 'email'] }])
  assert.deepEqual(omitted.resultLocatorKeys, [])

  const complete = await analyzeQueryMaintenance('mysql', 'SELECT tenant_id, email, name FROM user', ['tenant_id', 'email', 'name'])
  const keyed = finalizeMaintenanceCapability({ source: 'query', schema: 'app', table: 'user', dialect: 'mysql', metadata, shape: complete })
  assert.equal(keyed.canUpdate, true)
  assert.equal(keyed.canDelete, true)
  assert.deepEqual(keyed.resultLocatorKeys, [{ kind: 'unique', name: 'uk_email', columns: ['tenant_id', 'email'] }])
})

test('partial, disabled and incomplete unique keys do not locate rows', () => {
  const base = {
    source: 'table', schema: 'app', table: 'logs', dialect: 'mysql',
    metadata: {
      columns: [{ name: 'email', type: 'varchar(160)' }, { name: 'status', type: 'int' }],
      indexes: { status: 'actual', values: [
        { name: 'uk_partial', unique: true, type: 'UNIQUE', columns: ['email'], partial: true },
        { name: 'uk_expression', unique: true, type: 'UNIQUE', columns: ['missing_column'] },
      ] },
      constraints: { status: 'actual', values: [{ name: 'uq_disabled', type: 'unique', columns: ['email'], status: 'DISABLED' }] },
    },
  }
  const blocked = finalizeMaintenanceCapability(base)
  assert.equal(blocked.canInsert, true)
  assert.equal(blocked.canUpdate, false)
  assert.equal(blocked.canDelete, false)
  assert.deepEqual(blocked.locatorKeys, [])

  const viaConstraint = finalizeMaintenanceCapability({
    ...base,
    metadata: { ...base.metadata, constraints: { status: 'actual', values: [{ name: 'uq_email', type: 'unique', columns: ['email'] }] } },
  })
  assert.equal(viaConstraint.canUpdate, true)
  assert.deepEqual(viaConstraint.resultLocatorKeys, [{ kind: 'unique', name: 'uq_email', columns: ['email'] }])
})

test('WHERE subquery filters still map a single outer base table', async () => {
  const cases = [
    ['SELECT id, name, status FROM user WHERE id IN (SELECT user_id FROM logs WHERE ok=1)', 'user'],
    ['SELECT id, name, status FROM app.user WHERE EXISTS (SELECT 1 FROM logs WHERE logs.user_id = user.id)', 'user'],
    ['SELECT id, name, status FROM user WHERE status = (SELECT MAX(status) FROM user)', 'user'],
  ]
  for (const [sql, table] of cases) {
    const shape = await analyzeQueryMaintenance('mysql', sql, ['id', 'name', 'status'])
    assert.equal(shape.table, table, sql)
    assert.equal(shape.hasExpression, false, sql)
    const capability = finalizeMaintenanceCapability({ source: 'query', schema: 'app', table, dialect: 'mysql', metadata, shape })
    assert.equal(capability.canEnable, true, sql)
    assert.equal(capability.canUpdate, true, sql)
  }
  const oracle = await analyzeQueryMaintenance(
    'oracle',
    'SELECT ID, NAME FROM USERS WHERE ID IN (SELECT USER_ID FROM LOGS WHERE OK=1)',
    ['ID', 'NAME'],
  )
  assert.equal(oracle.table, 'USERS')
  assert.deepEqual(oracle.columns.map(column => column.sourceColumn), ['ID', 'NAME'])
})

test('result provenance uses native MySQL metadata and maps Oracle aliases without maintenance permissions', async () => {
  const { annotateSqlResult } = await import('../../../../src/host/sql-result-source.mjs')
  const mysql = { columns: ['label'], sqlSource: { dialect: 'mysql', columns: [{ schema: 'other', table: 'orders', column: 'name' }] } }
  await annotateSqlResult(mysql, 'mysql', 'app', 'SELECT o.name AS label FROM other.orders o')
  assert.deepEqual(mysql.sqlSource.singleTable, { schema: 'other', table: 'orders' })
  // MySQL 只信字段元数据判定单表，JOIN 文本不参与判断，因此这里仍得到同一张表。
  const join = { columns: ['label'], sqlSource: { dialect: 'mysql', columns: mysql.sqlSource.columns } }
  await annotateSqlResult(join, 'mysql', 'app', 'SELECT o.name AS label FROM other.orders o JOIN app.users u ON o.id=u.id')
  assert.deepEqual(join.sqlSource.singleTable, { schema: 'other', table: 'orders' })
  const oracle = { columns: ['LABEL', 'TOTAL'] }
  await annotateSqlResult(oracle, 'oracle', 'APP', 'SELECT o.name AS label, o.id + 1 AS total FROM "Owner".orders o')
  assert.deepEqual(oracle.sqlSource.columns, [{ schema: 'Owner', table: 'ORDERS', column: 'NAME' }, null])
  assert.equal(oracle.sqlSource.singleTable, undefined)
  const literal = { columns: ['NAME'] }
  await annotateSqlResult(literal, 'oracle', 'APP', "SELECT 'constant' NAME FROM orders")
  assert.deepEqual(literal.sqlSource.columns, [null])
  assert.equal(literal.sqlSource.singleTable, undefined)
})

test('DEFAULT_GENERATED columns stay editable while real generated columns stay locked', () => {
  const capability = finalizeMaintenanceCapability({
    source: 'table', schema: 'app', table: 'user', dialect: 'mysql',
    metadata: {
      ...metadata,
      columns: [
        { name: 'id', type: 'bigint', key: 'PRI', extra: 'auto_increment' },
        { name: 'name', type: 'varchar(100)' },
        { name: 'created_at', type: 'timestamp', extra: 'DEFAULT_GENERATED on update CURRENT_TIMESTAMP' },
        { name: 'stored_total', type: 'int', extra: 'STORED GENERATED' },
        { name: 'virtual_total', type: 'int', extra: 'VIRTUAL GENERATED' },
      ],
    },
  })
  const bySource = name => capability.columns.find(column => column.sourceColumn === name)
  assert.equal(bySource('created_at').editable, true)
  assert.equal(bySource('stored_total').editable, false)
  assert.match(bySource('stored_total').reason, /生成列/)
  assert.equal(bySource('virtual_total').editable, false)
  assert.deepEqual(capability.insertColumns, ['name', 'created_at'])
  assert.equal(capability.identityColumns.includes('stored_total'), true)
  assert.equal(capability.identityColumns.includes('created_at'), false)
})

test('missing index dictionaries do not disable maintenance or guess without a key', () => {
  const keyless = finalizeMaintenanceCapability({
    source: 'table', schema: 'app', table: 'logs', dialect: 'oracle',
    metadata: {
      columns: [{ name: 'NAME', type: 'VARCHAR2(50)' }, { name: 'STATUS', type: 'NUMBER' }],
      indexes: { status: 'unavailable', values: [] },
      constraints: { status: 'unavailable', values: [] },
    },
  })
  assert.equal(keyless.canInsert, true)
  assert.equal(keyless.canUpdate, false)
  assert.equal(keyless.canDelete, false)
  assert.equal(keyless.canEnable, true)
  assert.match(keyless.updateReason, /主键或唯一键/)

  const keyed = finalizeMaintenanceCapability({
    source: 'table', schema: 'app', table: 'user', dialect: 'mysql',
    metadata: { ...metadata, indexes: { status: 'unavailable', values: [] } },
  })
  assert.equal(keyed.canUpdate, true)
  assert.equal(keyed.canDelete, true)
})

test('updatable views honour per-column write rights', () => {
  const capability = finalizeMaintenanceCapability({
    source: 'table', schema: 'app', table: 'updatable_user', dialect: 'oracle',
    metadata: {
      ...metadata,
      viewColumnRights: {
        id: { insertable: false, updatable: false, deletable: false },
        name: { insertable: true, updatable: true, deletable: true },
        status: { insertable: true, updatable: false, deletable: true },
      },
    },
  })
  const bySource = name => capability.columns.find(column => column.sourceColumn === name)
  assert.equal(bySource('name').editable, true)
  assert.equal(bySource('status').editable, false)
  assert.match(bySource('status').reason, /视图列不可更新/)
  assert.deepEqual(capability.insertColumns, ['name', 'status'])
  assert.deepEqual(capability.updateColumns, ['name'])
})

const quotedMetadata = {
  primaryKeys: ['Name'],
  columns: [
    { name: 'Name', type: 'text', key: 'PRI' },
    { name: 'name', type: 'bytea' },
    { name: 'note', type: 'text' },
  ],
}

test('PostgreSQL table capability keeps exact source names and their types', () => {
  const capability = finalizeMaintenanceCapability({
    source: 'table', schema: 'app', table: 'items', dialect: 'postgresql', metadata: quotedMetadata,
  })
  assert.deepEqual(capability.columns.map(column => [column.resultColumn, column.sourceColumn, column.editable]), [
    ['Name', 'Name', true], ['name', 'name', false], ['note', 'note', true],
  ])
  assert.deepEqual(capability.insertColumns, ['Name', 'note'])
  assert.deepEqual(capability.resultPrimaryKeys, ['Name'])
})

test('PostgreSQL keeps case-distinct query aliases and identifies the actual projected primary key', async () => {
  const options = { source: 'query', schema: 'app', table: 'items', dialect: 'postgresql', metadata: quotedMetadata }
  const shape = await analyzeQueryMaintenance('postgresql', 'SELECT Name AS "Alias", "Name" AS alias FROM app.items', ['Alias', 'alias'])
  const capability = finalizeMaintenanceCapability({ ...options, shape })
  assert.deepEqual(capability.columns.map(column => [column.resultColumn, column.sourceColumn, column.editable]), [
    ['Alias', 'name', false], ['alias', 'Name', true],
  ])
  assert.deepEqual(capability.resultPrimaryKeys, ['alias'])

  const partial = await analyzeQueryMaintenance('postgresql', 'SELECT name AS "Different" FROM app.items', ['Different'])
  const incomplete = finalizeMaintenanceCapability({ ...options, shape: partial })
  assert.deepEqual(incomplete.resultPrimaryKeys, [])
  assert.equal(incomplete.canDelete, false)

  const fallback = finalizeMaintenanceCapability({ ...options, shape: { columns: [
    { resultColumn: 'known', sourceColumn: 'NOTE', editable: true },
    { resultColumn: 'ambiguous', sourceColumn: 'NAME', editable: true },
  ] } })
  assert.deepEqual(fallback.columns.map(column => [column.sourceColumn, column.editable]), [['note', true], [undefined, false]])
  assert.match(fallback.columns[1].reason, /重名|歧义/)
})

test('quoted SQL tokens and raw metadata names retain their separate identities across schemas', async () => {
  const shape = await analyzeQueryMaintenance('postgresql', 'SELECT o."A""b" AS "A""lias", o.note FROM "Other"."ITEMS" AS o', ['A"lias', 'note'])
  assert.equal(shape.schema, 'Other')
  assert.equal(shape.table, 'ITEMS')
  const capability = finalizeMaintenanceCapability({
    source: 'query', schema: shape.schema, table: shape.table, dialect: 'postgresql', shape,
    metadata: { primaryKeys: ['A"b'], columns: [{ name: 'A"b', type: 'text' }, { name: 'note', type: 'text' }] },
  })
  assert.deepEqual(capability.columns.map(column => [column.resultColumn, column.sourceColumn]), [['A"lias', 'A"b'], ['note', 'note']])
  assert.deepEqual(capability.primaryKeys, ['A"b'])
  assert.deepEqual(capability.resultPrimaryKeys, ['A"lias'])
})

test('common MySQL single-table variants keep one maintenance table', async () => {
  const cases = [
    'select * from user;',
    'select * from user -- 备注',
    'select * from user force index(idx)',
    'select * from user use index (idx) where id=1',
    'select * from user partition (p0)',
    'select distinct * from user',
    'SELECT ALL id, name FROM user',
  ]
  for (const sql of cases) {
    const shape = await analyzeQueryMaintenance('mysql', sql, ['id', 'name', 'status'])
    assert.equal(shape.table, 'user', sql)
  }
  const distinct = await analyzeQueryMaintenance('mysql', 'select distinct * from user', ['id', 'name', 'status'])
  const capability = finalizeMaintenanceCapability({ source: 'query', schema: 'app', table: 'user', dialect: 'mysql', metadata, shape: distinct })
  assert.equal(capability.canUpdate, true)
})

test('multiple statements cannot expose maintenance capability', async () => {
  const capability = await analyzeQueryMaintenance('mysql', 'select * from user; select * from user', ['id'])
  assert.equal(capability.canEnable, false)
  assert.match(capability.reason, /单条/)
})

test('results without comparable fields cannot locate or modify rows', async () => {
  const shape = await analyzeQueryMaintenance('mysql', 'select payload from t', ['payload'])
  const capability = finalizeMaintenanceCapability({
    source: 'query', schema: 'app', table: 't', dialect: 'mysql',
    metadata: { columns: [{ name: 'payload', type: 'json' }] }, shape,
  })
  assert.equal(capability.canUpdate, false)
  assert.equal(capability.canDelete, false)
  assert.match(capability.updateReason, /定位/)
})

test('primary key columns are editable when they are not generated', async () => {
  const shape = await analyzeQueryMaintenance('mysql', 'select id, name from user', ['id', 'name'])
  const capability = finalizeMaintenanceCapability({
    source: 'query', schema: 'app', table: 'user', dialect: 'mysql',
    metadata: { columns: [{ name: 'id', type: 'bigint', key: 'PRI' }, { name: 'name', type: 'varchar(100)' }] }, shape,
  })
  assert.equal(capability.columns.find(column => column.sourceColumn === 'id').editable, true)
})
}

// ---- maintenance-preview-rows.test.mjs ----
{
function maintenance() {
  // 预览阶段的形状校验在读取元数据之前完成，这里不需要真实连接。
  return new Maintenance(() => ({}), { environment: 'sit', dialect: 'mysql' })
}

test('rejects an oversized CSV batch before any metadata read', async () => {
  const instance = maintenance()
  await instance.request({ kind: 'enable', enabled: true })
  const rows = Array.from({ length: 101 }, (_, index) => ({ id: String(index) }))
  await assert.rejects(instance.request({
    kind: 'preview', schema: 'app', table: 'user', operation: { kind: 'insert', rows },
  }), /1–100|100 行/)
})

test('rejects a non-array rows payload instead of silently falling back to values', async () => {
  const instance = maintenance()
  await instance.request({ kind: 'enable', enabled: true })
  await assert.rejects(instance.request({
    kind: 'preview', schema: 'app', table: 'user', operation: { kind: 'insert', rows: 'id,name' },
  }), /批量|rows/)
})
}

// ---- maintenance-transaction.test.mjs ----
{
function sqlText(sql) {
  return typeof sql === 'string' ? sql : String(sql?.sql || '')
}

function mysqlMaintenanceConnection({
  grants = ["GRANT SELECT, INSERT, UPDATE, DELETE ON `app`.* TO `sit`@`%`"],
  roleGrants = {},
  activeRoles = [],
  roleError = false,
  engine = 'InnoDB',
  grantError = false,
  tableType = 'BASE TABLE',
  viewUpdatable = 'YES',
  affectedRows = 1,
} = {}) {
  const metadata = () => [[{ ENGINE: tableType === 'VIEW' ? null : engine, TABLE_TYPE: tableType }]]
  const run = async (sql) => {
    const text = sqlText(sql)
    if (text === 'SHOW GRANTS FOR CURRENT_USER') {
      if (grantError) throw new Error('Access denied for SHOW GRANTS')
      return [grants.map(grant => ({ Grants: grant }))]
    }
    const role = text.match(/^SHOW GRANTS FOR (.+)$/i)?.[1]
    if (role) {
      if (roleError) throw new Error('Access denied for role grants')
      return [(roleGrants[role] || []).map(grant => ({ Grants: grant }))]
    }
    if (/CURRENT_ROLE\s*\(/i.test(text)) return [[{ role: 'NONE' }, ...activeRoles.map(role => ({ role }))]]
    if (text.includes('information_schema.TABLES')) return metadata()
    if (text.includes('information_schema.VIEWS')) return [[{ IS_UPDATABLE: viewUpdatable }]]
    if (text.includes('SHOW FULL COLUMNS')) return [[
      { Field: 'id', Type: 'bigint', Key: 'PRI', Extra: 'auto_increment', Null: 'NO' },
      { Field: 'name', Type: 'varchar(100)', Key: '', Extra: '', Null: 'YES' },
    ]]
    if (text.includes('SHOW INDEX')) return [[{
      Key_name: 'PRIMARY', Column_name: 'id', Non_unique: 0, Seq_in_index: 1, Index_type: 'BTREE',
    }]]
    return [[]]
  }
  // execute 额外承担事务写入：结构探测返回 TABLE 元数据，写入返回配置的影响行数。
  const calls = { commit: 0, rollback: 0 }
  const execute = async (sql) => {
    const text = sqlText(sql)
    if (text.includes('information_schema.TABLES')) return metadata()
    if (text.includes('information_schema.VIEWS')) return [[{ IS_UPDATABLE: viewUpdatable }]]
    return [{ affectedRows }]
  }
  return {
    query: run, execute, calls,
    beginTransaction: async () => {},
    commit: async () => { calls.commit++ },
    rollback: async () => { calls.rollback++ },
  }
}

test('affected row count must match before a transaction may commit', () => {
  assert.doesNotThrow(() => assertExpectedAffectedRows(1, 1))
  assert.throws(() => assertExpectedAffectedRows(0, 1), /实际影响 0 行/)
  assert.throws(() => assertExpectedAffectedRows(2, 1), /实际影响 2 行/)
})

test('affected-row mismatch rejects before commit and rolls back the session', async () => {
  const db = mysqlMaintenanceConnection({ affectedRows: 0 })
  const maintenance = new Maintenance(db, { environment: 'sit', dialect: 'mysql' }, async () => db, async () => {})
  await maintenance.request({ kind: 'enable', enabled: true })
  const ticket = await maintenance.request({
    kind: 'preview', schema: 'app', table: 'user', connectionId: 'mismatch',
    operation: { kind: 'update', values: { name: 'next' }, original: { id: '1', name: 'old' } },
  })
  await assert.rejects(
    maintenance.request({ kind: 'execute', id: ticket.id, confirmed: true }),
    /实际影响 0 行/,
  )
  assert.equal(db.calls.commit, 0, 'mismatch must not commit')
  assert.ok(db.calls.rollback >= 1, 'rollback runs after mismatch')
})

test('schema-level CRUD grants can enable table maintenance without global TRIGGER', async () => {
  const maintenance = new Maintenance(mysqlMaintenanceConnection(), { environment: 'sit', dialect: 'mysql' })
  const capability = await maintenance.request({
    kind: 'capability', source: 'table', schema: 'app', table: 'user',
  })
  assert.equal(capability.canEnable, true)
  assert.equal(capability.canUpdate, true)
  assert.equal(capability.canInsert, true)
  assert.equal(capability.canDelete, true)
})

test('role-only grants still allow maintenance and let execute decide', async () => {
  const maintenance = new Maintenance(mysqlMaintenanceConnection({
    grants: [
      "GRANT USAGE ON *.* TO `sit`@`%`",
      "GRANT `writer`@`%` TO `sit`@`%`",
    ],
    activeRoles: ['`writer`@`%`, `reader`@`%`'],
    roleGrants: {
      '`writer`@`%`': [
        "GRANT USAGE ON *.* TO `writer`@`%`",
        "GRANT INSERT, UPDATE, DELETE ON `app`.* TO `writer`@`%`",
      ],
      '`reader`@`%`': ["GRANT SELECT ON `app`.* TO `reader`@`%`"],
    },
  }), { environment: 'sit', dialect: 'mysql' })
  const capability = await maintenance.request({
    kind: 'capability', source: 'table', schema: 'app', table: 'user',
  })
  assert.equal(capability.canEnable, true)
  assert.equal(capability.canUpdate, true)
  assert.equal(capability.canInsert, true)
  assert.equal(capability.canDelete, true)
})

test('MySQL privileges combine direct, PUBLIC and inherited active-role grants', async () => {
  const db = mysqlMaintenanceConnection({
    grants: [
      "GRANT USAGE ON *.* TO `sit`@`%`",
      "GRANT INSERT ON `app`.* TO `sit`@`%`",
      "GRANT DELETE ON `app`.`user` TO PUBLIC",
      "GRANT `writer`@`%` TO `sit`@`%`",
    ],
    activeRoles: ['`writer`@`%`'],
    roleGrants: {
      '`writer`@`%`': [
        "GRANT UPDATE ON `app`.* TO `writer`@`%`",
        "GRANT `audit`@`%` TO `writer`@`%`",
      ],
      '`audit`@`%`': ["GRANT SELECT ON `app`.* TO `audit`@`%`"],
    },
  })
  assert.deepEqual(await mysqlPrivileges(db, 'app', 'user'), { insert: true, update: true, delete: true })
})

test('MySQL ignores inactive roles and treats a complete empty grant set as no permission', async () => {
  const inactive = mysqlMaintenanceConnection({
    grants: ["GRANT USAGE ON *.* TO `sit`@`%`", "GRANT `writer`@`%` TO `sit`@`%`"],
    activeRoles: [],
    roleGrants: { '`writer`@`%`': ["GRANT UPDATE ON `app`.* TO `writer`@`%`"] },
  })
  assert.deepEqual(await mysqlPrivileges(inactive, 'app', 'user'), { insert: false, update: false, delete: false })

  const none = mysqlMaintenanceConnection({ grants: ["GRANT USAGE ON *.* TO `sit`@`%`"] })
  assert.deepEqual(await mysqlPrivileges(none, 'app', 'user'), { insert: false, update: false, delete: false })
})

test('MySQL returns unknown for privileges hidden behind unreadable active roles', async () => {
  const db = mysqlMaintenanceConnection({
    grants: [
      "GRANT INSERT ON `app`.* TO `sit`@`%`",
      "GRANT `writer`@`%` TO `sit`@`%`",
    ],
    activeRoles: ['`writer`@`%`'],
    roleError: true,
  })
  const result = await mysqlPrivileges(db, 'app', 'user')
  assert.equal(result.insert, true)
  assert.equal(result.update, 'unknown')
  assert.equal(result.delete, 'unknown')
  assert.match(result.reason, /无法确认/)
})

test('explicit SELECT-only grants stay read-only', async () => {
  const maintenance = new Maintenance(mysqlMaintenanceConnection({
    grants: ["GRANT SELECT ON `app`.* TO `sit`@`%`"],
  }), { environment: 'sit', dialect: 'mysql' })
  const capability = await maintenance.request({
    kind: 'capability', source: 'table', schema: 'app', table: 'user',
  })
  assert.equal(capability.canEnable, false)
  assert.equal(capability.canUpdate, false)
})

test('SHOW GRANTS failure propagates instead of granting all maintenance permissions', async () => {
  const maintenance = new Maintenance(mysqlMaintenanceConnection({ grantError: true }), { environment: 'sit', dialect: 'mysql' })
  await assert.rejects(maintenance.request({kind:'capability',source:'table',schema:'app',table:'user'}),/Access denied/)
})

test('maintenance state is shared by every caller on the connection', async () => {
  const maintenance = new Maintenance(() => ({}), { environment: 'sit', dialect: 'mysql' })
  // 开启不再绑定对话：后续任何请求都直接看到已开启，先走到审批票据校验。
  assert.equal((await maintenance.request({ kind: 'enable', enabled: true })).enabled, true)
  await assert.rejects(
    maintenance.request({ kind: 'execute', id: 'missing', confirmed: true }),
    /审批已失效/,
  )
  // 关闭同样全局生效。
  assert.equal((await maintenance.request({ kind: 'enable', enabled: false })).enabled, false)
  await assert.rejects(
    maintenance.request({ kind: 'execute', id: 'old', confirmed: true }),
    /先人工开启/,
  )
})

test('a ticket previewed by one caller can be executed by another on the same connection', async () => {
  const db = mysqlMaintenanceConnection()
  const maintenance = new Maintenance(db, { environment: 'sit', dialect: 'mysql' }, async () => db, async () => {})
  await maintenance.request({ kind: 'enable', enabled: true })
  const ticket = await maintenance.request({
    kind: 'preview', schema: 'app', table: 'user', connectionId: 'shared-connection',
    operation: { kind: 'update', values: { name: 'next' }, original: { id: '1', name: 'old' } },
  })
  assert.ok(ticket.id)
  // 票据不绑定会话：同连接内的另一个调用方凭票据 id 即可执行。
  const executed = await maintenance.request({ kind: 'execute', id: ticket.id, confirmed: true })
  assert.equal(executed.status, 'success')
  // 票是一次性的，消费后任何调用方都不能重放。
  await assert.rejects(maintenance.request({ kind: 'execute', id: ticket.id, confirmed: true }), /审批已失效/)
})

test('closing maintenance makes another caller pending ticket unusable on the same connection', async () => {
  const maintenance = new Maintenance(mysqlMaintenanceConnection(), { environment: 'sit', dialect: 'mysql' })
  await maintenance.request({ kind: 'enable', enabled: true })
  const ticket = await maintenance.request({
    kind: 'preview', schema: 'app', table: 'user', connectionId: 'shared-connection',
    operation: { kind: 'update', values: { name: 'next' }, original: { id: '1', name: 'old' } },
  })
  await maintenance.request({ kind: 'enable', enabled: false })
  // 关闭后先撞上“未开启”拦截。
  await assert.rejects(maintenance.request({ kind: 'execute', id: ticket.id, confirmed: true }), /先人工开启/)
  // 重新开启也不会让旧票复活：关闭时票据已被清空，票据本体失效。
  await maintenance.request({ kind: 'enable', enabled: true })
  await assert.rejects(maintenance.request({ kind: 'execute', id: ticket.id, confirmed: true }), /审批已失效/)
})

test('readOnly lock refuses the maintenance entry before any metadata or write is sent', async () => {
  let catalogReads = 0
  const maintenance = new Maintenance(() => { catalogReads += 1; return {} }, { environment: 'sit', dialect: 'mysql', readOnly: true })
  await assert.rejects(
    maintenance.request({ kind: 'capability', source: 'table', schema: 'app', table: 'user' }),
    error => /只读锁/.test(error.message) && error.effect === 'none' && error.code === 'POLICY_DENIED',
  )
  assert.equal(catalogReads, 0)
})

test('connection without an environment gets an explicit prompt instead of silent read-only', async () => {
  const maintenance = new Maintenance(mysqlMaintenanceConnection(), { environment: '', dialect: 'mysql' })
  await assert.rejects(
    maintenance.request({ kind: 'capability', source: 'table', schema: 'app', table: 'user' }),
    /没有设置环境.*SIT/,
  )
})

test('UAT allows structured writes while PVT rejects them with a readable reason', async () => {
  // 旧契约（仅 SIT 可做结构维护）已随 2026-12-03 权限矩阵裁决失效：UAT 人工可写，结构维护随之放开。
  // 保留能区分新旧行为的断言：PVT 人工只读，仍必须拒绝并给出可读原因。
  const uat = new Maintenance(mysqlMaintenanceConnection(), { environment: 'uat', dialect: 'mysql' })
  const capability = await uat.request({ kind: 'capability', source: 'table', schema: 'app', table: 'user' })
  assert.equal(capability.canEnable, true)
  const pvt = new Maintenance(mysqlMaintenanceConnection(), { environment: 'pvt', dialect: 'mysql' })
  await assert.rejects(
    pvt.request({ kind: 'capability', source: 'table', schema: 'app', table: 'user' }),
    /只允许 SIT 或 UAT/,
  )
})

test('updatable views can enter maintenance, non-updatable views are rejected with a reason', async () => {
  const updatable = new Maintenance(mysqlMaintenanceConnection({ tableType: 'VIEW' }), { environment: 'sit', dialect: 'mysql' })
  const capability = await updatable.request({ kind: 'capability', source: 'table', schema: 'app', table: 'user_view' })
  assert.equal(capability.canEnable, true)

  const blocked = new Maintenance(mysqlMaintenanceConnection({ tableType: 'VIEW', viewUpdatable: 'NO' }), { environment: 'sit', dialect: 'mysql' })
  await assert.rejects(
    blocked.request({ kind: 'capability', source: 'table', schema: 'app', table: 'user_view' }),
    /视图不可更新/,
  )
})

function oraclePrivilegeConnection({ direct = [], roles = [], inherited = {}, rolePrivileges = {}, roleError = false } = {}) {
  return {
    async execute(text, binds = []) {
      if (/FROM all_tab_privs/i.test(text)) return { rows: direct.map(item => typeof item === 'string' ? { PRIVILEGE: item } : item) }
      if (/FROM session_roles/i.test(text)) return { rows: roles.map(role => ({ ROLE: role })) }
      if (/FROM role_role_privs/i.test(text)) {
        if (roleError) throw Object.assign(new Error('ORA-00942'), { code: 'ORA-00942' })
        return { rows: (inherited[String(binds[0]).toUpperCase()] || []).map(role => ({ GRANTED_ROLE: role })) }
      }
      if (/FROM role_tab_privs/i.test(text)) {
        if (roleError) throw Object.assign(new Error('ORA-00942'), { code: 'ORA-00942' })
        return { rows: (rolePrivileges[String(binds[2]).toUpperCase()] || []).map(privilege => ({ PRIVILEGE: privilege })) }
      }
      throw new Error(`unexpected Oracle privilege query: ${text}`)
    },
  }
}

test('Oracle owner keeps full object rights without dictionary probes', async () => {
  const db = { async execute() { throw new Error('owner must not query privileges') } }
  assert.deepEqual(await oraclePrivileges(db, 'APP', 'USER', { user: 'app' }), { insert: true, update: true, delete: true })
})

test('Oracle privileges combine direct, inherited active-role grants', async () => {
  const db = oraclePrivilegeConnection({
    direct: [{ GRANTEE: 'SIT', PRIVILEGE: 'INSERT' }],
    roles: ['WRITER'],
    inherited: { WRITER: ['AUDIT'] },
    rolePrivileges: { WRITER: ['UPDATE'], AUDIT: ['DELETE'] },
  })
  assert.deepEqual(await oraclePrivileges(db, 'APP', 'USER', { user: 'sit' }), { insert: true, update: true, delete: true })
})

test('Oracle PUBLIC grants apply and a complete empty grant set denies writes', async () => {
  const publicGrant = oraclePrivilegeConnection({ direct: [{ GRANTEE: 'PUBLIC', PRIVILEGE: 'DELETE' }] })
  assert.deepEqual(await oraclePrivileges(publicGrant, 'APP', 'USER', { user: 'sit' }), { insert: false, update: false, delete: true })

  const none = oraclePrivilegeConnection()
  assert.deepEqual(await oraclePrivileges(none, 'APP', 'USER', { user: 'sit' }), { insert: false, update: false, delete: false })
})

test('Oracle returns unknown when active-role privileges cannot be resolved', async () => {
  const db = oraclePrivilegeConnection({
    direct: [{ GRANTEE: 'SIT', PRIVILEGE: 'INSERT' }],
    roles: ['WRITER'],
    roleError: true,
  })
  const result = await oraclePrivileges(db, 'APP', 'USER', { user: 'sit' })
  assert.equal(result.insert, true)
  assert.equal(result.update, 'unknown')
  assert.equal(result.delete, 'unknown')
  assert.match(result.reason, /无法确认/)
})
}

// ---- manual-sql-schema.test.mjs ----
{
const options = { sourceKind: 'sql', entry: 'manual-query' }

async function humanAuthorize(execution, sql, binding, schema = 'app') {
  const prepared = execution.prepareText(sql, { schema }, options)
  return execution.authorize(prepared, 'user', binding, options)
}

test('manual SQL never guesses a database from the catalog list', async () => {
  const execution = createSqlTextExecution('mysql')
  const authorized = await humanAuthorize(execution, 'SELECT * FROM records', { dialect: 'mysql', environment: 'sit', databases: ['app', 'biz'] }, '')
  // 猜第一个库会让 1046 变成 1146（USE 到错误的库）；空库按数据库自己的语义报错。
  assert.equal(authorized.input.schema, '')
  assert.equal(authorized.input.sql, 'SELECT * FROM records')
})

test('manual SQL keeps the request untouched when no schema is known at all', async () => {
  const execution = createSqlTextExecution('mysql')
  const prepared = execution.prepareText('SELECT * FROM records', { schema: '' }, options)
  const authorized = await execution.authorize(prepared, 'user', { dialect: 'mysql', environment: 'sit' }, options)
  assert.equal(authorized.action, 'manual-query')
  assert.equal(authorized.input.schema, '')
  assert.equal(authorized.input.sql, 'SELECT * FROM records')
})

test('manual SQL keeps the submitted text even when the dialect parser cannot read it', async () => {
  const execution = createSqlTextExecution('mysql')
  const awkward = 'select * from records into outfile "/tmp/x"'
  const authorized = await humanAuthorize(execution, awkward, { dialect: 'mysql', environment: 'sit' })
  assert.equal(authorized.input.sql, awkward)
  assert.equal(authorized.authorized, undefined)
})

test('a failed read-only statement stays failed, while a write keeps the unknown effect', async () => {
  const execution = createSqlTextExecution('mysql')
  const binding = { dialect: 'mysql', environment: 'sit' }
  const status = async (sql, dispatched = true) => (await humanAuthorize(execution, sql, binding)).classifyInterruption(new Error('数据库拒绝该语句'), { dispatched })
  assert.equal(await status('SELECT * FROM records'), 'failed')
  assert.equal(await status('SELECT * FROM records'), 'failed')
  assert.equal(await status('/* note */\nselect 1'), 'failed')
  assert.equal(await status('UPDATE records SET id = 2'), 'unknown')
  assert.equal(await status('WITH c AS (SELECT 1) DELETE FROM records'), 'unknown')
  assert.equal(await status("SELECT * INTO OUTFILE '/tmp/x' FROM records"), 'unknown')
})

test('mysql rejections stay definitive for single statements and multi-query strings', async () => {
  const failing = code => ({ promise: () => ({ query: async () => { throw Object.assign(new Error(code), { code }) } }) })
  await assert.rejects(mysqlDialect.executeManual(failing('ER_NO_DB_ERROR'), 'SET @probe = 1', [], {}),
    error => error.category === 'database-rejection' && error.effect === 'none' && error.message === 'ER_NO_DB_ERROR')
  // 服务端拒绝就是没有执行，不再因为语句串里可能有分号而升级成未知。
  await assert.rejects(mysqlDialect.executeManual(failing('ER_PARSE_ERROR'), 'SET @probe = 1', [], {}),
    error => error.category === 'database-rejection' && error.effect === 'none')
  await assert.rejects(mysqlDialect.executeManual(failing('ER_PARSE_ERROR'), 'UPDATE t SET a = 1; SELECT broken', [], {}),
    error => error.category === 'database-rejection' && error.effect === 'none' && error.message === 'ER_PARSE_ERROR')
})

test('oracle retries the uppercase schema name before giving up on ORA-01435', async () => {
  const calls = []
  const db = { execute: async sql => {
    calls.push(sql)
    if (sql.includes('CURRENT_SCHEMA = "system"')) throw Object.assign(new Error('ORA-01435: user does not exist'), { errorNum: 1435 })
    return {}
  } }
  await oracleDialect.prepareManual(db, 'system')
  assert.deepEqual(calls, [
    'ALTER SESSION SET CURRENT_SCHEMA = "system"',
    'ALTER SESSION SET CURRENT_SCHEMA = "SYSTEM"',
  ])
  // 大写也不是用户（Service Name / PUBLIC 一类）时必须失败，不能静默沿用登录默认 Schema。
  const misses = []
  await assert.rejects(oracleDialect.prepareManual({ execute: async sql => { misses.push(sql); throw Object.assign(new Error('ORA-01435'), { errorNum: 1435 }) } }, 'ORCLPDB1'), /CURRENT_SCHEMA|ORA-01435/)
  assert.deepEqual(misses, ['ALTER SESSION SET CURRENT_SCHEMA = "ORCLPDB1"'])
})

test('Oracle and OceanBase stop every session preparation path when the schema does not exist', async () => {
  for (const [name, dialect, codeKey] of [['Oracle', oracleDialect, 'errorNum'], ['OceanBase', oceanbaseOracleDialect, 'vendorCode']]) {
    for (const method of ['prepareReadonly', 'prepareManual', 'prepareWrite']) {
      const calls = [], commits = []
      const db = {
        async execute(sql) { calls.push(sql); throw Object.assign(new Error('ORA-01435: user does not exist'), { [codeKey]: 1435 }) },
        async autoCommit(value) { commits.push(value) },
      }
      await assert.rejects(dialect[method](db, 'missing_schema'), /CURRENT_SCHEMA|ORA-01435/, `${name} ${method}`)
      assert.deepEqual(calls, [
        'ALTER SESSION SET CURRENT_SCHEMA = "missing_schema"',
        'ALTER SESSION SET CURRENT_SCHEMA = "MISSING_SCHEMA"',
      ], `${name} ${method} must not continue after schema failure`)
      assert.deepEqual(commits, [], `${name} ${method} must not change transaction mode`)
    }
  }
})

test('oracle schema catalog only lists real users so PUBLIC cannot be chosen', () => {
  const schemas = oracleStatement({ kind: 'schemas', search: '' })
  // 主表必须是 all_users（PUBLIC 是角色，不是可切换用户）；all_objects 只做存在性探测，
  // 不能再对全库对象做 GROUP BY 聚合，否则大实例或高延迟链路上会被元数据预算直接判超时。
  assert.match(schemas.sql, /FROM all_users u/i)
  assert.match(schemas.sql, /EXISTS \(SELECT 1 FROM all_objects o/i)
  assert.doesNotMatch(schemas.sql, /GROUP BY/i)
})

test('oceanbase schema catalog aligns with oracle and skips the full GROUP BY scan', () => {
  const schemas = oceanbaseStatement({ kind: 'schemas', search: '' })
  // 与 Oracle 对齐：all_users 作主表，all_objects 只做 EXISTS 存在性探测，不能出现全库 GROUP BY。
  assert.match(schemas.sql, /FROM all_users/i)
  assert.match(schemas.sql, /EXISTS \(SELECT 1 FROM all_objects/i)
  assert.doesNotMatch(schemas.sql, /GROUP BY/i)
})
}
