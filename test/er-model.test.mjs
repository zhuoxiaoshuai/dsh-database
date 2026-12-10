import test from 'node:test'
import assert from 'node:assert/strict'
import { buildErModel, singularizeTableName } from '../src/client/er/er-model.ts'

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
