import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { readFileSync } from 'node:fs'
import { OWNER, createRealHost, createControlledService, createSurface, connectionOf, describeSurface } from '../../support/ai-harness.mjs'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
import { withEnv } from '../../support/with-env.mjs'
import { apply } from '../../../src/index.ts'
import { V2_DEDICATED_TOOLS, V2_TOOL_NAMES, registerV2CandidateTools } from '../../../src/host/ai-tools-v2.ts'
import { connectionInput } from '../../support/connection.mjs'
import { createWriteApprover } from '../../../src/host/write-approval.ts'
import { precheckSourceArgs } from '../../../src/host/ai-tools-v2-sources.ts'

// ---- ai-tool-surface.test.mjs ----
{
/**
 * AI 工具面切换（A4）：入口默认 v2、嵌入默认 v1、旧别名 v2-preview 归一为 v2。
 *
 * 工具面已收敛为唯一 v2（17 个工具）：
 * 1. 插件入口 apply 与 registerDatabase 嵌入接口都只注册 v2；
 * 2. 旧配置里的 aiToolSurface 键被忽略，不会恢复 v1；
 * 3. 状态接口不再回报工具面字段。
 */

const workerUrl = pathToFileURL(join(process.cwd(), 'test/fixtures/database-worker.mjs'))

const V2_TOOL_EXPECTED = [...V2_TOOL_NAMES, ...V2_DEDICATED_TOOLS]

/** 临时 DSH_HOME/APPDATA：注册会落到共享目录，用例之间必须隔离。 */
function isolateHome(t, prefix) {
  const directory = temporaryDirectory(t, prefix)
  withEnv(t, { DSH_HOME: directory, APPDATA: join(directory, 'appdata') })
}

/** 真实 ConnectionService + 受控 Worker：options 不传表示嵌入默认值。 */
function realHostFixture(t, options) {
  isolateHome(t, 'ai-tool-surface-')
  const host = createRealHost(options === undefined ? { workerUrl } : { workerUrl, options })
  t.after(async () => {
    await host.registration.dispose()
  })
  return host
}

const namesOf = host => [...host.tools.keys()].sort()

test('should register the 17 v2 tools for both the plugin entry and embedded interface', async t => {
  const host = realHostFixture(t)

  assert.deepEqual(namesOf(host), [...V2_TOOL_EXPECTED].sort())
  assert.equal(host.tools.has('database_status'), false, '不应再注册已删除的 v1 工具')
})

test('should ignore a legacy aiToolSurface option and still register only v2', async t => {
  const host = realHostFixture(t, { aiToolSurface: 'v1' })

  assert.equal(host.tools.size, 17)
  assert.deepEqual(namesOf(host), [...V2_TOOL_EXPECTED].sort())
})

/** 走插件入口 apply：工具面默认值与状态路由都由真实入口装配。 */
function entryFixture(t, config) {
  isolateHome(t, 'ai-tool-surface-entry-')
  const tools = new Map()
  const routes = new Map()
  const disposers = []
  const ctx = {
    sessions: { get: id => id === OWNER ? { id } : undefined },
    connection: { admit: () => ({ peer: { principal: { kind: 'owner' } } }) },
    webServer: { register(route) { routes.set(route.path, route); return () => routes.delete(route.path) } },
    tools: { register(tool) { tools.set(tool.name, tool); return () => tools.delete(tool.name) } },
    // cordis 的取值口：工作集服务不在时返回 undefined，插件按未安装处理。
    get(name) { return ctx[name] },
    provide(name, value) { ctx[name] = value; return () => { delete ctx[name] } },
    on() { return () => {} },
    effect(callback) {
      const dispose = callback()
      if (typeof dispose === 'function') disposers.push(dispose)
    },
  }
  apply(ctx, config)
  t.after(async () => {
    for (const dispose of disposers.reverse()) await dispose()
  })
  return { tools, routes }
}

/** 用真实状态路由 handler 发一次 GET（无 body），返回解析后的 JSON。 */
function statusOf(routes) {
  const route = routes.get('/plugins/database/status')
  assert.ok(route, '状态路由应由入口注册')
  return new Promise(resolve => {
    const response = {
      status: 200, headers: {}, body: '', destroyed: false, writableEnded: false,
      setHeader(name, value) { this.headers[name] = value },
      writeHead(status, headers = {}) { this.status = status; Object.assign(this.headers, headers) },
      end(text = '') { this.body += String(text); this.writableEnded = true; resolve({ status: this.status, body: JSON.parse(this.body) }) },
      once() {}, off() {},
    }
    route.handler({ method: 'GET', url: `/plugins/database/status?conversationId=${OWNER}` }, response)
  })
}

test('should register the 17 v2 tools on the plugin entry and omit the removed surface field', async t => {
  const entry = entryFixture(t, {})

  assert.equal(entry.tools.size, 17, '入口只注册 v2 工具')
  const status = await statusOf(entry.routes)
  assert.equal(status.status, 200)
  assert.equal(Object.hasOwn(status.body, 'aiToolSurface'), false)
})

test('should keep loading when a legacy aiToolSurface config is still present', async t => {
  const entry = entryFixture(t, { aiToolSurface: 'v1' })

  assert.equal(entry.tools.size, 17, '旧配置键被忽略，不恢复 v1')
  const status = await statusOf(entry.routes)
  assert.equal(status.status, 200)
  assert.equal(Object.hasOwn(status.body, 'aiToolSurface'), false)
})
}

