import test from 'node:test'
import assert from 'node:assert/strict'
import { CatalogOwner } from '../../../src/client/sql/catalog-owner.ts'
import { SchemaCache } from '../../../src/client/schema/schema-cache.ts'
import { refreshCatalogLayer } from '../../../src/client/schema/refresh.ts'

const connection = (id = 'c1', generation = 'g1') => ({ id, generation, dialect: 'mysql', name: 'n', environment: 'sit', database: 'app', version: '8', live: true })

test('workspace catalog transport survives pane remounts and keeps loaded data across carrier generations', async () => {
  const owner = new CatalogOwner(), row = { id: 'same', generation: 'g1', dialect: 'mysql', live: true }
  const calls = []
  const host = { catalog: async () => { calls.push('call'); return { items: [{ name: 'x' }] } } }
  const cache = owner.get(host, [row], () => {})
  assert.equal(owner.get(host, [row], () => {}), cache)
  await cache.loadSchemas(row)
  assert.equal(calls.length, 1)
  let invalidations = 0, adoptions = 0
  const invalidate = cache.invalidateConnection.bind(cache)
  cache.invalidateConnection = connection => { invalidations++; invalidate(connection) }
  const adopt = cache.adoptGeneration.bind(cache)
  cache.adoptGeneration = (from, to) => { adoptions++; adopt(from, to) }
  owner.sync([{ ...row }]); assert.equal(invalidations, 0); assert.equal(adoptions, 0)
  // 载体换代不是新连接：搬代次保留已加载内容，而不是整棵树清空重拉。
  owner.sync([{ ...row, generation: 'g2' }])
  assert.equal(adoptions, 1); assert.equal(invalidations, 0)
  assert.deepEqual(cache.schemasSnapshot({ ...row, generation: 'g2' })?.map(item => item.name), ['x'])
  assert.equal(cache.schemasStatus({ ...row, generation: 'g2' })?.refreshing, undefined)
  owner.sync([{ ...row, generation: 'g2' }]); assert.equal(adoptions, 1)
  // 连接被移除才允许丢弃目录。
  owner.sync([]); assert.equal(invalidations, 1)
  owner.sync([]); assert.equal(invalidations, 1)
  owner.dispose()
})

test('改库后旧目录被丢弃，新代次按新库重新读取', async () => {
  const owner = new CatalogOwner()
  const before = { id: 'c1', generation: 'g1', dialect: 'sqlserver', live: true, database: 'master', settings: { dialect: 'sqlserver', host: '127.0.0.1', port: 1433, username: 'text', database: 'master' } }
  const calls = []
  const host = { catalog: async connection => { calls.push(connection.settings.database); return { items: [{ name: connection.settings.database }] } } }
  const cache = owner.get(host, [before], () => {})
  await cache.loadSchemas(before)
  assert.deepEqual(cache.schemasSnapshot(before)?.map(item => item.name), ['master'])
  let invalidations = 0, adoptions = 0
  const invalidate = cache.invalidateConnection.bind(cache)
  cache.invalidateConnection = connection => { invalidations++; invalidate(connection) }
  const adopt = cache.adoptGeneration.bind(cache)
  cache.adoptGeneration = (from, to) => { adoptions++; adopt(from, to) }
  // 同一连接改了 database 再重连：目标变了，不能把旧库目录搬到新代次。
  const after = { ...before, generation: 'g2', database: 'text', settings: { ...before.settings, database: 'text' } }
  owner.sync([after])
  assert.equal(invalidations, 1); assert.equal(adoptions, 0)
  assert.equal(cache.schemasSnapshot(after), undefined)
  await cache.loadSchemas(after)
  assert.deepEqual(cache.schemasSnapshot(after)?.map(item => item.name), ['text'])
  assert.deepEqual(calls, ['master', 'text'])
  owner.dispose()
})

