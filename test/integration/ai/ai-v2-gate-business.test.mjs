import test from 'node:test'
import assert from 'node:assert/strict'
import { Worker } from 'node:worker_threads'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { OWNER, createControlledService, createSurface, connectionOf, createMixedWorksetSurface, traceInvocation, mixedWorksetFixture } from '../../support/ai-harness.mjs'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
import { connectionInput } from '../../support/connection.mjs'
import { withEnv } from '../../support/with-env.mjs'
import { ConnectionService } from '../../../src/host/connection-service.ts'
import { ExecutionStore } from '../../../src/host/execution-store.ts'
import { registerV2CandidateTools } from '../../../src/host/ai-tools-v2.ts'
import { WorksetPreparer } from '../../../src/host/workset-prepare.ts'
import { createWriteApprover } from '../../../src/host/write-approval.ts'
import { nacosModule } from '../../../src/host/data-sources/nacos/module.ts'
import { waitForCondition } from '../../support/wait-for.mjs'

// ---- ai-v2-gate-business.test.mjs ----
{
/**
 * 门禁五 · 真实业务层组合测试（C 层，永久门禁）。
 *
 * 层级口径（不得混用）：
 * - A：纯参数、纯函数、方案计算；
 * - B：真实候选注册 + 受控服务（门禁二、四用的层级）；
 * - C：**真实 ConnectionService / NacosService / 审批处理 + 受控 Worker**——本文件。
 *
 * SQL/Kafka/Redis 走真实连接与 Worker 打点文件，Nacos 用真实 `module.native` 端口，
 * 审批用真实 `createWriteApprover`。v1 的 `ai-v2-approval-chain.test.mjs` 保持原样，
 * 这里补的是 v2 注册链——不能用 v1 审批通过反推 v2 也通过。
 */

function deferred() {
  let resolve
  const promise = new Promise(ok => { resolve = ok })
  return { promise, resolve }
}

const workerUrl = new URL('../../fixtures/sql-operation-worker.mjs', import.meta.url)

function sent(file) {
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
}

/** Worker 实际收到的业务请求：连接握手不计入。 */
const dispatchedAs = (file, action) => sent(file).filter(record => record.action === action)

/** 真实链路：ConnectionService + 受控 Worker + v2 候选注册（方案对象由用例自己持有）。 */
async function realChain(t, { dialects = ['mysql'], buildPlan, approvals, connectionExtras = {} } = {}) {
  const directory = temporaryDirectory(t, 'gate-business-')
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
  const connections = {}
  for (const dialect of dialects) {
    const connection = await service.open(connectionInput({ dialect, name: dialect, ...connectionExtras }), false)
    const document = service.getExecutionDocument(connection.id)
    service.controlExecutionDocument(connection.id, 'ai', undefined, connection.generation, document.revision)
    connections[dialect] = connection
  }
  const plan = buildPlan === undefined ? undefined : buildPlan(connections)
  const surface = createSurface({
    service,
    executions: store,
    extras: [registerV2CandidateTools],
    ...(approvals === undefined ? {} : { approvals }),
    ...(plan === undefined ? {} : { plans: { [OWNER]: plan } }),
  })
  return { service, store, marker, connections, surface, plan }
}

/** 真实审批处理：verdict 决定放行/拒绝，等待期间用可控 Promise 挂起。 */
function realApproval(verdict) {
  const entered = deferred()
  const gate = deferred()
  const approval = {
    async request() {
      entered.resolve()
      await gate.promise
      return verdict
    },
  }
  return {
    entered,
    gate,
    approvals: execution => createWriteApprover({ approval }, execution, { enabled: true, toolName: 'db_execute' }),
  }
}

/* ------------------------------------------------------------------ *
 * 1 SQL：省略 limit 后的实际有效上限
 * ------------------------------------------------------------------ */

test('should cap an omitted SQL read limit at the plan value inside the real worker', async t => {
  // Arrange：方案默认 schema=app、limit=50，调用方完全不传 limit。
  const chain = await realChain(t, {
    buildPlan: () => ({
      sessionId: OWNER,
      revision: 2,
      fields: { schema: 'app', limit: 50 },
    }),
  })

  // Act
  const receipt = await chain.surface.invoke('db_read', { kind: 'table', name: 'records' })

  // Assert：回执说的行数与 Worker 收到的行数必须一致。
  assert.notEqual(receipt.ok, false, JSON.stringify(receipt))
  assert.deepEqual(receipt.applied, { requestedLimit: null, effectiveLimit: 50, limitCap: 50, reason: 'WORKSET_LIMIT' })
  const queries = dispatchedAs(chain.marker, 'query')
  assert.equal(queries.length, 1, '只派发一次查询')
  assert.equal(queries[0].input.limit, 50, 'Worker 收到的 limit 必须是实际有效上限')
  assert.match(queries[0].input.sql, /LIMIT 50 OFFSET 0/)
})

/* ------------------------------------------------------------------ *
 * 2 SQL：审批等待期间审批拒绝 / 审批通过
 * ------------------------------------------------------------------ */

function sqlWritePlan() {
  return {
    sessionId: OWNER,
    revision: 3,
    fields: { schema: 'app' },
  }
}

function sqlWriteCommand(connection) {
  return {
    kind: 'command',
    command: "UPDATE records SET note='x' WHERE id=1",
    schema: 'app',
    connectionId: connection.id,
    generation: connection.generation,
  }
}

test('should let the real approver allow exactly one SQL write through the v2 registration chain', async t => {
  // Arrange
  const approval = realApproval('allowed-once')
  const chain = await realChain(t, { approvals: approval.approvals, buildPlan: sqlWritePlan })

  // Act
  const pending = chain.surface.invoke('db_execute', sqlWriteCommand(chain.connections.mysql))
  await approval.entered.promise
  approval.gate.resolve()
  const receipt = await pending

  // Assert
  assert.notEqual(receipt.ok, false, JSON.stringify(receipt))
  assert.equal(dispatchedAs(chain.marker, 'query').length, 1, '批准后真实写入一次')
})

test('should deny the v2 write and keep the worker idle when the real approver rejects', async t => {
  // Arrange
  const approval = realApproval('rejected')
  const chain = await realChain(t, { approvals: approval.approvals, buildPlan: sqlWritePlan })

  // Act
  const pending = chain.surface.invoke('db_execute', sqlWriteCommand(chain.connections.mysql))
  await approval.entered.promise
  approval.gate.resolve()
  const receipt = await pending

  // Assert
  assert.equal(receipt.ok, false, JSON.stringify(receipt))
  assert.equal(receipt.category, 'permission-denied', JSON.stringify(receipt))
  assert.equal(receipt.effect, 'none')
  assert.equal(dispatchedAs(chain.marker, 'query').length, 0, '拒绝后 Worker 零写请求')
})

/* ------------------------------------------------------------------ *
 * 4 Kafka：专属操作登录失败与派发前复核
 * ------------------------------------------------------------------ */

test('should report the real kafka login failure with the resolved target and zero dispatch', async t => {
  // Arrange：驱动进程无法启动，登录必然失败；连接先按导入登记（离线）。
  const directory = temporaryDirectory(t, 'gate-business-kafka-')
  const store = new ExecutionStore(directory)
  const service = new ConnectionService(() => true, directory, undefined, undefined, store, undefined, () => {
    throw new Error('无法启动驱动进程。')
  })
  t.after(async () => { await service.dispose(); await store.dispose() })
  const imported = service.importConnections([{ name: '消息', dialect: 'kafka', brokers: ['localhost:9092'], environment: 'sit' }])
  const id = imported.created[0].id
  const plan = { sessionId: OWNER, revision: 2, fields: { limit: 10 } }
  const surface = createSurface({ service, executions: store, extras: [registerV2CandidateTools], plans: { [OWNER]: plan } })

  // Act
  const receipt = await surface.invoke('kafka_produce', { topic: 'order-events', value: 'v', connectionId: id })

  // Assert：目标归属与「未派发」必须同时成立。
  assert.equal(receipt.ok, false, JSON.stringify(receipt))
  assert.equal(receipt.phase, 'check')
  assert.equal(receipt.effect, 'none')
  assert.equal(receipt.target?.connectionId, id, '登录失败也必须保留已解析目标')
  assert.equal(receipt.target?.dialect, 'kafka')
  assert.equal(service.list()[0].live, false, '登录失败不得把连接标记为在线')
})

test('should publish exactly once when the plan stays unchanged through the exclusive approval', async t => {
  // Arrange
  const approval = realApproval('allowed-once')
  const chain = await realChain(t, {
    dialects: ['kafka'],
    approvals: approval.approvals,
    buildPlan: () => ({
      sessionId: OWNER,
      revision: 3,
      fields: { limit: 10 },
    }),
    connectionExtras: { brokers: ['localhost:9092'] },
  })

  // Act
  const pending = chain.surface.invoke('kafka_produce', { topic: 'order-events', value: 'v', connectionId: chain.connections.kafka.id })
  await approval.entered.promise
  approval.gate.resolve()
  const receipt = await pending

  // Assert
  assert.notEqual(receipt.ok, false, JSON.stringify(receipt))
  assert.equal(dispatchedAs(chain.marker, 'kafka-produce').length, 1, '批准后只发布一次')
})

/* ------------------------------------------------------------------ *
 * 5 Nacos：preview / publish / delete（真实 module.native 端口）
 * ------------------------------------------------------------------ */

function nacosPort({ onRead }) {
  const control = createControlledService({
    connections: [connectionOf({ id: 'nacos-a', name: '配置', dialect: 'nacos', generation: 'gen-n' })],
  })
  const executions = new ExecutionStore(undefined, 'async')
  const port = nacosModule.native({ executions })
  const log = []
  const writes = []
  const dispatch = async (action, body, _signal, hooks) => {
    hooks?.onDispatched?.()
    log.push({ action, body })
    if (action === 'nacos-config') return onRead(body)
    if (action === 'nacos-write') { writes.push(body); return { ok: true } }
    return { ok: true }
  }
  const service = {
    ...control.service,
    sourceNative: request => port.request({
      ...request,
      connection: control.connections.find(item => item.id === request.connectionId),
      validate: () => request.validateExtra?.(),
      readDocument: () => ({ text: '', controller: 'ai', revision: 1 }),
      dispatch,
    }),
  }
  const plan = {
    sessionId: OWNER,
    revision: 3,
    fields: { namespaceId: 'dev', group: 'ORDER_GROUP', limit: 50 },
  }
  const surface = createSurface({ service, executions, extras: [registerV2CandidateTools], v1: false, plans: { [OWNER]: plan } })
  return { surface, executions, log, writes }
}

const nacosTarget = { namespaceId: 'public', group: 'DEFAULT_GROUP', dataId: 'app.properties', connectionId: 'nacos-a' }

test('should preview, publish and delete a Nacos config through the real port exactly once each', async () => {
  // Arrange：配置初始不存在，发布后存在且 MD5 固定。
  let exists = false
  const fixture = nacosPort({
    onRead: body => {
      if (!exists) throw Object.assign(new Error('配置不存在。'), { category: 'not-found' })
      return { text: 'a=1', md5: 'md5-1', namespaceId: body?.namespaceId, group: body?.group, dataId: body?.dataId }
    },
  })

  const reads = () => fixture.log.filter(item => item.action === 'nacos-config').length
  const checkpoints = []
  const step = label => checkpoints.push({ label, reads: reads(), writes: fixture.writes.length })

  // Act + Assert：preview 只读基线，不写。
  const preview = await fixture.surface.invoke('nacos_config_write', { ...nacosTarget, action: 'preview', kind: 'create', type: 'properties', content: 'a=1' })
  step('preview')
  assert.equal(typeof preview.previewToken, 'string', JSON.stringify(preview))
  assert.equal(preview.expectedMd5, '', '新增的基线 MD5 必须是空串')

  // 发布：读基线一次 + 写一次。
  const publish = await fixture.surface.invoke('nacos_config_write', {
    ...nacosTarget, action: 'publish', kind: 'create', type: 'properties', content: 'a=1',
    expectedMd5: preview.expectedMd5, previewToken: preview.previewToken,
  })
  step('publish')
  assert.notEqual(publish.ok, false, JSON.stringify(publish))
  assert.equal(publish.executionStatus, 'succeeded')
  exists = true

  // 删除：先按真实 MD5 预览，再按令牌删除一次。
  const previewDelete = await fixture.surface.invoke('nacos_config_write', { ...nacosTarget, action: 'preview', kind: 'delete', expectedMd5: 'md5-1' })
  step('preview-delete')
  assert.equal(typeof previewDelete.previewToken, 'string', JSON.stringify(previewDelete))
  const removed = await fixture.surface.invoke('nacos_config_write', {
    ...nacosTarget, action: 'delete', expectedMd5: 'md5-1', previewToken: previewDelete.previewToken,
  })
  step('delete')
  assert.notEqual(removed.ok, false, JSON.stringify(removed))

  // 基线读取与最终写入分开计量：每步各读一次基线，只有 publish/delete 才写。
  assert.deepEqual(checkpoints, [
    { label: 'preview', reads: 1, writes: 0 },
    { label: 'publish', reads: 2, writes: 1 },
    { label: 'preview-delete', reads: 3, writes: 1 },
    { label: 'delete', reads: 4, writes: 2 },
  ])
  assert.equal(fixture.writes[0].kind, 'create')
  assert.equal(fixture.writes[0].content, 'a=1')
  assert.equal(fixture.writes[1].kind, 'delete')
  await fixture.executions.dispose()
})

/* ------------------------------------------------------------------ *
 * 6 前台与预热同对象的 Worker 派发次数
 * ------------------------------------------------------------------ */

test('should dispatch the same object to the real worker once when the foreground read races the warm', async t => {
  // Arrange：真实 ConnectionService + database-worker 打点文件。
  const directory = temporaryDirectory(t, 'gate-business-cache-')
  const dispatchLog = join(directory, 'worker-dispatch.log')
  withEnv(t, { DSH_DB_WORKER_DISPATCH_LOG: dispatchLog })
  const workerUrlOf = pathToFileURL(join(process.cwd(), 'test/fixtures/database-worker.mjs'))
  const store = new ExecutionStore(directory)
  const service = new ConnectionService(() => true, directory, workerUrlOf, undefined, store)
  const preparer = new WorksetPreparer(service)
  t.after(async () => {
    preparer.dispose()
    await service.dispose()
    await store.dispose()
  })
  const connection = await service.open(connectionInput({ name: '缓存库', database: 'app' }), false)
  let serviceCalls = 0
  const execute = service.executeCatalogTool.bind(service)
  service.executeCatalogTool = async (...args) => { serviceCalls += 1; return execute(...args) }
  const workerCatalogs = () => sent(dispatchLog).filter(record => record.action === 'catalog').length

  // 参照：同一连接上单次冷读取会派发几次。
  const base = workerCatalogs()
  await service.executeCatalogTool('conversation-a', connection.id, connection.generation, { kind: 'table', table: 'cold', schema: 'app' })
  const perRead = workerCatalogs() - base
  // 阳性对照：打点整体失效时两边都是 0，后面的相等断言会永远通过。
  assert.ok(perRead > 0, '冷读取必须真实派发至少一次，否则去重结论无意义')

  // Act：预热与前台读同一对象。
  const racing = workerCatalogs()
  const warm = preparer.prepare({ sessionId: 's1', revision: 1, warm: true, targets: [{ id: connection.id, schema: 'app', tables: ['records'] }] })
  const foreground = service.executeCatalogTool('conversation-a', connection.id, connection.generation, { kind: 'table', table: 'records', schema: 'app' })
  const [warmResult, foregroundResult] = await Promise.all([warm, foreground])

  // Assert：服务层两次调用，Worker 只真实派发一次同对象请求。
  assert.equal(warmResult.results[0].status, 'ready')
  assert.equal(warmResult.results[0].remote, 'verified')
  assert.notEqual(foregroundResult.ok, false)
  assert.equal(serviceCalls, 3, '服务层：参照 1 次 + 预热 1 次 + 前台 1 次')
  assert.equal(workerCatalogs() - racing, perRead, '同代次同对象只真实派发一次')
})
}