// ---- ai-v2-approval-chain.test.mjs ----
{
/**
 * 审批组合链路。
 *
 * 与 `ai-v2-approval-handler.test.mjs` 的区别：那份用受控服务替换了连接层；
 * 这里走 `registerDatabase` 的真实 ConnectionService、真实 `createWriteApprover`、
 * 真实注册工具与受控 Worker，只把审批结果挂起由测试放行/拒绝/中止。
 * 驱动请求数由 Worker 打点文件统计，因此「审批通过前零派发」是实测而非推断。
 */
const workerUrl = pathToFileURL(join(process.cwd(), 'test/fixtures/database-worker.mjs'))

function deferred() {
  let resolve
  let reject
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail })
  return { promise, resolve, reject }
}

/** 真实主机链路：临时 DSH_HOME + 受控 Worker + 挂起的审批方。 */
async function chainFixture(t, verdict) {
  const directory = temporaryDirectory(t, 'ai-approval-chain-')
  const dispatchLog = join(directory, 'worker-dispatch.log')
  withEnv(t, { DSH_HOME: directory, APPDATA: join(directory, 'appdata'), DSH_DB_WORKER_DISPATCH_LOG: dispatchLog })

  const entered = deferred()
  const gate = deferred()
  const controller = new AbortController()
  const approval = {
    async request() {
      entered.resolve()
      await gate.promise
      if (verdict === 'error') throw new Error('审批服务不可用。')
      return verdict
    },
  }
  const host = createRealHost({
    workerUrl,
    options: { confirmSitWrites: true },
    extra: {
      approval,
      // 真实注册链只通过 ctx.approval 取审批方；其余宿主服务保持缺失。
      get(name) { return name === 'approval' ? approval : undefined },
    },
  })
  t.after(async () => {
    await host.registration.dispose()
  })

  const route = host.routes.get('/plugins/database/connections')
  const api = body => new Promise(resolve => {
    const payload = Buffer.from(JSON.stringify(body))
    const response = {
      status: 200, headers: {}, body: '', destroyed: false, writableEnded: false,
      writeHead(status, headers = {}) { this.status = status; Object.assign(this.headers, headers) },
      end(text = '') { this.body += String(text); this.writableEnded = true; resolve(this) },
      once() {}, off() {},
    }
    route.handler({ method: 'POST', url: `/plugins/database/connections?conversationId=${OWNER}`, headers: { 'content-type': 'application/json' }, async *[Symbol.asyncIterator]() { yield payload } }, response)
  })
  const connected = JSON.parse((await api({ action: 'connect', input: connectionInput({ name: '审批链库', database: 'app' }) })).body)
  assert.ok(connected.id, `连接失败：${JSON.stringify(connected)}`)
  return { host, connected, entered, gate, controller, dispatchLog }
}

