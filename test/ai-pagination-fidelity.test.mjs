/**
 * B3 · 错误续页：续页参数必须来自源适配器的真实回执，不能靠猜。
 *
 * 复现口径（方案 5.B3）：
 * - Redis 首次 SCAN 返回空页 + 非零游标，照抄 next 必须请求同一个游标（不是加 limit、不是 offset）。
 * - Nacos 第一页 1 条、总数 3 时仍必须给出下一页。
 * - Redis / Kafka 不得被建议 WHERE 或 SQL 行数上限；Kafka 正常游标分页作为对照。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { connectionOf, createControlledService, createSurface } from './helpers/ai-tool-harness.mjs'
import { ExecutionStore } from '../src/host/execution-store.ts'

function surfaceWith(connections, options = {}) {
  const executions = new ExecutionStore(mkdtempSync(join(tmpdir(), 'ai-paging-')), 'sync')
  const control = createControlledService({ connections, ...options })
  return { ...control, surface: createSurface({ service: control.service, executions }) }
}

test('B3 Redis 空页 + 非零游标：next 请求同一个游标，跟随后游标推进', async () => {
  const f = surfaceWith([connectionOf({ id: 'r-1', dialect: 'redis', database: '0' })])
  f.state.redisResult = { keys: [], cursor: '23', complete: false }
  const page = await f.surface.invoke('redis_key', { action: 'scan', match: 'order:*' })
  assert.equal(page.truncated, true, '空页但游标未走完，不能当成完整结果')
  assert.deepEqual(page.resultMeta.reasons.includes('cursor'), true)
  assert.equal(page.next.length, 1)
  assert.equal(page.next[0].tool, 'redis_key')
  assert.equal(page.next[0].args.cursor, '23', '续页参数必须是回执里的真实游标')
  assert.equal(page.next[0].args.action, 'scan')
  assert.equal(page.next[0].args.match, 'order:*', '原筛选条件必须保留')
  assert.equal(page.next[0].args.connectionId, 'r-1', '续页必须固定在本次连接')
  assert.equal(page.next[0].args.limit, undefined, 'Redis 没有行数上限，不得建议 limit')

  f.state.redisResult = { keys: ['order:1'], cursor: '0', complete: true }
  const second = await f.surface.invoke('redis_key', page.next[0].args)
  const dispatched = f.dispatch.filter(record => record.method === 'executeRedisReadTool').at(-1)
  assert.equal(dispatched.input.cursor, '23', '驱动实际收到的必须是游标 23')
  assert.deepEqual(second.keys, ['order:1'])
  assert.equal(second.truncated, false, '游标归零即完整')
  assert.equal(second.next, undefined)
})

test('B3 Redis 首页就有值且游标归零时不产生续页', async () => {
  const f = surfaceWith([connectionOf({ id: 'r-1', dialect: 'redis', database: '0' })])
  f.state.redisResult = { keys: ['a'], cursor: '0', complete: true }
  const page = await f.surface.invoke('redis_key', { action: 'scan' })
  assert.equal(page.truncated, false)
  assert.equal(page.next, undefined)
})

test('B3 Nacos 第一页 1 条、总数 3：给出下一页 pageNo', async () => {
  const f = surfaceWith([connectionOf({ id: 'n-1', dialect: 'nacos', database: '' })])
  f.state.nacosResult = { pageNo: 1, pageSize: 1, total: 3, items: [{ dataId: 'orders.yaml' }] }
  const page = await f.surface.invoke('nacos_config', { action: 'search', namespaceId: 'public', pageNo: 1, pageSize: 1 })
  assert.equal(page.truncated, true, '本页成功也不代表全集完整')
  assert.equal(page.next.length, 1)
  assert.equal(page.next[0].tool, 'nacos_config')
  assert.equal(page.next[0].args.pageNo, 2)
  assert.equal(page.next[0].args.pageSize, 1, '沿用调用方声明的页大小')
  assert.equal(page.next[0].args.namespaceId, 'public', '定位字段必须保留')
  assert.equal(page.next[0].args.connectionId, 'n-1')

  f.state.nacosResult = { pageNo: 2, pageSize: 1, total: 3, items: [{ dataId: 'b.yaml' }] }
  await f.surface.invoke('nacos_config', page.next[0].args)
  assert.equal(f.dispatch.filter(record => record.method === 'sourceNative').at(-1).input.pageNo, 2)
})

test('B3 Nacos 只有一页时不产生续页', async () => {
  const f = surfaceWith([connectionOf({ id: 'n-1', dialect: 'nacos', database: '' })])
  f.state.nacosResult = { pageNo: 1, pageSize: 50, total: 1, items: [{}] }
  const page = await f.surface.invoke('nacos_config', { action: 'search', namespaceId: 'public' })
  assert.equal(page.truncated, false)
  assert.equal(page.next, undefined)
})

test('B3 Kafka 游标分页作为对照：照抄 nextCursor', async () => {
  const f = surfaceWith([connectionOf({ id: 'k-1', dialect: 'kafka', database: '' })])
  f.state.redisResult = undefined
  const surface = f.surface
  // Kafka 走 executeText；用一次性替身直接返回带游标的分页回执。
  const original = f.service.executeText
  f.service.executeText = async request => {
    f.dispatch.push({ method: 'executeText', connectionId: request.connectionId, text: request.text })
    return { items: [{ name: 'orders' }], complete: false, nextCursor: 'orders' }
  }
  try {
    const page = await surface.invoke('kafka_topics', { action: 'list' })
    assert.equal(page.truncated, true)
    assert.equal(page.next[0].args.cursor, 'orders')
    assert.equal(page.next[0].args.limit, undefined, 'Kafka 没有行数上限')
  } finally { f.service.executeText = original }
})

test('B3 SQL 截断仍给行数上限建议，且不会给出游标/页码', async () => {
  const f = surfaceWith([connectionOf({ id: 'sql-a' })], {
    queryOutcome: (input, executionId) => ({
      executionId,
      status: 'succeeded',
      sql: input.sql,
      tables: [],
      model: { columns: ['n'], rows: [['1']], rowCount: 1, truncated: true, elapsedMs: 1 },
      result: { columns: ['n'], rows: [['1']], truncated: true, elapsedMs: 1 },
    }),
  })
  const run = await f.surface.invoke('database_execute_sql', { sql: 'SELECT n FROM big_table', limit: 100 })
  assert.equal(run.truncated, true)
  assert.equal(run.next[0].tool, 'database_execute_sql')
  assert.equal(run.next[0].args.limit, 200, 'SQL 续读方式是加大 limit')
  assert.equal(run.next[0].args.cursor, undefined)
  assert.equal(run.next[0].args.pageNo, undefined)
  assert.equal(run.next[0].args.connectionId, 'sql-a', '续页同样钉住本次连接')
})
