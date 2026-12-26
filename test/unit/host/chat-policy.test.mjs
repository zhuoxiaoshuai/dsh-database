import test from 'node:test'
import assert from 'node:assert/strict'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { applyPluginChatToolPolicy } from '../../../src/chat-kit/host/index.ts'

function namedTool(name) {
  return defineTool({
    name,
    description: name,
    parameters: {},
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute() { return '' },
  })
}

function policyHost() {
  const restrictions = []
  const guards = []
  const roots = []
  const effects = []
  const disposers = []
  const ctx = {
    tools: {
      setRoot(registry) {
        roots.push(registry)
        return () => { roots.push({ disposed: true }) }
      },
      restrict(options) {
        restrictions.push(options)
        return () => { restrictions.push({ disposed: true }) }
      },
      guard(fn) {
        guards.push(fn)
        return () => { guards.push({ disposed: true }) }
      },
    },
    effect(callback, label) {
      effects.push(label)
      const dispose = callback()
      if (typeof dispose === 'function') disposers.push(dispose)
      return dispose
    },
  }
  return { ctx, restrictions, guards, roots, effects, disposers }
}

const databasePolicy = {
  presetId: 'database-chat',
  labels: { assistant: '数据库助手', tool: '数据库工具' },
}

test('chat tool policy restricts tools to the given plugin allowlist', () => {
  const host = policyHost()

  applyPluginChatToolPolicy(host.ctx, { ...databasePolicy, allowedTools: ['db_status', 'db_list', 'db_status'] })

  assert.equal(host.restrictions.length, 1)
  assert.deepEqual(host.restrictions[0], { allow: ['db_status', 'db_list'] })
  assert.equal(host.guards.length, 1)
  assert.equal(host.roots.length, 1)
  assert.equal(host.effects.length, 3)
  assert.deepEqual(host.effects, ['database-chat: filter tool root', 'database-chat: restrict tools', 'database-chat: guard tools'])
})

test('chat tool policy root registry filters inherited and agent-own tools by allowlist', () => {
  const host = policyHost()
  applyPluginChatToolPolicy(host.ctx, { ...databasePolicy, allowedTools: ['db_status'] })

  const root = host.roots[0]
  assert.equal(typeof root.register, 'function')
  assert.equal(typeof root.include, 'function')
  root.register(namedTool('db_status'))
  root.register(namedTool('cua_run_code'))

  assert.equal(root.get('db_status')?.name, 'db_status')
  assert.equal(root.get('cua_run_code'), undefined)
  assert.deepEqual(root.getAll().map(tool => tool.name), ['db_status'])
})

test('chat tool policy root ignores agent-scoped tool restrictions', () => {
  const host = policyHost()
  applyPluginChatToolPolicy(host.ctx, { ...databasePolicy, allowedTools: ['db_status'] })

  const root = host.roots[0]
  const tool = namedTool('db_status')
  root.include({
    get: (name, scope) => scope === undefined && name === 'db_status' ? tool : undefined,
    getAll: scope => scope === undefined ? [tool] : [],
  })
  const agentScope = { kind: 'agent' }

  assert.deepEqual(root.getAll(agentScope).map(item => item.name), ['db_status'])
  assert.equal(root.get('db_status', agentScope)?.name, 'db_status')
})

test('chat tool policy guard rejects calls outside the allowlist', () => {
  const host = policyHost()
  applyPluginChatToolPolicy(host.ctx, { ...databasePolicy, allowedTools: ['db_status'] })

  assert.equal(host.guards[0]({ name: 'db_status' }), undefined)
  assert.match(host.guards[0]({ name: 'cua_run_code' }), /只允许调用数据库工具.*cua_run_code/)
})

test('chat tool policy releases its root, restriction and guard when the scope disposes', () => {
  const host = policyHost()
  applyPluginChatToolPolicy(host.ctx, { ...databasePolicy, allowedTools: ['db_status'] })
  for (const dispose of host.disposers) dispose()

  assert.deepEqual(host.restrictions, [{ allow: ['db_status'] }, { disposed: true }])
  assert.equal(typeof host.guards[0], 'function')
  assert.deepEqual(host.guards[1], { disposed: true })
  assert.equal(host.roots[1]?.disposed, true)
})

test('chat tool policy refuses to start when the plugin registered no AI tools', () => {
  for (const allowedTools of [[], ['  ', '']]) {
    const host = policyHost()
    assert.throws(() => { applyPluginChatToolPolicy(host.ctx, { ...databasePolicy, allowedTools }) }, /无法启动/)
    assert.equal(host.restrictions.length, 0)
    assert.equal(host.guards.length, 0)
    assert.equal(host.roots.length, 0)
  }
})

test('chat tool policy reads the tools service through ctx.get for agent setup scopes', () => {
  const host = policyHost()
  delete host.ctx.tools
  const services = new Map([['tools', { setRoot: root => { host.roots.push(root); return () => {} }, restrict: options => { host.restrictions.push(options); return () => {} }, guard: fn => { host.guards.push(fn); return () => {} } }]])
  host.ctx.get = name => services.get(name)

  applyPluginChatToolPolicy(host.ctx, { allowedTools: ['demo_tool'], presetId: 'demo-chat' })
  assert.deepEqual(host.restrictions, [{ allow: ['demo_tool'] }])
  assert.match(host.guards[0]({ name: 'other' }), /插件助手只允许调用插件工具/)
})