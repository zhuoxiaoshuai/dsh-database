/**
 * 等待期间方案复核矩阵：WAIT_POINT × SOURCE。
 *
 * 覆盖登录等待 / 审批等待 / 派发队列等待三类等待位置，按运行时分成两组：
 * - 受控服务（controlled surface）：目标解析、登录、方案收窄、统一失败信封都是真实现，
 *   业务请求只记录在受控服务的派发日志里；
 * - 真实 Worker 链路（real worker chain）：真实 ConnectionService + 真实 Worker，
 *   用 Worker 打点文件统计驱动实际收到的请求，断言口径是 Worker 实际收到的业务请求数，
 *   不是 AI 工具入口调用次数。
 *
 * 所有挂起都用可控 Promise：先等 `entered`，再注入变化，最后放行；禁止用 `setTimeout` 猜时机。
 * 行为不同的契约行（两段式 describe、预热/取消/复用、连接重连、Nacos 基线读取、无方案原行为）
 * 保留在各自原文件，不在本矩阵内折叠。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { Worker } from 'node:worker_threads'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { OWNER, createControlledService, createSurface, connectionOf } from '../../support/ai-harness.mjs'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
import { connectionInput } from '../../support/connection.mjs'
import { ConnectionService } from '../../../src/host/connection-service.ts'
import { ExecutionStore } from '../../../src/host/execution-store.ts'
import { registerV2CandidateTools } from '../../../src/host/ai-tools-v2.ts'
import { createWriteApprover } from '../../../src/host/write-approval.ts'

function deferred() {
  let resolve
  const promise = new Promise(ok => { resolve = ok })
  return { promise, resolve }
}

/** 业务派发计数：登录是等待动作，不是业务派发。 */
const business = control => control.dispatch.filter(record => record.method !== 'ensureAiConnection')
const times = (control, method) => business(control).filter(record => record.method === method).length

/** Worker 打点文件：连接握手不计入业务请求。 */
function readMarker(file) {
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
}

/** 在真实服务的入口处挂起：验证的是「放行之后 Worker 有没有收到」，不是入口调用次数。 */
function holdMethod(target, name) {
  const entered = deferred()
  const gate = deferred()
  const previous = target[name].bind(target)
  let calls = 0
  target[name] = async (...args) => { calls += 1; entered.resolve(); await gate.promise; return previous(...args) }
  return { entered, gate, calls: () => calls, restore: () => { target[name] = previous } }
}

/* ------------------------------------------------------------------ *
 * 运行时：受控服务审批等待
 * ------------------------------------------------------------------ */