/** Worker 实际收到的业务请求（连接握手/目录预热不计）。 */
function queries(file) {
  try {
    return readFileSync(file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map(line => JSON.parse(line))
      .filter(record => record.action === 'query')
  } catch {
    return []
  }
}

function write(host, connected, controller) {
  return host.invoke(
    'db_execute',
    { connectionId: connected.id, generation: connected.generation, schema: 'app', command: "UPDATE records SET note='x' WHERE id=1" },
    { signal: controller.signal },
  )
}

test('should hold the write until the real approver allows once', async t => {
  const f = await chainFixture(t, 'allowed-once')

  const pending = write(f.host, f.connected, f.controller)
  await f.entered.promise
  assert.equal(queries(f.dispatchLog).length, 0, '审批等待期间不得有任何驱动请求')

  f.gate.resolve()
  const receipt = await pending

  assert.notEqual(receipt.ok, false, JSON.stringify(receipt))
  assert.equal(queries(f.dispatchLog).length, 1, '批准后只写一次')
})

test('should keep the driver untouched when the user rejects', async t => {
  const f = await chainFixture(t, 'rejected')

  const pending = write(f.host, f.connected, f.controller)
  await f.entered.promise
  f.gate.resolve()
  const receipt = await pending

  assert.equal(receipt.ok, false)
  assert.equal(receipt.category, 'permission-denied')
  assert.equal(queries(f.dispatchLog).length, 0)
})

test('should report an approval failure without writing', async t => {
  const f = await chainFixture(t, 'error')

  const pending = write(f.host, f.connected, f.controller)
  await f.entered.promise
  f.gate.resolve()
  const receipt = await pending

  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'APPROVAL_FAILED')
  assert.equal(receipt.effect, 'none')
  assert.equal(queries(f.dispatchLog).length, 0)
})

test('should cancel during approval without writing', async t => {
  const f = await chainFixture(t, 'cancelled')

  const pending = write(f.host, f.connected, f.controller)
  await f.entered.promise
  f.controller.abort()
  f.gate.resolve()
  const receipt = await pending

  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'CANCELLED')
  assert.equal(queries(f.dispatchLog).length, 0)
})
}

// ---- ai-v2-approval-handler.test.mjs ----
{
/**
 * 真实审批处理函数（createWriteApprover）+ 延迟审批。
 *
 * 覆盖审批方本身的分支：允许一次、用户拒绝、审批服务异常、等待期间取消。
 * 说明：真实 ConnectionService 的文档执行链由宿主集成测试覆盖；
 * 这里验证的是 AI 工具 → 实际审批处理函数 → 执行/拒绝 的闭环。
 */

const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

function controlled() {
  let resolve
  let reject
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail })
  return { promise, resolve, reject }
}

/** 用真实 createWriteApprover 处理函数；审批结果由测试放行。 */
async function duringApproval(verdict) {
  const entered = controlled()
  const gate = controlled()
  const controller = new AbortController()
  const control = createControlledService({
    connections: [connectionOf({ id: 'redis-a', generation: 'gen-r', dialect: 'redis' })],
  })
  const approval = {
    request: async () => {
      entered.resolve()
      await gate.promise
      if (verdict === 'error') throw new Error('审批服务不可用。')
      return verdict
    },
  }
  const approver = createWriteApprover(
    { approval },
    { agent: { session: { id: 'conversation-a' } }, signal: controller.signal },
    { enabled: true, toolName: 'database_execute_sql', audit: () => {} },
  )
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools], approvals: () => approver })
  const pending = surface.invoke('db_execute', { kind: 'redis', command: 'SET a b', connectionId: 'redis-a' }, { signal: controller.signal })
  await entered.promise
  if (verdict === 'cancelled') controller.abort()
  gate.resolve()
  const receipt = await pending
  const business = control.dispatch.filter(record => record.method !== 'ensureAiConnection')
  return {
    receipt,
    updates: business.filter(record => record.method === 'updateExecutionDocument').length,
    dispatched: business.filter(record => record.method === 'executeText').length,
  }
}

test('should execute once when the real approver allows once', async () => {
  const { receipt, updates, dispatched } = await duringApproval('allowed-once')

  assert.notEqual(receipt.ok, false)
  assert.equal(updates, 1)
  assert.equal(dispatched, 1)
})

