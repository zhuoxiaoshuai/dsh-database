import test from 'node:test'
import assert from 'node:assert/strict'
import { createDmlPlan } from '../../../../src/host/dml-plan.mjs'
import { resolvePrimaryKeys } from '../../../../src/shared/primary-keys.ts'
import { resolvePrimaryKeys as resolveHostPrimaryKeys } from '../../../../src/shared/primary-keys.mjs'
import { normalizeConstraints } from '../../../../src/host/data-sources/catalog-common.mjs'
import { buildErModel, singularizeTableName } from '../../../../src/client/er/er-model.ts'
import { foldIdentifier, unquoteIdentifier } from '../../../../src/shared/identifier-case.mjs'

// ---- dml-plan.test.mjs ----
{
const metadata = { columns: [{ name: 'id', type: 'bigint', key: 'PRI' }, { name: 'note', type: 'varchar(100)' }] }
test('host and typed shared entry points use one primary-key runtime', () => {
  assert.equal(resolvePrimaryKeys, resolveHostPrimaryKeys)
})
test('DML uses parameters and compares primary key plus changed fields', () => {
  const plan = createDmlPlan('mysql', 'business', 'records', { kind: 'update', original: { id: '9007199254740993', note: null }, values: { note: "' ; DROP TABLE x --" } }, metadata)
  assert.ok(plan.sql.includes('`note` IS NULL'))
  assert.ok(plan.sql.includes('`id`'))
  assert.ok(!plan.sql.includes('DROP'))
  assert.deepEqual(plan.params, ["' ; DROP TABLE x --", '9007199254740993'])
  assert.equal(plan.expectedRows, 1)
})
test('update with only the primary key locates the row and does not require old values', () => {
  const plan = createDmlPlan('mysql', 'business', 'records', { kind: 'update', original: { id: '1' }, values: { note: 'x' } }, metadata)
  assert.match(plan.sql, /WHERE `id`/)
  assert.doesNotMatch(plan.sql, /`note`\s*<=>/)
  assert.match(plan.sql, /SET `note`=\?/)
  assert.deepEqual(plan.params, ['x', '1'])
})
test('primary-key edits update through the old key while forged inserts are rejected', () => {
  const editKey = createDmlPlan('mysql', 'business', 'records', { kind: 'update', original: { id: '1', note: 'x' }, values: { id: '2' } }, metadata)
  assert.match(editKey.sql, /SET `id`=\?/)
  assert.match(editKey.sql, /WHERE `id`/)
  assert.deepEqual(editKey.params, ['2', '1'])
  assert.throws(() => createDmlPlan('mysql', 'business', 'records', { kind: 'insert', values: { unknown: 'x' } }, metadata), /写入字段不存在/)
  const fromIndex = createDmlPlan('mysql', 'business', 'records', { kind: 'delete', original: { id: '1', note: 'x' }, values: {} }, {
    columns: [{ name: 'id', type: 'bigint', columnKey: '' }, { name: 'note', type: 'varchar(100)' }],
    indexes: { values: [{ INDEX_NAME: 'PRIMARY', COLUMN_NAME: 'id', SEQ_IN_INDEX: 1 }] },
  })
  assert.ok(fromIndex.sql.includes('DELETE'))
})
test('PRIMARY KEY constraints recover keys when COLUMN_KEY is missing', () => {
  assert.deepEqual(resolvePrimaryKeys('mysql', {
    columns: [{ name: 'aircraft_code', type: 'char(3)' }, { name: 'model', type: 'json' }],
    constraints: { values: [{ CONSTRAINT_TYPE: 'PRIMARY KEY', COLUMN_NAME: 'aircraft_code', ORDINAL_POSITION: 1 }] },
  }), ['aircraft_code'])
})

test('partial index and constraint sections cannot provide an incomplete primary key', () => {
  const columns = [{ name: 'id', type: 'number' }, { name: 'tenant_id', type: 'number' }]
  assert.deepEqual(resolvePrimaryKeys('oracle', {
    columns,
    indexes: { status: 'partial', truncated: true, values: [{ name: 'PRIMARY', type: 'PRIMARY', columns: ['id'] }] },
  }), [])
  assert.deepEqual(resolvePrimaryKeys('oracle', {
    columns,
    constraints: { status: 'partial', truncated: true, values: [{ type: 'primary', columns: ['id'] }] },
  }), [])
  assert.deepEqual(resolvePrimaryKeys('oracle', {
    columns,
    indexes: { status: 'partial', truncated: true, values: [{ name: 'PRIMARY', type: 'PRIMARY', columns: ['id'] }] },
    constraints: { status: 'actual', values: [{ type: 'primary', columns: ['id', 'tenant_id'] }] },
  }), ['id', 'tenant_id'])
})
test('tables with json columns can update a scalar field', () => {
  const columns = [
    { name: 'aircraft_code', type: 'char(3)', key: 'PRI' },
    { name: 'model', type: 'json' },
    { name: 'range', type: 'int' },
  ]
  const plan = createDmlPlan('mysql', 'XIE_CHENG', 'aircrafts_data', {
    kind: 'update',
    original: { aircraft_code: '763', model: '{"en":"Boeing"}', range: '7900' },
    values: { range: '8000' },
  }, { columns })
  assert.match(plan.sql, /UPDATE/)
  assert.equal(plan.params[0], '8000')
  const json = createDmlPlan('mysql', 'XIE_CHENG', 'aircrafts_data', {
    kind: 'update',
    original: { aircraft_code: '763', model: '{"en":"Boeing"}', range: '7900' },
    values: { model: '{}' },
  }, { columns })
  assert.match(json.sql, /`model`=\?/)
  assert.doesNotMatch(json.sql, /`model`\s*<=>/)
  assert.deepEqual(json.params, ['{}', '763'])
  const pkOnly = createDmlPlan('mysql', 'XIE_CHENG', 'aircrafts_data', {
    kind: 'update',
    original: { aircraft_code: '763' },
    values: { model: '{}' },
  }, { columns })
  assert.match(pkOnly.sql, /`model`=\?/)
  assert.match(pkOnly.sql, /WHERE BINARY `aircraft_code`/)
  assert.doesNotMatch(pkOnly.sql, /`model`\s*<=>/)
  assert.deepEqual(pkOnly.params, ['{}', '763'])
})
test('Oracle DML binds DATE/TIMESTAMP with conversion functions and deletes keyless rows by comparable values', () => {
  const columns = [
    { name: 'ID', type: 'NUMBER' },
    { name: 'CREATED_AT', type: 'DATE', scale: 0 },
    { name: 'TS', type: 'TIMESTAMP(3)', scale: 3 },
    { name: 'TZ', type: 'TIMESTAMP(6) WITH TIME ZONE', scale: 6 },
  ]
  const metadata = { columns, constraints: { values: [{ constraint_type: 'P', column_name: 'ID', position: 1 }] } }
  const update = createDmlPlan('oracle', 'HR', 'EVENTS', {
    kind: 'update',
    original: { ID: '1', CREATED_AT: '2024-01-02 03:04:05', TS: '2024-01-02 03:04:05.12', TZ: '2024-01-02 03:04:05.123456 +08:00' },
    values: { TS: '2024-01-02 03:04:05.999', TZ: '2024-01-02 03:04:05.123456 +00:00' },
  }, metadata)
  assert.match(update.sql, /TO_TIMESTAMP\(:1, 'YYYY-MM-DD HH24:MI:SS\.FF3'\)/)
  assert.match(update.sql, /TO_TIMESTAMP_TZ\(:2, 'YYYY-MM-DD HH24:MI:SS\.FF6 TZH:TZM'\)/)
  assert.match(update.sql, /"ID"=TO_NUMBER\(:3\)/)
  assert.match(update.sql, /TO_TIMESTAMP\(:4, 'YYYY-MM-DD HH24:MI:SS\.FF3'\)/)
  assert.match(update.sql, /TO_TIMESTAMP_TZ\(:5/)
  assert.deepEqual(update.params, [
    '2024-01-02 03:04:05.999',
    '2024-01-02 03:04:05.123456 +00:00',
    '1',
    '2024-01-02 03:04:05.120',
    '2024-01-02 03:04:05.123456 +08:00',
  ])
  const insert = createDmlPlan('oracle', 'HR', 'EVENTS', {
    kind: 'insert',
    values: { ID: '2', CREATED_AT: '2024-01-02 03:04:05' },
  }, metadata)
  assert.match(insert.sql, /TO_DATE\(:2, 'YYYY-MM-DD HH24:MI:SS'\)/)
  assert.throws(() => createDmlPlan('oracle', 'HR', 'EVENTS', {
    kind: 'update',
    original: { ID: '1', CREATED_AT: '2024-01-02 03:04:05', TS: 'bad', TZ: '2024-01-02 03:04:05.123456 +08:00' },
    values: { TS: '2024-01-02 03:04:05.100' },
  }, metadata), /时间值无效/)
  assert.throws(() => createDmlPlan('oracle', 'HR', 'EVENTS', {
    kind: 'delete',
    original: { CREATED_AT: '2024-01-02 03:04:05' },
  }, { columns }), /缺少完整且非空的主键或唯一键/)
})

test('Oracle optimistic WHERE uses the original temporal snapshot, not the new value', () => {
  const metadata = {
    columns: [
      { name: 'ID', type: 'NUMBER' },
      { name: 'TS', type: 'TIMESTAMP(6)', scale: 6 },
    ],
    constraints: { values: [{ constraint_type: 'P', column_name: 'ID', position: 1 }] },
  }
  const first = createDmlPlan('oracle', 'HR', 'EVENTS', {
    kind: 'update',
    original: { ID: '1', TS: '2024-01-02 03:04:05.000001' },
    values: { TS: '2024-01-02 03:04:05.000002' },
  }, metadata)
  const stale = createDmlPlan('oracle', 'HR', 'EVENTS', {
    kind: 'update',
    original: { ID: '1', TS: '2024-01-02 03:04:05.000009' },
    values: { TS: '2024-01-02 03:04:05.000002' },
  }, metadata)
  assert.equal(first.params[0], '2024-01-02 03:04:05.000002')
  assert.equal(first.params[2], '2024-01-02 03:04:05.000001')
  assert.equal(stale.params[2], '2024-01-02 03:04:05.000009')
  assert.notEqual(first.params[2], stale.params[2])
})

test('MySQL update/delete without keys reject instead of guessing the full original snapshot', () => {
  const columns = [{ name: 'aircraft_code', type: 'char(3)' }, { name: 'model', type: 'varchar(200)' }, { name: 'range', type: 'int' }]
  const original = { aircraft_code: '321', model: 'Airbus A321-200', range: '5600' }
  assert.throws(() => createDmlPlan('mysql', 'XIE_CHENG', 'aircrafts_data', {
    kind: 'update', original, values: { range: '5700' },
  }, { columns }), /缺少完整且非空的主键或唯一键/)
  assert.throws(() => createDmlPlan('mysql', 'XIE_CHENG', 'aircrafts_data', {
    kind: 'delete', original,
  }, { columns }), /缺少完整且非空的主键或唯一键/)
  const insert = createDmlPlan('mysql', 'XIE_CHENG', 'aircrafts_data', {
    kind: 'insert',
    values: { aircraft_code: '321', model: 'Airbus A321-200' },
  }, { columns })
  assert.match(insert.sql, /INSERT INTO `XIE_CHENG`\.`aircrafts_data`/)
  assert.deepEqual(insert.params, ['321', 'Airbus A321-200'])
})

test('unique keys safely locate update/delete without a primary key', () => {
  const columns = [
    { name: 'id', type: 'bigint', key: 'PRI' },
    { name: 'email', type: 'varchar(160)' },
    { name: 'tenant_id', type: 'bigint' },
    { name: 'name', type: 'varchar(100)' },
  ]
  const metadata = {
    columns,
    indexes: { status: 'actual', values: [
      { name: 'PRIMARY', unique: true, type: 'PRIMARY', columns: ['id'] },
      { name: 'uk_email', unique: true, type: 'UNIQUE', columns: ['email'] },
      { name: 'uk_tenant_email', unique: true, type: 'UNIQUE', columns: ['tenant_id', 'email'] },
    ] },
    constraints: { status: 'actual', values: [] },
  }
  const update = createDmlPlan('mysql', 'app', 'users', {
    kind: 'update', original: { email: 'a@example.com', tenant_id: '7', name: 'Ada' }, values: { name: 'Ada2' },
  }, metadata)
  assert.match(update.sql, /UPDATE `app`\.`users` SET `name`=\? WHERE BINARY `email` <=> BINARY \? AND BINARY `name` <=> BINARY \?/)
  assert.deepEqual(update.params, ['Ada2', 'a@example.com', 'Ada'])

  const remove = createDmlPlan('mysql', 'app', 'users', {
    kind: 'delete', original: { email: 'a@example.com', tenant_id: '7', name: 'Ada' },
  }, metadata)
  assert.match(remove.sql, /DELETE FROM `app`\.`users` WHERE BINARY `email` <=> BINARY \? AND `tenant_id` <=> \? AND BINARY `name` <=> BINARY \?/)
  assert.deepEqual(remove.params, ['a@example.com', '7', 'Ada'])

  // 唯一键为 NULL 时不能定位（数据库允许多行 NULL）。
  assert.throws(() => createDmlPlan('mysql', 'app', 'users', {
    kind: 'update', original: { email: null, tenant_id: '7', name: 'Ada' }, values: { name: 'Ada2' },
  }, metadata), /缺少完整且非空的主键或唯一键/)

  const constraintOnly = {
    columns,
    indexes: { status: 'omitted', values: [] },
    constraints: { status: 'actual', values: [{ name: 'uq_tenant_email', type: 'unique', columns: ['tenant_id', 'email'] }] },
  }
  const composite = createDmlPlan('mysql', 'app', 'users', {
    kind: 'delete', original: { tenant_id: '7', email: 'a@example.com' },
  }, constraintOnly)
  assert.match(composite.sql, /WHERE `tenant_id` <=> \? AND BINARY `email` <=> BINARY \?/)

  // 部分唯一索引不能保证整表唯一。
  const partial = {
    columns,
    indexes: { status: 'actual', values: [{ name: 'uk_partial', unique: true, type: 'UNIQUE', columns: ['email'], partial: true }] },
    constraints: { status: 'actual', values: [] },
  }
  assert.throws(() => createDmlPlan('mysql', 'app', 'users', {
    kind: 'delete', original: { email: 'a@example.com' },
  }, partial), /缺少完整且非空的主键或唯一键/)
})

test('wide tables stay editable until the catalog marks the structure truncated', () => {
  const columns = [
    { name: 'id', type: 'bigint', key: 'PRI' },
    ...Array.from({ length: 120 }, (_, index) => ({ name: `c${index}`, type: 'varchar(20)' })),
  ]
  const plan = createDmlPlan('mysql', 'business', 'wide', {
    kind: 'update',
    original: { id: '1' },
    values: { c0: 'next' },
  }, { columns, truncated: false })
  assert.match(plan.sql, /SET `c0`=\?/)
  assert.match(plan.sql, /WHERE `id`/)
  assert.throws(() => createDmlPlan('mysql', 'business', 'wide', {
    kind: 'update',
    original: { id: '1' },
    values: { c0: 'next' },
  }, { columns, truncated: true }), /结构已截断/)
  assert.throws(() => createDmlPlan('mysql', 'business', 'wide', {
    kind: 'update',
    original: { id: '1' },
    values: { c0: 'next' },
  }, { columns: [] }), /缺少表结构/)
})

test('DEFAULT_GENERATED columns stay writable while generated columns are rejected', () => {
  const metadata = {
    columns: [
      { name: 'id', type: 'bigint', key: 'PRI' },
      { name: 'created_at', type: 'timestamp', extra: 'DEFAULT_GENERATED on update CURRENT_TIMESTAMP' },
      { name: 'total', type: 'int', extra: 'STORED GENERATED' },
    ],
  }
  const plan = createDmlPlan('mysql', 'app', 'records', {
    kind: 'update', original: { id: '1' }, values: { created_at: '2026-01-01 00:00:00' },
  }, metadata)
  assert.match(plan.sql, /`created_at`=\?/)
  assert.throws(() => createDmlPlan('mysql', 'app', 'records', {
    kind: 'update', original: { id: '1' }, values: { total: '1' },
  }, metadata), /生成列/)
})

test('partial SELECT snapshots may delete by complete primary key', () => {
  const plan = createDmlPlan('mysql', 'business', 'records', {
    kind: 'delete',
    values: {},
    original: { id: '9', note: 'visible-old-value' },
  }, {
    columns: [
      { name: 'id', type: 'bigint', key: 'PRI' },
      { name: 'note', type: 'varchar(100)' },
      { name: 'not_selected', type: 'varchar(100)' },
    ],
  })
  assert.match(plan.sql, /DELETE/)
  assert.match(plan.sql, /`id`\s*<=>/)
  assert.match(plan.sql, /`note`\s*<=>/)
  assert.doesNotMatch(plan.sql, /not_selected/)
  assert.deepEqual(plan.params, ['9', 'visible-old-value'])
})
}

// ---- er.test.mjs ----
{
test('should expose referencedTable when MySQL information_schema reports REFERENCED_TABLE_NAME', () => {
  // Arrange：MySQL KEY_COLUMN_USAGE 的外键行（列名为大写）。
  const rows = [
    { CONSTRAINT_NAME: 'fk_orders_customer', CONSTRAINT_TYPE: 'FOREIGN KEY', COLUMN_NAME: 'customer_id', ORDINAL_POSITION: 1, REFERENCED_TABLE_NAME: 'customers', REFERENCED_COLUMN_NAME: 'id' },
  ]
  // Act
  const values = normalizeConstraints(rows)
  // Assert
  assert.equal(values.length, 1)
  assert.equal(values[0].type, 'foreign')
  assert.deepEqual(values[0].columns, ['customer_id'])
  assert.equal(values[0].referencedTable, 'customers')
  assert.equal(values[0].referencedColumn, 'id')
})

test('should expose referencedTable when Oracle returns the lowercased r_table_name alias', () => {
  // Arrange：Oracle 目录查询统一把列名转小写，外键约束类型为 R。
  const rows = [
    { constraint_name: 'FK_EMP_DEPT', constraint_type: 'R', status: 'ENABLED', r_owner: 'APP', r_constraint_name: 'PK_DEPT', r_table_name: 'DEPT', column_name: 'DEPT_ID', position: 1 },
  ]
  // Act
  const values = normalizeConstraints(rows)
  // Assert
  assert.equal(values.length, 1)
  assert.equal(values[0].type, 'foreign')
  assert.equal(values[0].referencedTable, 'DEPT')
  assert.equal(values[0].referencedOwner, 'APP')
  assert.equal(values[0].referencedConstraint, 'PK_DEPT')
  assert.equal(values[0].referencedColumn, undefined, 'Oracle 目录未选择被引用列名，应保持 undefined')
})

test('should keep referencedTable undefined when the constraint is primary or unique', () => {
  // Arrange
  const rows = [
    { CONSTRAINT_NAME: 'PRIMARY', CONSTRAINT_TYPE: 'PRIMARY KEY', COLUMN_NAME: 'id', ORDINAL_POSITION: 1 },
    { CONSTRAINT_NAME: 'uk_orders_code', CONSTRAINT_TYPE: 'UNIQUE', COLUMN_NAME: 'code', ORDINAL_POSITION: 1 },
  ]
  // Act
  const values = normalizeConstraints(rows)
  // Assert
  assert.deepEqual(values.map(item => item.type).sort(), ['primary', 'unique'])
  for (const item of values) assert.equal(item.referencedTable, undefined)
})

test('should sort constrained columns by position and ignore unknown constraint types', () => {
  // Arrange：行顺序与 position 相反，且混入一个未知约束类型。
  const rows = [
    { CONSTRAINT_NAME: 'fk_composite', CONSTRAINT_TYPE: 'FOREIGN KEY', COLUMN_NAME: 'second_col', ORDINAL_POSITION: 2, REFERENCED_TABLE_NAME: 'target', REFERENCED_COLUMN_NAME: 'b' },
    { CONSTRAINT_NAME: 'unknown_constraint', CONSTRAINT_TYPE: 'SOMETHING_ELSE', COLUMN_NAME: 'x', ORDINAL_POSITION: 1 },
    { CONSTRAINT_NAME: 'fk_composite', CONSTRAINT_TYPE: 'FOREIGN KEY', COLUMN_NAME: 'first_col', ORDINAL_POSITION: 1, REFERENCED_TABLE_NAME: 'target', REFERENCED_COLUMN_NAME: 'a' },
  ]
  // Act
  const values = normalizeConstraints(rows)
  // Assert
  assert.equal(values.length, 1, '未知约束类型应被忽略')
  assert.equal(values[0].name, 'fk_composite')
  assert.deepEqual(values[0].columns, ['first_col', 'second_col'], '列应按 position 升序排列')
})

test('should map explicit foreign keys and derive cardinality when source columns differ in uniqueness', () => {
  // Arrange
  const tables = [
    { name: 'users', columns: [{ name: 'id', pk: true }, { name: 'email' }], primaryKeys: ['id'] },
    {
      name: 'profiles',
      columns: [{ name: 'id', pk: true }, { name: 'user_id' }],
      primaryKeys: ['id'],
      constraints: [{ name: 'fk_profiles_user', type: 'foreign', columns: ['user_id'], referencedTable: 'users', referencedColumn: 'id' }],
    },
    {
      name: 'orders',
      columns: [{ name: 'id', pk: true }, { name: 'user_id' }],
      primaryKeys: ['id'],
      constraints: [{ name: 'fk_orders_user', type: 'foreign', columns: ['user_id'], referencedTable: 'users' }],
      indexes: [{ name: 'uk_orders_user', unique: true, columns: ['user_id'] }],
    },
    {
      name: 'settings',
      columns: [{ name: 'user_id' }],
      constraints: [
        { name: 'uk_settings_user', type: 'unique', columns: ['user_id'] },
        { name: 'fk_settings_user', type: 'foreign', columns: ['user_id'], referencedTable: 'users', referencedColumn: 'id' },
      ],
    },
  ]

  // Act
  const model = buildErModel(tables)

  // Assert
  assert.deepEqual(model.edges, [
    { fromTable: 'profiles', fromCol: 'user_id', toTable: 'users', toCol: 'id', card: 'N:1' },
    { fromTable: 'orders', fromCol: 'user_id', toTable: 'users', toCol: 'id', card: '1:1' },
    { fromTable: 'settings', fromCol: 'user_id', toTable: 'users', toCol: 'id', card: '1:1' },
  ])
  assert.deepEqual(model.tables.map(table => table.name), ['users', 'profiles', 'orders', 'settings'])
  assert.deepEqual(model.tables[0].keyColumns, ['id'])
})

test('should infer edges only when the name is unambiguous and the target has a single primary key', () => {
  // Arrange
  const tables = [
    { name: 'authors', columns: [{ name: 'id', pk: true }], primaryKeys: ['id'] },
    { name: 'articles', columns: [{ name: 'id', pk: true }, { name: 'author_id' }], primaryKeys: ['id'] },
    { name: 'categories', columns: [{ name: 'id', pk: true }], primaryKeys: ['id'] },
    { name: 'posts', columns: [{ name: 'category_id' }] },
    { name: 'regions', columns: [{ name: 'country', pk: true }, { name: 'code', pk: true }], primaryKeys: ['country', 'code'] },
    { name: 'stores', columns: [{ name: 'region_id' }] },
    { name: 'user', columns: [{ name: 'id', pk: true }], primaryKeys: ['id'] },
    { name: 'users', columns: [{ name: 'id', pk: true }], primaryKeys: ['id'] },
    { name: 'logs', columns: [{ name: 'user_id' }] },
  ]

  // Act
  const model = buildErModel(tables)

  // Assert
  assert.deepEqual(model.edges, [
    { fromTable: 'articles', fromCol: 'author_id', toTable: 'authors', toCol: 'id', card: 'N:1', inferred: true },
    { fromTable: 'posts', fromCol: 'category_id', toTable: 'categories', toCol: 'id', card: 'N:1', inferred: true },
  ])
  assert.equal(singularizeTableName('categories'), 'category')
  assert.equal(singularizeTableName('addresses'), 'address')
  assert.equal(singularizeTableName('orders'), 'order')
})

test('should read table and column rows regardless of key casing', () => {
  // Arrange
  const tables = [
    {
      TABLE_NAME: 'Customers',
      COLUMNS: [{ COLUMN_NAME: 'id', COLUMN_KEY: 'PRI' }, { COLUMN_NAME: 'name' }],
      PRIMARY_KEYS: ['id'],
    },
    {
      Table_name: 'Orders',
      columns: [{ Column_name: 'id', Column_key: 'PRI' }, { Column_name: 'customer_id' }],
      Constraints: [{
        constraint_name: 'fk_orders_customer',
        CONSTRAINT_TYPE: 'R',
        COLUMNS: ['customer_id'],
        REFERENCED_TABLE_NAME: 'Customers',
        REFERENCED_COLUMN_NAME: 'id',
      }],
    },
  ]

  // Act
  const model = buildErModel(tables)

  // Assert
  assert.deepEqual(model.tables.map(table => table.name), ['Customers', 'Orders'])
  assert.deepEqual(model.tables[0].keyColumns, ['id'])
  assert.deepEqual(model.edges, [
    { fromTable: 'Orders', fromCol: 'customer_id', toTable: 'Customers', toCol: 'id', card: 'N:1' },
  ])
})

test('should cap tables, columns and edges while reporting totals', () => {
  // Arrange
  const wide = [{ name: 'wide', columns: Array.from({ length: 50 }, (_, index) => ({ name: `c${index}` })) }]
  const manyTables = Array.from({ length: 121 }, (_, index) => ({
    name: `t${index}`, columns: [{ name: 'id', pk: true }], primaryKeys: ['id'],
  }))
  const parents = { name: 'parents', columns: [{ name: 'id', pk: true }], primaryKeys: ['id'] }
  const children = Array.from({ length: 15 }, (_, child) => {
    const columns = Array.from({ length: 21 }, (_, index) => ({ name: `parent${index}_id` }))
    const constraints = Array.from({ length: 21 }, (_, index) => ({
      name: `fk_${child}_${index}`, type: 'foreign', columns: [`parent${index}_id`], referencedTable: 'parents',
    }))
    return { name: `child_${child}`, columns, constraints }
  })

  // Act
  const wideModel = buildErModel(wide)
  const manyModel = buildErModel(manyTables)
  const edgeModel = buildErModel([parents, ...children])

  // Assert
  assert.equal(wideModel.tables[0].columns.length, 40)
  assert.equal(wideModel.tables[0].columns.some(column => column.name === 'c40'), false)
  assert.equal(manyModel.tables.length, 120)
  assert.equal(manyModel.tooMany, 121)
  assert.equal(edgeModel.edges.length, 300)
  assert.equal(edgeModel.edgesTruncated, 315)
})

test('should skip a foreign key when the referenced table is not collected', () => {
  // Arrange：显式外键目标缺失，同时存在可被命名推断命中的 customer 表，也不得改推断。
  const tables = [
    { name: 'customer', columns: [{ name: 'id', pk: true }], primaryKeys: ['id'] },
    {
      name: 'orders',
      columns: [{ name: 'id', pk: true }, { name: 'customer_id' }],
      primaryKeys: ['id'],
      constraints: [{ name: 'fk_orders_customer', type: 'foreign', columns: ['customer_id'], referencedTable: 'customers' }],
    },
  ]

  // Act
  const model = buildErModel(tables)

  // Assert
  assert.deepEqual(model.edges, [])
})
}

// ---- identifier-case.test.mjs ----
{
test('foldIdentifier applies the declared case policy to unquoted identifiers', () => {
  assert.equal(foldIdentifier('upper', 'id'), 'ID')
  assert.equal(foldIdentifier('lower', 'ID'), 'id')
  assert.equal(foldIdentifier('preserve', 'Id'), 'Id')
})

test('foldIdentifier preserves quoted identifiers and removes their quotes', () => {
  assert.equal(foldIdentifier('upper', '"Id"'), 'Id')
  assert.equal(foldIdentifier('lower', '`Id`'), 'Id')
  assert.equal(foldIdentifier('upper', '[Id]'), 'Id')
})

test('unquoteIdentifier unwraps double quotes, backticks and brackets', () => {
  assert.equal(unquoteIdentifier('"a""b"'), 'a"b')
  assert.equal(unquoteIdentifier('`a``b`'), 'a`b')
  assert.equal(unquoteIdentifier('[a]]b]'), 'a]b')
})

test('lower policy is explicit so a PostgreSQL-like provider will not be judged uneditable', () => {
  assert.equal(foldIdentifier('lower', 'USER_ID'), 'user_id')
  assert.equal(foldIdentifier('upper', 'user_id'), 'USER_ID')
})
}