test('a server-marked stale table list surfaces stale without issuing another request', async () => {
  const calls = []
  const cache = new SchemaCache(async (_connection, input) => {
    calls.push(input)
    if (!input.refresh) return { items: [{ name: 'cached', kind: 'BASE TABLE' }], more: false, stale: true, collectedAt: '', source: 'cache' }
    return { items: [{ name: 'fresh', kind: 'BASE TABLE' }], more: false, collectedAt: '', source: 'show' }
  })
  const c = connection('stale-surface')
  await cache.loadTables(c, 'app')
  assert.equal(calls.length, 1, '落盘快照只渲染，不自动重读')
  assert.equal(cache.tablesStatus(c, 'app')?.stale, true, '服务端 stale 必须让 UI 看到“可能过期”')
  await cache.loadTables(c, 'app')
  assert.equal(calls.length, 1, '自动调用仍不复读')
  await cache.loadTables(c, 'app', { refresh: true })
  assert.equal(cache.tablesStatus(c, 'app')?.stale, undefined, '显式刷新成功后清除过期标记')
  assert.deepEqual(cache.tablesSnapshot(c, 'app')?.map(row => row.name), ['fresh'])
  cache.cancelPending()
})

test('stale schema lists surface the snapshot state the same way', async () => {
  const cache = new SchemaCache(async (_connection, input) => {
    if (!input.refresh) return { items: [{ name: 'app' }], more: false, stale: true, collectedAt: '', source: 'cache' }
    return { items: [{ name: 'app' }, { name: 'hr' }], more: false, collectedAt: '', source: 'show' }
  })
  const c = connection('stale-schemas-surface')
  await cache.loadSchemas(c)
  assert.equal(cache.schemasStatus(c)?.stale, true)
  await cache.loadSchemas(c, { refresh: true })
  assert.equal(cache.schemasStatus(c)?.stale, undefined)
  assert.equal(cache.schemasSnapshot(c)?.length, 2)
  cache.cancelPending()
})

test('loadedSchemas only reports schemas that already have content for this generation', async () => {
  const cache = new SchemaCache(async (_connection, input) => ({
    items: input.kind === 'tables' ? [{ name: 'orders', kind: 'BASE TABLE' }] : [{ name: 'app' }],
    more: false, collectedAt: '', source: 'test',
  }))
  const first = connection('loaded')
  const next = { ...first, generation: 'g2' }
  await cache.loadTables(first, 'app')
  assert.deepEqual(cache.loadedSchemas(first), ['app'])
  assert.deepEqual(cache.loadedSchemas(next), [], '换代内容属于新代次前不冒领')
  cache.cancelPending()
})

test('cascade:false keeps a connection refresh to the schema list', async () => {
  const calls = []
  const cache = new SchemaCache(async (_connection, input) => {
    calls.push(input.kind)
    if (input.kind === 'schemas') return { items: [{ name: 'app' }], more: false, collectedAt: '', source: 'test' }
    return { items: [{ name: 'orders', kind: 'BASE TABLE' }], more: false, collectedAt: '', source: 'test' }
  })
  const c = connection('no-cascade')
  await cache.loadSchemas(c)
  await cache.loadTables(c, 'app')
  calls.length = 0
  await refreshCatalogLayer(cache, c, { layer: 'connection' }, undefined, { cascade: false })
  assert.deepEqual(calls, ['schemas'])
  cache.cancelPending()
})

test('cancelling a schema refresh restores the prior ready snapshot', async () => {
  const pending = []
  const cache = new SchemaCache(async (_connection, input) => {
    if (input.refresh) return await new Promise(resolve => pending.push(resolve))
    return { items: [{ name: 'kept' }], more: false }
  }, { emitCoalesceMs: 0 })
  const conn = { id: 'refresh-cancel', generation: 'g', dialect: 'mysql' }
  await cache.loadSchemas(conn)
  const refresh = cache.loadSchemas(conn, { refresh: true })
  const rejected = assert.rejects(refresh, { name: 'AbortError' })
  assert.equal(pending.length, 1)
  cache.cancelPending()
  await rejected
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(cache.schemasStatus(conn).status, 'ready')
  assert.deepEqual(cache.schemasSnapshot(conn), [{ name: 'kept' }])
})
