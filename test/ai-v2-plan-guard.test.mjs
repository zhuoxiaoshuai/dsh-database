/**
 * F6-02 · 工作集版本复核贯穿全部异步执行链（G01–G12）。
 *
 * 与 `ai-v2-workset-dispatch.test.mjs` 的分工：那份文件锁定「方案如何收窄目标与上限」，
 * 这里只锁定「等待期间方案变化后还派不派」。单独成文是因为每个用例都要精确挂起一条链路
 * （登录 / 目录 / 审批 / 业务排队），与上限矩阵的断言口径完全不同。
 *
 * 挂起一律使用可控 Promise：先等 `entered`，再改方案，最后 `gate.resolve()`，
 * 禁止用 `setTimeout` 猜时机。SQL 的「真正派发前」复核必须穿过真实
 * ConnectionService + TextOperationRunner + Worker，因此那几条用例走真实链路，
 * 用 Worker 打点文件统计驱动实际收到的请求。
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
import { nacosModule } from '../src/host/data-sources/nacos/module.ts'

function deferred() {
  let resolve
  let reject
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail })
  return { promise, resolve, reject }
}

/** 业务派发计数：登录是等待动作，不是业务派发。 */
const business = control => control.dispatch.filter(record => record.method !== 'ensureAiConnection')
const times = (control, method) => business(control).filter(record => record.method === method).length

function sqlPlan(overrides = {}) {
  return {
    sessionId: OWNER,
    revision: 3,
    fields: { schema: 'shop', limit: 200 },
    ...overrides,
  }
}

/** 受控服务的注册面：目标解析、登录、方案收窄、统一失败信封都是真实现。 */
function controlledSurface({ plan, connections, catalog, approvals } = {}) {
  const control = createControlledService({ connections, catalog })
  const plans = plan === undefined ? undefined : { [OWNER]: plan }
  const surface = createSurface({
    service: control.service,
    extras: [registerV2CandidateTools],
    v1: false,
    ...(plans === undefined ? {} : { plans }),
    ...(approvals === undefined ? {} : { approvals }),
  })
  return { control, surface, plans }
}

/* ------------------------------------------------------------------ *
 * 真实链路：ConnectionService + TextOperationRunner + 受控 Worker
 * ------------------------------------------------------------------ */

const workerUrl = new URL('./fixtures/sql-operation-worker.mjs', import.meta.url)

/**
 * 真实链路夹具：临时目录、打点文件、真实执行记录与真实连接。
 * 方案的 target id 必须是真实连接 id，所以方案由 `planFor(connection)` 在连接建立后生成。
 */
async function realChain(t, { planFor, approvals } = {}) {
  const directory = temporaryDirectory(t, 'f6-02-plan-guard-')
  const marker = join(directory, 'sent.jsonl')
  const store = new ExecutionStore(directory)
  const workers = []
  const service = new ConnectionService(() => true, directory, undefined, undefined, store, undefined, () => {
    const worker = new Worker(workerUrl, { workerData: { marker } })
    workers.push(worker)
    return worker
  })
  t.after(async () => { await service.dispose(); await store.dispose() })
  const connection = await service.open(connectionInput({ dialect: 'mysql' }), false)
  const document = service.getExecutionDocument(connection.id)
  service.controlExecutionDocument(connection.id, 'ai', undefined, connection.generation, document.revision)
  const plan = planFor === undefined ? undefined : planFor(connection)
  const surface = createSurface({
    service,
    executions: store,
    extras: [registerV2CandidateTools],
    approvals,
    ...(plan === undefined ? {} : { plans: { [OWNER]: plan } }),
  })
  return { service, store, marker, connection, surface, plan, workers }
}

/** 真实连接上的方案：只有版本与业务字段默认值，连接由调用参数决定。 */
function realPlan(connection, overrides = {}) {
  return {
    sessionId: OWNER,
    revision: 3,
    fields: { schema: 'app', limit: 200 },
    ...overrides,
  }
}

/** Worker 实际收到的业务请求（连接握手不计入打点）。 */
function sent(file) {
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
}
const workerQueries = file => sent(file).filter(record => record.action === 'query' || record.action === 'manual-query')

/* ------------------------------------------------------------------ *
 * G01–G12
 * ------------------------------------------------------------------ */

