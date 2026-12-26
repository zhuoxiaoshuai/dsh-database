import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import {
  createPluginChatSession,
  createPluginChatToolPolicy,
  hidePluginChatPresetFromRoster,
  registerPluginChatHost,
} from '../../../src/chat-kit/host/index.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'

const config = presetId => ({
  presetId,
  directory: () => '/tmp/plugin-chat-test',
  assistant: '示例助手',
})

test('createPluginChatToolPolicy builds a generic policy module whose allowlist comes from the plugin service', () => {
  const restrictions = []
  const guards = []
  const roots = []
  const ctx = {
    get: name => name === 'demo' ? { aiToolNames: ['demo_a', 'demo_b', 'demo_a'] } : undefined,
    tools: {
      setRoot(root) { roots.push(root); return () => {} },
      restrict(options) { restrictions.push(options); return () => {} },
      guard(fn) { guards.push(fn); return () => {} },
    },
    effect(callback) { return callback() },
  }
  const policy = createPluginChatToolPolicy({ name: 'demo-chat-policy', serviceName: 'demo', presetId: 'demo-chat', labels: { assistant: '示例助手', tool: '示例工具' } })

  assert.deepEqual(policy.inject, ['tools', 'demo'])
  policy.apply(ctx)

  assert.deepEqual(restrictions, [{ allow: ['demo_a', 'demo_b'] }])
  assert.equal(roots.length, 1)
  assert.equal(roots[0].get('demo_a'), undefined, '空根注册表里尚未注册工具')
  assert.equal(typeof guards[0], 'function')
  assert.match(guards[0]({ name: 'other_tool' }), /示例助手只允许调用示例工具.*other_tool/)
  assert.equal(guards[0]({ name: 'demo_a' }), undefined)
})

test('createPluginChatToolPolicy refuses to start without any allowlisted tool', () => {
  const policy = createPluginChatToolPolicy({ name: 'demo-chat-policy', serviceName: 'demo', presetId: 'demo-chat' })
  const ctx = { get: () => undefined, tools: {}, effect: () => {} }

  assert.throws(() => policy.apply(ctx), /demo-chat preset 无法启动/)
})

test('createPluginChatSession creates a hidden side session and passes preset, cwd and origin', async t => {
  const cwd = temporaryDirectory(t, 'chat-kit-side-')
  let created
  const result = await createPluginChatSession({ presetId: 'demo-chat', directory: () => cwd, assistant: '示例助手' }, {
    newSessionId: () => 'session-fixed',
    side: {
      agents: { create: async options => { created = options; return { agent: { id: 'side-1' } } } },
      agentPresets: { resolve: async id => ({ id }), mount: async () => {} },
      agentDefaultModel: { currentSelection: () => ({ provider: 'p', model: 'm', reasoningEffort: 'high' }) },
    },
  })

  assert.deepEqual(result, { status: 200, body: { sessionId: 'side-1' } })
  assert.equal(String(created.sessionId), 'session-fixed')
  assert.equal(created.meta.cwd, cwd)
  assert.equal(created.meta.origin, 'side')
  assert.equal(created.meta.agentPreset, 'demo-chat')
  assert.equal(created.agentOptions.model, 'm')
})

test('createPluginChatSession returns 503 unsupported when side services are unavailable', async () => {
  const errors = []
  const result = await createPluginChatSession(config('demo-chat'), { onError: message => errors.push(message), side: {} })

  assert.deepEqual(result, { status: 503, body: { error: '当前宿主版本不支持插件内嵌会话。' } })
  assert.equal(errors.length, 1)
  assert.match(errors[0], /宿主缺少 side 会话创建服务/)
})

test('createPluginChatSession returns 503 with a generic message when side creation fails', async () => {
  const missing = await createPluginChatSession(config('demo-chat'))
  assert.equal(missing.status, 503)
  assert.equal(missing.body.error, '当前宿主版本不支持插件内嵌会话。')

  const failed = await createPluginChatSession(config('demo-chat'), {
    side: {
      agents: { create: async () => { throw new Error('disk full') } },
      agentPresets: { resolve: async id => ({ id }), mount: async () => {} },
      agentDefaultModel: { currentSelection: () => ({}) },
    },
  })
  assert.deepEqual(failed, { status: 503, body: { error: '创建示例助手会话失败，请稍后重试。' } })
})

