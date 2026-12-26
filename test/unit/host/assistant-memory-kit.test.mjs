import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  createPluginAssistantMemoryContext,
  createPluginAssistantMemoryStore,
  createPluginAssistantMemoryTool,
  getPluginAssistantMemoryStore,
  normalizePluginNamespace,
  pluginAssistantMemoryPath,
  pluginAssistantMemoryRoot,
} from '../../../src/chat-kit/host/index.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
import { withEnv } from '../../support/with-env.mjs'

test('plugin assistant memory paths are namespaced under DSH_HOME and reject unsafe namespaces', t => {
  const directory = temporaryDirectory(t, 'memory-kit-path-')
  withEnv(t, { DSH_HOME: directory })

  assert.equal(pluginAssistantMemoryRoot('api-workbench'), join(directory, 'api-workbench'))
  assert.equal(pluginAssistantMemoryPath('api-workbench'), join(directory, 'api-workbench', 'assistant-memory.json'))
  assert.equal(pluginAssistantMemoryPath('api-workbench', { DSH_HOME: directory }), join(directory, 'api-workbench', 'assistant-memory.json'))
  assert.equal(normalizePluginNamespace(' remote-exec '), 'remote-exec')

  for (const bad of ['', '   ', '.', '..', '../escape', 'a/b', 'a\\b']) {
    assert.throws(() => pluginAssistantMemoryPath(bad, { DSH_HOME: directory }), /插件命名空间/)
  }
})

test('plugin assistant memory stores are isolated per namespace with independent singleton snapshots', t => {
  const directory = temporaryDirectory(t, 'memory-kit-isolation-')
  withEnv(t, { DSH_HOME: directory })

  const apiStore = getPluginAssistantMemoryStore({ namespace: 'api-workbench' })
  const remoteStore = getPluginAssistantMemoryStore({ namespace: 'remote-exec' })

  assert.notEqual(apiStore, remoteStore)
  assert.equal(getPluginAssistantMemoryStore({ namespace: 'api-workbench' }), apiStore, '同命名空间复用单例')
  apiStore.remember('doc-style', '接口文档先给结论')
  assert.equal(remoteStore.list().length, 0)
  assert.equal(existsSync(join(directory, 'api-workbench', 'assistant-memory.json')), true)
  assert.equal(existsSync(join(directory, 'remote-exec', 'assistant-memory.json')), false)

  remoteStore.remember('log-style', '日志先给时间线')
  assert.deepEqual(apiStore.list().map(item => item.key), ['doc-style'])
  assert.deepEqual(remoteStore.list().map(item => item.key), ['log-style'])
  assert.deepEqual(JSON.parse(readFileSync(join(directory, 'remote-exec', 'assistant-memory.json'), 'utf8')).entries.map(item => item.key), ['log-style'])
})

test('memory tool factory uses the configured tool name and returns it for allowlist collection', async t => {
  const directory = temporaryDirectory(t, 'memory-kit-tool-')
  const store = createPluginAssistantMemoryStore({ namespace: 'api-workbench', env: { DSH_HOME: directory } })
  const registered = []
  const registerTool = tool => { registered.push(tool) }

  registerTool(createPluginAssistantMemoryTool({ name: 'api_memory', store }))
  assert.deepEqual(registered.map(tool => tool.name), ['api_memory'])

  const [tool] = registered
  const remembered = JSON.parse(await tool.execute({ action: 'remember', key: 'pref', text: '优先返回 JSON' }, {}))
  assert.equal(remembered.ok, true)
  assert.equal(remembered.key, 'pref')
  assert.equal(store.list()[0].text, '优先返回 JSON')

  const rejected = JSON.parse(await tool.execute({ action: 'list', extra: 'x' }, {}))
  assert.equal(rejected.ok, false)
  assert.equal(rejected.code, 'INVALID_ARGUMENTS')
  assert.match(rejected.error, /api_memory 不接受参数：extra。/)
})

test('memory tool factory runs the configured owner authorization before touching the store', async t => {
  const directory = temporaryDirectory(t, 'memory-kit-authorize-')
  const store = createPluginAssistantMemoryStore({ namespace: 'demo', env: { DSH_HOME: directory } })
  const seen = []
  const tool = createPluginAssistantMemoryTool({
    name: 'demo_memory',
    store,
    authorize: execution => {
      seen.push(execution)
      if (execution?.owner !== 'ok') throw new Error('OWNER_REJECTED')
    },
  })

  await assert.rejects(() => tool.execute({ action: 'remember', key: 'k', text: '内容' }, { owner: 'bad' }), /OWNER_REJECTED/)
  assert.equal(store.list().length, 0)
  const listed = JSON.parse(await tool.execute({ action: 'list' }, { owner: 'ok' }))
  assert.equal(listed.ok, true)
  assert.deepEqual(seen.map(item => item.owner), ['bad', 'ok'])
})

test('memory context factory registers a per-plugin runtime context using its own store', t => {
  const directory = temporaryDirectory(t, 'memory-kit-context-')
  const store = createPluginAssistantMemoryStore({ namespace: 'api-workbench', env: { DSH_HOME: directory } })
  const memoryContext = createPluginAssistantMemoryContext({ namespace: 'api-workbench', store: () => store })
  const definitions = []

  assert.equal(memoryContext.name, 'api-workbench-memory-context')
  assert.equal(memoryContext.contextName, 'api-workbench-assistant-memory')
  assert.deepEqual(memoryContext.inject, ['systemPrompt'])
  memoryContext.apply({ systemPrompt: { context(definition) { definitions.push(definition); return () => {} } } })

  assert.equal(definitions.length, 1)
  assert.equal(definitions[0].name, 'api-workbench-assistant-memory')
  assert.equal(definitions[0].order, 150)
  assert.equal(definitions[0].required, true)
  assert.equal(definitions[0].interpolate, false)
  assert.equal(definitions[0].text(), '')
  store.remember('pref', '优先返回 JSON')
  assert.match(definitions[0].text(), /- \[pref\] 优先返回 JSON/)
})