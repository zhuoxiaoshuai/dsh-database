import test from 'node:test'
import assert from 'node:assert/strict'
import { columnInfoRows } from '../../../src/client/column-info.ts'

test('columnInfoRows 组装列名、类型、来源、注释与属性', () => {
  const rows = columnInfoRows({
    name: 'order_no',
    field: { type: 'varchar(32)', comment: '订单号', nullable: false, key: 'PRI', sensitive: true },
    meta: { name: 'order_no', type: 'varchar', kind: 'string', capabilities: { writable: false, sortable: true, filters: [] } },
    origin: { schema: 'app', table: 'orders', column: 'order_no' },
  })
  assert.deepEqual(rows, [
    { label: '列名', value: 'order_no' },
    { label: '类型', value: 'varchar(32)' },
    { label: '来源', value: 'app.orders.order_no' },
    { label: '注释', value: '订单号' },
    { label: '属性', value: '主键 · 非空 · 敏感 · 只读' },
  ])
})

test('columnInfoRows 在缺表字段元数据时回退 columnMeta 并省略缺项', () => {
  const rows = columnInfoRows({
    name: 'amount',
    meta: { name: 'amount', type: 'decimal', kind: 'number', precision: 12, scale: 2, capabilities: { writable: true, sortable: true, filters: [] } },
    comment: '金额',
  })
  assert.deepEqual(rows, [
    { label: '列名', value: 'amount' },
    { label: '类型', value: 'decimal(12,2)' },
    { label: '注释', value: '金额' },
    { label: '属性', value: '可写' },
  ])
})

test('columnInfoRows 不重复拼接已带精度的字段类型', () => {
  const rows = columnInfoRows({
    name: 'total',
    field: { type: 'decimal(18,2)' },
    meta: { name: 'total', type: 'decimal', kind: 'number', precision: 18, scale: 2 },
  })
  assert.deepEqual(rows, [
    { label: '列名', value: 'total' },
    { label: '类型', value: 'decimal(18,2)' },
  ])
})