test('should skip every SQL when the plan changes during auto login', async () => {
  // Arrange
  const entered = deferred()
  const gate = deferred()
  const plan = sqlPlan()
  const control = createControlledService({
    connections: [connectionOf({ id: 'sql-a', name: '订单库', live: false, generation: undefined, database: 'order_db' })],
    loginOutcome: async () => {
      entered.resolve()
      await gate.promise
      control.connections[0].live = true
      control.connections[0].generation = 'gen-a'
    },
  })
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools], v1: false, plans: { [OWNER]: plan } })

  // Act
  const pending = surface.invoke('db_read', { kind: 'table', name: 'orders' })
  await entered.promise
  plan.revision += 1
  gate.resolve()
  const receipt = await pending

  // Assert
  assert.equal(receipt.code, 'PLAN_CHANGED', JSON.stringify(receipt))
  assert.equal(control.state.logins, 1, 'G01：登录只尝试一次')
  assert.equal(times(control, 'runSharedQuery'), 0, 'G01：换版后不得派发 SQL')
})

test('should read metadata once and skip the main query when the plan changes during the catalog read', async () => {
  // Arrange
  const entered = deferred()
  const gate = deferred()
  const plan = sqlPlan()
  const { control, surface } = controlledSurface({
    plan,
    connections: [connectionOf({ id: 'sql-a', name: '订单库', generation: 'gen-a', database: 'order_db' })],
    catalog: async () => {
      entered.resolve()
      await gate.promise
      return { columns: [{ name: 'id' }, { name: 'amount' }] }
    },
  })

  // Act
  const pending = surface.invoke('db_read', { kind: 'table', name: 'orders', columns: ['id'] })
  await entered.promise
  plan.revision += 1
  gate.resolve()
  const receipt = await pending

  // Assert
  assert.equal(times(control, 'executeCatalogTool'), 1, 'G02：元数据只读一次')
  assert.equal(times(control, 'runSharedQuery'), 0, 'G02：主查询不得派发')
  assert.equal(receipt.code, 'PLAN_CHANGED', JSON.stringify(receipt))
  assert.equal(receipt.phase, 'check')
  assert.equal(receipt.effect, 'none')
  assert.equal(receipt.expectedRevision, 3)
  assert.equal(receipt.currentRevision, 4)
  assert.equal(receipt.metadataRead, true, 'G02：回执必须说明元数据已读')
  assert.match(String(receipt.message), /主查询未执行/)
})

test('should keep the worker untouched when the plan changes during write approval', async t => {
  // Arrange
  const entered = deferred()
  const gate = deferred()
  const chain = await realChain(t, {
    planFor: realPlan,
    approvals: () => async () => { entered.resolve(); await gate.promise },
  })
  const before = chain.service.getExecutionDocument(chain.connection.id, chain.connection.generation)

  // Act
  const pending = chain.surface.invoke('db_execute', {
    kind: 'command',
    command: "UPDATE records SET note='x' WHERE id=1",
    schema: 'app',
    connectionId: chain.connection.id,
    generation: chain.connection.generation,
  })
  await entered.promise
  // 审批等待期间方案换版：旧版本算出的参数不得继续派发。
  chain.plan.revision += 1
  gate.resolve()
  const receipt = await pending

  // Assert
  assert.equal(receipt.code, 'PLAN_CHANGED', JSON.stringify(receipt))
  assert.equal(receipt.expectedRevision, 3)
  assert.equal(receipt.currentRevision, 4)
  assert.match(String(receipt.message), /工作集方案已更新/)
  assert.equal(receipt.attempt?.sent, false, 'G03：未派发时 attempt 必须 sent=false')
  assert.equal(workerQueries(chain.marker).length, 0, 'G03：Worker 不得收到写请求')
  const after = chain.service.getExecutionDocument(chain.connection.id, chain.connection.generation)
  assert.equal(after.revision, before.revision + 1, 'G03：审批前的展示发布保持原逻辑（只发布一次）')
  assert.equal(after.text, "UPDATE records SET note='x' WHERE id=1", 'G03：换版后不得再覆盖文档')
})

