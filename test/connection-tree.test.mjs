import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { SchemaCache } from '../src/client/schema/schema-cache.ts'
import { treeFocusKey } from '../src/client/tree-focus.ts'

test('tables cache reuses catalog after the first load', async () => {
  let tableCalls = 0
  const catalog = async (_connection, input) => {
    if (input.kind === 'schemas') return { items: [{ name: 'app' }], more: false, collectedAt: '', source: 'test' }
    if (input.kind === 'tables') {
      tableCalls += 1
      return { items: [{ name: 'orders', kind: 'BASE TABLE' }], more: false, collectedAt: '', source: 'test' }
    }
    throw new Error(`unexpected ${input.kind}`)
  }
  const cache = new SchemaCache(catalog)
  const connection = { id: 'c1', generation: 'g1', dialect: 'mysql', name: '订单库', environment: 'sit', database: 'app', version: '8', live: true }
  await cache.loadSchemas(connection)
  await cache.loadTables(connection, 'app')
  await cache.loadTables(connection, 'app')
  assert.equal(tableCalls, 1)
  assert.equal(cache.tablesSnapshot(connection, 'app')?.[0]?.name, 'orders')
})

test('switching schema focus keys do not keep the previous table', () => {
  assert.equal(treeFocusKey({ kind: 'table', schema: 'old', table: 'users', objectKind: 'table' }), 'table:old:users')
  assert.equal(treeFocusKey({ kind: 'schema', schema: 'new' }), 'schema:new')
})

