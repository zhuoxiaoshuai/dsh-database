/**
 * 门禁四 · 异步状态变化（永久门禁）。
 *
 * 目标：七个等待位置（登录 / 目录读取 / 审批 / 执行队列 / 实际派发 / 预热 / 缓存复用）
 * × 只在这些路径上真实会发生的变化（方案换版、目标删除、连接重连、用户接管、文档修改、
 * 会话取消、插件卸载）。所有挂起都用可控 Promise：先等 `entered`，再注入变化，最后放行；
 * 禁止用 `setTimeout` 猜时机。
 *
 * 「执行队列 / 实际派发」两条必须穿过真实 ConnectionService + TextOperationRunner + Worker，
 * 因此用 Worker 打点文件统计驱动实际收到的请求。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { Worker } from 'node:worker_threads'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { OWNER, createControlledService, createSurface, connectionOf } from './helpers/ai-tool-harness.mjs'
import { connectionInput, temporaryDirectory } from './helpers.mjs'
import { ConnectionService } from '../src/host/connection-service.ts'
import { ExecutionStore } from '../src/host/execution-store.ts'
import { registerV2CandidateTools } from '../src/host/ai-tools-v2.ts'
import { WorksetPreparer } from '../src/host/workset-prepare.ts'

function deferred() {
  let resolve
  const promise = new Promise(ok => { resolve = ok })
  return { promise, resolve }
}

const business = control => control.dispatch.filter(record => record.method !== 'ensureAiConnection')
const times = (control, method) => business(control).filter(record => record.method === method).length

function sqlPlan(overrides = {}) {
  return {
    sessionId: OWNER,
    revision: 3,
    targets: [{ id: 'sql-a', name: '订单库', family: 'sql', schema: 'shop' }],
    limits: { readRows: 200 },
    ...overrides,
  }
}

function controlledSurface({ plan, connections, catalog, approvals }) {
  const control = createControlledService({ connections, catalog })
  const surface = createSurface({
    service: control.service,
    extras: [registerV2CandidateTools],
    v1: false,
    ...(plan === undefined ? {} : { plans: { [OWNER]: plan } }),
    ...(approvals === undefined ? {} : { approvals }),
  })
  return { control, surface }
}

/* ------------------------------------------------------------------ *
 * 1–2 登录等待：方案换版 / 目标删除
 * ------------------------------------------------------------------ */

function offlineLogin() {
  const entered = deferred()
  const gate = deferred()
  const control = createControlledService({
    connections: [connectionOf({ id: 'sql-a', name: '订单库', live: false, generation: undefined, database: 'order_db' })],
    loginOutcome: async () => {
      entered.resolve()
      await gate.promise
      control.connections[0] = { ...control.connections[0], live: true, generation: 'gen-a' }
    },
  })
  const plan = sqlPlan()
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools], v1: false, plans: { [OWNER]: plan } })
  return { control, surface, plan, entered, gate }
}

test('should not dispatch SQL when the plan revision changes during login', async () => {
  // Arrange
  const { control, surface, plan, entered, gate } = offlineLogin()

  // Act
  const pending = surface.invoke('db_read', { kind: 'table', name: 'orders' })
  await entered.promise
  plan.revision += 1
  gate.resolve()
  const receipt = await pending

  // Assert
  assert.equal(receipt.code, 'PLAN_CHANGED', JSON.stringify(receipt))
  assert.equal(control.state.logins, 1, '登录只尝试一次')
  assert.equal(times(control, 'runSharedQuery'), 0, '换版后零 SQL 派发')
  assert.equal(receipt.expectedRevision, 3)
  assert.equal(receipt.currentRevision, 4)
})

test('should not dispatch SQL when the plan drops the target during login', async () => {
  // Arrange
  const { control, surface, plan, entered, gate } = offlineLogin()

  // Act：宿主换版时同时移除了这个目标（版本号与目标集合一起变化）。
  const pending = surface.invoke('db_read', { kind: 'table', name: 'orders' })
  await entered.promise
  plan.revision += 1
  plan.targets = []
  gate.resolve()
  const receipt = await pending

  // Assert
  assert.equal(receipt.code, 'PLAN_CHANGED', JSON.stringify(receipt))
  assert.equal(receipt.expectedRevision, 3)
  assert.equal(receipt.currentRevision, 4)
  assert.equal(times(control, 'runSharedQuery'), 0)
})