test('should deny without dispatch when the user rejects the write', async () => {
  const { receipt, updates, dispatched } = await duringApproval('rejected')

  assert.equal(receipt.ok, false)
  assert.equal(receipt.category, 'permission-denied')
  assert.match(String(receipt.error), /拒绝/)
  assert.equal(updates, 0)
  assert.equal(dispatched, 0)
})

test('should report an approval service failure instead of a user cancellation', async () => {
  const { receipt, updates, dispatched } = await duringApproval('error')

  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'APPROVAL_FAILED')
  assert.equal(receipt.phase, 'check')
  assert.equal(receipt.effect, 'none')
  assert.equal(updates, 0)
  assert.equal(dispatched, 0)
})

test('should treat a signal cancelled during approval as cancelled', async () => {
  const { receipt, updates, dispatched } = await duringApproval('cancelled')

  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'CANCELLED')
  assert.equal(receipt.category, 'cancelled')
  assert.equal(receipt.attempt?.sent, false)
  assert.equal(updates, 0)
  assert.equal(dispatched, 0)
})
}

// ---- ai-v2-aux-tools.test.mjs ----
{
/**
 * 辅助入口（db_templates / db_import）与六个专属入口核对。
 *
 * 断言口径：
 * - 经验库与导入都是本地数据，解析目标后也不得登录；
 * - 已解析目标的回执与异常都要带归属；
 * - 非法参数、歧义目标在派发前返回结构化回执，零登录零业务派发；
 * - 公共入口不得扩大 Kafka/Nacos 的写动作范围。
 */

const KNOWLEDGE_TOOLS = ['db_templates', 'db_import']

/** 可观测的经验库替身：记录每个动作，避免只断言返回体。 */
function templatesOf(overrides = {}) {
  const calls = []
  const base = {
    list: () => [],
    libraryCount: () => 0,
    getTidy: () => undefined,
    get: (id, withSql) => { calls.push(['get', id, withSql]); return undefined },
    search: (query, dialect, connectionId) => { calls.push(['search', query, dialect, connectionId]); return [] },
    searchKnowledge: (sourceId, connectionId, query) => { calls.push(['searchKnowledge', sourceId, connectionId, query]); return [] },
    getKnowledge: (sourceId, id, connectionId) => { calls.push(['getKnowledge', sourceId, id, connectionId]); return undefined },
    clusterKnowledge: (sourceId, connectionId) => { calls.push(['clusterKnowledge', sourceId, connectionId]); return [] },
    clusterPublished: (connectionId, sourceId) => { calls.push(['clusterPublished', connectionId, sourceId]); return [] },
    publishFromSql: () => undefined,
    proposeTidy: () => undefined,
    publishKnowledge: () => undefined,
  }
  return { templates: { ...base, ...overrides }, calls }
}

function surfaceOf({ connections = [connectionOf()], templates, importResult } = {}) {
  const control = createControlledService({ connections, templates, importResult })
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools] })
  return { control, surface }
}

const logins = control => control.dispatch.filter(record => record.method === 'ensureAiConnection')
const business = control => control.dispatch.filter(record => record.method !== 'ensureAiConnection')

test('should list knowledge libraries without logging in when db_templates action=libraries', async () => {
  const connections = [
    connectionOf({ id: 'sql-a', generation: 'gen-a' }),
    connectionOf({ id: 'redis-b', name: '缓存', dialect: 'redis', generation: 'gen-b' }),
    connectionOf({ id: 'nacos-c', name: '配置', dialect: 'nacos', generation: 'gen-c' }),
  ]
  const { control, surface } = surfaceOf({ connections })

  const receipt = await surface.invoke('db_templates', { action: 'libraries' })

  assert.equal(receipt.ok, undefined, 'libraries 沿用 v1 本地回执形状')
  assert.deepEqual(receipt.libraries.map(item => item.connectionId), ['sql-a', 'redis-b'], 'Nacos 没有经验库')
  assert.deepEqual(control.dispatch, [], '经验库是本地数据，不登录也不派发业务查询')
})