test('expanded connection sidebar reserves a separate gutter track', () => {
  const css = readFileSync(new URL('../src/client/style.css', import.meta.url), 'utf8')
  assert.match(css, /\.db-object-sidebar:not\(\.is-collapsed\)\{display:grid;grid-template-columns:minmax\(0,1fr\) 5px/)
  assert.match(css, /\.db-object-sidebar:not\(\.is-collapsed\)>\.db-pane-gutter-x\{position:relative;/)
})

test('sidebar drag scales continuously and collapses only at the far left', () => {
  const source = readFileSync(new URL('../src/client/workspace/shell/workbench-shell.tsx', import.meta.url), 'utf8')
  // 无极缩放：宽度连续生效，只有拖到最左（≤ SIDEBAR_COLLAPSE）才收进 40 图标轨；
  // 收起态拖右侧或点展开按钮都能恢复。
  assert.match(source, /width <= SIDEBAR_COLLAPSE/)
  assert.match(source, /PANE_RAIL \+ delta/)
  assert.match(source, /onResize=\{beginResize\}/)
})

test('connection more menu includes copy', () => {
  const source = readFileSync(new URL('../src/client/workspace/shell/connection-tree-branch.tsx', import.meta.url), 'utf8')
  const workbench = readFileSync(new URL('../src/client/workspace/shell/workbench-shell.tsx', import.meta.url), 'utf8')
  assert.match(source, /复制连接/)
  assert.match(source, /role="menuitem"[^\n]*onRefresh/ )
  assert.doesNotMatch(source.slice(source.indexOf('className="db-tree-conn-actions"'),source.indexOf('{overflow &&')), /onRefresh/)
  assert.match(workbench, /const \[connectionMenu, setConnectionMenu\]/)
  assert.match(source, /onOpenOverflow/)
  assert.doesNotMatch(source, /useState<\{ x: number; y: number \}>/)
})

test('Kafka catalog roots sit on the connection tree, not in the overview switcher', () => {
  const kafka = readFileSync(new URL('../src/client/data-sources/kafka.tsx', import.meta.url), 'utf8')
  const branch = readFileSync(new URL('../src/client/workspace/shell/connection-tree-branch.tsx', import.meta.url), 'utf8')
  const workbench = readFileSync(new URL('../src/client/workspace/shell/workbench-shell.tsx', import.meta.url), 'utf8')
  const overview = readFileSync(new URL('../src/client/kafka/overview.tsx', import.meta.url), 'utf8')
  const descriptor = readFileSync(new URL('../src/shared/data-sources/kafka.ts', import.meta.url), 'utf8')
  assert.match(descriptor, /showsSchemaTree: false/)
  assert.match(kafka, /filterNoun: '分类'/)
  assert.match(kafka, /roots: \[\{ id: 'topics', label: 'Topic' \}, \{ id: 'groups', label: '消费组' \}\]/)
  assert.match(branch, /tree\?\.nodes\?\.\(item\) \?\? tree\?\.roots/)
  assert.match(branch, /CatalogRootNode/)
  assert.doesNotMatch(branch, /loadSchemas|SchemaTreeNode/)
  assert.match(workbench, /SqlConnectionTree/)
  const sqlTree=readFileSync(new URL('../src/client/sql/connection-tree.tsx',import.meta.url),'utf8')
  assert.match(sqlTree,/loadSchemas/)
  // 加载控制器由 ref 持有：卸载或切换连接时中止当前请求（含取消后的重试请求）。
  assert.match(sqlTree,/controllerRef\.current\?\.abort\(\)/)
  assert.match(branch, /visibleCatalogChildren/)
  assert.match(branch, /canFilterChildren &&/)
  assert.doesNotMatch(branch, /showsSchemaTree && <button/)
  assert.doesNotMatch(branch, /dialect === ['"]kafka['"]/)
  assert.doesNotMatch(branch, /dialect === ['"]redis['"]/)
  assert.match(workbench, /preferredCatalogRoot/)
  assert.match(workbench, /VisibleCatalogDialog/)
  assert.doesNotMatch(workbench, /filterRequest/)
  assert.match(workbench, /catalogRoot/)
  assert.match(overview, /catalog === 'groups' \? 'groups' : 'topics'/)
  // 对象列表挂在左树：overview 只负责详情，不再自带 SearchTree 与分页列表。
  assert.doesNotMatch(overview, /SearchTreeSplit|usePagedList|groupsReplace\(\)|db-search-tree-modes/)
  const catalogTree = readFileSync(new URL('../src/client/kafka/catalog-tree.tsx', import.meta.url), 'utf8')
  assert.match(catalogTree, /folder:groups/)
  assert.match(catalogTree, /onSelectObject/)
  assert.match(kafka, /render: KafkaCatalogTree/)
  assert.match(workbench, /onSelectObject=/)
  assert.match(workbench, /readHomeList/)
  assert.doesNotMatch(overview, /groupsLoaded|startGroups|setMode\(/)
})

test('catalog child visibility is a connection menu, not a SQL-only dialog', () => {
  const redis = readFileSync(new URL('../src/client/data-sources/redis.tsx', import.meta.url), 'utf8')
  const pane = readFileSync(new URL('../src/client/sql/workspace-bindings.tsx', import.meta.url), 'utf8')
  const actions = readFileSync(new URL('../src/client/tree-pane-actions.ts', import.meta.url), 'utf8')
  assert.match(redis, /filterNoun: '数据库'/)
  assert.doesNotMatch(pane, /VisibleSchemaDialog|VisibleCatalogDialog|filterRequest|openFilter/)
  assert.doesNotMatch(actions, /openFilter/)
})

test('a started connection updates only its row without applying a partial workspace snapshot', () => {
  const source = readFileSync(new URL('../src/client/workspace/shell/database-workspace.tsx', import.meta.url), 'utf8')
  assert.match(source, /const applyStarted = useCallback/)
  assert.match(source, /advanceStructureRevision\(started\.structureRevision\)/)
  assert.doesNotMatch(source, /applySnapshot\(\{ connections: \[started\.connection\]/)
})

test('a new connection placed in a folder submits only that node', () => {
  const source = readFileSync(new URL('../src/client/workspace/shell/database-workspace.tsx', import.meta.url), 'utf8')
  const placement = source.slice(source.indexOf('const placeInFolder'), source.indexOf('const connected'))
  assert.match(placement, /bridge\.connectionState/)
  assert.match(placement, /advanceStructureRevision\(state\.structureRevision\)/)
  assert.match(placement, /revision: structureRevisionRef\.current/)
  assert.match(placement, /beforeId: null/)
  assert.doesNotMatch(placement, /bridge\.organizeWorkspace/)
  assert.doesNotMatch(placement, /applySnapshot/)
})

test('a connection that just went live auto-expands one level; recovery does not', () => {
  const workbench = readFileSync(new URL('../src/client/workspace/shell/workbench-shell.tsx', import.meta.url), 'utf8')
  // 连接成功后只自动展开连接这一级（挂出第一层目录），库/表等深层仍由用户点开；
  // 页面加载时已在线的连接（previousLive 未记录过 false）与 kind=recover 的自动恢复都不展开。
  assert.match(workbench, /previousLive\.current\.get\(item\.id\) === false/)
  assert.match(workbench, /item\.lifecycle\?\.kind !== 'recover'/)
  assert.match(workbench, /missing\.length \? \[\.\.\.ids, \.\.\.missing\] : ids/)
})

test('every expandable tree row toggles on double-click, not just some levels', () => {
  const branch = readFileSync(new URL('../src/client/workspace/tree/tree-branch.tsx', import.meta.url), 'utf8')
  const schemaNode = readFileSync(new URL('../src/client/schema-tree-node.tsx', import.meta.url), 'utf8')
  const queryTree = readFileSync(new URL('../src/client/sql/connection-tree.tsx', import.meta.url), 'utf8')
  // 统一在 TreeBranch 兜底：有子级的行双击切换展开/收起；调用方传了 onDoubleClick 时以它为准
  //（连接行、表对象有各自的主操作）。双击第二击不再重复触发打开页签等选中副作用。
  assert.match(branch, /const expandable = showTwist && children !== undefined/)
  assert.match(branch, /onDoubleClick=\{onDoubleClick \?\? \(expandable \?/)
  assert.match(branch, /if \(event\.detail > 1\) return/)
  // 分类层默认折叠，且单击不再强制展开——否则双击永远只能朝「展开」方向走。
  assert.match(schemaNode, /const \[tablesOpen, setTablesOpen\] = useState\(false\)/)
  assert.doesNotMatch(schemaNode, /setTablesOpen\(true\)/)
  assert.doesNotMatch(schemaNode, /setViewsOpen\(true\)/)
  assert.doesNotMatch(queryTree, /setOpen\(true\); setSelectedId/)
})