/* ------------------------------------------------------------------ *
 * 3 目录读取等待：连接重连
 * ------------------------------------------------------------------ */

test('should report a stale connection instead of dispatching with the old generation after the catalog read', async () => {
  // Arrange
  const entered = deferred()
  const gate = deferred()
  const { control, surface } = controlledSurface({
    plan: sqlPlan(),
    connections: [connectionOf({ id: 'sql-a', name: '订单库', generation: 'gen-a', database: 'order_db' })],
    catalog: async () => { entered.resolve(); await gate.promise; return { columns: [{ name: 'id' }] } },
  })

  // Act
  const pending = surface.invoke('db_read', { kind: 'table', name: 'orders', columns: ['id'] })
  await entered.promise
  control.connections[0] = { ...control.connections[0], generation: 'gen-b' }
  gate.resolve()
  const receipt = await pending

  // Assert
  assert.equal(receipt.code, 'CONNECTION_STALE', JSON.stringify(receipt))
  assert.equal(times(control, 'executeCatalogTool'), 1, '元数据已经读过一次')
  assert.equal(times(control, 'runSharedQuery'), 0, '不得用旧代次派发主查询')
  assert.equal(receipt.currentGeneration, 'gen-b')
})

/* ------------------------------------------------------------------ *
 * 4 审批等待：用户接管 / 文档修改 / 会话取消
 * ------------------------------------------------------------------ */

function redisApproval() {
  const entered = deferred()
  const gate = deferred()
  const plan = { sessionId: OWNER, revision: 3, targets: [{ id: 'redis-a', name: '缓存', family: 'redis' }], limits: { readRows: 200 } }
  const { control, surface } = controlledSurface({
    plan,
    connections: [connectionOf({ id: 'redis-a', name: '缓存', dialect: 'redis', generation: 'gen-r', database: '2' })],
    approvals: () => async () => { entered.resolve(); await gate.promise },
  })
  return { control, surface, plan, entered, gate }
}

test('should stop the Redis command when the user takes over the document during approval', async () => {
  // Arrange
  const { control, surface, entered, gate } = redisApproval()

  // Act
  const pending = surface.invoke('db_execute', { kind: 'redis', command: 'SET a b', connectionId: 'redis-a' })
  await entered.promise
  control.state.documents.set('redis-a', { text: '', controller: 'user', revision: 1, sourceId: 'redis' })
  gate.resolve()
  const receipt = await pending

  // Assert
  assert.equal(receipt.ok, false, JSON.stringify(receipt))
  assert.equal(receipt.code, 'DOCUMENT_TAKEOVER', JSON.stringify(receipt))
  assert.equal(times(control, 'updateExecutionDocument'), 0, '接管后零文档更新')
  assert.equal(times(control, 'executeText'), 0, '接管后零命令派发')
})

test('should stop the Redis command when the document is edited during approval', async () => {
  // Arrange
  const { control, surface, entered, gate } = redisApproval()

  // Act
  const pending = surface.invoke('db_execute', { kind: 'redis', command: 'SET a b', connectionId: 'redis-a' })
  await entered.promise
  control.state.documents.set('redis-a', { text: 'SET a b', controller: 'ai', revision: 7, sourceId: 'redis' })
  gate.resolve()
  const receipt = await pending

  // Assert
  assert.equal(receipt.code, 'DOCUMENT_CHANGED', JSON.stringify(receipt))
  assert.equal(times(control, 'updateExecutionDocument'), 0)
  assert.equal(times(control, 'executeText'), 0)
})

