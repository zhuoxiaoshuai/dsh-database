/**
 * F4-03 · Redis 游标与预检分流。
 *
 * Redis 的 SCAN 游标是字符串，集群形态为 `0:123`/`1:0`；
 * 预检不得把它交给 Kafka 的十进制规则，第二页要保留连接、逻辑 DB 与匹配模式。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createControlledService, createSurface, connectionOf } from './helpers/ai-tool-harness.mjs'
import { registerV2CandidateTools } from '../src/host/ai-tools-v2.ts'

function surfaceOf(options = {}) {
  const control = createControlledService({
    connections: [connectionOf({ id: 'redis-a', name: '缓存', dialect: 'redis', generation: 'gen-r', database: '2' })],
    ...options,
  })
  return { control, surface: createSurface({ service: control.service, extras: [registerV2CandidateTools] }) }
}

const scans = control => control.dispatch.filter(record => record.method === 'executeRedisReadTool')

for (const cursor of ['100', '1000001', '0:123', '1:0']) {
  test(`should accept the Redis SCAN cursor ${cursor} without a Kafka rule`, async () => {
    const { control, surface } = surfaceOf({ redisResult: { keys: ['k1'], cursor: '0', complete: true } })

    const receipt = await surface.invoke('db_list', { kind: 'key', search: 'order:*', cursor, connectionId: 'redis-a' })

    const call = scans(control)[0]
    assert.ok(call, '合法游标必须实际派发')
    assert.equal(call.input.cursor, cursor, '游标必须保持字符串原值')
    assert.equal(receipt.ok, undefined, '列表回执不是失败信封')
  })
}

test('should keep connection, logical database and match pattern on the next page', async () => {
  const { surface } = surfaceOf({ redisResult: { keys: [], cursor: '17', complete: false } })

  const receipt = await surface.invoke('db_list', { kind: 'key', search: 'order:*', connectionId: 'redis-a' })

  assert.equal(receipt.hasMore, true)
  const next = receipt.next[0]
  assert.equal(next.tool, 'db_list')
  assert.equal(next.args.kind, 'key')
  assert.equal(next.args.cursor, '17')
  assert.equal(next.args.connectionId, 'redis-a')
  assert.equal(next.args.database, '2')
  assert.equal(next.args.search, 'order:*')
})

test('should stop when the Redis cursor returns to zero', async () => {
  const { surface } = surfaceOf({ redisResult: { keys: ['k1'], cursor: '0', complete: true } })

  const receipt = await surface.invoke('db_list', { kind: 'key', connectionId: 'redis-a' })

  assert.equal(receipt.hasMore, false)
  assert.equal('next' in receipt, false, '游标归零后不得继续给续页')
})

test('should keep rejecting illegal Kafka cursors with zero dispatch', async () => {
  const control = createControlledService({
    connections: [connectionOf({ id: 'kafka-a', name: '消息', dialect: 'kafka', generation: 'gen-k' })],
  })
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools] })

  const receipt = await surface.invoke('db_list', { kind: 'topic', cursor: 'abc', connectionId: 'kafka-a' })

  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'INVALID_ARGUMENTS')
  assert.deepEqual(control.dispatch, [])
})

test('should reject a non-string Redis cursor before dispatch when listing keys', async () => {
  const { control, surface } = surfaceOf()

  const receipt = await surface.invoke('db_list', { kind: 'key', cursor: 12, connectionId: 'redis-a' })

  assert.equal(receipt.ok, false)
  // 宿主按 schema 先拒绝；工具内的字符串校验只兜底 local 直调。
  assert.equal(receipt.code, 'validation')
  assert.deepEqual(control.dispatch, [])
})
