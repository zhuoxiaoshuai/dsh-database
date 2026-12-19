/**
 * 失败回执的 next 与当前注册面一致。
 *
 * v2 专属工具失败时不能再建议 kafka_status/nacos_status；limit 只对真正接受它的 tool+kind 收窄，
 * 且不放大源端默认范围；写操作超时先回看执行记录。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { aiToolFailure } from '../../../src/host/ai-tool-contract.ts'

const timeout = () => Object.assign(new Error('查询超时。'), { code: 'timeout' })
const offline = () => Object.assign(new Error('目标未登录。'), { code: 'offline' })
const failure = (tool, args, options) => JSON.parse(aiToolFailure(tool, timeout(), args, options))
const offlineFailure = (tool, options) => JSON.parse(aiToolFailure(tool, offline(), {}, options))

test('should point every v2 failure guide to db_status', () => {
  for (const tool of ['kafka_produce', 'nacos_config_write', 'kafka_scan', 'db_read']) {
    const receipt = offlineFailure(tool, { v2Surface: true })
    assert.equal(receipt.next[0].tool, 'db_status', `${tool} 不得建议已退场的状态入口`)
  }
})

test('should keep v1 kafka status guidance when the surface is v1', () => {
  const receipt = offlineFailure('kafka_produce')

  assert.equal(receipt.next[0].tool, 'kafka_status')
})

test('should not add a limit to a redis key read in the failure-receipt advice', () => {
  const receipt = failure('db_read', { kind: 'key', name: 'order:1' }, { v2Surface: true })

  assert.equal('limit' in receipt.next[0].args, false)
})

test('should not widen the Kafka default when no limit was given', () => {
  const receipt = failure('db_read', { kind: 'topic', name: 'orders' }, { v2Surface: true })

  assert.equal('limit' in receipt.next[0].args, false, 'Kafka 默认 20 条，追加 200 等于放大')
})

test('should add a narrowed limit for a SQL table read', () => {
  const receipt = failure('db_read', { kind: 'table', name: 'orders' }, { v2Surface: true })

  assert.equal(receipt.next[0].args.limit, 200)
})

test('should keep a smaller requested limit for Kafka', () => {
  const receipt = failure('db_read', { kind: 'topic', name: 'orders', limit: 10 }, { v2Surface: true })

  assert.equal(receipt.next[0].args.limit, 10)
})

test('should guide a timed-out execution to history instead of replaying', () => {
  const receipt = failure('db_execute', { command: 'UPDATE orders SET a = 1', taskId: 'task-1' }, { v2Surface: true })

  assert.equal(receipt.next[0].tool, 'db_history')
  assert.equal(receipt.next[0].args.taskId, 'task-1')
  assert.equal(receipt.next[0].args.includeResult, true)
})

test('should keep a v1 write timeout on history as well', () => {
  const receipt = failure('database_execute_sql', { sql: 'UPDATE orders SET a = 1', taskId: 'task-2' })

  assert.equal(receipt.next[0].tool, 'database_history')
  assert.equal(receipt.next[0].args.taskId, 'task-2')
})

test('should not suggest a limit for a redis execute timeout', () => {
  const receipt = failure('db_execute', { kind: 'redis', command: 'GET a' }, { v2Surface: true })

  // Redis 执行入口没有 executionId/taskId 时不能生成不含标识的 history 建议。
  assert.deepEqual(receipt.next, [], '缺少执行标识的写入口超时不再给可执行建议')
  assert.equal(receipt.retryable, false, '写入口超时不得标记为可重试')
  assert.match(String(receipt.help), /无法定位本次执行记录/)
})
