import test from 'node:test'
import assert from 'node:assert/strict'
import { executePluginAssistantMemoryTool as executeAssistantMemoryTool } from '../../../src/chat-kit/host/index.ts'

function entry(key, text, timestamp = 1) {
  return { key, text, createdAt: timestamp, updatedAt: timestamp }
}

function fakeStore(initial = []) {
  let entries = [...initial]
  let writeError
  const state = {
    rememberCalls: [],
    forgetCalls: [],
    failWrites() { writeError = new Error('disk is full: /secret/path') },
    entries: () => entries,
  }
  const store = {
    filePath: '/tmp/fake-assistant-memory.json',
    snapshot: () => [...entries],
    list: () => entries.map(item => ({ ...item })),
    remember(key, text) {
      state.rememberCalls.push({ key, text })
      if (writeError) throw writeError
      const existing = entries.find(item => item.key === key)
      const nextEntry = entry(key, text, existing?.createdAt ?? 10)
      nextEntry.updatedAt = 20
      entries = [nextEntry, ...entries.filter(item => item.key !== key)]
      const evicted = entries.length > 30 ? entries.pop() : undefined
      return { entry: nextEntry, updated: existing !== undefined, ...(evicted === undefined ? {} : { evicted }) }
    },
    forget(key) {
      state.forgetCalls.push(key)
      if (writeError) throw writeError
      const before = entries.length
      entries = entries.filter(item => item.key !== key)
      return { removed: entries.length !== before }
    },
    clear() {
      if (writeError) throw writeError
      entries = []
    },
  }
  return { store, state }
}

test('db_memory rejects missing or unknown actions as validation failures', () => {
  const { store, state } = fakeStore()
  for (const action of [undefined, null, 'clear', 'remember ']) {
    const receipt = executeAssistantMemoryTool(store, { action })
    assert.equal(receipt.ok, false)
    assert.equal(receipt.category, 'validation')
    assert.equal(receipt.code, 'INVALID_ARGUMENTS')
    assert.deepEqual(receipt.allowed, ['remember', 'forget', 'list'])
  }
  assert.equal(state.rememberCalls.length, 0)
  assert.equal(state.forgetCalls.length, 0)
})

test('db_memory remember validates key and text without touching the store', () => {
  const { store, state } = fakeStore()
  for (const input of [
    { action: 'remember', text: '内容' },
    { action: 'remember', key: '   ', text: '内容' },
    { action: 'remember', key: 'bad key', text: '内容' },
    { action: 'remember', key: 'k' },
    { action: 'remember', key: 'k', text: '   ' },
    { action: 'remember', key: 'k', text: 'x'.repeat(201) },
    { action: 'remember', key: 'k', text: 'password=secret' },
  ]) {
    const receipt = executeAssistantMemoryTool(store, input)
    assert.equal(receipt.ok, false, JSON.stringify(input))
    assert.equal(receipt.category, 'validation')
    assert.equal(receipt.code, 'INVALID_ARGUMENTS')
    assert.equal(typeof receipt.error, 'string')
  }
  assert.equal(state.rememberCalls.length, 0)
})

test('db_memory remember returns updated flag, count and evicted key', () => {
  const { store, state } = fakeStore([entry('report-style', '旧口径')])
  const created = executeAssistantMemoryTool(store, { action: 'remember', key: '  naming  ', text: '  表名用小写蛇形  ' })
  assert.deepEqual(created, { ok: true, action: 'remember', key: 'naming', updated: false, count: 2 })

  const updated = executeAssistantMemoryTool(store, { action: 'remember', key: 'report-style', text: '先给结论再给 SQL' })
  assert.deepEqual(updated, { ok: true, action: 'remember', key: 'report-style', updated: true, count: 2 })
  assert.deepEqual(state.rememberCalls.at(-1), { key: 'report-style', text: '先给结论再给 SQL' })

  const many = Array.from({ length: 30 }, (_, index) => entry(`k${index}`, '旧记忆'))
  const full = fakeStore(many)
  const withEviction = executeAssistantMemoryTool(full.store, { action: 'remember', key: 'k30', text: '新记忆' })
  assert.equal(withEviction.ok, true)
  assert.equal(withEviction.updated, false)
  assert.equal(withEviction.count, 30)
  assert.equal(withEviction.evicted, 'k29')
})

test('db_memory forget reports removed and keeps the key normalized', () => {
  const { store, state } = fakeStore([entry('report-style', '口径')])
  const removed = executeAssistantMemoryTool(store, { action: 'forget', key: ' report-style ' })
  assert.deepEqual(removed, { ok: true, action: 'forget', key: 'report-style', removed: true, count: 0 })

  const missing = executeAssistantMemoryTool(store, { action: 'forget', key: 'missing' })
  assert.deepEqual(missing, { ok: true, action: 'forget', key: 'missing', removed: false, count: 0 })
  assert.deepEqual(state.forgetCalls, ['report-style', 'missing'])

  const invalid = executeAssistantMemoryTool(store, { action: 'forget', key: 'bad key' })
  assert.equal(invalid.ok, false)
  assert.equal(invalid.code, 'INVALID_ARGUMENTS')
})

test('db_memory list returns entries, count and limits without mutating store', () => {
  const { store } = fakeStore([entry('a', '一'), entry('b', '二')])
  const receipt = executeAssistantMemoryTool(store, { action: 'list' })
  assert.equal(receipt.ok, true)
  assert.equal(receipt.action, 'list')
  assert.equal(receipt.count, 2)
  assert.deepEqual(receipt.entries.map(item => item.key), ['a', 'b'])
  assert.deepEqual(receipt.limits, { maxEntries: 30, maxTextLength: 200 })
})

test('db_memory hides write failures behind a generic retryable receipt', () => {
  for (const action of ['remember', 'forget']) {
    const { store, state } = fakeStore([entry('k', '内容')])
    state.failWrites()
    const receipt = executeAssistantMemoryTool(store, action === 'remember'
      ? { action, key: 'k', text: '新内容' }
      : { action, key: 'k' })
    assert.equal(receipt.ok, false)
    assert.equal(receipt.category, 'internal')
    assert.equal(receipt.code, 'MEMORY_WRITE_FAILED')
    assert.equal(receipt.retryable, true)
    assert.equal(receipt.error, '保存助手记忆失败，请稍后重试。')
    assert.equal(String(receipt.error).includes('secret'), false)
  }
})