import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { SchemaCache } from '../src/client/schema/schema-cache.ts'
import { refreshCatalogLayer } from '../src/client/schema/refresh.ts'

const connection = (id = 'c1', generation = 'g1') => ({ id, generation, dialect: 'mysql', name: 'n', environment: 'sit', database: 'app', version: '8', live: true })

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

test('cell detail keeps editing after switching to JSON/XML and searches while editing', () => {
  const viewer = readFileSync(new URL('../src/client/cell-detail-viewer.tsx', import.meta.url), 'utf8')
  // 编辑态不能再被格式化视图顶掉：正文始终是 textarea。
  assert.match(viewer, /\{canEdit \? <textarea/)
  assert.doesNotMatch(viewer, /格式化视图只读/)
  assert.doesNotMatch(viewer, /disabled=\{structured \|\| canEdit\}/)
  assert.doesNotMatch(viewer, /编辑态不支持查找/)
  // 编辑态切换 JSON/XML 是一次显式的草稿格式化，而不是切成只读视图。
  assert.match(viewer, /if \(canEdit && next !== 'raw'\) setDraft\(current => formatValue\(current, next\)\)/)
  // 编辑态搜索按草稿统计命中，回车选中下一处。
  assert.match(viewer, /const searchText = canEdit \? draft : bodyText/)
  assert.match(viewer, /if \(event\.key === 'Enter'\) \{ event\.preventDefault\(\); if \(canEdit\) jumpToMatch\(\) \}/)
})

test('stale table lists offer an in-place refresh instead of silently showing old rows', () => {
  const node = readFileSync(new URL('../src/client/schema-tree-node.tsx', import.meta.url), 'utf8')
  assert.match(node, /tablesStale && !tablesLoading && !tablesError/)
  assert.match(node, /显示上次读取的目录，可能已过期/)
  assert.match(node, /action="刷新"/)
  const tree = readFileSync(new URL('../src/client/sql/connection-tree.tsx', import.meta.url), 'utf8')
  assert.match(tree, /schemasStale && !schemasBusy && !schemasError && !historical/)
  assert.match(tree, /显示上次读取的数据库列表，可能已过期/)
})

test('disconnecting a connection drops its expanded database subtree', () => {
  const workbench = readFileSync(new URL('../src/client/workspace/shell/workbench-shell.tsx', import.meta.url), 'utf8')
  // 展开记录只留给在线/自动恢复中的连接：断线后旧库表不再挂在离线连接下。
  assert.match(workbench, /const next = ids\.filter\(id => \{/)
  assert.match(workbench, /item\.lifecycle\?\.kind === 'recover'/)
  assert.match(workbench, /return !!item\.live \|\| recovering/)
})