test('should pin the resolved target in receipt when db_templates action=cluster', async () => {
  const { templates, calls } = templatesOf({
    clusterPublished: (connectionId, sourceId) => {
      calls.push(['clusterPublished', connectionId, sourceId])
      return [{ familyId: 'fam-1', count: 2 }]
    },
  })
  const { control, surface } = surfaceOf({ connections: [connectionOf({ id: 'sql-a', generation: 'gen-a' })], templates })

  const receipt = await surface.invoke('db_templates', { action: 'cluster', target: 'sql-a' })

  assert.deepEqual(receipt.groups, [{ familyId: 'fam-1', count: 2 }])
  assert.equal(receipt.target.connectionId, 'sql-a')
  assert.equal(receipt.target.generation, 'gen-a')
  assert.deepEqual(calls, [['clusterPublished', 'sql-a', 'mysql']])
  assert.deepEqual(logins(control), [], '经验库分组不需要登录')
})

test('should reject ambiguous knowledge targets before dispatch when db_templates action=cluster', async () => {
  const connections = [
    connectionOf({ id: 'sql-a', generation: 'gen-a' }),
    connectionOf({ id: 'sql-b', name: '备用库', generation: 'gen-b' }),
  ]
  const { control, surface } = surfaceOf({ connections })

  const receipt = await surface.invoke('db_templates', { action: 'cluster' })

  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'AMBIGUOUS_TARGET')
  assert.equal(receipt.candidateCount, 2)
  assert.deepEqual(control.dispatch, [], '歧义目标不得登录或派发')
})

test('should reject nacos as a knowledge target when db_templates names one', async () => {
  const connections = [connectionOf({ id: 'nacos-c', name: '配置', dialect: 'nacos', generation: 'gen-c' })]
  const { control, surface } = surfaceOf({ connections })

  const receipt = await surface.invoke('db_templates', { action: 'cluster', target: 'nacos-c' })

  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'TARGET_CONFLICT')
  assert.deepEqual(control.dispatch, [])
})

test('should reject get without id before touching the library when db_templates action=get', async () => {
  const { templates, calls } = templatesOf()
  const { control, surface } = surfaceOf({ templates })

  const receipt = await surface.invoke('db_templates', { action: 'get', target: 'sql-a' })

  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'INVALID_ARGUMENTS')
  assert.match(receipt.error, /id/)
  assert.deepEqual(calls, [], '缺 id 时不得查库')
  assert.deepEqual(control.dispatch, [])
})

test('should attribute the resolved target when the library read throws', async () => {
  const { templates } = templatesOf({
    get: () => { throw new Error('经验库暂时不可用。') },
  })
  const { surface } = surfaceOf({ connections: [connectionOf({ id: 'sql-a', generation: 'gen-a' })], templates })

  const receipt = await surface.invoke('db_templates', { action: 'get', id: 'tpl-1', target: 'sql-a' })

  assert.equal(receipt.ok, false)
  assert.equal(receipt.target.connectionId, 'sql-a', '已解析目标的异常必须能追溯')
  assert.equal(receipt.target.generation, 'gen-a')
  assert.match(String(receipt.error), /经验库暂时不可用/)
})

test('should reject arguments outside the action whitelist when db_templates runs', async () => {
  const { surface } = surfaceOf()

  const receipt = await surface.invoke('db_templates', { action: 'libraries', query: '订单' })

  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'INVALID_ARGUMENTS')
  assert.deepEqual(receipt.rejected, ['query'])
})

test('should register connections without login or password when db_import receives a valid list', async () => {
  const importResult = {
    created: [{ id: 'conn-new', name: '导入库', dialect: 'mysql', database: 'app', environment: 'sit', settings: { host: 'db.example', port: 3306, username: 'reader' } }],
    skipped: [],
  }
  const { control, surface } = surfaceOf({ importResult })

  const receipt = await surface.invoke('db_import', { connections: [{ name: '导入库', dialect: 'mysql', host: 'db.example', port: 3306, username: 'reader' }] })

  assert.equal(receipt.created.length, 1)
  assert.equal(receipt.created[0].connectionId, 'conn-new')
  assert.deepEqual(control.dispatch.map(record => record.method), ['importConnections'], '只登记，不登录')
})