test('should skip the document update and the Worker command when the plan changes during Redis approval', async () => {
  // Arrange
  const entered = deferred()
  const gate = deferred()
  const plan = { sessionId: OWNER, revision: 3, targets: [{ id: 'redis-a', name: '缓存', family: 'redis' }], limits: { readRows: 200 } }
  const { control, surface } = controlledSurface({
    plan,
    connections: [connectionOf({ id: 'redis-a', name: '缓存', dialect: 'redis', generation: 'gen-r', database: '2' })],
    approvals: () => async () => { entered.resolve(); await gate.promise },
  })

  // Act
  const pending = surface.invoke('db_execute', { kind: 'redis', command: 'SET a b', connectionId: 'redis-a' })
  await entered.promise
  plan.revision += 1
  gate.resolve()
  const receipt = await pending

  // Assert
  assert.equal(receipt.code, 'PLAN_CHANGED', JSON.stringify(receipt))
  assert.equal(receipt.attempt?.sent, false, 'G04：未派发时 attempt 必须 sent=false')
  assert.equal(times(control, 'updateExecutionDocument'), 0, 'G04：文档零更新')
  assert.equal(times(control, 'executeText'), 0, 'G04：Worker 零派发')
})

test('should publish nothing when the plan changes during a single Kafka produce approval', async () => {
  // Arrange
  const entered = deferred()
  const gate = deferred()
  const plan = { sessionId: OWNER, revision: 3, targets: [{ id: 'kafka-a', name: '消息', family: 'kafka' }], limits: { readRows: 10 } }
  const { control, surface } = controlledSurface({
    plan,
    connections: [connectionOf({ id: 'kafka-a', name: '消息', dialect: 'kafka', generation: 'gen-k' })],
    approvals: () => async () => { entered.resolve(); await gate.promise },
  })

  // Act
  const pending = surface.invoke('kafka_produce', { topic: 'order-events', value: 'payload', connectionId: 'kafka-a' })
  await entered.promise
  plan.revision += 1
  gate.resolve()
  const receipt = await pending

  // Assert
  assert.equal(receipt.ok, false, JSON.stringify(receipt))
  assert.equal(receipt.code, 'PLAN_CHANGED', JSON.stringify(receipt))
  assert.equal(times(control, 'updateExecutionDocument'), 0, 'G05：文档零更新')
  assert.equal(times(control, 'executeText'), 0, 'G05：消息零发布')
})

test('should publish nothing when the plan changes during a batch Kafka produce approval', async () => {
  // Arrange
  const entered = deferred()
  const gate = deferred()
  const plan = { sessionId: OWNER, revision: 3, fields: { limit: 10 } }
  const { control, surface } = controlledSurface({
    plan,
    connections: [connectionOf({ id: 'kafka-a', name: '消息', dialect: 'kafka', generation: 'gen-k' })],
    approvals: () => async () => { entered.resolve(); await gate.promise },
  })

  // Act
  const pending = surface.invoke('kafka_produce', {
    topic: 'order-events',
    messages: [{ value: 'a' }, { value: 'b' }],
    connectionId: 'kafka-a',
  })
  await entered.promise
  plan.revision += 1
  gate.resolve()
  const receipt = await pending

  // Assert
  assert.equal(receipt.code, 'PLAN_CHANGED', JSON.stringify(receipt))
  assert.equal(times(control, 'executeText'), 0, 'G06：批量消息零发布')
})

test('should submit nothing to Nacos when the plan changes during publish approval', async () => {
  // Arrange
  const entered = deferred()
  const gate = deferred()
  const plan = { sessionId: OWNER, revision: 3, targets: [{ id: 'nacos-a', name: '配置', family: 'nacos' }], limits: { readRows: 50 } }
  const { control, surface } = controlledSurface({
    plan,
    connections: [connectionOf({ id: 'nacos-a', name: '配置', dialect: 'nacos', generation: 'gen-n' })],
    approvals: () => async () => { entered.resolve(); await gate.promise },
  })

  // Act
  const pending = surface.invoke('nacos_config_write', {
    action: 'publish', kind: 'update', namespaceId: 'public', group: 'G', dataId: 'd',
    content: 'a: 1', expectedMd5: 'md5-1', previewToken: 'token-1', connectionId: 'nacos-a',
  })
  await entered.promise
  plan.revision += 1
  gate.resolve()
  const receipt = await pending

  // Assert
  assert.equal(receipt.code, 'PLAN_CHANGED', JSON.stringify(receipt))
  assert.equal(times(control, 'sourceNative'), 0, 'G07：Nacos 写请求零派发')
})

