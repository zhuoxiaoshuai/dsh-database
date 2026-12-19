import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeConstraints } from '../../../../src/host/data-sources/catalog-common.mjs'
import { buildErModel, singularizeTableName } from '../../../../src/client/er/er-model.ts'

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
