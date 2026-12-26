import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { apply } from '../../../../src/index.ts'
import { temporaryDirectory } from '../../../support/temp-dir.mjs'
import { withEnv } from '../../../support/with-env.mjs'

function hostFixture() {
  const tools = new Map()
  const routes = new Map()
  const provided = []
  const disposers = []
  const services = new Map()
  const ctx = {
    sessions: { get: () => undefined },
    connection: { admit: () => ({ peer: { principal: { kind: 'owner' } } }) },
    tools: {
      register(tool) {
        tools.set(tool.name, tool)
        return () => tools.delete(tool.name)
      },
      definitions: () => [...tools.values()],
    },
    webServer: {
      register(route) {
        routes.set(route.path, route)
        return () => routes.delete(route.path)
      },
    },
    provide(name, value) {
      const entry = { name, value, disposed: false }
      provided.push(entry)
      return () => { entry.disposed = true }
    },
    get(name) {
      return services.get(name)
    },
    on() { return () => {} },
    effect(callback) {
      const dispose = callback()
      if (typeof dispose === 'function') disposers.push(dispose)
    },
  }
  return {
    ctx, tools, routes, provided,
    setService(name, value) { services.set(name, value) },
    async dispose() { for (const dispose of disposers.reverse()) await dispose() },
  }
}

async function waitForStatus(state, timeoutMs = 1000) {
  const deadline = Date.now() + timeoutMs
  while (!state.status && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10))
}

function responseRecorder() {
  const state = { status: 0, headers: undefined, body: '' }
  const res = {
    writableEnded: false,
    destroyed: false,
    headersSent: false,
    writeHead(status, headers) { state.status = status; state.headers = headers; res.headersSent = true },
    end(body = '') { state.body += body; res.writableEnded = true },
  }
  return { res, state, json: () => JSON.parse(state.body) }
}

test('database plugin provides the chat allowlist containing every registered plugin tool', async t => {
  const directory = temporaryDirectory(t, 'chat-allowlist-')
  withEnv(t, { DSH_HOME: directory, APPDATA: join(directory, 'appdata') })
  const host = hostFixture()
  try {
    apply(host.ctx, {})

    const service = host.provided.find(item => item.name === 'database')
    assert.ok(service, 'database service must be provided for the chat preset policy')
    assert.equal(service.value.aiToolNames.length > 0, true)
    assert.deepEqual([...service.value.aiToolNames].sort(), [...host.tools.keys()].sort())
    assert.equal(new Set(service.value.aiToolNames).size, service.value.aiToolNames.length)
  } finally {
    await host.dispose()
  }
})

test('database chat session route returns 405 for non-POST requests', async t => {
  const directory = temporaryDirectory(t, 'chat-route-405-')
  withEnv(t, { DSH_HOME: directory, APPDATA: join(directory, 'appdata') })
  const host = hostFixture()
  try {
    apply(host.ctx, {})
    const route = host.routes.get('/plugins/database/chat/session')
    const { res, state, json } = responseRecorder()

    route.handler({ method: 'GET' }, res)

    assert.equal(state.status, 405)
    assert.match(json().error, /POST/)
  } finally {
    await host.dispose()
  }
})

test('database chat session route creates a hidden side session through host agent services', async t => {
  const directory = temporaryDirectory(t, 'chat-route-200-')
  withEnv(t, { DSH_HOME: directory, APPDATA: join(directory, 'appdata') })
  const host = hostFixture()
  const created = []
  host.setService('agents', {
    async create(options) {
      created.push(options)
      return { agent: { id: 'chat-1' } }
    },
  })
  host.setService('agentPresets', {
    async resolve(id) { return { id } },
    async mount() {},
  })
  host.setService('agentDefaultModel', { currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }) })
  try {
    apply(host.ctx, {})
    const route = host.routes.get('/plugins/database/chat/session')
    const { res, state, json } = responseRecorder()

    route.handler({ method: 'POST' }, res)
    await waitForStatus(state)

    assert.equal(state.status, 200)
    assert.deepEqual(json(), { sessionId: 'chat-1' })
    assert.equal(created.length, 1)
    assert.equal(created[0].meta.cwd, join(directory, 'database-chat'))
    assert.equal(created[0].meta.origin, 'side')
    assert.equal(created[0].meta.agentPreset, 'database-chat')
  } finally {
    await host.dispose()
  }
})

test('database chat session route returns 503 when side services are missing', async t => {
  const directory = temporaryDirectory(t, 'chat-route-503-')
  withEnv(t, { DSH_HOME: directory, APPDATA: join(directory, 'appdata') })
  const host = hostFixture()
  try {
    apply(host.ctx, {})
    const route = host.routes.get('/plugins/database/chat/session')
    const { res, state, json } = responseRecorder()

    route.handler({ method: 'POST' }, res)
    await waitForStatus(state)

    assert.equal(state.status, 503)
    assert.equal(json().error, '当前宿主版本不支持插件内嵌会话。')
  } finally {
    await host.dispose()
  }
})