function controlledApprovalSurface({ plan, connection, approvals }) {
  const control = createControlledService({ connections: [connectionOf(connection)] })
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

/**
 * 审批等待期间方案变化的矩阵：每条用例独立挂起一条写链路，等待中换版/取消方案，
 * 断言零文档更新、零业务派发。businessMethod 是该家族写入口实际命中的业务方法。
 */
const CONTROLLED_APPROVAL_CASES = [
  {
    title: 'Redis approval: plan change keeps the worker untouched',
    connection: { id: 'redis-a', name: '缓存', dialect: 'redis', generation: 'gen-r', database: '2' },
    plan: { sessionId: OWNER, revision: 3, targets: [{ id: 'redis-a', name: '缓存', family: 'redis' }], limits: { readRows: 200 } },
    tool: 'db_execute',
    args: { kind: 'redis', command: 'SET a b', connectionId: 'redis-a' },
    businessMethod: 'executeText',
    checkSent: true,
  },
  {
    title: 'Kafka single produce approval: plan change publishes nothing',
    connection: { id: 'kafka-a', name: '消息', dialect: 'kafka', generation: 'gen-k' },
    plan: { sessionId: OWNER, revision: 3, targets: [{ id: 'kafka-a', name: '消息', family: 'kafka' }], limits: { readRows: 10 } },
    tool: 'kafka_produce',
    args: { topic: 'order-events', value: 'payload', connectionId: 'kafka-a' },
    businessMethod: 'executeText',
    checkOk: true,
  },
  {
    title: 'Kafka batch produce approval: plan change publishes nothing',
    connection: { id: 'kafka-a', name: '消息', dialect: 'kafka', generation: 'gen-k' },
    plan: { sessionId: OWNER, revision: 3, fields: { limit: 10 } },
    tool: 'kafka_produce',
    args: { topic: 'order-events', messages: [{ value: 'a' }, { value: 'b' }], connectionId: 'kafka-a' },
    businessMethod: 'executeText',
  },
  {
    title: 'Nacos publish approval: plan change submits nothing',
    connection: { id: 'nacos-a', name: '配置', dialect: 'nacos', generation: 'gen-n' },
    plan: { sessionId: OWNER, revision: 3, targets: [{ id: 'nacos-a', name: '配置', family: 'nacos' }], limits: { readRows: 50 } },
    tool: 'nacos_config_write',
    args: { action: 'publish', kind: 'update', namespaceId: 'public', group: 'G', dataId: 'd', content: 'a: 1', expectedMd5: 'md5-1', previewToken: 'token-1', connectionId: 'nacos-a' },
    businessMethod: 'sourceNative',
  },
  {
    title: 'Nacos delete approval: plan disappears and deletes nothing',
    connection: { id: 'nacos-a', name: '配置', dialect: 'nacos', generation: 'gen-n' },
    plan: { sessionId: OWNER, revision: 3, targets: [{ id: 'nacos-a', name: '配置', family: 'nacos' }], limits: { readRows: 50 } },
    dropPlan: true,
    tool: 'nacos_config_write',
    args: { action: 'delete', namespaceId: 'public', group: 'G', dataId: 'd', expectedMd5: 'md5-1', previewToken: 'token-1', connectionId: 'nacos-a' },
    businessMethod: 'sourceNative',
  },
]

for (const c of CONTROLLED_APPROVAL_CASES) {
  test(c.title, async () => {
    // Arrange
    const entered = deferred()
    const gate = deferred()
    const { control, surface, plans } = controlledApprovalSurface({
      plan: c.plan,
      connection: c.connection,
      approvals: () => async () => { entered.resolve(); await gate.promise },
    })

    // Act
    const pending = surface.invoke(c.tool, c.args)
    await entered.promise
    if (c.dropPlan) delete plans[OWNER]
    else c.plan.revision += 1
    gate.resolve()
    const receipt = await pending

    // Assert
    assert.equal(receipt.code, 'PLAN_CHANGED', JSON.stringify(receipt))
    if (c.checkOk) assert.equal(receipt.ok, false, JSON.stringify(receipt))
    if (c.checkSent) assert.equal(receipt.attempt?.sent, false, '未派发时 attempt 必须 sent=false')
    assert.equal(times(control, 'updateExecutionDocument'), 0, '文档零更新')
    assert.equal(times(control, c.businessMethod), 0, '业务请求零派发')
  })
}

/* ------------------------------------------------------------------ *
 * 运行时：受控服务登录等待
 * ------------------------------------------------------------------ */

const CONTROLLED_LOGIN_CASES = [
  {
    title: 'SQL read: plan revision change during login dispatches nothing',
    connection: { id: 'sql-a', name: '订单库', live: false, generation: undefined, database: 'order_db' },
    markOnline: control => { control.connections[0].live = true; control.connections[0].generation = 'gen-a' },
    tool: 'db_read',
    args: { kind: 'table', name: 'orders' },
    assert: (control, receipt) => {
      assert.equal(control.state.logins, 1, '登录只尝试一次')
      assert.equal(times(control, 'runSharedQuery'), 0, '换版后不得派发 SQL')
      assert.equal(receipt.expectedRevision, 3)
      assert.equal(receipt.currentRevision, 4)
    },
  },
  {
    title: 'Kafka read: plan revision change during login delivers no message',
    connection: { id: 'kafka-a', name: '消息', dialect: 'kafka', generation: undefined, live: false },
    markOnline: control => { control.connections[0].live = true; control.connections[0].generation = 'gen-k' },
    tool: 'db_read',
    args: { kind: 'topic', name: 'order-events', partition: 0, from: 'BEGINNING' },
    assert: control => {
      assert.equal(times(control, 'executeText'), 0, 'Kafka 读取零派发')
      assert.equal(times(control, 'updateExecutionDocument'), 0, '文档零更新')
    },
  },
  {
    title: 'SQL read: plan revision change during login is not retryable and dispatches nothing',
    connection: { id: 'sql-a', name: '订单库', live: false, generation: undefined, database: 'order_db' },
    markOnline: control => { control.connections[0].live = true; control.connections[0].generation = 'gen-new' },
    tool: 'db_read',
    args: { kind: 'table', name: 'orders' },
    assert: (control, receipt) => {
      assert.equal(receipt.expectedRevision, 3)
      assert.equal(receipt.currentRevision, 4)
      assert.equal(receipt.retryable, false, '方案换版后同一参数必然再被拒，不得标记可重试')
      assert.equal(control.state.logins, 1)
      assert.equal(business(control).length, 0, '换版后业务零派发')
    },
  },
]

for (const c of CONTROLLED_LOGIN_CASES) {
  test(c.title, async () => {
    // Arrange
    const entered = deferred()
    const gate = deferred()
    const plan = { sessionId: OWNER, revision: 3, fields: { schema: 'shop', limit: 200 } }
    const control = createControlledService({
      connections: [connectionOf(c.connection)],
      loginOutcome: async () => { entered.resolve(); await gate.promise; c.markOnline(control) },
    })
    const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools], v1: false, plans: { [OWNER]: plan } })

    // Act
    const pending = surface.invoke(c.tool, c.args)
    await entered.promise
    plan.revision += 1
    gate.resolve()
    const receipt = await pending

    // Assert
    assert.equal(receipt.code, 'PLAN_CHANGED', JSON.stringify(receipt))
    c.assert(control, receipt)
  })
}

