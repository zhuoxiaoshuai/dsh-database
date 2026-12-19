import test from 'node:test'
import assert from 'node:assert/strict'
import { analyzeQueryMaintenance, finalizeMaintenanceCapability } from '../../../../src/host/maintenance-capability.mjs'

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