test('should reject invalid ports before calling import when db_import validates', async () => {
  const { control, surface } = surfaceOf()

  const receipt = await surface.invoke('db_import', { connections: [{ name: 'x', dialect: 'mysql', host: 'db.example', port: 70000, username: 'reader' }] })

  assert.ok(receipt.errors.length > 0)
  assert.equal(receipt.errors[0].field, 'port')
  assert.deepEqual(control.dispatch, [], '边界校验失败时零派发')
})

test('should reject a non-array connections argument before dispatch when db_import is called', async () => {
  const { control, surface } = surfaceOf()

  const receipt = await surface.invoke('db_import', { connections: 'mysql' })

  // 宿主按 parameters 声明先拒绝，工具内的 Array.isArray 只兜底 local 直调。
  assert.equal(receipt.ok, false)
  assert.equal(receipt.code, 'validation')
  assert.deepEqual(control.dispatch, [])
})

test('should expose seventeen tools including six dedicated tools when db_status reports capability', async () => {
  const { surface } = surfaceOf()

  const receipt = await surface.invoke('db_status', {})

  assert.equal(V2_TOOL_NAMES.length + V2_DEDICATED_TOOLS.length, 17)
  assert.deepEqual(receipt.capabilities.tools, [...V2_TOOL_NAMES], '公共入口逐个列出')
  assert.deepEqual(receipt.capabilities.dedicated, [...V2_DEDICATED_TOOLS])
  assert.equal(receipt.capabilities.tools.includes('db_templates'), true)
  assert.equal(receipt.capabilities.tools.includes('db_import'), true)
  assert.equal(receipt.capabilities.tools.includes('db_help'), true)
  assert.equal(receipt.capabilities.tools.includes('db_memory'), true)
  assert.doesNotMatch(String(receipt.capabilities.pending), /db_templates|db_import/)
})

test('should answer capability and usage questions through db_help without touching data', async () => {
  const { control, surface } = surfaceOf()

  const overview = await surface.invoke('db_help', {})
  assert.equal(overview.ok, true)
  assert.equal(overview.topic, 'capabilities')
  assert.equal(overview.tools.some(item => item.name === 'db_help'), true, '能力概览要列出帮助工具自身')
  assert.equal(overview.tools.some(item => item.name === 'db_memory'), true, '能力概览要列出记忆工具')
  assert.equal(overview.topics.some(item => item.id === 'folders'), true)

  const folders = await surface.invoke('db_help', { topic: 'folders' })
  assert.equal(folders.ok, true)
  assert.equal(folders.topic, 'folders')
  assert.match(folders.details.join('\n'), /folderPath/)

  const search = await surface.invoke('db_help', { query: '只读' })
  assert.equal(search.ok, true)
  assert.equal(search.matched, true)
  assert.equal(search.matches.some(item => item.topic === 'environment'), true)

  const unknown = await surface.invoke('db_help', { topic: 'no-such-topic' })
  assert.equal(unknown.ok, false)
  assert.equal(unknown.code, 'UNKNOWN_TOPIC')

  assert.deepEqual(control.dispatch, [], '帮助接口不访问任何数据源')
})

test('should keep kafka and nacos writes out of db_execute when kind is not supported', async () => {
  const connections = [connectionOf({ id: 'kafka-1', name: '消息', dialect: 'kafka', generation: 'gen-k' })]
  const { control, surface } = surfaceOf({ connections })

  const receipt = await surface.invoke('db_execute', { kind: 'kafka', command: 'produce x', connectionId: 'kafka-1' })

  assert.equal(receipt.ok, false)
  // kind 枚举先被宿主拒绝；公共入口本身也不声明 kafka 写 kind。
  assert.equal(receipt.code, 'validation')
  assert.deepEqual(control.dispatch, [], '专属写动作不得由公共入口承担')
})

