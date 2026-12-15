/**
 * AI 工具面切换（A4）：入口默认 v2、嵌入默认 v1、旧别名 v2-preview 归一为 v2。
 *
 * 三条口径必须同时成立，缺一条就会让「默认切 v2」变成静默的面漂移：
 * 1. 插件入口 apply 未配置时注册 v2 的 15 个工具；
 * 2. registerDatabase 嵌入接口不传选项时仍是 v1 的 24 个工具；
 * 3. 状态接口回报归一后的面，供客户端判断工具名。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { readFileSync } from 'node:fs'
import { OWNER, createRealHost } from './helpers/ai-tool-harness.mjs'
import { temporaryDirectory } from './helpers.mjs'
import { apply } from '../src/index.ts'
import { V2_DEDICATED_TOOLS, V2_TOOL_NAMES } from '../src/host/ai-tools-v2.ts'

const workerUrl = pathToFileURL(join(process.cwd(), 'test/fixtures/database-worker.mjs'))

/** v1 基线：24 个工具的名称来自冻结快照，避免用实现自证实现。 */
const V1_TOOL_NAMES = JSON.parse(readFileSync(join(process.cwd(), 'test/fixtures/ai-tool-baseline.v1.json'), 'utf8'))
  .tools.map(tool => tool.name)

const V2_TOOL_EXPECTED = [...V2_TOOL_NAMES, ...V2_DEDICATED_TOOLS]

/** 临时 DSH_HOME/APPDATA：注册会落到共享目录，用例之间必须隔离。 */
function isolateHome(t, prefix) {
  const directory = temporaryDirectory(t, prefix)
  const previous = { home: process.env.DSH_HOME, appdata: process.env.APPDATA }
  process.env.DSH_HOME = directory
  process.env.APPDATA = join(directory, 'appdata')
  return () => {
    if (previous.home === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previous.home
    if (previous.appdata === undefined) delete process.env.APPDATA
    else process.env.APPDATA = previous.appdata
  }
}

/** 真实 ConnectionService + 受控 Worker：options 不传表示嵌入默认值。 */
function realHostFixture(t, options) {
  const restoreHome = isolateHome(t, 'ai-tool-surface-')
  const host = createRealHost(options === undefined ? { workerUrl } : { workerUrl, options })
  t.after(async () => {
    await host.registration.dispose()
    restoreHome()
  })
  return host
}

const namesOf = host => [...host.tools.keys()].sort()

test('should register the 15 v2 tools when aiToolSurface is v2', async t => {
  const host = realHostFixture(t, { aiToolSurface: 'v2' })

  assert.deepEqual(namesOf(host), [...V2_TOOL_EXPECTED].sort())
  assert.equal(host.registration.aiToolSurface, 'v2')
  assert.equal(host.tools.has('database_status'), false, 'v2 面不应再注册 v1 的 database_status')
})

test('should register the 24 v1 tools when aiToolSurface is v1', async t => {
  const host = realHostFixture(t, { aiToolSurface: 'v1' })

  assert.deepEqual(namesOf(host), [...V1_TOOL_NAMES].sort())
  assert.equal(host.registration.aiToolSurface, 'v1')
})

test('should keep v1 as the embedding default when no surface is passed', async t => {
  const host = realHostFixture(t)

  assert.equal(host.tools.size, 24, '嵌入接口不传选项时仍是 v1')
  assert.deepEqual(namesOf(host), [...V1_TOOL_NAMES].sort())
  assert.equal(host.registration.aiToolSurface, 'v1')
})

test('should normalize the legacy v2-preview alias to v2', async t => {
  const host = realHostFixture(t, { aiToolSurface: 'v2-preview' })

  assert.equal(host.tools.size, 15)
  assert.deepEqual(namesOf(host), [...V2_TOOL_EXPECTED].sort())
  assert.equal(host.registration.aiToolSurface, 'v2', '旧别名归一后不能漏进注册结果')
})

/** 走插件入口 apply：工具面默认值与状态路由都由真实入口装配。 */
function entryFixture(t, config) {
  const restoreHome = isolateHome(t, 'ai-tool-surface-entry-')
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
    on() { return () => {} },
    effect(callback) {
      const dispose = callback()
      if (typeof dispose === 'function') disposers.push(dispose)
    },
  }
  apply(ctx, config)
  t.after(async () => {
    for (const dispose of disposers.reverse()) await dispose()
    restoreHome()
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

test('should expose aiToolSurface=v2 on the status route when the entry keeps the default', async t => {
  const entry = entryFixture(t, {})

  assert.equal(entry.tools.size, 15, '入口未配置工具面时默认 v2')
  const status = await statusOf(entry.routes)
  assert.equal(status.status, 200)
  assert.equal(status.body.aiToolSurface, 'v2')
})

test('should expose aiToolSurface=v2 on the status route when v2-preview is configured', async t => {
  const entry = entryFixture(t, { aiToolSurface: 'v2-preview' })

  const status = await statusOf(entry.routes)
  assert.equal(status.status, 200)
  assert.equal(status.body.aiToolSurface, 'v2')
})

test('should expose aiToolSurface=v1 on the status route when v1 is configured explicitly', async t => {
  const entry = entryFixture(t, { aiToolSurface: 'v1' })

  assert.equal(entry.tools.size, 24)
  const status = await statusOf(entry.routes)
  assert.equal(status.status, 200)
  assert.equal(status.body.aiToolSurface, 'v1')
})