test('hidePluginChatPresetFromRoster hides only the target preset and restores on dispose', async () => {
  const service = { list: async () => [{ id: 'demo-chat' }, { id: 'standard' }] }

  const restore = hidePluginChatPresetFromRoster(service, 'demo-chat')
  assert.deepEqual(await service.list(), [{ id: 'standard' }])

  restore()
  assert.deepEqual(await service.list(), [{ id: 'demo-chat' }, { id: 'standard' }])
  assert.equal(hidePluginChatPresetFromRoster(null, 'demo-chat'), undefined)
  assert.equal(hidePluginChatPresetFromRoster({}, 'demo-chat'), undefined)
})

test('registerPluginChatHost registers a POST-only session route and hides the preset from the roster', async t => {
  const routes = new Map()
  const hidden = []
  const effects = []
  let rosterService = {
    list: async () => [{ id: 'demo-chat' }, { id: 'standard' }],
    resolve: async id => ({ id }),
    mount: async () => {},
  }
  const agents = { create: async options => ({ agent: { id: 'side-1' } }) }
  const agentDefaultModel = { currentSelection: () => ({ provider: 'p', model: 'm' }) }
  const ctx = {
    webServer: { register(route) { routes.set(route.path, route); return () => {} } },
    get: name => name === 'agentPresets' ? rosterService : name === 'agents' ? agents : name === 'agentDefaultModel' ? agentDefaultModel : undefined,
    effect(callback, label) { effects.push(label); return callback() },
    inject(deps, callback) {
      assert.deepEqual(deps, ['agentPresets'])
      callback({ get: () => rosterService, effect: callback => { hidden.push(callback()); return () => {} } })
    },
  }

  registerPluginChatHost(ctx, {
    presetId: 'demo-chat',
    routePath: '/plugins/demo/chat/session',
    directory: () => '/tmp/plugin-chat-test',
    assistant: '示例助手',
    logPrefix: '[demo]',
  })

  const route = routes.get('/plugins/demo/chat/session')
  assert.ok(route, '会话路由必须注册')
  assert.equal(hidden.length, 1, 'preset 隐藏 disposer 必须挂到宿主的 lifetime')
  assert.deepEqual(await rosterService.list(), [{ id: 'standard' }])

  const responseOf = () => {
    const response = { status: 0, body: '', writeHead(status) { response.status = status }, end(body) { response.body = body } }
    return response
  }
  const notAllowed = responseOf()
  route.handler({ method: 'GET' }, notAllowed)
  assert.equal(notAllowed.status, 405)

  const ok = responseOf()
  route.handler({ method: 'POST' }, ok)
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(ok.status, 200)
  assert.deepEqual(JSON.parse(ok.body), { sessionId: 'side-1' })
  assert.equal(effects.some(label => String(label).includes('chat session route')), true)
  hidden.forEach(restore => restore())
  rosterService = { list: async () => [{ id: 'demo-chat' }] }
})

test('registerPluginChatHost returns 503 unsupported when side services are missing', async () => {
  const routes = new Map()
  const ctx = {
    webServer: { register(route) { routes.set(route.path, route); return () => {} } },
    get: () => undefined,
    effect(callback) { return callback() },
  }
  registerPluginChatHost(ctx, {
    presetId: 'demo-chat',
    routePath: '/plugins/demo/chat/session',
    directory: () => '/tmp/plugin-chat-test',
    assistant: '示例助手',
  })
  const response = { status: 0, body: '', writeHead(status) { response.status = status }, end(body) { response.body = body } }
  routes.get('/plugins/demo/chat/session').handler({ method: 'POST' }, response)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(response.status, 503)
  assert.equal(JSON.parse(response.body).error, '当前宿主版本不支持插件内嵌会话。')
})