test('should register all seventeen names with stable routes when the candidate surface is built', () => {
  const { surface } = surfaceOf()
  const described = describeSurface(surface)
  const names = described.tools.map(tool => tool.name)

  for (const name of [...V2_TOOL_NAMES, ...V2_DEDICATED_TOOLS]) {
    assert.ok(names.includes(name), `缺少工具 ${name}`)
  }
  assert.equal(described.duplicateNames, 0)
  for (const name of KNOWLEDGE_TOOLS) {
    assert.deepEqual(surface.routes.get(name), { kind: 'local' }, `${name} 必须本地路由`)
  }
  for (const name of V2_DEDICATED_TOOLS) {
    // v2 专属入口改为 local 路由，目标由执行体解析，避免路由层先自动补 connectionId。
    assert.deepEqual(surface.routes.get(name), { kind: 'local' }, `${name} 必须本地路由`)
  }
})
}

// ---- ai-v2-boundary-cases.test.mjs ----
{
/**
 * 参数与分页的三个边界。
 *
 * 1) Kafka 省略 cursor 时驱动从 "0" 开始，返回 "0" 不算推进；
 * 2) Redis 列表 offset 超上限时不再生成非法续页；
 * 3) Nacos 名称上限与底层一致（256），config_version 也走同一映射校验。
 */

function kafkaSurface(textOutcome) {
  const control = createControlledService({
    connections: [connectionOf({ id: 'kafka-a', name: '消息', dialect: 'kafka', generation: 'gen-k' })],
    textOutcome,
  })
  return { control, surface: createSurface({ service: control.service, extras: [registerV2CandidateTools] }) }
}

function redisSurface(redisResult) {
  const control = createControlledService({
    connections: [connectionOf({ id: 'redis-a', name: '缓存', dialect: 'redis', generation: 'gen-r', database: '2' })],
    redisResult,
  })
  return { control, surface: createSurface({ service: control.service, extras: [registerV2CandidateTools] }) }
}

test('should not treat the Kafka initial cursor "0" as progress', async () => {
  const { surface } = kafkaSurface(() => ({ kind: 'topics', topics: ['a'], complete: false, nextCursor: '0' }))

  const receipt = await surface.invoke('db_list', { kind: 'topic', connectionId: 'kafka-a' })

  assert.notEqual(receipt.hasMore, true, '首游标 0 不是推进')
  assert.equal(receipt.continuation, 'stalled')
})

test('should still page when the Kafka cursor really advances', async () => {
  const { surface } = kafkaSurface(() => ({ kind: 'topics', topics: ['a'], complete: false, nextCursor: '100' }))

  const receipt = await surface.invoke('db_list', { kind: 'topic', connectionId: 'kafka-a' })

  assert.equal(receipt.hasMore, true)
  assert.equal(receipt.next[0].args.cursor, '100')
})

test('should stop the Redis continuation when the offset would exceed the limit', async () => {
  const { surface } = redisSurface({ more: true, cursor: '0', rows: [{ cells: { index: 1000000 } }] })

  const receipt = await surface.invoke('db_read', { kind: 'key', name: 'orders', connectionId: 'redis-a' })

  assert.equal(receipt.hasMore, true, '源端明确还有后续')
  assert.deepEqual(receipt.next, [], '但不能给出超上限的 offset')
  assert.equal(receipt.continuation, 'unavailable')
})

test('should use 256 as the Nacos name limit and reject 257', () => {
  const base = { namespaceId: 'public', group: 'DEFAULT_GROUP' }

  const accepted = precheckSourceArgs('describe', 'config', { ...base, name: 'a'.repeat(256) })
  assert.equal(accepted.ok, true)
  const rejected = precheckSourceArgs('describe', 'config', { ...base, name: 'a'.repeat(257) })
  assert.equal(rejected.ok, false)
  assert.equal(rejected.receipt.code, 'INVALID_ARGUMENTS')
  assert.equal(rejected.receipt.maxLength, 256)
})

test('should apply the same name mapping to Nacos config history reads', () => {
  const checked = precheckSourceArgs('read', 'config_version', {
    namespaceId: 'public', group: 'DEFAULT_GROUP', name: 'a'.repeat(257), historyId: 'h1',
  })

  assert.equal(checked.ok, false)
  assert.equal(checked.receipt.code, 'INVALID_ARGUMENTS')
  assert.equal(checked.receipt.maxLength, 256)
})
}
