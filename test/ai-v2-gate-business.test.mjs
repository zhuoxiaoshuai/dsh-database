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
import test from 'node:test'
import assert from 'node:assert/strict'
import { Worker } from 'node:worker_threads'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { OWNER, createControlledService, createSurface, connectionOf } from './helpers/ai-tool-harness.mjs'
import { connectionInput, temporaryDirectory } from './helpers.mjs'
import { ConnectionService } from '../src/host/connection-service.ts'
import { ExecutionStore } from '../src/host/execution-store.ts'
import { registerV2CandidateTools } from '../src/host/ai-tools-v2.ts'
import { WorksetPreparer } from '../src/host/workset-prepare.ts'
import { createWriteApprover } from '../src/host/write-approval.ts'
import { nacosModule } from '../src/host/data-sources/nacos/module.ts'

function deferred() {
  let resolve
  const promise = new Promise(ok => { resolve = ok })
  return { promise, resolve }
}

const workerUrl = new URL('./fixtures/sql-operation-worker.mjs', import.meta.url)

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
 * 2 SQL：审批等待期间方案换版 / 审批拒绝 / 审批通过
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

test('should keep the real worker untouched when the plan changes during SQL write approval', async t => {
  // Arrange
  const approval = realApproval('allowed-once')
  const chain = await realChain(t, { approvals: approval.approvals, buildPlan: sqlWritePlan })
  const before = chain.service.getExecutionDocument(chain.connections.mysql.id, chain.connections.mysql.generation)

  // Act
  const pending = chain.surface.invoke('db_execute', sqlWriteCommand(chain.connections.mysql))
  await approval.entered.promise
  chain.plan.revision += 1
  approval.gate.resolve()
  const receipt = await pending

  // Assert
  assert.equal(receipt.code, 'PLAN_CHANGED', JSON.stringify(receipt))
  assert.equal(receipt.attempt?.sent, false, '未派发时 attempt 必须 sent=false')
  assert.equal(dispatchedAs(chain.marker, 'query').length, 0, '换版后 Worker 零写请求')
  const after = chain.service.getExecutionDocument(chain.connections.mysql.id, chain.connections.mysql.generation)
  assert.equal(after.revision, before.revision + 1, '审批前的展示发布保持原逻辑（只发布一次）')
  assert.equal(after.text, "UPDATE records SET note='x' WHERE id=1", '换版后不得再覆盖文档')
})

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
 * 3 Redis：审批等待期间方案换版
 * ------------------------------------------------------------------ */

test('should keep the redis worker untouched when the plan changes during redis approval', async t => {
  // Arrange
  const approval = realApproval('allowed-once')
  const chain = await realChain(t, {
    dialects: ['redis'],
    approvals: approval.approvals,
    buildPlan: () => ({
      sessionId: OWNER,
      revision: 3,
      fields: {},
    }),
    connectionExtras: { database: '2' },
  })

  // Act
  const pending = chain.surface.invoke('db_execute', { kind: 'redis', command: 'SET a b', connectionId: chain.connections.redis.id })
  await approval.entered.promise
  chain.plan.revision += 1
  approval.gate.resolve()
  const receipt = await pending

  // Assert
  assert.equal(receipt.code, 'PLAN_CHANGED', JSON.stringify(receipt))
  assert.equal(dispatchedAs(chain.marker, 'redis-command').length, 0, '换版后 Redis 命令零派发')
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

test('should keep the kafka worker untouched when the plan changes during exclusive write approval', async t => {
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
  chain.plan.revision += 1
  approval.gate.resolve()
  const receipt = await pending

  // Assert
  assert.equal(receipt.code, 'PLAN_CHANGED', JSON.stringify(receipt))
  assert.equal(dispatchedAs(chain.marker, 'kafka-produce').length, 0, '换版后 Kafka 零发布')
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
  const previous = process.env.DSH_DB_WORKER_DISPATCH_LOG
  const dispatchLog = join(directory, 'worker-dispatch.log')
  process.env.DSH_DB_WORKER_DISPATCH_LOG = dispatchLog
  const workerUrlOf = pathToFileURL(join(process.cwd(), 'test/fixtures/database-worker.mjs'))
  const store = new ExecutionStore(directory)
  const service = new ConnectionService(() => true, directory, workerUrlOf, undefined, store)
  const preparer = new WorksetPreparer(service)
  t.after(async () => {
    preparer.dispose()
    await service.dispose()
    await store.dispose()
    if (previous === undefined) delete process.env.DSH_DB_WORKER_DISPATCH_LOG
    else process.env.DSH_DB_WORKER_DISPATCH_LOG = previous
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
