import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeConstraints } from '../src/host/data-sources/catalog-common.mjs'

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
