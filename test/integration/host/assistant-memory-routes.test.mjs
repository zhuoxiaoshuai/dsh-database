import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { assistantMemoryLimits } from '../../../src/chat-kit/shared/assistant-memory.ts'
import { createPluginAssistantMemoryStore, registerPluginAssistantMemoryRoutes } from '../../../src/chat-kit/host/index.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'

/** 数据库助手记忆命名空间与路由前缀（与 installPluginChat 的 database 配置一致）。 */
const DATABASE_MEMORY_NAMESPACE = 'database'
const ASSISTANT_MEMORY_ROUTE = '/plugins/database/assistant-memory'
const ASSISTANT_MEMORY_FORGET_ROUTE = `${ASSISTANT_MEMORY_ROUTE}/forget`
const createAssistantMemoryStore = (options = {}) => createPluginAssistantMemoryStore({ ...options, namespace: DATABASE_MEMORY_NAMESPACE })

function routesFixture(t, store, onError = () => {}) {
  const directory = temporaryDirectory(t, 'assistant-memory-routes-')
  const memoryStore = store ?? createAssistantMemoryStore({ filePath: join(directory, 'assistant-memory.json') })
  const routes = new Map()
  const disposers = []
  const ctx = {
    webServer: {
      register(route) {
        routes.set(route.path, route)
        return () => { routes.delete(route.path) }
      },
    },
    effect(callback) {
      const dispose = callback()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    },
  }
  registerPluginAssistantMemoryRoutes(ctx, {
    namespace: DATABASE_MEMORY_NAMESPACE,
    routePrefix: ASSISTANT_MEMORY_ROUTE,
    store: memoryStore,
    onError,
  })
  return {
    memoryStore,
    routes,
    route: path => routes.get(path),
    dispose() { for (const dispose of disposers.reverse()) dispose() },
  }
}

function request({ method = 'GET', headers = {}, body } = {}) {
  const chunks = body === undefined
    ? []
    : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8')]
  return {
    method,
    headers,
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) yield chunk
    },
  }
}

function responseRecorder() {
  const state = { status: 0, headers: {}, body: '', ended: false }
  const res = {
    writableEnded: false,
    destroyed: false,
    writeHead(status, headers) {
      state.status = status
      state.headers = { ...headers }
    },
    end(body = '') {
      state.body += body
      state.ended = true
      res.writableEnded = true
    },
  }
  return {
    res,
    state,
    json() { return state.body ? JSON.parse(state.body) : undefined },
  }
}

async function send(route, options) {
  const { res, state, json } = responseRecorder()
  route.handler(request(options), res)
  await new Promise(resolve => setTimeout(resolve, 10))
  return { state, json }
}

const jsonHeaders = { 'content-type': 'application/json' }

test('memory routes register exact authenticated routes and clean up on dispose', t => {
  const fixture = routesFixture(t)

  assert.deepEqual([...fixture.routes.keys()].sort(), [ASSISTANT_MEMORY_FORGET_ROUTE, ASSISTANT_MEMORY_ROUTE].sort())
  for (const route of fixture.routes.values()) {
    assert.equal(route.kind, 'exact')
    assert.equal('auth' in route, false, '沿用宿主默认 required 认证，不声明 anonymous')
  }
  fixture.dispose()
  assert.equal(fixture.routes.size, 0)
})

test('GET memory route returns entries, limits and no-store headers', async t => {
  const fixture = routesFixture(t)
  fixture.memoryStore.remember('report-style', '报表先给结论再给 SQL')
  fixture.memoryStore.remember('naming', '表名用小写蛇形')

  const { state, json } = await send(fixture.route(ASSISTANT_MEMORY_ROUTE), { method: 'GET' })

  assert.equal(state.status, 200)
  assert.equal(state.headers['Cache-Control'], 'no-store')
  assert.match(state.headers['Content-Type'], /application\/json/)
  const payload = json()
  assert.deepEqual(payload.entries.map(entry => entry.key), ['naming', 'report-style'])
  assert.deepEqual(payload.limits, assistantMemoryLimits())
})

