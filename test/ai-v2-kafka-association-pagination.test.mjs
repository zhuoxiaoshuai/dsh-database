/**
 * F4-04 · Kafka 关联查询分页。
 *
 * 驱动真实返回：{complete:false, nextCursor:'100', scanned:100, failed:0}，没有 truncated。
 * 测试替身必须使用这一结构，不能为了适配实现补字段。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createControlledService, createSurface, connectionOf } from './helpers/ai-tool-harness.mjs'
import { registerV2CandidateTools } from '../src/host/ai-tools-v2.ts'

function surfaceOf(textOutcome) {
  const control = createControlledService({
    connections: [connectionOf({ id: 'kafka-a', name: '消息', dialect: 'kafka', generation: 'gen-k' })],
    textOutcome,
  })
  return { control, surface: createSurface({ service: control.service, extras: [registerV2CandidateTools] }) }
}

test('should page a topic association query by an advancing nextCursor', async () => {
  const { control, surface } = surfaceOf(() => ({ kind: 'topic-groups', topic: 'order-events', associations: ['billing'], complete: false, nextCursor: '100', scanned: 100, failed: 0 }))

  const receipt = await surface.invoke('db_list', { kind: 'group', topic: 'order-events', cursor: '0', connectionId: 'kafka-a' })

  assert.equal(receipt.hasMore, true, '有推进的 nextCursor 就必须给续页')
  const next = receipt.next[0]
  assert.equal(next.args.kind, 'group')
  assert.equal(next.args.topic, 'order-events')
  assert.equal(next.args.cursor, '100')

  control.dispatch.length = 0
  await surface.invoke(next.tool, next.args)
  assert.equal(control.dispatch[0].text, 'TOPIC_GROUPS "order-events" CURSOR 100', '第二页必须保留原 topic')
})

test('should finish when the driver completes without a cursor', async () => {
  const { surface } = surfaceOf(() => ({ kind: 'topic-groups', topic: 'order-events', associations: [], complete: true, scanned: 10, failed: 0 }))

  const receipt = await surface.invoke('db_list', { kind: 'group', topic: 'order-events', connectionId: 'kafka-a' })

  assert.equal(receipt.hasMore, false)
  assert.equal('next' in receipt, false)
})

test('should keep an incomplete state visible when the driver gives no cursor', async () => {
  const { surface } = surfaceOf(() => ({ kind: 'topic-groups', topic: 'order-events', associations: [], complete: false, scanned: 100, failed: 0 }))

  const receipt = await surface.invoke('db_list', { kind: 'group', topic: 'order-events', connectionId: 'kafka-a' })

  assert.equal(receipt.hasMore, undefined, '三态：不完整但无游标是未知')
  assert.deepEqual(receipt.next, [])
  assert.equal(receipt.continuation, 'incomplete')
  assert.match(String(receipt.help), /没有可用游标/)
})

test('should stop with a stalled cursor when the driver does not advance', async () => {
  const { surface } = surfaceOf(() => ({ kind: 'topic-groups', topic: 'order-events', associations: [], complete: false, nextCursor: '50', scanned: 50, failed: 0 }))

  const receipt = await surface.invoke('db_list', { kind: 'group', topic: 'order-events', cursor: '50', connectionId: 'kafka-a' })

  assert.equal(receipt.hasMore, undefined)
  assert.equal(receipt.continuation, 'stalled')
  assert.match(String(receipt.help), /游标没有推进/)
})

test('should keep per-group failures and warnings from the driver', async () => {
  const { surface } = surfaceOf(() => ({
    kind: 'topic-groups',
    topic: 'order-events',
    associations: ['billing'],
    complete: true,
    nextCursor: undefined,
    scanned: 3,
    failed: 1,
    warning: '消费组 billing 检查失败。',
  }))

  const receipt = await surface.invoke('db_list', { kind: 'group', topic: 'order-events', connectionId: 'kafka-a' })

  assert.equal(receipt.failed, 1)
  assert.equal(receipt.warning, '消费组 billing 检查失败。')
  assert.equal(receipt.hasMore, false)
})

test('should keep result truncation separate from pagination', async () => {
  const { surface } = surfaceOf(() => ({ kind: 'topics', topics: ['a'], complete: true, resultTruncated: true }))

  const receipt = await surface.invoke('db_list', { kind: 'topic', connectionId: 'kafka-a' })

  assert.equal(receipt.truncated, true, '内容裁剪只认 resultTruncated')
  assert.equal(receipt.hasMore, false)
})