test('should stop the Redis command when the caller cancels during approval', async () => {
  // Arrange
  const { control, surface, entered, gate } = redisApproval()
  const controller = new AbortController()

  // Act
  const pending = surface.invoke('db_execute', { kind: 'redis', command: 'SET a b', connectionId: 'redis-a' }, { signal: controller.signal })
  await entered.promise
  controller.abort()
  gate.resolve()
  const receipt = await pending

  // Assert
  assert.equal(receipt.ok, false, JSON.stringify(receipt))
  assert.equal(receipt.code, 'CANCELLED', JSON.stringify(receipt))
  assert.equal(times(control, 'executeText'), 0)
})

/* ------------------------------------------------------------------ *
 * 5–6 真实链路：执行队列 / 实际派发
 * ------------------------------------------------------------------ */

const workerUrl = new URL('./fixtures/sql-operation-worker.mjs', import.meta.url)

async function realChain(t) {
  const directory = temporaryDirectory(t, 'f6-gate-async-')
  const marker = join(directory, 'sent.jsonl')
  const store = new ExecutionStore(directory)
  const workers = []
  const service = new ConnectionService(() => true, directory, undefined, undefined, store, undefined, () => {
    const worker = new Worker(workerUrl, { workerData: { marker } })
    workers.push(worker)
    return worker
  })
  t.after(async () => {
    await service.dispose()
    await store.dispose()
    for (const worker of workers) await worker.terminate()
  })
  const connection = await service.open(connectionInput({ dialect: 'mysql' }), false)
  const document = service.getExecutionDocument(connection.id)
  service.controlExecutionDocument(connection.id, 'ai', undefined, connection.generation, document.revision)
  const plan = {
    sessionId: OWNER,
    revision: 3,
    targets: [{ id: connection.id, name: connection.name, family: 'sql', schema: 'app' }],
    limits: { readRows: 200 },
  }
  const surface = createSurface({ service, executions: store, extras: [registerV2CandidateTools], plans: { [OWNER]: plan } })
  return { service, connection, surface, plan, marker }
}

function workerQueries(file) {
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
    .filter(record => record.action === 'query' || record.action === 'manual-query')
}

test('should keep the worker untouched when the plan changes while the query waits for dispatch', async t => {
  // Arrange
  const entered = deferred()
  const gate = deferred()
  const chain = await realChain(t)
  const executeText = chain.service.executeText.bind(chain.service)
  chain.service.executeText = async request => { entered.resolve(); await gate.promise; return executeText(request) }

  // Act
  const pending = chain.surface.invoke('db_read', { kind: 'table', name: 'records', limit: 10 })
  await entered.promise
  chain.plan.revision += 1
  gate.resolve()
  const receipt = await pending

  // Assert
  assert.equal(receipt.code, 'PLAN_CHANGED', JSON.stringify(receipt))
  assert.equal(workerQueries(chain.marker).length, 0, '排队期间换版后 Worker 零派发')
})

test('should keep the worker untouched when the connection reconnects before the real dispatch', async t => {
  // Arrange
  const entered = deferred()
  const gate = deferred()
  const chain = await realChain(t)
  const executeText = chain.service.executeText.bind(chain.service)
  const first = []
  chain.service.executeText = async request => {
    first.push(request)
    entered.resolve()
    await gate.promise
    return executeText(request)
  }

  // Act
  const pending = chain.surface.invoke('db_read', { kind: 'table', name: 'records', limit: 10 })
  await entered.promise
  await chain.service.open(connectionInput({ dialect: 'mysql' }), false, chain.connection.id)
  gate.resolve()
  const receipt = await pending

  // Assert：重连后必须按「连接已变化」拒绝，且不得把旧请求送进 Worker。
  assert.equal(receipt.ok, false, JSON.stringify(receipt))
  assert.equal(receipt.category, 'connection-changed', JSON.stringify(receipt))
  assert.match(String(receipt.message), /连接已变化/)
  assert.equal(workerQueries(chain.marker).length, 0, '重连后不得再用旧代次派发')
})

/* ------------------------------------------------------------------ *
 * 7 预热 / 8 缓存复用
 * ------------------------------------------------------------------ */

