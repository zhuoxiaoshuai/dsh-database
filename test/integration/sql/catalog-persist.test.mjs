import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { CatalogPersistStore, catalogPersistKey, CATALOG_PERSIST_FILE } from '../../../src/host/catalog-persist.ts'
import { ConnectionService } from '../../../src/host/connection-service.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
import { connectionInput } from '../../support/connection.mjs'
function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-catalog-persist-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

const tables = (...names) => ({ items: names.map(name => ({ name, kind: 'table' })), source: 'show', collectedAt: '2026-11-13T00:00:00.000Z' })

test('should return a snapshot from disk when a new store instance starts', t => {
  const root = workspace(t)
  const first = new CatalogPersistStore({ root })
  assert.equal(first.enabled, true)
  first.set('key-1', tables('orders', 'users'), { connectionId: 'conn-1', kind: 'tables', schema: 'shop' })
  first.dispose()

  const second = new CatalogPersistStore({ root })
  assert.deepEqual(second.get('key-1'), tables('orders', 'users'))
  second.dispose()
})

test('should ignore and recycle an entry older than the ttl', t => {
  const root = workspace(t)
  let now = 1_000
  const store = new CatalogPersistStore({ root, now: () => now, ttlMs: 5_000, flushDelayMs: 0 })
  store.set('key-1', tables('orders'), { connectionId: 'conn-1', kind: 'tables', schema: 'shop' })
  assert.ok(store.get('key-1'))
  now += 5_000
  assert.equal(store.get('key-1'), undefined)
  assert.equal(store.size, 0, '过期条目应被就地回收')
  store.dispose()
})

test('should drop every snapshot of one connection without touching others', t => {
  const root = workspace(t)
  const store = new CatalogPersistStore({ root })
  store.set('a', tables('t1'), { connectionId: 'conn-1', kind: 'tables', schema: 's1' })
  store.set('b', tables('t2'), { connectionId: 'conn-1', kind: 'tables', schema: 's2' })
  store.set('c', tables('t3'), { connectionId: 'conn-2', kind: 'tables', schema: 's1' })
  assert.equal(store.drop({ connectionId: 'conn-1' }), 2)
  assert.equal(store.get('a'), undefined)
  assert.equal(store.get('b'), undefined)
  assert.ok(store.get('c'))

  store.set('d', tables('t4'), { connectionId: 'conn-2', kind: 'tables', schema: 's3' })
  assert.equal(store.drop({ connectionId: 'conn-2', schema: 's1' }), 1)
  assert.ok(store.get('c') === undefined)
  assert.ok(store.get('d'))
  store.dispose()
})

test('should evict the oldest entries when maxEntries is exceeded', t => {
  const root = workspace(t)
  let now = 1_000
  const store = new CatalogPersistStore({ root, now: () => now, maxEntries: 2 })
  store.set('a', tables('t1'), { connectionId: 'c', kind: 'tables', schema: 's' })
  now += 10
  store.set('b', tables('t2'), { connectionId: 'c', kind: 'tables', schema: 's' })
  now += 10
  store.set('c', tables('t3'), { connectionId: 'c', kind: 'tables', schema: 's' })
  assert.equal(store.size, 2)
  assert.equal(store.get('a'), undefined, '最旧的条目应被淘汰')
  assert.ok(store.get('b'))
  assert.ok(store.get('c'))
  store.dispose()
})

test('should refuse a single entry larger than maxBytes', t => {
  const root = workspace(t)
  const store = new CatalogPersistStore({ root, maxBytes: 1024 })
  const big = tables(...Array.from({ length: 200 }, (_, index) => `table_with_a_long_name_${index}`))
  assert.equal(store.set('big', big, { connectionId: 'c', kind: 'tables', schema: 's' }), false)
  assert.equal(store.size, 0)
  assert.equal(store.set('small', tables('a'), { connectionId: 'c', kind: 'tables', schema: 's' }), true)
  store.dispose()
})

test('should stay inert when disabled', t => {
  const root = workspace(t)
  const store = new CatalogPersistStore({ root, enabled: false })
  assert.equal(store.set('a', tables('t1'), { connectionId: 'c', kind: 'tables', schema: 's' }), false)
  assert.equal(store.get('a'), undefined)
  store.flush()
  assert.equal(existsSync(join(root, CATALOG_PERSIST_FILE)), false, '关闭时不得写盘')
  store.dispose()
})

