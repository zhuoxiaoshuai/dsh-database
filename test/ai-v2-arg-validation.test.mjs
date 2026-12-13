/**
 * F3-06 · 登录前参数校验收敛。
 *
 * 每个非法案例都用离线目标：断言零登录、零业务派发。
 * 同时补合法边界与正常请求，避免「全部拒绝」也能过测试。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createControlledService, createSurface, connectionOf } from './helpers/ai-tool-harness.mjs'
import { registerV2CandidateTools } from '../src/host/ai-tools-v2.ts'

function surfaceOf(options = {}) {
  const control = createControlledService({
    connections: options.connections ?? [],
    textOutcome: options.textOutcome,
    redisResult: options.redisResult,
    nacosResult: options.nacosResult,
    queryOutcome: options.queryOutcome,
  })
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools] })
  const business = () => control.dispatch.filter(record => record.method !== 'ensureAiConnection')
  return { control, surface, business }
}

const offline = {
  sql: () => connectionOf({ id: 'sql-off', generation: undefined, live: false }),
  redis: () => connectionOf({ id: 'redis-off', generation: undefined, live: false, dialect: 'redis' }),
  kafka: () => connectionOf({ id: 'kafka-off', generation: undefined, live: false, dialect: 'kafka', database: '' }),
  nacos: () => connectionOf({ id: 'nacos-off', generation: undefined, live: false, dialect: 'nacos', database: '' }),
}

const INVALID = [
  ['SQL limit 0', 'sql', 'db_execute', { command: 'SELECT 1', limit: 0 }],
  ['SQL limit 501', 'sql', 'db_execute', { command: 'SELECT 1', limit: 501 }],
  ['SQL expect 形状非法', 'sql', 'db_execute', { command: 'SELECT 1', expect: ['rowCount'] }],
  ['SQL columns 重复', 'sql', 'db_read', { kind: 'table', name: 'orders', schema: 'app', columns: ['id', 'ID'] }],
  ['SQL orderBy 两项', 'sql', 'db_read', { kind: 'table', name: 'orders', schema: 'app', orderBy: [{ column: 'id', direction: 'asc' }, { column: 'id', direction: 'desc' }] }],
  ['SQL detail 跨源', 'sql', 'db_describe', { kind: 'table', name: 'orders', schema: 'app', detail: 'lag' }],
  ['SQL read offset', 'sql', 'db_read', { kind: 'table', name: 'orders', schema: 'app', offset: 1 }],
  ['Redis offset 超上限', 'redis', 'db_read', { kind: 'key', name: 'q', offset: 1000001 }],
  ['Kafka partition 超上限', 'kafka', 'db_read', { kind: 'topic', name: 't', partition: 100001, from: 'LATEST' }],
  ['Kafka limit 超上限', 'kafka', 'db_read', { kind: 'topic', name: 't', partition: 0, from: 'LATEST', limit: 201 }],
  ['Kafka LATEST 带 offset', 'kafka', 'db_read', { kind: 'topic', name: 't', partition: 0, from: 'LATEST', offset: '9' }],
  ['Kafka offset 前导零', 'kafka', 'db_read', { kind: 'topic', name: 't', partition: 0, from: 'OFFSET', offset: '09' }],
  ['Kafka cursor 非法', 'kafka', 'db_list', { kind: 'topic', cursor: 'abc' }],
  ['Kafka timestamp 超上限', 'kafka', 'db_describe', { kind: 'topic', name: 't', detail: 'time_offsets', timestamp: 8640000000000001 }],
  ['Nacos pageNo 0', 'nacos', 'db_list', { kind: 'config', namespaceId: 'public', pageNo: 0 }],
  ['Nacos pageNo 超上限', 'nacos', 'db_list', { kind: 'config', namespaceId: 'public', pageNo: 100001 }],
  ['Nacos pageSize 0', 'nacos', 'db_list', { kind: 'config', namespaceId: 'public', pageSize: 0 }],
  ['Nacos pageSize 超上限', 'nacos', 'db_list', { kind: 'config', namespaceId: 'public', pageSize: 101 }],
  ['Nacos namespace 控制字符', 'nacos', 'db_list', { kind: 'config', namespaceId: 'bad\u0001' }],
  ['Nacos group 超长', 'nacos', 'db_list', { kind: 'config', namespaceId: 'public', group: 'g'.repeat(257) }],
  ['Nacos historyId 缺失', 'nacos', 'db_read', { kind: 'config_version', namespaceId: 'public', group: 'DEFAULT_GROUP', name: 'a.yaml' }],
]

for (const [label, source, tool, args] of INVALID) {
  test(`F3-06 登录前拒绝：${label}`, async () => {
    const { control, surface, business } = surfaceOf({ connections: [offline[source]()] })
    const receipt = await surface.invoke(tool, args)
    assert.equal(receipt.ok, false, `${label} 应失败`)
    assert.ok(['INVALID_ARGUMENTS', 'MISSING_ARGUMENT', 'UNSUPPORTED_DETAIL'].includes(receipt.code), `${label} 失败码为 ${receipt.code}`)
    assert.equal(control.state.logins, 0, `${label} 不得先登录`)
    assert.deepEqual(business(), [], `${label} 不得派发业务请求`)
  })
}

test('F3-06 合法边界值仍然放行（在线目标一次派发）', async () => {
  const redis = surfaceOf({
    connections: [connectionOf({ id: 'redis-a', generation: 'gen-r', dialect: 'redis' })],
    redisResult: { key: 'q', keyType: 'list', ttl: -1, more: false, rows: [] },
  })
  const redisReceipt = await redis.surface.invoke('db_read', { kind: 'key', name: 'q', offset: 1000000 })
  assert.equal(redisReceipt.ok, undefined)
  assert.equal(redis.business()[0].input.offset, 1000000)

  const kafka = surfaceOf({
    connections: [connectionOf({ id: 'kafka-a', generation: 'gen-k', dialect: 'kafka', database: '' })],
    textOutcome: () => ({ kind: 'peek', topic: 't', partition: 100000, messages: [], complete: true, elapsedMs: 1 }),
  })
  const kafkaReceipt = await kafka.surface.invoke('db_read', { kind: 'topic', name: 't', partition: 100000, from: 'OFFSET', offset: '9', limit: 200 })
  assert.equal(kafkaReceipt.ok, undefined)
  assert.match(String(kafka.business()[1].text), /PARTITION 100000 FROM OFFSET 9 LIMIT 200/)

  const nacos = surfaceOf({
    connections: [connectionOf({ id: 'nacos-a', generation: 'gen-n', dialect: 'nacos', database: '' })],
    nacosResult: { items: [], total: 0, pageNo: 100000 },
  })
  const nacosReceipt = await nacos.surface.invoke('db_list', { kind: 'config', namespaceId: 'public', pageNo: 100000, pageSize: 100 })
  assert.equal(nacosReceipt.ok, undefined)
  assert.equal(nacosReceipt.hasMore, false)

  const sql = surfaceOf({
    connections: [connectionOf({ id: 'sql-a', generation: 'gen-a' })],
    queryOutcome: (input, executionId) => ({
      executionId,
      status: 'succeeded',
      sql: input.sql,
      tables: [],
      model: { columns: ['n'], rows: [['1']], rowCount: 1, truncated: false, elapsedMs: 1 },
      result: { columns: ['n'], rows: [['1']], truncated: false, elapsedMs: 1 },
    }),
  })
  const sqlReceipt = await sql.surface.invoke('db_execute', { command: 'SELECT 1', connectionId: 'sql-a', limit: 500, expect: { rowCount: 1 } })
  assert.equal(sqlReceipt.ok, true)
  assert.equal(sql.business().filter(record => record.method === 'runSharedQuery').length, 1)
})

test('F3-06 离线目标的合法请求最多一次按需登录', async () => {
  const { control, surface, business } = surfaceOf({ connections: [offline.sql()] })
  const receipt = await surface.invoke('db_execute', { command: 'SELECT 1', connectionId: 'sql-off' })
  assert.equal(receipt.ok, false)
  assert.equal(control.state.logins, 1, '合法请求才允许尝试登录')
  assert.equal(business().filter(record => record.method === 'runSharedQuery').length, 0)
})
