/**
 * F4-02 · next 必须可原样执行。
 *
 * 只断言 JSON 字段不算通过：可重试建议要拿返回值原样再调用一次，
 * 检查第二次实际派发的目标与参数。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createControlledService, createSurface, connectionOf } from './helpers/ai-tool-harness.mjs'
import { registerV2CandidateTools } from '../src/host/ai-tools-v2.ts'
import { aiToolFailure } from '../src/host/ai-tool-contract.ts'

function surfaceOf(options = {}) {
  const control = createControlledService({ connections: [connectionOf({ id: 'sql-a', generation: 'gen-a' })], ...options })
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools] })
  return { control, surface }
}

test('should keep every validated argument when a read is retryable', async () => {
  const { control, surface } = surfaceOf({
    catalog: () => { throw Object.assign(new Error('排队请求已中断，请重试。'), { code: 'queue_drained' }) },
  })

  const receipt = await surface.invoke('db_describe', { kind: 'table', name: 'orders', schema: 'shop', connectionId: 'sql-a' })

  assert.equal(receipt.ok, false)
  assert.equal(receipt.category, 'retryable')
  const next = receipt.next[0]
  assert.equal(next.tool, 'db_describe')
  assert.equal(next.args.kind, 'table')
  assert.equal(next.args.name, 'orders')
  assert.equal(next.args.schema, 'shop')
  assert.equal(next.args.connectionId, 'sql-a')

  // 原样二次调用：必须真正到达同一目标与同一参数。
  control.dispatch.length = 0
  await surface.invoke(next.tool, next.args)
  const call = control.dispatch.find(record => record.method === 'executeCatalogTool')
  assert.ok(call, '第二次调用必须实际派发')
  assert.equal(call.connectionId, 'sql-a')
  assert.equal(call.input.kind, 'table')
  assert.equal(call.input.table, 'orders')
  assert.equal(call.input.schema, 'shop')
})

test('should not add limit to tools that do not accept it when a query times out', async () => {
  const { surface } = surfaceOf({
    catalog: () => { throw Object.assign(new Error('查询超时。'), { code: 'timeout' }) },
  })

  const receipt = await surface.invoke('db_list', { kind: 'table', connectionId: 'sql-a' })

  const next = receipt.next[0]
  assert.equal(next.tool, 'db_list')
  assert.equal('limit' in next.args, false, 'db_list 不接受 limit，建议里不能出现')
})

test('should narrow to the original limit instead of widening it when db_read times out', async () => {
  const { surface } = surfaceOf({
    queryOutcome: () => { throw Object.assign(new Error('查询超时。'), { code: 'timeout' }) },
  })

  const receipt = await surface.invoke('db_read', { kind: 'table', name: 'orders', connectionId: 'sql-a', limit: 10 })

  const next = receipt.next[0]
  assert.equal(next.tool, 'db_read')
  assert.equal(next.args.limit, 10, '超时不得把 10 行扩大成 200 行')
})

test('should treat a discarded late result as unknown outcome instead of retryable', () => {
  const envelope = JSON.parse(aiToolFailure('database_query', Object.assign(new Error('资源已变化，已丢弃迟到结果。'), {
    code: 'resource_epoch',
    lateResult: true,
  })))

  assert.equal(envelope.category, 'unknown-outcome')
  assert.equal(envelope.retryable, false)
  // F6-04.1 起：没有 executionId/taskId 就无法定位执行记录，一律不给可执行建议（旧契约给 status 属于假建议）。
  assert.deepEqual(envelope.next, [], '缺少执行标识时不得生成任何可执行建议')
  assert.match(String(envelope.help), /无法定位本次执行记录/)
})

test('should read the second database name from SHOW COLUMNS when suggesting the catalog call', async () => {
  const { surface } = surfaceOf()

  const receipt = await surface.invoke('db_execute', { command: 'SHOW COLUMNS FROM orders FROM other_db', connectionId: 'sql-a' })

  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'USE_CATALOG_TOOL')
  assert.equal(receipt.next[0].args.schema, 'other_db')
  assert.equal(receipt.next[0].args.name, 'orders')
})