function catalogGate() {
  let count = 0
  const waiters = []
  const gates = []
  const wake = () => { for (const resolve of waiters.splice(0)) resolve() }
  return {
    count: () => count,
    enter() {
      count += 1
      const gate = deferred()
      gates.push(gate)
      wake()
      return gate.promise
    },
    async reached(times) {
      while (count < times) await new Promise(resolve => waiters.push(resolve))
    },
    release(index) { gates[index].resolve() },
    releaseAll() { for (const gate of gates) gate.resolve() },
  }
}

function prepareFixture({ connections, catalog } = {}) {
  const control = createControlledService({
    connections: connections ?? [connectionOf({ id: 'sql-a', name: '订单库', generation: 'gen-a', database: 'order_db' })],
    catalog,
  })
  const preparer = new WorksetPreparer(control.service)
  return { control, preparer, warms: () => control.dispatch.filter(record => record.method === 'executeCatalogTool') }
}

test('should cancel the warm when the plan revision switches during the first table wait', async () => {
  // Arrange
  const gate = catalogGate()
  const { preparer, warms } = prepareFixture({ catalog: async () => gate.enter() })

  // Act：旧修订先挂起，换版后放行；新修订会自己拿到第二次派发，必须等到它再一起收尾。
  const stale = preparer.prepare({ sessionId: 's1', revision: 1, warm: true, targets: [{ id: 'sql-a', tables: ['a', 'b'] }] })
  await gate.reached(1)
  const fresh = preparer.prepare({ sessionId: 's1', revision: 2, warm: true, targets: [{ id: 'sql-a', tables: ['c'] }] })
  gate.release(0)
  await gate.reached(2)
  gate.releaseAll()
  const [oldResult, newResult] = await Promise.all([stale, fresh])

  // Assert
  assert.equal(oldResult.results[0].status, 'cancelled', '换版后旧修订必须失效')
  assert.notEqual(oldResult.results[0].remote, 'verified')
  assert.equal(newResult.results[0].status, 'ready', '新修订正常准备')
  assert.equal(warms().length, 2, '旧修订只因为首表已派发才计一次，不得继续派发第二张表')
  preparer.dispose()
})

test('should not restart the warm after the session is cancelled', async () => {
  // Arrange
  const gate = catalogGate()
  const { preparer, warms } = prepareFixture({ catalog: async () => gate.enter() })

  // Act
  const pending = preparer.prepare({ sessionId: 's1', revision: 3, warm: true, targets: [{ id: 'sql-a', tables: ['a', 'b'] }] })
  await gate.reached(1)
  preparer.cancelSession('s1')
  gate.releaseAll()
  const result = await pending

  // Assert
  assert.equal(result.results[0].status, 'cancelled')
  assert.notEqual(result.results[0].remote, 'verified')
  assert.equal(warms().length, 1, '取消后排队中的第二张表不得派发')
  preparer.dispose()
})

test('should never warm again after the plugin is disposed', async () => {
  // Arrange
  const gate = catalogGate()
  const { preparer, warms } = prepareFixture({ catalog: async () => gate.enter() })

  // Act
  const pending = preparer.prepare({ sessionId: 's1', revision: 4, warm: true, targets: [{ id: 'sql-a', tables: ['a', 'b'] }] })
  await gate.reached(1)
  preparer.dispose()
  gate.releaseAll()
  const result = await pending

  // Assert
  assert.equal(result.results[0].status, 'cancelled')
  assert.equal(warms().length, 1, '卸载后排队中的派发不得发生')
})

test('should not reuse the warm result once the selected target reconnects', async () => {
  // Arrange
  const { control, preparer, warms } = prepareFixture()
  const input = { sessionId: 's1', revision: 6, warm: true, targets: [{ id: 'sql-a', tables: ['orders'] }] }

  // Act：第一次准备完成并登记，随后同一目标重连，再确认同一修订。
  await preparer.prepare(input)
  control.connections[0] = { ...control.connections[0], generation: 'gen-a2' }
  const second = await preparer.prepare(input)

  // Assert
  assert.equal(second.reused, false, '换代后不得复用旧结果')
  assert.equal(warms().length, 2, '必须重新派发一次真实读取')
  preparer.dispose()
})
