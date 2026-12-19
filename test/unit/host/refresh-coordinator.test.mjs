import test from 'node:test'
import assert from 'node:assert/strict'
import { SchemaCache } from '../../../src/client/schema/schema-cache.ts'
import { blendLiveConnection, mergeWorkspaceConnections, refreshCatalogLayer } from '../../../src/client/schema/refresh.ts'

test('connection status changes refresh without replacing generation or local drafts', () => {
  const previous = {id:'c',dialect:'mysql',generation:'g',live:true,name:'db',environment:'sit',database:'app',version:'8',health:'ok',workbench:{queryTabs:[{id:'draft',sql:'SELECT draft'}]}}
  for (const health of ['degraded','failed']) {
    const next = {...previous,health,workbench:undefined}
    const merged = mergeWorkspaceConnections([previous],[next])[0]
    assert.notEqual(merged,previous)
    assert.equal(merged.health,health)
    assert.equal(merged.generation,'g')
    assert.equal(merged.workbench.queryTabs[0].sql,'SELECT draft')
  }
})

test('refresh keeps the previous snapshot until replacement succeeds', async () => {
  let calls = 0
  let release
  const catalog = async () => {
    calls += 1
    if (calls === 1) return { items: [{ name: 'old' }], more: false, collectedAt: '', source: 'test' }
    await new Promise(resolve => { release = resolve })
    return { items: [{ name: 'fresh' }], more: false, collectedAt: '', source: 'test' }
  }
  const cache = new SchemaCache(catalog)
  const connection = { id: 'c1', generation: 'g1', dialect: 'mysql', name: 'n', environment: 'sit', database: 'biz', version: '8' }
  await cache.loadSchemas(connection)
  const pending = cache.loadSchemas(connection, { refresh: true })
  assert.equal(cache.schemasSnapshot(connection)?.[0]?.name, 'old')
  release?.()
  await pending
  assert.equal(cache.schemasSnapshot(connection)?.[0]?.name, 'fresh')
})

test('connection refresh also reloads loaded schemas but not siblings or table details', async () => {
  const calls = []
  let externalDdl = false
  const catalog = async (_connection, input) => {
    calls.push(`${_connection.id}:${input.kind}:${input.schema || ''}:${input.table || ''}`)
    if (input.kind === 'schemas') return { items: [{ name: 'app' }], more: false, collectedAt: '', source: 'test' }
    if (input.kind === 'tables') return { items: externalDdl ? [{ name: 'orders', kind: 'BASE TABLE' }, { name: 'invoices', kind: 'BASE TABLE' }] : [{ name: 'orders', kind: 'BASE TABLE' }], more: false, collectedAt: '', source: 'test' }
    return { columns: [{ name: 'id' }], collectedAt: '', source: 'test', primaryKeys: ['id'] }
  }
  const cache = new SchemaCache(catalog)
  const first = { id: 'c1', generation: 'g1', dialect: 'mysql', name: 'n', environment: 'sit', database: 'app', version: '8', live: true }
  const second = { id: 'c2', generation: 'g1', dialect: 'mysql', name: 'n2', environment: 'sit', database: 'app', version: '8', live: true }
  await cache.loadSchemas(first)
  await cache.loadTables(first, 'app')
  await cache.loadTable(first, 'app', 'orders')
  await cache.loadTables(second, 'app')
  // 外部 DDL 新加了表：连接层刷新必须带上已加载的库，否则左树永远停在旧表列表。
  externalDdl = true
  calls.length = 0
  await refreshCatalogLayer(cache, first, { layer: 'connection' })
  assert.deepEqual(calls, ['c1:schemas::', 'c1:tables:app:'])
  assert.deepEqual(cache.tablesSnapshot(first, 'app')?.map(row => row.name), ['orders', 'invoices'])
  // 同级连接与表详情不被顺带刷新：刷新只沿本连接已加载的层次往下走。
  assert.deepEqual(cache.tablesSnapshot(second, 'app')?.map(row => row.name), ['orders'])
  assert.equal(cache.detailSnapshot(first, 'app', 'orders')?.columns?.[0]?.name, 'id')
  calls.length = 0
  await refreshCatalogLayer(cache, first, { layer: 'database', schema: 'app' })
  assert.deepEqual(calls, ['c1:tables:app:'])
  assert.ok(cache.detailSnapshot(first, 'app', 'orders'))
})

test('workspace merge keeps unchanged connection object identity', () => {
  const first = { id: 'c1', generation: 'g1', dialect: 'mysql', name: 'n', environment: 'sit', database: 'app', version: '8', live: true, workbench: { schema: 'app' } }
  const listed = [{ ...first }, { id: 'c2', generation: 'g1', dialect: 'mysql', name: 'other', environment: 'sit', database: 'app', version: '8', live: false }]
  const merged = mergeWorkspaceConnections([first], listed)
  assert.equal(merged[0], first)
  assert.equal(merged[1].id, 'c2')
})

test('workspace merge follows server order when connections were reordered', () => {
  const first = { id: 'c1', generation: 'g1', dialect: 'mysql', name: 'n', environment: 'sit', database: 'app', version: '8', live: true }
  const second = { id: 'c2', generation: 'g1', dialect: 'mysql', name: 'other', environment: 'sit', database: 'app', version: '8', live: false }
  const merged = mergeWorkspaceConnections([first, second], [second, first])
  assert.deepEqual(merged.map(row => row.id), ['c2', 'c1'])
  assert.equal(merged[0], second)
  assert.equal(merged[1], first)
})

test('workspace merge refreshes a connection when only its folder changed', () => {
  const previous = { id: 'c1', generation: 'g1', dialect: 'mysql', name: 'n', environment: 'sit', database: 'app', version: '8', live: false }
  const listed = { ...previous, folderId: 'f1' }
  const merged = mergeWorkspaceConnections([previous], [listed])
  assert.equal(merged[0].folderId, 'f1')
  assert.notEqual(merged[0], previous)
  const back = mergeWorkspaceConnections(merged, [{ ...previous }])
  assert.equal(back[0].folderId, undefined)
})

test('blend adopts cleared server filter when snapshot omits visibleSchemas', () => {
  const previous = { id: 'c1', generation: 'g1', dialect: 'mysql', name: 'n', environment: 'sit', database: 'app', version: '8', live: false, workbench: { schema: 'app', visibleSchemas: ['app', 'hr'] } }
  const next = { id: 'c1', generation: 'g2', dialect: 'mysql', name: 'n', environment: 'sit', database: 'app', version: '8.4', live: true, workbench: { schema: 'app' } }
  const blended = blendLiveConnection(previous, next)
  assert.equal(blended.live, true)
  assert.equal(blended.generation, 'g2')
  assert.equal(blended.workbench?.visibleSchemas, undefined)
})

test('blend adopts newer shared server filter', () => {
  const previous = { id: 'c1', generation: 'g1', dialect: 'mysql', name: 'n', environment: 'sit', database: 'app', version: '8', live: true, workbench: { schema: 'app', visibleSchemas: [] } }
  const fresh = { id: 'c1', generation: 'g1', dialect: 'mysql', name: 'n', environment: 'sit', database: 'app', version: '8', live: true, workbench: { schema: 'app', visibleSchemas: ['app'] } }
  const merged = mergeWorkspaceConnections([previous], [fresh])
  assert.deepEqual(merged[0].workbench?.visibleSchemas, ['app'])
})