// ---- ai-v2-gate-dispatch-guard.test.mjs ----
{
/**
 * 门禁五 · 派发前方案复核贯穿全部入口（永久门禁）。
 *
 * 与 `ai-v2-gate-async` 的分工：那边证明「等待期间变化后不再派发」，
 * 这里证明 Redis 命令、Redis 读取、SQL 目录读取、表结构第二段请求也走同一条复核。
 *
 * 验收口径是**Worker 实际收到的业务请求数**（fixture 的 marker 文件），
 * 不是 AI 工具入口调用次数：入口返回成功与否不能证明命令没发出去。
 */

const WORKERS = {
  text: new URL('../../fixtures/sql-operation-worker.mjs', import.meta.url),
  catalog: new URL('../../fixtures/sql-catalog-worker.mjs', import.meta.url),
  redis: new URL('../../fixtures/redis-queue-worker.mjs', import.meta.url),
  kafka: new URL('../../fixtures/kafka-queue-worker.mjs', import.meta.url),
}

const CONNECTIONS = {
  text: () => connectionInput({ dialect: 'mysql' }),
  catalog: () => connectionInput({ dialect: 'mysql' }),
  redis: () => connectionInput({ dialect: 'redis', database: '4', port: 6379, environment: 'sit' }),
  kafka: () => ({ dialect: 'kafka', name: 'fixture', brokers: ['127.0.0.1:9092'], tls: false, saslMechanism: 'none', environment: 'sit' }),
}

const FAMILY = { text: 'sql', catalog: 'sql', redis: 'redis', kafka: 'kafka' }

/** 真实链路：真实 ConnectionService + 真实 Worker，方案是唯一替身。 */
async function chain(t, kind) {
  const directory = temporaryDirectory(t, `dispatch-guard-${kind}-`)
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
    targets: [{ id: connection.id, name: connection.name, family: FAMILY[kind], ...(kind === 'text' ? { schema: 'app' } : {}) }],
    limits: { readRows: 200 },
  }
  const surface = createSurface({ service, executions: store, extras: [registerV2CandidateTools], plans: { [OWNER]: plan } })
  /** Worker 实际收到的业务请求（fixture 只在收到真实业务请求时写 marker）。 */
  const workerCalls = () => existsSync(marker)
    ? readFileSync(marker, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
    : []
  const release = () => { for (const worker of workers) try { worker.postMessage({ fixtureRelease: true }) } catch { /* 旧代次已退出 */ } }
  return { service, surface, connection, plan, workerCalls, release, marker }
}

const waitFor = check => waitForCondition(check, { timeoutMs: 5000, message: 'worker marker deadline' })

/* ------------------------------------------------------------------ *
 * 表结构第二段请求（列 → 索引）
 * ------------------------------------------------------------------ */

test('should not send the index request when the plan changes after the columns were read', async t => {
  // Arrange：worker 收到第一段（table/列）后挂住，等它被记录再从外部换版。
  const { service, surface, plan, connection, workerCalls, release } = await chain(t, 'catalog')

  // Act
  const pending = surface.invoke('db_describe', { kind: 'table', name: 'BLOCK', schema: 'app', detail: 'full', connectionId: connection.id })
  await waitFor(() => workerCalls().length >= 1)
  plan.revision += 1
  release()
  const receipt = await pending

  // Assert：第一段已经发出（无法撤回），第二段必须被复核拦下。
  assert.equal(receipt.ok, false, JSON.stringify(receipt))
  assert.equal(receipt.code, 'PLAN_CHANGED', JSON.stringify(receipt))
  const calls = workerCalls()
  assert.equal(calls.length, 1, `换版后不得再发第二段请求：${JSON.stringify(calls.map(call => call.input?.kind))}`)
  assert.equal(calls[0].input?.kind, 'table', '第一段只能是列读取')
})

/* ------------------------------------------------------------------ *
 * 正常路径
 * ------------------------------------------------------------------ */

test('should dispatch exactly once when the plan stays the same', async t => {
  // Arrange
  const { service, surface, connection, workerCalls } = await chain(t, 'redis')

  // Act
  const receipt = await surface.invoke('db_execute', { kind: 'redis', command: 'SET a b', connectionId: connection.id })

  // Assert
  assert.notEqual(receipt.ok, false, JSON.stringify(receipt))
  assert.equal(workerCalls().length, 1, '方案未变化时必须正常派发一次')
})

test('should behave as before without a workset plan', async t => {
  // Arrange：没有任何方案（v1 行为）。
  const directory = temporaryDirectory(t, 'dispatch-guard-noplan-')
  const marker = join(directory, 'dispatch.jsonl')
  const store = new ExecutionStore(directory)
  const workers = []
  const service = new ConnectionService(() => true, directory, undefined, undefined, store, undefined, () => {
    const worker = new Worker(WORKERS.redis, { workerData: { marker } })
    workers.push(worker)
    return worker
  })
  t.after(async () => {
    await service.dispose()
    await store.dispose()
    for (const worker of workers) try { worker.terminate() } catch { /* 已退出 */ }
  })
  const connection = await service.open(connectionInput({ dialect: 'redis', database: '4', port: 6379, environment: 'sit' }), false)
  const surface = createSurface({ service, executions: store, extras: [registerV2CandidateTools] })

  // Act
  const receipt = await surface.invoke('db_execute', { kind: 'redis', command: 'SET a b', connectionId: connection.id })

  // Assert
  assert.notEqual(receipt.ok, false, JSON.stringify(receipt))
  const calls = existsSync(marker) ? readFileSync(marker, 'utf8').trim().split('\n').filter(Boolean) : []
  assert.equal(calls.length, 1, '无方案时保持原行为：正常派发一次')
})
}

