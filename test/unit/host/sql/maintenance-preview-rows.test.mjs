import test from 'node:test'
import assert from 'node:assert/strict'
import { Maintenance } from '../../../../src/host/maintenance.mjs'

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
