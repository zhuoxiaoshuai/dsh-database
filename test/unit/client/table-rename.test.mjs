import test from 'node:test'
import assert from 'node:assert/strict'
import { renameTableNameError } from '../../../src/client/table-structure-draft.ts'

test('rename table name validation rejects blank, control characters and unchanged names', () => {
  assert.equal(renameTableNameError('orders', '  ', ['orders']), '请输入表名称。')
  assert.equal(renameTableNameError('orders', 'bad\nname', ['orders']), '表名称不能包含控制字符。')
  assert.equal(renameTableNameError('orders', 'orders', ['orders', 'customers']), '新表名与当前表名相同。')
  assert.equal(renameTableNameError('orders', ' orders ', ['orders', 'customers']), '新表名与当前表名相同。')
})

test('rename table name validation detects existing tables case-insensitively and excludes current table', () => {
  assert.equal(renameTableNameError('orders', 'Customers', ['orders', 'customers']), '已存在同名表 Customers')
  assert.equal(renameTableNameError('orders', ' orders_v2 ', ['ORDERS_V2']), '已存在同名表 orders_v2')
  assert.equal(renameTableNameError('orders', 'orders_v2', ['orders', 'customers']), '')
  assert.equal(renameTableNameError('orders', 'Orders', ['orders', 'customers']), '')
})