// ---- ai-v2-gate-dispatch.test.mjs ----
{
/**
 * 门禁二 · 工作集派发一致性（永久门禁）。
 *
 * 目标：统一混合工作集（SQL/Redis/Kafka/Nacos）下，每条受测调用都要留下完整事实：
 * 原始请求、方案 revision、解析后的 connectionId、实际 generation、默认参数、有效上限、
 * 登录次数、审批次数、文档更新次数、业务派发次数、实际请求参数、最终回执。
 *
 * 全部走真实候选注册 + 受控服务：目标解析、方案收窄、登录、审批、统一回执都是真实现，
 * 只有 ConnectionService 是替身，因此「实际派发参数」是实测而非推断。
 */

/** 一次受测调用的期望事实：只写与「是否落到正确目标与参数」有关的字段。 */
const CASES = [
  {
    id: 'D01',
    tool: 'db_read',
    args: { kind: 'table', name: 'orders', target: '订单数据库', environment: 'sit' },
    expect: {
      connectionId: 'sql-a', generation: 'gen-sql-a', effectiveCap: 50, effectiveLimit: 50,
      actual: { method: 'runSharedQuery', schema: 'order_db', limit: 50 },
      logins: 0, approvals: 0, documents: 0, business: 1,
    },
  },
  {
    id: 'D02',
    tool: 'db_read',
    args: { kind: 'table', name: 'orders', target: '订单数据库', environment: 'uat' },
    expect: {
      connectionId: 'sql-b', generation: 'gen-sql-b', effectiveCap: 50, effectiveLimit: 50,
      actual: { method: 'runSharedQuery', schema: 'order_uat', limit: 50 },
      logins: 0, approvals: 0, documents: 0, business: 1,
    },
  },
  {
    id: 'D03',
    tool: 'db_list',
    args: { kind: 'table', target: '订单数据库', environment: 'sit' },
    expect: {
      connectionId: 'sql-a', generation: 'gen-sql-a',
      actual: { method: 'executeCatalogTool', input: { kind: 'tables', schema: 'order_db', offset: 0 } },
      logins: 0, approvals: 0, documents: 0, business: 1,
    },
  },
  {
    id: 'D04',
    tool: 'db_describe',
    args: { kind: 'table', name: 'orders', target: '订单数据库', environment: 'sit' },
    expect: {
      connectionId: 'sql-a', generation: 'gen-sql-a',
      actual: { method: 'executeCatalogTool', input: { kind: 'table', schema: 'order_db', table: 'orders' } },
      logins: 0, approvals: 0, documents: 0, business: 1,
    },
  },
  {
    id: 'D05',
    tool: 'db_read',
    args: { kind: 'key', name: 'order:1' },
    expect: {
      connectionId: 'redis-a', generation: 'gen-redis-a',
      actual: { method: 'executeRedisReadTool', operation: 'redis_value', input: { operation: 'read', key: 'order:1', cursor: '0' } },
      logins: 0, approvals: 0, documents: 0, business: 1,
    },
  },
  {
    id: 'D06',
    tool: 'db_list',
    args: { kind: 'key' },
    expect: {
      connectionId: 'redis-a', generation: 'gen-redis-a',
      actual: { method: 'executeRedisReadTool', operation: 'redis_keys', input: { cursor: '0', match: '*' } },
      logins: 0, approvals: 0, documents: 0, business: 1,
    },
  },
  {
    id: 'D07',
    tool: 'db_read',
    args: { kind: 'topic', name: 'order-events', partition: 0, from: 'BEGINNING' },
    expect: {
      connectionId: 'kafka-a', generation: 'gen-kafka-a', effectiveLimit: 20,
      actual: { method: 'executeText', text: 'PEEK "order-events" PARTITION 0 FROM BEGINNING LIMIT 20' },
      logins: 0, approvals: 0, documents: 1, business: 2,
    },
  },
  {
    id: 'D08',
    tool: 'db_read',
    args: { kind: 'config', name: 'app.yaml' },
    expect: {
      connectionId: 'nacos-a', generation: 'gen-nacos-a',
      actual: { method: 'sourceNative', action: 'nacos-config', input: { namespaceId: 'dev', group: 'ORDER_GROUP', dataId: 'app.yaml' } },
      logins: 0, approvals: 0, documents: 0, business: 1,
    },
  },
  {
    id: 'D09',
    tool: 'db_execute',
    args: { kind: 'redis', command: 'GET order:1', connectionId: 'redis-a' },
    expect: {
      connectionId: 'redis-a', generation: 'gen-redis-a',
      actual: { method: 'executeText', text: 'GET order:1' },
      logins: 0, approvals: 1, documents: 1, business: 2,
    },
  },
  {
    id: 'D10',
    tool: 'kafka_produce',
    args: { topic: 'order-events', value: 'v', connectionId: 'kafka-a' },
    expect: {
      connectionId: 'kafka-a', generation: 'gen-kafka-a',
      actual: { method: 'executeText', text: 'PRODUCE {"topic":"order-events","value":"v"}' },
      logins: 0, approvals: 1, documents: 1, business: 2,
    },
  },
  {
    id: 'D11',
    tool: 'nacos_config_write',
    args: { action: 'preview', kind: 'create', namespaceId: 'public', group: 'G', dataId: 'app', content: 'a=1', connectionId: 'nacos-a' },
    expect: {
      connectionId: 'nacos-a', generation: 'gen-nacos-a',
      actual: { method: 'sourceNative', action: 'nacos-preview', input: { namespaceId: 'public', group: 'G', dataId: 'app', kind: 'create', content: 'a=1' } },
      logins: 0, approvals: 0, documents: 0, business: 1,
    },
  },
]

function fixtureSurface() {
  const approvals = []
  const built = createMixedWorksetSurface({ approvals: () => async request => { approvals.push(request) } })
  return { ...built, approvals }
}

/** 逐字段核对：期望值是「实际字段的子集」，避免把无关字段（如 offset 的包装）当契约。 */
function assertSubset(actual, expected, label) {
  for (const [key, value] of Object.entries(expected)) {
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      assertSubset(actual?.[key], value, `${label}.${key}`)
      continue
    }
    assert.deepEqual(actual?.[key], value, `${label}.${key} 与期望不符`)
  }
}