/* ------------------------------------------------------------------ *
 * 运行时：真实 Worker 链路派发等待
 * ------------------------------------------------------------------ */

const WORKERS = {
  sql: new URL('../../fixtures/sql-operation-worker.mjs', import.meta.url),
  catalog: new URL('../../fixtures/sql-catalog-worker.mjs', import.meta.url),
  redis: new URL('../../fixtures/redis-queue-worker.mjs', import.meta.url),
  kafka: new URL('../../fixtures/kafka-queue-worker.mjs', import.meta.url),
}

const CONNECTIONS = {
  sql: () => connectionInput({ dialect: 'mysql' }),
  catalog: () => connectionInput({ dialect: 'mysql' }),
  redis: () => connectionInput({ dialect: 'redis', database: '4', port: 6379, environment: 'sit' }),
  kafka: () => ({ dialect: 'kafka', name: 'fixture', brokers: ['127.0.0.1:9092'], tls: false, saslMechanism: 'none', environment: 'sit' }),
}

const FAMILY = { sql: 'sql', catalog: 'sql', redis: 'redis', kafka: 'kafka' }

/** 真实链路：真实 ConnectionService + 真实 Worker，方案是唯一替身。 */
async function realDispatchChain(t, kind) {
  const directory = temporaryDirectory(t, 'plan-change-dispatch-')
  const marker = join(directory, 'dispatch.jsonl')
  const store = new ExecutionStore(directory)
  const workers = []
  const service = new ConnectionService(() => true, directory, undefined, undefined, store, undefined, () => {
    const worker = new Worker(WORKERS[kind], { workerData: { marker } })
    workers.push(worker)
    return worker
  })
  t.after(async () => {
    await service.dispose()
    await store.dispose()
    for (const worker of workers) try { worker.terminate() } catch { /* 已退出 */ }
  })
  const connection = await service.open(CONNECTIONS[kind](), false)
  const document = service.getExecutionDocument(connection.id, connection.generation)
  service.controlExecutionDocument(connection.id, 'ai', undefined, connection.generation, document.revision)
  const plan = {
    sessionId: OWNER,
    revision: 3,
    targets: [{ id: connection.id, name: connection.name, family: FAMILY[kind], ...(kind === 'sql' ? { schema: 'app' } : {}) }],
    limits: { readRows: 200 },
  }
  const surface = createSurface({ service, executions: store, extras: [registerV2CandidateTools], plans: { [OWNER]: plan } })
  const workerCalls = () => readMarker(marker)
  return { service, surface, connection, plan, workerCalls }
}

