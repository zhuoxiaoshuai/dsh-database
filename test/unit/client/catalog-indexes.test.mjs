import test from 'node:test'
import assert from 'node:assert/strict'
import { indexRowsFromCatalog } from '../../../src/client/catalog-indexes.ts'

test('索引摘要保留列数组供树判断单列并兼容字符串列清单', () => {
  const rows = indexRowsFromCatalog({
    indexes: {
      values: [
        { name: 'PRIMARY', type: 'BTREE', unique: true, columns: ['id'] },
        { name: 'idx_orders_user', type: 'BTREE', unique: false, columns: ['user_id', 'created_at'] },
      ],
    },
  })
  assert.deepEqual(rows, [
    { name: 'PRIMARY', type: 'BTREE', unique: 'YES', columns: 'id', columnNames: ['id'] },
    { name: 'idx_orders_user', type: 'BTREE', unique: 'NO', columns: 'user_id, created_at', columnNames: ['user_id', 'created_at'] },
  ])
})

test('索引摘要对缺失或空目录返回空数组', () => {
  assert.deepEqual(indexRowsFromCatalog(undefined), [])
  assert.deepEqual(indexRowsFromCatalog({}), [])
})