test('should dispatch every workset case to the resolved target with plan defaults applied', async () => {
  for (const row of CASES) {
    // Arrange
    const { control, surface, plan, approvals } = fixtureSurface()
    const revision = plan.revision

    // Act
    const trace = await traceInvocation({ surface, control, plan, tool: row.tool, args: row.args, approvals })

    // Assert：原始请求与方案快照必须原样留痕。
    assert.deepEqual(trace.request, { tool: row.tool, args: row.args }, `${row.id} 原始请求未留痕`)
    assert.equal(trace.revision, revision, `${row.id} 记录的不是当前方案 revision`)
    assert.equal(trace.connectionId, row.expect.connectionId, `${row.id} 解析到了错误的目标`)
    assert.equal(trace.generation, row.expect.generation, `${row.id} 使用的不是实际 generation`)
    assertSubset(trace.actual, row.expect.actual, `${row.id} 实际请求参数`)
    assert.equal(trace.logins, row.expect.logins, `${row.id} 登录次数`)
    assert.equal(trace.approvals, row.expect.approvals, `${row.id} 审批次数`)
    assert.equal(trace.documentUpdates, row.expect.documents, `${row.id} 文档更新次数`)
    assert.equal(trace.businessCount, row.expect.business, `${row.id} 业务派发次数`)
    assert.notEqual(trace.receipt.ok, false, `${row.id} 回执失败：${JSON.stringify(trace.receipt)}`)
    // 有效上限必须存在且不越过来源上限，且所有派发都落在同一目标上。
    if (row.expect.effectiveCap !== undefined) assert.equal(trace.effectiveCap, row.expect.effectiveCap, `${row.id} 有效上限`)
    if (row.expect.effectiveLimit !== undefined) assert.equal(trace.effectiveLimit, row.expect.effectiveLimit, `${row.id} 有效行数`)
    for (const call of trace.dispatched) {
      if (call.connectionId !== undefined) assert.equal(call.connectionId, row.expect.connectionId, `${row.id} 有派发落到别的连接`)
    }
  }
})