const REAL_DISPATCH_CASES = [
  {
    title: 'Redis command: plan change while waiting for dispatch keeps the worker untouched',
    kind: 'redis',
    holdMethod: 'executeText',
    tool: 'db_execute',
    args: connection => ({ kind: 'redis', command: 'SET a b', connectionId: connection.id }),
    mutate: plan => { plan.revision += 1 },
  },
  {
    title: 'Redis command: plan drops the target while waiting and keeps the worker untouched',
    kind: 'redis',
    holdMethod: 'executeText',
    tool: 'db_execute',
    args: connection => ({ kind: 'redis', command: 'SET a c', connectionId: connection.id }),
    mutate: plan => { plan.revision += 1; plan.targets = [] },
  },
  {
    title: 'Kafka single publish: plan change while waiting keeps the worker untouched',
    kind: 'kafka',
    holdMethod: 'executeText',
    tool: 'kafka_produce',
    args: connection => ({ topic: 'demo', value: 'hello', connectionId: connection.id }),
    mutate: plan => { plan.revision += 1 },
  },
  {
    title: 'Kafka batch publish: plan change while waiting keeps the worker untouched',
    kind: 'kafka',
    holdMethod: 'executeText',
    tool: 'kafka_produce',
    args: connection => ({ topic: 'demo', messages: [{ value: 'a' }, { value: 'b' }], connectionId: connection.id }),
    mutate: plan => { plan.revision += 1 },
  },
  {
    title: 'Kafka offset change: plan cancellation while waiting keeps the worker untouched',
    kind: 'kafka',
    holdMethod: 'executeText',
    tool: 'kafka_set_group_offsets',
    args: connection => ({ groupId: 'billing', topic: 'demo', expected: { 0: null }, offsets: { 0: '10' }, connectionId: connection.id }),
    mutate: plan => { plan.revision += 1; plan.targets = [] },
  },
  {
    title: 'Redis key read: plan change while waiting keeps the worker untouched',
    kind: 'redis',
    holdMethod: 'executeRedisReadTool',
    tool: 'db_read',
    args: connection => ({ kind: 'key', name: 'fixture:key', connectionId: connection.id }),
    mutate: plan => { plan.revision += 1 },
  },
  {
    title: 'SQL catalog read: plan change while waiting keeps the worker untouched',
    kind: 'catalog',
    holdMethod: 'executeCatalogTool',
    tool: 'db_list',
    args: connection => ({ kind: 'table', schema: 'app', connectionId: connection.id }),
    mutate: plan => { plan.revision += 1 },
  },
  {
    title: 'SQL catalog fanout: plan change while waiting keeps the worker untouched',
    kind: 'catalog',
    holdMethod: 'executeCatalogTool',
    tool: 'db_list',
    args: () => ({ kind: 'table', search: 'orders', target: 'auto' }),
    mutate: plan => { plan.revision += 1 },
  },
  {
    title: 'SQL query: plan change while waiting for dispatch keeps the worker untouched',
    kind: 'sql',
    holdMethod: 'executeText',
    tool: 'db_read',
    args: connection => ({ kind: 'table', name: 'orders', limit: 10 }),
    mutate: plan => { plan.revision += 1 },
  },
]

for (const c of REAL_DISPATCH_CASES) {
  test(c.title, async t => {
    // Arrange
    const chain = await realDispatchChain(t, c.kind)
    const hold = holdMethod(chain.service, c.holdMethod)

    // Act
    const pending = chain.surface.invoke(c.tool, c.args(chain.connection))
    await hold.entered.promise
    c.mutate(chain.plan)
    hold.gate.resolve()
    const receipt = await pending

    // Assert
    assert.equal(receipt.code, 'PLAN_CHANGED', JSON.stringify(receipt))
    assert.equal(chain.workerCalls().length, 0, '排队等待期间变化后 Worker 必须零派发')
  })
}

/* ------------------------------------------------------------------ *
 * 运行时：真实 Worker 链路审批等待
 * ------------------------------------------------------------------ */

