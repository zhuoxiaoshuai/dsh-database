/**
 * F3-01 · 执行目标归属：解析出目标之后的任何异常都必须能追溯。
 *
 * 覆盖：SQL 目录/元数据/执行、三源适配器、按需登录、冻结异常对象。
 * 同时验证「首次自动选中 A → 元数据失败 → B 上线 → 照抄 next 仍派发 A」，
 * 以及 A 换代/被删除时旧建议不会落到 B。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createControlledService, createSurface, connectionOf } from './helpers/ai-tool-harness.mjs'
import { registerV2CandidateTools } from '../src/host/ai-tools-v2.ts'

function surfaceOf(options = {}) {
  const control = createControlledService({
    connections: options.connections ?? [connectionOf({ id: 'sql-a', generation: 'gen-a' })],
    catalog: options.catalog,
    queryOutcome: options.queryOutcome,
    textOutcome: options.textOutcome,
    nacosOutcome: options.nacosOutcome,
    loginOutcome: options.loginOutcome,
  })
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools] })
  const business = () => control.dispatch.filter(record => record.method !== 'ensureAiConnection')
  return { control, surface, business }
}

const sqlConnection = (overrides = {}) => connectionOf({ id: 'sql-a', generation: 'gen-a', ...overrides })
const redisConnection = (overrides = {}) => connectionOf({ id: 'redis-a', generation: 'gen-r', dialect: 'redis', ...overrides })
const kafkaConnection = (overrides = {}) => connectionOf({ id: 'kafka-a', generation: 'gen-k', dialect: 'kafka', database: '', ...overrides })
const nacosConnection = (overrides = {}) => connectionOf({ id: 'nacos-a', generation: 'gen-n', dialect: 'nacos', database: '', ...overrides })

const missingTable = async () => { throw Object.assign(new Error("Table 'app.nope' doesn't exist"), { errno: 1146 }) }

test('F3-01 不指定 columns 缺表：target 与 next 都指向实际连接', async () => {
  const { surface } = surfaceOf({ queryOutcome: missingTable })
  const receipt = await surface.invoke('db_read', { kind: 'table', name: 'nope', schema: 'app' })
  assert.equal(receipt.ok, false)
  assert.equal(receipt.cause, 'missing-table')
  assert.equal(receipt.target.connectionId, 'sql-a')
  assert.equal(receipt.target.generation, 'gen-a')
  assert.equal(receipt.next[0].args.connectionId, 'sql-a')
  assert.equal(receipt.next[0].args.generation, 'gen-a')
})

test('F3-01 指定 columns 元数据缺表：不派发正式 SELECT，目标保留', async () => {
  const { surface, business } = surfaceOf({
    catalog: () => { throw new Error('元数据不可用。') },
  })
  const receipt = await surface.invoke('db_read', { kind: 'table', name: 'nope', schema: 'app', columns: ['id'] })
  assert.equal(receipt.ok, false)
  assert.equal(receipt.target.connectionId, 'sql-a')
  assert.equal(receipt.next[0].tool, 'db_status')
  assert.equal(receipt.next[0].args.target, 'sql-a')
  assert.deepEqual(business().map(record => record.method), ['executeCatalogTool'])
})

test('F3-01 指定 orderBy 元数据失败：不派发正式 SELECT', async () => {
  const { surface, business } = surfaceOf({
    catalog: () => { throw new Error('元数据不可用。') },
  })
  const receipt = await surface.invoke('db_read', {
    kind: 'table', name: 'orders', schema: 'app', orderBy: [{ column: 'id', direction: 'asc' }],
  })
  assert.equal(receipt.ok, false)
  assert.equal(receipt.target.connectionId, 'sql-a')
  assert.equal(business().filter(record => record.method === 'runSharedQuery').length, 0)
})

test('F3-01 db_describe 目录异常：保留连接与代次', async () => {
  const { surface } = surfaceOf({ catalog: () => { throw new Error('目录不可用。') } })
  const receipt = await surface.invoke('db_describe', { kind: 'table', name: 'orders', schema: 'app' })
  assert.equal(receipt.ok, false)
  assert.deepEqual(
    { connectionId: receipt.target.connectionId, generation: receipt.target.generation },
    { connectionId: 'sql-a', generation: 'gen-a' },
  )
})

test('F3-01 db_list 目录异常：保留实际目标', async () => {
  const { surface } = surfaceOf({ catalog: () => { throw new Error('目录不可用。') } })
  const receipt = await surface.invoke('db_list', { kind: 'schema' })
  assert.equal(receipt.ok, false)
  assert.equal(receipt.target.connectionId, 'sql-a')
})

test('F3-01 Redis 执行异常：target 与 attempt 目标一致', async () => {
  const { surface } = surfaceOf({
    connections: [redisConnection()],
    textOutcome: () => { throw new Error('redis boom') },
  })
  const receipt = await surface.invoke('db_execute', { kind: 'redis', command: 'SET a b', connectionId: 'redis-a' })
  assert.equal(receipt.ok, false)
  assert.equal(receipt.target.connectionId, 'redis-a')
  assert.equal(receipt.attempt.target, 'redis-a')
  assert.equal(receipt.attempt.sent, true, '错误来自执行阶段，命令确实发过')
})

test('F3-01 Kafka 读取异常：保留实际连接', async () => {
  const { surface } = surfaceOf({
    connections: [kafkaConnection()],
    textOutcome: () => { throw new Error('kafka boom') },
  })
  const receipt = await surface.invoke('db_list', { kind: 'topic' })
  assert.equal(receipt.ok, false)
  assert.equal(receipt.target.connectionId, 'kafka-a')
})

test('F3-01 Nacos 读取异常：保留实际连接', async () => {
  const { surface } = surfaceOf({
    connections: [nacosConnection()],
    nacosOutcome: () => { throw new Error('nacos boom') },
  })
  const receipt = await surface.invoke('db_list', { kind: 'namespace' })
  assert.equal(receipt.ok, false)
  assert.equal(receipt.target.connectionId, 'nacos-a')
})

test('F3-01 登录失败：保留已选目标，不切换连接', async () => {
  const { control, surface, business } = surfaceOf({
    connections: [sqlConnection({ live: false, generation: undefined })],
    loginOutcome: () => { throw new Error('登录被拒绝。') },
  })
  const receipt = await surface.invoke('db_list', { kind: 'schema' })
  assert.equal(receipt.ok, false)
  assert.equal(receipt.target.connectionId, 'sql-a')
  assert.equal(receipt.target.name, '主库')
  assert.equal(control.state.logins, 1)
  assert.deepEqual(business(), [])
})

test('F3-01 登录失败：跨源入口同样保留已选目标，不切换连接', async () => {
  const { control, surface, business } = surfaceOf({
    connections: [kafkaConnection({ live: false, generation: undefined })],
    loginOutcome: () => { throw new Error('登录被拒绝。') },
  })
  const receipt = await surface.invoke('db_list', { kind: 'topic' })
  assert.equal(receipt.ok, false)
  assert.equal(receipt.target.connectionId, 'kafka-a')
  assert.equal(receipt.target.name, '主库')
  assert.equal(control.state.logins, 1)
  assert.deepEqual(business(), [])
})

test('F3-01 冻结的异常对象：不产生二次异常且保留结构化字段', async () => {
  const { surface } = surfaceOf({
    queryOutcome: async () => {
      throw Object.freeze(Object.assign(new Error("Table 'app.nope' doesn't exist"), { errno: 1146 }))
    },
  })
  const receipt = await surface.invoke('db_read', { kind: 'table', name: 'nope', schema: 'app' })
  assert.equal(receipt.ok, false)
  assert.equal(receipt.errno, 1146)
  assert.equal(receipt.cause, 'missing-table')
  assert.equal(receipt.target.connectionId, 'sql-a')
  assert.equal(receipt.next[0].args.connectionId, 'sql-a')
})

test('F3-01 自动选中 A 失败后 B 上线：照抄 next 仍派发 A', async () => {
  const { control, surface, business } = surfaceOf({ queryOutcome: missingTable })
  const first = await surface.invoke('db_read', { kind: 'table', name: 'nope', schema: 'app' })
  assert.equal(first.next[0].tool, 'db_list')
  control.connections.push(connectionOf({ id: 'sql-b', generation: 'gen-b', lastActive: true }))
  await surface.invoke(first.next[0].tool, first.next[0].args)
  const catalog = business().filter(record => record.method === 'executeCatalogTool')
  assert.deepEqual(catalog.map(record => record.connectionId), ['sql-a'])
})

test('F3-01 A 换代或删除时旧建议不会落到 B', async () => {
  const { control, surface, business } = surfaceOf({ queryOutcome: missingTable })
  const first = await surface.invoke('db_read', { kind: 'table', name: 'nope', schema: 'app' })
  const next = first.next[0]

  control.connections[0].generation = 'gen-new'
  const stale = await surface.invoke(next.tool, next.args)
  assert.equal(stale.code, 'CONNECTION_STALE')
  assert.deepEqual(business().filter(record => record.method === 'executeCatalogTool'), [])

  control.connections.splice(0, 1)
  control.connections.push(connectionOf({ id: 'sql-b', generation: 'gen-b', lastActive: true }))
  const removed = await surface.invoke(next.tool, next.args)
  assert.equal(removed.code, 'TARGET_NOT_FOUND')
  assert.deepEqual(business().filter(record => record.method === 'executeCatalogTool'), [])
})