test('memory routes reject unsupported methods and malformed requests with generic errors', async t => {
  const store = createAssistantMemoryStore({ filePath: join(temporaryDirectory(t, 'assistant-memory-invalid-'), 'memory.json') })
  const fixture = routesFixture(t, store)
  const listRoute = fixture.route(ASSISTANT_MEMORY_ROUTE)
  const forgetRoute = fixture.route(ASSISTANT_MEMORY_FORGET_ROUTE)

  assert.equal((await send(listRoute, { method: 'POST' })).state.status, 405)
  assert.equal((await send(forgetRoute, { method: 'GET' })).state.status, 405)
  assert.equal((await send(forgetRoute, { method: 'POST', body: { key: 'a' } })).state.status, 415)
  assert.equal((await send(forgetRoute, { method: 'POST', headers: jsonHeaders, body: '{bad' })).state.status, 400)
  assert.equal((await send(forgetRoute, { method: 'POST', headers: jsonHeaders, body: [] })).state.status, 400)
  assert.equal((await send(forgetRoute, { method: 'POST', headers: jsonHeaders, body: {} })).json().error, '请求参数不正确。')
  assert.equal((await send(forgetRoute, { method: 'POST', headers: jsonHeaders, body: { key: 'bad key' } })).state.status, 400)
  assert.equal((await send(forgetRoute, {
    method: 'POST',
    headers: { ...jsonHeaders, 'content-length': '5000' },
    body: { key: 'a' },
  })).state.status, 413)
})

test('POST forget route removes one key or clears all and returns the updated list', async t => {
  const fixture = routesFixture(t)
  fixture.memoryStore.remember('a', '一')
  fixture.memoryStore.remember('b', '二')
  const forgetRoute = fixture.route(ASSISTANT_MEMORY_FORGET_ROUTE)

  const missing = await send(forgetRoute, { method: 'POST', headers: jsonHeaders, body: { key: 'missing' } })
  assert.equal(missing.state.status, 200)
  assert.equal(missing.json().ok, true)
  assert.deepEqual(missing.json().entries.map(entry => entry.key), ['b', 'a'])

  const removed = await send(forgetRoute, { method: 'POST', headers: jsonHeaders, body: { key: 'a' } })
  assert.equal(removed.state.status, 200)
  assert.equal(removed.json().ok, true)
  assert.deepEqual(removed.json().entries.map(entry => entry.key), ['b'])

  const cleared = await send(forgetRoute, { method: 'POST', headers: jsonHeaders, body: { all: true } })
  assert.equal(cleared.state.status, 200)
  assert.deepEqual(cleared.json(), { ok: true, entries: [] })
  assert.deepEqual(fixture.memoryStore.list(), [])

  const listedAfter = await send(fixture.route(ASSISTANT_MEMORY_ROUTE), { method: 'GET' })
  assert.deepEqual(listedAfter.json().entries, [])
})

test('memory routes hide storage failures behind generic messages and log details', async t => {
  const errors = []
  const brokenStore = {
    filePath: '/tmp/broken.json',
    snapshot: () => [],
    list() { throw new Error('read failed: /secret/path') },
    remember() { throw new Error('write failed') },
    forget() { throw new Error('write failed') },
    clear() { throw new Error('disk full: /secret/path') },
  }
  const fixture = routesFixture(t, brokenStore, message => errors.push(message))

  const listed = await send(fixture.route(ASSISTANT_MEMORY_ROUTE), { method: 'GET' })
  assert.equal(listed.state.status, 500)
  assert.deepEqual(listed.json(), { error: '读取助手记忆失败，请稍后重试。' })

  const cleared = await send(fixture.route(ASSISTANT_MEMORY_FORGET_ROUTE), {
    method: 'POST',
    headers: jsonHeaders,
    body: { all: true },
  })
  assert.equal(cleared.state.status, 500)
  assert.deepEqual(cleared.json(), { ok: false, error: '保存助手记忆失败，请稍后重试。' })
  assert.equal(errors.length, 2)
  assert.equal(errors.some(message => message.includes('secret')), true)
  assert.equal(JSON.stringify([listed.json(), cleared.json()]).includes('secret'), false)
})

test('generic memory routes accept configurable prefix and namespace', async t => {
  const directory = temporaryDirectory(t, 'assistant-memory-kit-routes-')
  const memoryStore = createAssistantMemoryStore({ filePath: join(directory, 'assistant-memory.json') })
  const routes = new Map()
  const labels = []
  const ctx = {
    webServer: {
      register(route) {
        routes.set(route.path, route)
        return () => { routes.delete(route.path) }
      },
    },
    effect(callback, label) {
      labels.push(label)
      return callback()
    },
  }

  const paths = registerPluginAssistantMemoryRoutes(ctx, {
    namespace: 'demo',
    routePrefix: '/plugins/demo/assistant-memory/',
    store: memoryStore,
  })

  assert.deepEqual(paths, { list: '/plugins/demo/assistant-memory', forget: '/plugins/demo/assistant-memory/forget' })
  assert.deepEqual([...routes.keys()].sort(), [paths.forget, paths.list].sort())
  assert.deepEqual(labels, [`demo: ${paths.list}`, `demo: ${paths.forget}`])
  memoryStore.remember('pref', '先给结论')
  const { state, json } = await send(routes.get(paths.list), { method: 'GET' })
  assert.equal(state.status, 200)
  assert.deepEqual(json().entries.map(entry => entry.key), ['pref'])
})