/**
 * F3-05 · 跨源分页语义：hasMore / truncated / next 三个独立信号。
 *
 * 覆盖 Kafka 名称页与 PEEK、Nacos 四种分页、Redis 游标与不可续读。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createControlledService, createSurface, connectionOf } from './helpers/ai-tool-harness.mjs'
import { registerV2CandidateTools } from '../src/host/ai-tools-v2.ts'

function surfaceOf(options = {}) {
  const control = createControlledService({
    connections: options.connections ?? [],
    redisResult: options.redisResult,
    nacosResult: options.nacosResult,
    nacosOutcome: options.nacosOutcome,
    textOutcome: options.textOutcome,
  })
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools] })
  return { control, surface }
}

const kafka = () => connectionOf({ id: 'kafka-a', generation: 'gen-k', dialect: 'kafka', database: '' })
const nacos = () => connectionOf({ id: 'nacos-a', generation: 'gen-n', dialect: 'nacos', database: '' })
const redis = () => connectionOf({ id: 'redis-a', generation: 'gen-r', dialect: 'redis' })

for (const [label, total, pageNo, pageSize, expectMore] of [
  ['总数 0', 0, 1, 50, false],
  ['刚好一页', 50, 1, 50, false],
  ['多一条', 51, 1, 50, true],
  ['第二页未到尾', 101, 2, 50, true],
  ['末页', 101, 3, 50, false],
]) {
  test(`F3-05 Nacos 分页：${label}`, async () => {
    const { surface } = surfaceOf({
      connections: [nacos()],
      nacosResult: { items: [], total, pageNo },
    })
    const receipt = await surface.invoke('db_list', { kind: 'config', namespaceId: 'public', pageNo, pageSize })
    assert.equal(receipt.hasMore, expectMore)
    assert.equal(receipt.truncated, false)
    if (expectMore) {
      assert.equal(receipt.next.length, 1)
      assert.equal(receipt.next[0].args.pageNo, pageNo + 1)
      assert.equal(receipt.next[0].args.pageSize, pageSize)
    } else {
      assert.equal(receipt.next, undefined)
    }
  })
}

for (const [label, total] of [['缺失', undefined], ['null', null], ['空串', ''], ['非法值', 'abc']]) {
  test(`F3-05 Nacos 总数${label}时 hasMore 保持未知`, async () => {
    const { surface } = surfaceOf({ connections: [nacos()], nacosResult: { items: [], total, pageNo: 1 } })
    const receipt = await surface.invoke('db_list', { kind: 'config', namespaceId: 'public', pageNo: 1, pageSize: 50 })
    assert.equal(receipt.hasMore, undefined, '不能把未知总数当成 0')
    assert.equal(receipt.next, undefined)
    assert.equal(receipt.resultMeta.hasMore, undefined)
  })
}

test('F3-05 Nacos 服务详情：用实例总数与实际集群生成下一页', async () => {
  const { surface, control } = surfaceOf({
    connections: [nacos()],
    nacosOutcome: () => ({ serviceName: 'orders', clusterName: 'C1', instances: { count: 101 } }),
  })
  const receipt = await surface.invoke('db_describe', {
    kind: 'service', name: 'orders', namespaceId: 'public', group: 'DEFAULT_GROUP', pageNo: 2, pageSize: 50,
  })
  assert.equal(receipt.hasMore, true)
  assert.equal(receipt.next[0].tool, 'db_describe')
  assert.equal(receipt.next[0].args.pageNo, 3)
  assert.equal(receipt.next[0].args.clusterName, 'C1', '下一页使用第一次实际选中的集群')
  assert.equal(receipt.next[0].args.name, 'orders')
  assert.equal(control.dispatch.filter(record => record.method === 'sourceNative').length, 1)
})

test('F3-05 Kafka 名称页：truncated 表示还有后续，不是内容裁剪', async () => {
  const more = surfaceOf({
    connections: [kafka()],
    textOutcome: () => ({ kind: 'topics', topics: ['a'], truncated: true, nextCursor: '1', elapsedMs: 0 }),
  })
  const page = await more.surface.invoke('db_list', { kind: 'topic' })
  assert.equal(page.hasMore, true)
  assert.equal(page.truncated, false)
  assert.equal(page.next[0].args.cursor, '1')

  const ended = surfaceOf({
    connections: [kafka()],
    textOutcome: () => ({ kind: 'topics', topics: ['a'], truncated: false, elapsedMs: 0 }),
  })
  const last = await ended.surface.invoke('db_list', { kind: 'topic' })
  assert.equal(last.hasMore, false)
  assert.equal(last.truncated, false)
  assert.equal(last.next, undefined)

  const clipped = surfaceOf({
    connections: [kafka()],
    textOutcome: () => ({ kind: 'topics', topics: ['a'], truncated: true, resultTruncated: true, nextCursor: '1', elapsedMs: 0 }),
  })
  const cut = await clipped.surface.invoke('db_list', { kind: 'topic' })
  assert.equal(cut.hasMore, true)
  assert.equal(cut.truncated, true, '真实内容裁剪必须保留')
})

test('F3-05 Kafka PEEK：完成、可续读、不可判断三种情况', async () => {
  const done = surfaceOf({
    connections: [kafka()],
    textOutcome: () => ({ kind: 'peek', messages: [{ offset: '99' }], complete: true, elapsedMs: 1 }),
  })
  const finished = await done.surface.invoke('db_read', { kind: 'topic', name: 't', partition: 0, from: 'LATEST' })
  assert.equal(finished.hasMore, false)
  assert.equal(finished.next, undefined)

  const more = surfaceOf({
    connections: [kafka()],
    textOutcome: () => ({ kind: 'peek', messages: [{ offset: '9' }], complete: false, elapsedMs: 1 }),
  })
  const continued = await more.surface.invoke('db_read', { kind: 'topic', name: 't', partition: 0, from: 'OFFSET', offset: '9' })
  assert.equal(continued.hasMore, true)
  assert.equal(continued.next[0].args.offset, '10')

  const empty = surfaceOf({
    connections: [kafka()],
    textOutcome: () => ({ kind: 'peek', messages: [], complete: false, reason: 'deadline', elapsedMs: 1 }),
  })
  const unknown = await empty.surface.invoke('db_read', { kind: 'topic', name: 't', partition: 0, from: 'LATEST' })
  assert.equal(unknown.hasMore, undefined, '没有消息且未完成时不能推断已读完')
  assert.equal(unknown.next, undefined)
  assert.equal(unknown.continuation, 'unavailable')
})

test('F3-05 Redis：不可续读时给空 next，阻止通用层猜测', async () => {
  const { surface } = surfaceOf({
    connections: [redis()],
    redisResult: { key: 'q', keyType: 'set', ttl: -1, more: true, cursor: '0', rows: [] },
  })
  const receipt = await surface.invoke('db_read', { kind: 'key', name: 'q' })
  assert.equal(receipt.hasMore, true)
  assert.equal(receipt.truncated, false)
  assert.deepEqual(receipt.next, [])
  assert.equal(receipt.continuation, 'unavailable')
})
