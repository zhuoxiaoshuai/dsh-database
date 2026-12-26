import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { installPluginChat } from '../../../src/chat-kit/host/index.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
import { withEnv } from '../../support/with-env.mjs'

function installHost() {
  const routes = new Map()
  const tools = new Map()
  const services = new Map()
  const presets = []
  const removedPresets = []
  const disposers = []
  const effects = []
  const rosterRows = [{ id: 'chat' }, { id: 'coder' }]

  const agentPresets = {
    async register(definition) {
      presets.push(definition)
      rosterRows.push({ id: definition.id })
      return () => {
        removedPresets.push(definition.id)
        const index = rosterRows.findIndex(row => row.id === definition.id)
        if (index >= 0) rosterRows.splice(index, 1)
      }
    },
    async list() { return [...rosterRows] },
    async resolve(id) { return { id } },
    async mount() {},
  }
  services.set('agentPresets', agentPresets)

  const ctx = {
    webServer: {
      register(route) {
        routes.set(route.path, route)
        return () => { routes.delete(route.path) }
      },
    },
    tools: {
      register(tool) {
        tools.set(tool.name, tool)
        return () => { tools.delete(tool.name) }
      },
    },
    provide(name, value) {
      services.set(name, value)
      return () => { services.delete(name) }
    },
    get(name) { return services.get(name) },
    effect(callback, label) {
      effects.push(label)
      const dispose = callback()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    },
    inject(deps, callback) {
      assert.deepEqual(deps, ['agentPresets'])
      callback({
        get: name => services.get(name),
        effect: (cb, label) => ctx.effect(cb, label),
      })
    },
  }
  return {
    ctx, routes, tools, services, presets, removedPresets, effects, rosterRows,
    setService(name, value) { services.set(name, value) },
    async dispose() { for (const dispose of [...disposers].reverse()) await dispose() },
  }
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

function agentHarness() {
  const seen = { restrictions: [], guards: [], roots: [], contexts: [], effects: [], mounts: [] }
  const ctx = {
    on() { return () => {} },
    effect(callback, label) {
      seen.effects.push(label)
      const dispose = callback()
      if (typeof dispose === 'function') seen.disposers = [...(seen.disposers ?? []), dispose]
      return dispose
    },
    get(name) {
      if (name === 'tools') {
        return {
          setRoot(root) { seen.roots.push(root); return () => {} },
          restrict(options) { seen.restrictions.push(options); return () => {} },
          guard(fn) { seen.guards.push(fn); return () => {} },
        }
      }
      if (name === 'systemPrompt') {
        return { context(definition) { seen.contexts.push(definition); return () => {} } }
      }
      return undefined
    },
  }
  return { ctx, seen }
}

test('installPluginChat needs only a plugin id and whitelist to assemble preset, route, memory and session policy', async t => {
  const directory = temporaryDirectory(t, 'chat-kit-install-')
  withEnv(t, { DSH_HOME: directory, APPDATA: join(directory, 'appdata') })
  const host = installHost()
  const agent = agentHarness()
  let created
  host.setService('agents', {
    async create(options) {
      created = options
      await options.setup(agent.ctx)
      return { agent: { id: 'session-1' } }
    },
  })
  host.setService('agentDefaultModel', { currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat' }) })

  try {
    const installation = installPluginChat(host.ctx, {
      id: 'demo',
      title: '示例助手',
      allowedTools: ['demo_a', 'demo_b'],
    })
    await installation.presetReady

    assert.equal(installation.presetId, 'demo-chat')
    assert.equal(installation.sessionRoute, '/plugins/demo/chat/session')
    assert.equal(installation.memoryRoutePrefix, '/plugins/demo/assistant-memory')
    assert.equal(installation.memoryToolName, 'demo_memory')
    assert.deepEqual(installation.resolveAllowedTools(), ['demo_a', 'demo_b', 'demo_memory'])

    assert.equal(host.presets.length, 1)
    assert.equal(host.presets[0].id, 'demo-chat')
    assert.equal(host.presets[0].name, '示例助手')
    assert.equal(host.presets[0].plugins.some(plugin => String(plugin.name).includes('chat-policy') || String(plugin.name).includes('memory-context')), false)
    const persona = host.presets[0].plugins.find(plugin => plugin.id === 'persona')
    assert.equal(persona.config.prefix, '你是示例助手。', '默认身份句保持最小中性，不写能力清单')
    assert.equal(host.tools.has('demo_memory'), true)
    assert.equal(host.routes.has('/plugins/demo/chat/session'), true)
    assert.equal(host.routes.has('/plugins/demo/assistant-memory'), true)
    assert.equal(host.routes.has('/plugins/demo/assistant-memory/forget'), true)
    assert.deepEqual((await host.services.get('agentPresets').list()).map(row => row.id), ['chat', 'coder'], '专用 preset 从普通会话列表隐藏')

    const { res, state, json } = responseRecorder()
    host.routes.get('/plugins/demo/chat/session').handler({ method: 'POST' }, res)
    const deadline = Date.now() + 2000
    while (state.status === 0 && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 10))
    }

    assert.equal(state.status, 200)
    assert.deepEqual(json(), { sessionId: 'session-1' })
    assert.equal(created.meta.cwd, join(directory, 'demo-chat'))
    assert.equal(created.meta.origin, 'side')
    assert.equal(created.meta.agentPreset, 'demo-chat')
    assert.deepEqual(agent.seen.restrictions, [{ allow: ['demo_a', 'demo_b', 'demo_memory'] }])
    assert.match(agent.seen.guards[0]({ name: 'other_tool' }), /示例助手只允许调用插件工具.*other_tool/)
    assert.equal(agent.seen.guards[0]({ name: 'demo_memory' }), undefined)
    assert.equal(agent.seen.contexts.length, 1)
    assert.equal(agent.seen.contexts[0].name, 'demo-assistant-memory')
    assert.equal(agent.seen.contexts[0].required, true)
    assert.equal(agent.seen.contexts[0].order, 150)

    await host.dispose()
    assert.deepEqual(host.removedPresets, ['demo-chat'])
    assert.equal(host.tools.has('demo_memory'), false)
    assert.equal(host.routes.has('/plugins/demo/chat/session'), false)
    assert.equal(host.routes.has('/plugins/demo/assistant-memory'), false)
  } finally {
    await host.dispose()
  }
})

test('two installed plugin assistants keep their tool whitelists, presets and memory isolated', async t => {
  const directory = temporaryDirectory(t, 'chat-kit-install-isolation-')
  withEnv(t, { DSH_HOME: directory, APPDATA: join(directory, 'appdata') })
  const host = installHost()
  host.setService('api', { aiToolNames: ['api_docs', 'api_invoke'] })

  try {
    const demo = installPluginChat(host.ctx, { id: 'demo', title: '示例助手', allowedTools: ['demo_a'] })
    const api = installPluginChat(host.ctx, { id: 'api-workbench', title: 'API 助手', toolService: 'api' })
    await Promise.all([demo.presetReady, api.presetReady])

    assert.deepEqual(demo.resolveAllowedTools(), ['demo_a', 'demo_memory'])
    assert.deepEqual(api.resolveAllowedTools(), ['api_docs', 'api_invoke', 'api_workbench_memory'])
    assert.deepEqual(host.presets.map(item => item.id), ['demo-chat', 'api-workbench-chat'])
    assert.equal(host.tools.has('demo_memory'), true)
    assert.equal(host.tools.has('api_workbench_memory'), true)
    assert.equal(host.routes.has('/plugins/demo/chat/session'), true)
    assert.equal(host.routes.has('/plugins/api-workbench/chat/session'), true)
    assert.equal(host.routes.has('/plugins/demo/assistant-memory'), true)
    assert.equal(host.routes.has('/plugins/api-workbench/assistant-memory'), true)
  } finally {
    await host.dispose()
  }
})