test('should report the applied limit only where the source actually limits rows', async () => {
  const { control, surface, plan, approvals } = fixtureSurface()

  const sql = await traceInvocation({ surface, control, plan, tool: 'db_read', args: { kind: 'table', name: 'orders', target: '订单数据库', environment: 'sit' }, approvals })
  const redis = await traceInvocation({ surface, control, plan, tool: 'db_read', args: { kind: 'key', name: 'order:1' }, approvals })
  const kafka = await traceInvocation({ surface, control, plan, tool: 'db_read', args: { kind: 'topic', name: 'order-events', partition: 0, from: 'BEGINNING' }, approvals })
  const nacos = await traceInvocation({ surface, control, plan, tool: 'db_read', args: { kind: 'config', name: 'app.yaml' }, approvals })

  assert.deepEqual(sql.receipt.applied, { requestedLimit: null, effectiveLimit: 50, limitCap: 50, reason: 'WORKSET_LIMIT' })
  assert.equal(redis.receipt.applied, undefined, 'Redis 没有 limit 语义，不得回 applied')
  assert.equal(nacos.receipt.applied, undefined, 'Nacos 没有 limit 语义，不得回 applied')
  // Kafka 仍沿用来源分页语义（complete/hasMore/next），但必须声明实际条数与上限。
  assert.deepEqual(kafka.receipt.applied, { requestedLimit: null, effectiveLimit: 20, limitCap: 50, reason: 'WORKSET_LIMIT' })
  assert.equal(kafka.effectiveLimit, 20, 'Kafka 的实际条数只能从 PEEK 文本核对')
})