test('should delete nothing from Nacos when the plan disappears during delete approval', async () => {
  // Arrange
  const entered = deferred()
  const gate = deferred()
  const plan = { sessionId: OWNER, revision: 3, targets: [{ id: 'nacos-a', name: '配置', family: 'nacos' }], limits: { readRows: 50 } }
  const { control, surface, plans } = controlledSurface({
    plan,
    connections: [connectionOf({ id: 'nacos-a', name: '配置', dialect: 'nacos', generation: 'gen-n' })],
    approvals: () => async () => { entered.resolve(); await gate.promise },
  })

  // Act
  const pending = surface.invoke('nacos_config_write', {
    action: 'delete', namespaceId: 'public', group: 'G', dataId: 'd',
    expectedMd5: 'md5-1', previewToken: 'token-1', connectionId: 'nacos-a',
  })
  await entered.promise
  delete plans[OWNER]
  gate.resolve()
  const receipt = await pending

  // Assert
  assert.equal(receipt.code, 'PLAN_CHANGED', JSON.stringify(receipt))
  assert.equal(times(control, 'sourceNative'), 0, 'G08：方案取消后删除零派发')
})

test('should stop the real Nacos commit when the plan changes while the baseline is read', async () => {
  // Arrange：真实 NacosService（读基线 → 校验版本 → 预览令牌 → 提交），只把底层 HTTP 换成受控 dispatch。
  const entered = deferred()
  const gate = deferred()
  const plan = { sessionId: OWNER, revision: 3, targets: [{ id: 'nacos-a', name: '配置', family: 'nacos' }], limits: { readRows: 50 } }
  const control = createControlledService({
    connections: [connectionOf({ id: 'nacos-a', name: '配置', dialect: 'nacos', generation: 'gen-n' })],
  })
  const executions = new ExecutionStore(undefined, 'async')
  const port = nacosModule.native({ executions })
  const writes = []
  let reads = 0
  const dispatch = async (action, body, _signal, hooks) => {
    hooks?.onDispatched?.()
    if (action === 'nacos-config') {
      reads += 1
      // 只在发布时的那次基线读取上挂起：审批已通过，真正提交还没发生。
      if (reads === 2) { entered.resolve(); await gate.promise }
      throw Object.assign(new Error('配置不存在。'), { category: 'not-found' })
    }
    if (action === 'nacos-write') { writes.push(body); return { ok: true } }
    return { ok: true }
  }
  const service = {
    ...control.service,
    sourceNative: request => port.request({
      ...request,
      connection: control.connections.find(item => item.id === request.connectionId),
      // 与 connection-service.sourceNative 同一组合方式：连接复核之外再叠加方案复核。
      validate: () => { request.validateExtra?.() },
      readDocument: () => ({ text: '', controller: 'ai', revision: 1 }),
      dispatch,
    }),
  }
  const surface = createSurface({ service, executions, extras: [registerV2CandidateTools], v1: false, plans: { [OWNER]: plan } })
  const target = { namespaceId: 'public', group: 'DEFAULT_GROUP', dataId: 'app.yaml', connectionId: 'nacos-a' }
  const preview = await surface.invoke('nacos_config_write', { ...target, action: 'preview', kind: 'create', type: 'properties', content: 'a=1' })
  assert.equal(typeof preview.previewToken, 'string', JSON.stringify(preview))

  // Act
  const pending = surface.invoke('nacos_config_write', { ...target, action: 'publish', kind: 'create', type: 'properties', content: 'a=1', previewToken: preview.previewToken })
  await entered.promise
  plan.revision += 1
  gate.resolve()
  const receipt = await pending

  // Assert
  assert.equal(receipt.code, 'PLAN_CHANGED', JSON.stringify(receipt))
  assert.equal(reads, 2, 'E：基线已经读过一次')
  assert.equal(writes.length, 0, 'E：提交前的复核拦住了真实写入')
  await executions.dispose()
})

