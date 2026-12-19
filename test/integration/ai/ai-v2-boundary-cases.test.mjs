/**
 * 参数与分页的三个边界。
 *
 * 1) Kafka 省略 cursor 时驱动从 "0" 开始，返回 "0" 不算推进；
 * 2) Redis 列表 offset 超上限时不再生成非法续页；
 * 3) Nacos 名称上限与底层一致（256），config_version 也走同一映射校验。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createControlledService, createSurface, connectionOf } from '../../support/ai-harness.mjs'
import { registerV2CandidateTools } from '../../../src/host/ai-tools-v2.ts'
import { precheckSourceArgs } from '../../../src/host/ai-tools-v2-sources.ts'

function kafkaSurface(textOutcome) {
  const control = createControlledService({
    connections: [connectionOf({ id: 'kafka-a', name: '消息', dialect: 'kafka', generation: 'gen-k' })],
    textOutcome,
  })
  return { control, surface: createSurface({ service: control.service, extras: [registerV2CandidateTools] }) }
}

function redisSurface(redisResult) {
  const control = createControlledService({
    connections: [connectionOf({ id: 'redis-a', name: '缓存', dialect: 'redis', generation: 'gen-r', database: '2' })],
    redisResult,
  })
  return { control, surface: createSurface({ service: control.service, extras: [registerV2CandidateTools] }) }
}

test('should not treat the Kafka initial cursor "0" as progress', async () => {
  const { surface } = kafkaSurface(() => ({ kind: 'topics', topics: ['a'], complete: false, nextCursor: '0' }))

  const receipt = await surface.invoke('db_list', { kind: 'topic', connectionId: 'kafka-a' })

  assert.notEqual(receipt.hasMore, true, '首游标 0 不是推进')
  assert.equal(receipt.continuation, 'stalled')
})

test('should still page when the Kafka cursor really advances', async () => {
  const { surface } = kafkaSurface(() => ({ kind: 'topics', topics: ['a'], complete: false, nextCursor: '100' }))

  const receipt = await surface.invoke('db_list', { kind: 'topic', connectionId: 'kafka-a' })

  assert.equal(receipt.hasMore, true)
  assert.equal(receipt.next[0].args.cursor, '100')
})

test('should stop the Redis continuation when the offset would exceed the limit', async () => {
  const { surface } = redisSurface({ more: true, cursor: '0', rows: [{ cells: { index: 1000000 } }] })

  const receipt = await surface.invoke('db_read', { kind: 'key', name: 'orders', connectionId: 'redis-a' })

  assert.equal(receipt.hasMore, true, '源端明确还有后续')
  assert.deepEqual(receipt.next, [], '但不能给出超上限的 offset')
  assert.equal(receipt.continuation, 'unavailable')
})

test('should use 256 as the Nacos name limit and reject 257', () => {
  const base = { namespaceId: 'public', group: 'DEFAULT_GROUP' }

  assert.equal(precheckSourceArgs('describe', 'config', { ...base, name: 'a'.repeat(256) }), undefined)
  const rejected = precheckSourceArgs('describe', 'config', { ...base, name: 'a'.repeat(257) })
  assert.equal(rejected.code, 'INVALID_ARGUMENTS')
  assert.equal(rejected.maxLength, 256)
})

test('should apply the same name mapping to Nacos config history reads', () => {
  const receipt = precheckSourceArgs('read', 'config_version', {
    namespaceId: 'public', group: 'DEFAULT_GROUP', name: 'a'.repeat(257), historyId: 'h1',
  })

  assert.equal(receipt.code, 'INVALID_ARGUMENTS')
  assert.equal(receipt.maxLength, 256)
})
