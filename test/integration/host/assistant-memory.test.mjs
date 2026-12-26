import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  ASSISTANT_MEMORY_FILE,
  renderAssistantMemoryContext,
} from '../../../src/chat-kit/shared/assistant-memory.ts'
import {
  createPluginAssistantMemoryStore,
  getPluginAssistantMemoryStore,
  pluginAssistantMemoryPath,
} from '../../../src/chat-kit/host/index.ts'
import { createControlledService, createSurface, connectionOf } from '../../support/ai-harness.mjs'
import { registerV2CandidateTools } from '../../../src/host/ai-tools-v2.ts'
import { applyPluginAssistantMemoryContext } from '../../../src/chat-kit/host/index.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
import { withEnv } from '../../support/with-env.mjs'

/** 数据库助手记忆命名空间：`<DSH_HOME>/database/assistant-memory.json`。 */
const DATABASE_MEMORY_NAMESPACE = 'database'
const assistantMemoryPath = (env = process.env) => pluginAssistantMemoryPath(DATABASE_MEMORY_NAMESPACE, env)
const createAssistantMemoryStore = (options = {}) => createPluginAssistantMemoryStore({ ...options, namespace: DATABASE_MEMORY_NAMESPACE })
const getAssistantMemoryStore = (env = process.env) => getPluginAssistantMemoryStore({ namespace: DATABASE_MEMORY_NAMESPACE, env })

test('assistant memory store upserts by key, preserves createdAt and reloads from disk', t => {
  const directory = temporaryDirectory(t, 'assistant-memory-store-')
  withEnv(t, { DSH_HOME: directory })
  let now = 1000
  const errors = []
  const store = createAssistantMemoryStore({ env: process.env, now: () => now, onError: message => errors.push(message) })

  assert.equal(store.filePath, join(directory, 'database', ASSISTANT_MEMORY_FILE))
  assert.equal(store.filePath, assistantMemoryPath())
  assert.deepEqual(store.list(), [])
  assert.deepEqual(errors, [])

  const first = store.remember('report-style', '  报表先给结论再给 SQL  ')
  assert.equal(first.updated, false)
  assert.equal(first.evicted, undefined)
  assert.deepEqual(first.entry, { key: 'report-style', text: '报表先给结论再给 SQL', createdAt: 1000, updatedAt: 1000 })

  now = 2000
  const second = store.remember('report-style', '报表先给结论、影响面，再给 SQL')
  assert.equal(second.updated, true)
  assert.deepEqual(second.entry, { key: 'report-style', text: '报表先给结论、影响面，再给 SQL', createdAt: 1000, updatedAt: 2000 })
  assert.equal(store.list().length, 1)

  const raw = JSON.parse(readFileSync(join(directory, 'database', ASSISTANT_MEMORY_FILE), 'utf8'))
  assert.equal(raw.version, 1)
  assert.equal(raw.entries[0].key, 'report-style')
  assert.equal(raw.entries[0].createdAt, 1000)

  const reloaded = createAssistantMemoryStore({ filePath: store.filePath })
  assert.deepEqual(reloaded.list(), store.list())
})

test('assistant memory store evicts the least recently updated entry at thirty entries', t => {
  const directory = temporaryDirectory(t, 'assistant-memory-evict-')
  const filePath = join(directory, ASSISTANT_MEMORY_FILE)
  let now = 100
  const store = createAssistantMemoryStore({ filePath, now: () => now })

  for (let index = 0; index < 30; index += 1) {
    now += 1
    store.remember(`k${index}`, `记忆 ${index}`)
  }
  assert.equal(store.list().length, 30)
  assert.equal(store.list()[0].key, 'k29')

  now = 5000
  const evicted = store.remember('k30', '新记忆')
  assert.equal(evicted.updated, false)
  assert.equal(evicted.evicted.key, 'k0')
  assert.equal(store.list().length, 30)
  assert.deepEqual(store.list().map(item => item.key).includes('k0'), false)
  assert.equal(store.list()[0].key, 'k30')

  now = 5001
  const overwritten = store.remember('k1', '更新而不是新增')
  assert.equal(overwritten.updated, true)
  assert.equal(overwritten.evicted, undefined)
  assert.equal(store.list().length, 30)
  assert.deepEqual(store.list().map(item => item.key).includes('k30'), true)
})