test('should keep the worker untouched when the plan changes while the query waits for dispatch', async t => {
  // Arrange
  const entered = deferred()
  const gate = deferred()
  const chain = await realChain(t, { planFor: realPlan })
  const executeText = chain.service.executeText.bind(chain.service)
  chain.service.executeText = async request => {
    entered.resolve()
    await gate.promise
    return executeText(request)
  }

  // Act
  const pending = chain.surface.invoke('db_read', { kind: 'table', name: 'orders', limit: 10 })
  await entered.promise
  chain.plan.revision += 1
  gate.resolve()
  const receipt = await pending

  // Assert
  assert.equal(receipt.code, 'PLAN_CHANGED', JSON.stringify(receipt))
  assert.equal(workerQueries(chain.marker).length, 0, 'G09：Worker 零派发')
})

test('should report a stale connection instead of reusing the old generation when the link reconnects while waiting', async () => {
  // Arrange
  const entered = deferred()
  const gate = deferred()
  const plan = sqlPlan()
  const { control, surface } = controlledSurface({
    plan,
    connections: [connectionOf({ id: 'sql-a', name: '订单库', generation: 'gen-a', database: 'order_db' })],
    catalog: async () => {
      entered.resolve()
      await gate.promise
      return { columns: [{ name: 'id' }] }
    },
  })

  // Act
  const pending = surface.invoke('db_read', { kind: 'table', name: 'orders', columns: ['id'] })
  await entered.promise
  control.connections[0].generation = 'gen-b'
  gate.resolve()
  const receipt = await pending

  // Assert
  assert.equal(receipt.code, 'CONNECTION_STALE', JSON.stringify(receipt))
  assert.equal(times(control, 'runSharedQuery'), 0, 'G10：不得用旧代次派发')
})

test('should deliver no Kafka message when the plan changes during the read auto login', async () => {
  // Arrange：Kafka 读取没有审批，可等待的只有登录；换版后仍不得落到 Worker。
  const entered = deferred()
  const gate = deferred()
  const plan = { sessionId: OWNER, revision: 3, targets: [{ id: 'kafka-a', name: '消息', family: 'kafka' }], limits: { readRows: 10 } }
  const control = createControlledService({
    connections: [connectionOf({ id: 'kafka-a', name: '消息', dialect: 'kafka', generation: undefined, live: false })],
    loginOutcome: async () => {
      entered.resolve()
      await gate.promise
      control.connections[0].live = true
      control.connections[0].generation = 'gen-k'
    },
  })
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools], v1: false, plans: { [OWNER]: plan } })

  // Act
  const pending = surface.invoke('db_read', { kind: 'topic', name: 'order-events', partition: 0, from: 'BEGINNING' })
  await entered.promise
  plan.revision += 1
  gate.resolve()
  const receipt = await pending

  // Assert
  assert.equal(receipt.code, 'PLAN_CHANGED', JSON.stringify(receipt))
  assert.equal(times(control, 'executeText'), 0, 'G05b：Kafka 读取零派发')
  assert.equal(times(control, 'updateExecutionDocument'), 0, 'G05b：文档零更新')
})

test('should run the write exactly once when the plan is unchanged during approval', async t => {
  // Arrange
  const entered = deferred()
  const gate = deferred()
  const chain = await realChain(t, {
    planFor: realPlan,
    approvals: () => async () => { entered.resolve(); await gate.promise },
  })

  // Act
  const pending = chain.surface.invoke('db_execute', {
    kind: 'command',
    command: "UPDATE records SET note='x' WHERE id=1",
    schema: 'app',
    connectionId: chain.connection.id,
    generation: chain.connection.generation,
  })
  await entered.promise
  gate.resolve()
  const receipt = await pending

  // Assert
  assert.equal(receipt.ok, true, JSON.stringify(receipt))
  assert.equal(workerQueries(chain.marker).length, 1, 'G11：审批通过后正常写入一次')
})

test('should keep the original execution semantics when no workset plan is provided', async () => {
  // Arrange
  const { control, surface } = controlledSurface({
    connections: [connectionOf({ id: 'sql-a', name: '订单库', generation: 'gen-a', database: 'order_db' })],
  })

  // Act
  const receipt = await surface.invoke('db_read', { kind: 'table', name: 'orders', limit: 10, connectionId: 'sql-a' })

  // Assert
  assert.equal(receipt.ok, true, JSON.stringify(receipt))
  assert.equal(times(control, 'runSharedQuery'), 1, 'G12：无方案时照原语义派发一次')
  assert.equal(receipt.applied, undefined, 'G12：无方案不得追加工作集字段')
})
