import test from 'node:test'
import assert from 'node:assert/strict'
import {
  COMPLETION_USAGE_MAX_ENTRIES,
  COMPLETION_USAGE_STORAGE_KEY,
  completionUsageKey,
  createCompletionUsageStore,
  parseCompletionUsage,
} from '../../../src/client/sql/completion/usage.ts'

const table = (overrides = {}) => ({
  kind: 'table',
  connectionId: 'conn-1',
  dialect: 'mysql',
  schema: 'biz',
  table: 'users',
  ...overrides,
})

const column = (overrides = {}) => ({
  kind: 'column',
  connectionId: 'conn-1',
  dialect: 'mysql',
  schema: 'biz',
  table: 'users',
  column: 'id',
  ...overrides,
})

function memoryStorage(initial = null) {
  const values = new Map(initial == null ? [] : [[COMPLETION_USAGE_STORAGE_KEY, initial]])
  return {
    getItem(key) { return values.get(key) ?? null },
    setItem(key, value) { values.set(key, value) },
    read(key = COMPLETION_USAGE_STORAGE_KEY) { return values.get(key) ?? null },
  }
}

test('completion usage records counts and recent use in versioned local storage', () => {
  const storage = memoryStorage()
  const store = createCompletionUsageStore({ storage, listen: false })
  assert.equal(store.get(table()), undefined)

  store.record(table(), 1000)
  store.record(table(), 2000)

  assert.deepEqual(store.get(table()), { count: 2, lastUsedAt: 2000 })
  const stored = JSON.parse(storage.read())
  assert.equal(stored.version, 1)
  assert.deepEqual(stored.entries[completionUsageKey(table())], { count: 2, lastUsedAt: 2000 })
})

test('completion usage keys isolate connections and tables while normalizing keywords', () => {
  assert.notEqual(completionUsageKey(table()), completionUsageKey(table({ connectionId: 'conn-2' })))
  assert.notEqual(completionUsageKey(table()), completionUsageKey(table({ schema: 'other' })))
  assert.notEqual(completionUsageKey(column()), completionUsageKey(column({ table: 'orders' })))
  assert.equal(completionUsageKey(table({ table: 'USERS' })), completionUsageKey(table()))
  assert.equal(completionUsageKey({ kind: 'keyword', keyword: ' limit ' }), completionUsageKey({ kind: 'keyword', keyword: 'LIMIT' }))
})

test('completion usage parser ignores corrupted entries and unknown versions', () => {
  assert.equal(parseCompletionUsage(null).size, 0)
  assert.equal(parseCompletionUsage('{').size, 0)
  assert.equal(parseCompletionUsage(JSON.stringify({ version: 2, entries: {} })).size, 0)
  assert.equal(parseCompletionUsage(JSON.stringify({ version: 1, entries: [] })).size, 0)

  const parsed = parseCompletionUsage(JSON.stringify({
    version: 1,
    entries: {
      good: { count: 2, lastUsedAt: 10 },
      zero: { count: 0, lastUsedAt: 10 },
      fraction: { count: 1.5, lastUsedAt: 10 },
      negativeTime: { count: 1, lastUsedAt: -1 },
      missing: null,
    },
  }))
  assert.deepEqual([...parsed], [['good', { count: 2, lastUsedAt: 10 }]])
})

test('completion usage storage failures keep the in-memory count usable', () => {
  const store = createCompletionUsageStore({
    storage: {
      getItem() { throw new Error('blocked') },
      setItem() { throw new Error('blocked') },
    },
    listen: false,
  })
  store.record(table(), 500)
  assert.deepEqual(store.get(table()), { count: 1, lastUsedAt: 500 })
  assert.equal(store.size(), 1)
})

test('completion usage prunes old low-frequency entries when exceeding capacity', () => {
  const entries = {}
  for (let index = 0; index <= COMPLETION_USAGE_MAX_ENTRIES; index++) {
    entries[completionUsageKey(table({ table: `t_${index}` }))] = { count: 1, lastUsedAt: index }
  }
  const storage = memoryStorage(JSON.stringify({ version: 1, entries }))
  const store = createCompletionUsageStore({ storage, listen: false })
  store.record(table({ table: 'hot' }), COMPLETION_USAGE_MAX_ENTRIES + 10)

  assert.equal(store.size(), COMPLETION_USAGE_MAX_ENTRIES)
  assert.equal(store.get(table({ table: 't_0' })), undefined)
  assert.deepEqual(store.get(table({ table: 'hot' })), { count: 1, lastUsedAt: COMPLETION_USAGE_MAX_ENTRIES + 10 })
  assert.ok(store.get(table({ table: `t_${COMPLETION_USAGE_MAX_ENTRIES}` })))
})