const workerUrl = new URL('../../fixtures/sql-operation-worker.mjs', import.meta.url)

/** 真实链路：ConnectionService + 受控 Worker + v2 候选注册（方案对象由用例自己持有）。 */
async function realApprovalChain(t, { dialect, plan, connectionExtras = {}, approvals }) {
  const directory = temporaryDirectory(t, 'plan-change-approval-')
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
  const connection = await service.open(connectionInput({ dialect, name: dialect, ...connectionExtras }), false)
  const document = service.getExecutionDocument(connection.id)
  service.controlExecutionDocument(connection.id, 'ai', undefined, connection.generation, document.revision)
  const surface = createSurface({
    service,
    executions: store,
    extras: [registerV2CandidateTools],
    ...(approvals === undefined ? {} : { approvals }),
    ...(plan === undefined ? {} : { plans: { [OWNER]: plan } }),
  })
  return { service, store, marker, connection, surface, plan, workers }
}

/** Worker 实际收到的业务请求：连接握手不计入打点。 */
const businessActions = (file, actions) => readMarker(file).filter(record => actions.includes(record.action))

const REAL_APPROVAL_CASES = [
  {
    title: 'SQL write approval: plan change keeps the real worker untouched',
    dialect: 'mysql',
    plan: { sessionId: OWNER, revision: 3, fields: { schema: 'app' } },
    tool: 'db_execute',
    args: connection => ({
      kind: 'command',
      command: "UPDATE records SET note='x' WHERE id=1",
      schema: 'app',
      connectionId: connection.id,
      generation: connection.generation,
    }),
    actions: ['query', 'manual-query'],
    keepDocument: true,
  },
  {
    title: 'Redis approval: plan change keeps the real worker untouched',
    dialect: 'redis',
    plan: { sessionId: OWNER, revision: 3, fields: {} },
    connectionExtras: { database: '2' },
    tool: 'db_execute',
    args: connection => ({ kind: 'redis', command: 'SET a b', connectionId: connection.id }),
    actions: ['redis-command'],
  },
  {
    title: 'Kafka exclusive write approval: plan change keeps the real worker untouched',
    dialect: 'kafka',
    plan: { sessionId: OWNER, revision: 3, fields: { limit: 10 } },
    connectionExtras: { brokers: ['localhost:9092'] },
    tool: 'kafka_produce',
    args: connection => ({ topic: 'order-events', value: 'v', connectionId: connection.id }),
    actions: ['kafka-produce'],
  },
]

for (const c of REAL_APPROVAL_CASES) {
  test(c.title, async t => {
    // Arrange
    const entered = deferred()
    const gate = deferred()
    const approval = { async request() { entered.resolve(); await gate.promise; return 'allowed-once' } }
    const chain = await realApprovalChain(t, {
      dialect: c.dialect,
      plan: c.plan,
      connectionExtras: c.connectionExtras,
      approvals: execution => createWriteApprover({ approval }, execution, { enabled: true, toolName: 'db_execute' }),
    })
    const before = chain.service.getExecutionDocument(chain.connection.id, chain.connection.generation)

    // Act
    const pending = chain.surface.invoke(c.tool, c.args(chain.connection))
    await entered.promise
    chain.plan.revision += 1
    gate.resolve()
    const receipt = await pending

    // Assert
    assert.equal(receipt.code, 'PLAN_CHANGED', JSON.stringify(receipt))
    if (c.keepDocument) {
      assert.equal(receipt.expectedRevision, 3)
      assert.equal(receipt.currentRevision, 4)
      assert.match(String(receipt.message), /工作集方案已更新/)
      assert.equal(receipt.attempt?.sent, false, '未派发时 attempt 必须 sent=false')
      const after = chain.service.getExecutionDocument(chain.connection.id, chain.connection.generation)
      assert.equal(after.revision, before.revision + 1, '审批前的展示发布保持原逻辑（只发布一次）')
      assert.equal(after.text, "UPDATE records SET note='x' WHERE id=1", '换版后不得再覆盖文档')
    }
    assert.equal(businessActions(chain.marker, c.actions).length, 0, '换版后 Worker 零业务请求')
  })
}