test('should start empty and recover when the cache file is corrupt', t => {
  const root = workspace(t)
  writeFileSync(join(root, CATALOG_PERSIST_FILE), '{ not json', 'utf8')
  const store = new CatalogPersistStore({ root })
  assert.equal(store.size, 0)
  assert.equal(store.get('a'), undefined)
  store.set('a', tables('t1'), { connectionId: 'c', kind: 'tables', schema: 's' })
  store.flush()
  const parsed = JSON.parse(readFileSync(join(root, CATALOG_PERSIST_FILE), 'utf8'))
  assert.equal(parsed.version, 1)
  store.dispose()
})

test('should delete the cache file when nothing is left to persist', t => {
  const root = workspace(t)
  const store = new CatalogPersistStore({ root })
  store.set('a', tables('t1'), { connectionId: 'c', kind: 'tables', schema: 's' })
  store.flush()
  assert.equal(existsSync(join(root, CATALOG_PERSIST_FILE)), true)
  store.drop({ connectionId: 'c' })
  assert.equal(existsSync(join(root, CATALOG_PERSIST_FILE)), false)
  store.dispose()
})

test('should build one stable key across reconnects and split identities', () => {
  const input = { kind: 'tables', schema: 'shop', offset: 0 }
  const identity = ['mysql', '10.0.0.8', 3306, 'app', 'shop']
  assert.equal(catalogPersistKey(identity, input), catalogPersistKey([...identity], { ...input }))
  assert.notEqual(catalogPersistKey(identity, input), catalogPersistKey(['mysql', '10.0.0.8', 3306, 'readonly', 'shop'], input))
  assert.notEqual(catalogPersistKey(identity, input), catalogPersistKey(identity, { ...input, schema: 'crm' }))
})

function readDispatches(file) {
  return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : []
}

async function openService(directory, marker) {
  const service = new ConnectionService(() => true, directory, undefined, undefined, undefined, undefined,
    () => new Worker(new URL('../../fixtures/sql-catalog-worker.mjs', import.meta.url), { workerData: { marker } }))
  const connection = await service.open(connectionInput(), false)
  return { service, connection }
}

test('should return the persisted table list as stale and leave the refresh to the caller', async t => {
  const directory = temporaryDirectory(t, 'catalog-persist-service-')
  const firstMarker = join(directory, 'first.jsonl')
  const first = await openService(directory, firstMarker)
  const live = await first.service.catalog(first.connection.id, first.connection.generation, { kind: 'tables', schema: 'app' })
  assert.equal(live.items[0].name, 'records')
  assert.equal(live.stale, undefined, '实时读取不带过期标记')
  assert.equal(readDispatches(firstMarker).length, 1)
  await first.service.dispose()

  const secondMarker = join(directory, 'second.jsonl')
  const second = await openService(directory, secondMarker)
  t.after(() => second.service.dispose())
  const cached = await second.service.catalog(second.connection.id, second.connection.generation, { kind: 'tables', schema: 'app' })
  assert.equal(cached.items[0].name, 'records', '重连后先渲染落盘快照')
  assert.equal(cached.stale, true, '落盘快照必须标注 stale，供上层显示刷新中/重试')
  await new Promise(resolve => setTimeout(resolve, 100))
  assert.equal(readDispatches(secondMarker).length, 0, '宿主不再自动补刷，刷新由能看到状态的调用方驱动')

  const refreshed = await second.service.catalog(second.connection.id, second.connection.generation, { kind: 'tables', schema: 'app', refresh: true })
  assert.equal(refreshed.stale, undefined)
  assert.equal(readDispatches(secondMarker).length, 1, 'refresh 请求确实重新读取')
})

test('should not persist a searched table list', async t => {
  const directory = temporaryDirectory(t, 'catalog-persist-search-')
  const marker = join(directory, 'search.jsonl')
  const session = await openService(directory, marker)
  await session.service.catalog(session.connection.id, session.connection.generation, { kind: 'tables', schema: 'app', search: 'rec' })
  await session.service.dispose()
  const store = new CatalogPersistStore({ root: directory })
  assert.equal(store.size, 0, '搜索结果是局部视图，不进入持久缓存')
  store.dispose()
})