test('assistant memory store forgets, clears, validates and rejects malformed values', t => {
  const directory = temporaryDirectory(t, 'assistant-memory-crud-')
  const store = createAssistantMemoryStore({ filePath: join(directory, ASSISTANT_MEMORY_FILE) })

  store.remember('a', '一')
  store.remember('b', '二')
  assert.deepEqual(store.forget('a'), { removed: true })
  assert.deepEqual(store.forget('a'), { removed: false })
  assert.deepEqual(store.list().map(item => item.key), ['b'])

  assert.throws(() => store.remember('bad key', '内容'), /仅允许/)
  assert.throws(() => store.remember('ok', 'x'.repeat(201)), /不能超过/)
  assert.throws(() => store.forget('bad key'), /仅允许/)

  store.clear()
  assert.deepEqual(store.list(), [])
})

test('assistant memory store degrades to empty memory on corrupt files and logs the failure', t => {
  const directory = temporaryDirectory(t, 'assistant-memory-corrupt-')
  withEnv(t, { DSH_HOME: directory })
  const filePath = assistantMemoryPath()
  mkdirSync(dirname(filePath), { recursive: true })
  writeFileSync(filePath, '{not-json', 'utf8')

  const errors = []
  const store = createAssistantMemoryStore({ filePath, onError: message => errors.push(message) })
  assert.deepEqual(store.list(), [])
  assert.equal(errors.length, 1)
  assert.match(errors[0], /读取失败/)

  store.remember('after-corrupt', '仍可继续写入')
  const reloaded = createAssistantMemoryStore({ filePath })
  assert.deepEqual(reloaded.list().map(item => item.key), ['after-corrupt'])
})

test('memory context and db_memory tool read the same singleton snapshot', async t => {
  const directory = temporaryDirectory(t, 'assistant-memory-context-')
  withEnv(t, { DSH_HOME: directory })
  const control = createControlledService({
    connections: [connectionOf({ id: 'sql-a', name: '订单库', generation: 'gen-a' })],
  })
  const surface = createSurface({ service: control.service, extras: [registerV2CandidateTools], v1: false })

  const definitions = []
  applyPluginAssistantMemoryContext({
    systemPrompt: { context(definition) { definitions.push(definition); return () => {} } },
  }, { namespace: 'database' })
  const definition = definitions[0]
  assert.equal(definition.text(), '', '空记忆不注入任何文本')

  const remembered = await surface.invoke('db_memory', { action: 'remember', key: 'report-style', text: '报表先给结论再给 SQL' })
  assert.equal(remembered.ok, true)
  assert.equal(remembered.key, 'report-style')
  assert.equal(remembered.updated, false)

  const expected = renderAssistantMemoryContext([{ key: 'report-style', text: '报表先给结论再给 SQL', createdAt: remembered.count, updatedAt: remembered.count }])
  assert.equal(definition.text().includes('[report-style] 报表先给结论再给 SQL'), true)
  assert.equal(definition.text().split('\n')[0], expected.split('\n')[0])

  const listed = await surface.invoke('db_memory', { action: 'list' })
  assert.equal(listed.ok, true)
  assert.equal(listed.count, 1)
  assert.equal(listed.entries[0].key, 'report-style')
  assert.deepEqual(getAssistantMemoryStore().snapshot().map(item => item.key), ['report-style'])
  assert.equal(existsSync(join(directory, 'database', ASSISTANT_MEMORY_FILE)), true)
  assert.deepEqual(control.dispatch, [], '记忆工具不访问数据库连接')

  const forgotten = await surface.invoke('db_memory', { action: 'forget', key: 'report-style' })
  assert.equal(forgotten.ok, true)
  assert.equal(forgotten.removed, true)
  assert.equal(definition.text(), '')
})