test('should keep independent dispatch semantics when no workset plan exists', async () => {
  // Arrange：同样的连接表，但不挂方案提供器。
  const fixture = mixedWorksetFixture()
  const control = createControlledService({ connections: fixture.connections })
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools], v1: false })

  // Act
  const trace = await traceInvocation({ surface, control, tool: 'db_read', args: { kind: 'table', name: 'orders', connectionId: 'sql-a' } })

  // Assert
  assert.equal(trace.revision, undefined, '无方案时不得记录 revision')
  assert.equal(trace.connectionId, 'sql-a')
  assert.equal(trace.receipt.applied, undefined, '无方案不得追加工作集字段')
  assert.equal(trace.actual.schema, 'order_db', '无方案时 schema 回到连接默认库')
  assert.equal(trace.actual.limit, 500, '无方案时用来源默认值')
  assert.equal(trace.businessCount, 1)
  assert.equal(trace.logins, 0)
})

test('should keep the plan from restricting the source family', async () => {
  // Arrange：方案条目只有一个 fields 记录，本地同时有 SQL 与 Redis 连接。
  const { control, surface, plan, approvals } = fixtureSurface()

  // Act：请求 Redis Key（方案字段是为 SQL/Nacos 写的）
  const trace = await traceInvocation({ surface, control, plan, tool: 'db_read', args: { kind: 'key', name: 'order:1' }, approvals })

  // Assert：方案不限定连接与来源，Redis 读取照常派发。
  assert.notEqual(trace.receipt.ok, false, JSON.stringify(trace.receipt))
  assert.equal(trace.connectionId, 'redis-a')
  assert.equal(trace.businessCount, 1)
})
}
