import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { SchemaCache } from '../src/client/schema/schema-cache.ts'
import { treeFocusKey } from '../src/client/tree-focus.ts'
import { connectionEnvironmentTag, connectionTypeTag } from '../src/client/workspace/shell/connection-meta.ts'
import { advanceLiveConnections } from '../src/client/workspace/shell/connection-tree-model.ts'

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
  // 窄档是抽屉，不提供拖拽；其余档位一律可拖。
  assert.match(source, /onResize=\{narrow \? undefined : beginResize\}/)
  // ≤1024 只是默认宽度偏好：用户拖过之后以用户宽度为准，否则紧凑档会把拖拽结果吞掉。
  assert.match(source, /sideWidth \?\? \(compactTier \? 176 : 236\)/)
})

test('connection more menu includes copy', () => {
  const source = readFileSync(new URL('../src/client/workspace/shell/connection-tree-branch.tsx', import.meta.url), 'utf8')
  const workbench = readFileSync(new URL('../src/client/workspace/shell/workbench-shell.tsx', import.meta.url), 'utf8')
  assert.match(source, /复制导入命令/)
  assert.match(source, /role="menuitem"[^\n]*onRefresh/ )
  assert.doesNotMatch(source.slice(source.indexOf('className="db-tree-conn-actions"'),source.indexOf('{overflow &&')), /onRefresh/)
  assert.match(workbench, /const \[connectionMenu, setConnectionMenu\]/)
  assert.match(source, /onOpenOverflow/)
  assert.doesNotMatch(source, /useState<\{ x: number; y: number \}>/)
})

test('连接名称后标注环境：不同环境不同短码，未知值归未设置', () => {
  const codes = [['sit', 'SIT'], ['uat', 'UAT'], ['pvt', 'PVT'], ['unset', '未设置'], ['dev', 'SIT'], ['staging', 'UAT'], ['', '未设置']]
  for (const [environment, code] of codes) {
    const tag = connectionEnvironmentTag({ environment })
    assert.equal(tag.code, code, `环境 ${environment} 短码异常`)
    assert.ok(tag.label.length > 0)
  }
  // 环境与方言互不影响：同一行同时给出类型名和环境角标。
  assert.equal(connectionEnvironmentTag({ environment: 'pvt' }).kind, 'pvt')
  assert.equal(connectionTypeTag({ dialect: 'mysql' }).code, 'MySQL')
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
  assert.match(catalogTree, /onOpenObject/)
  assert.match(kafka, /render: KafkaCatalogTree/)
  assert.match(workbench, /onSelectObject=/)
  assert.match(workbench, /onOpenObject=/)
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

test('a connection expands its first level after going live', () => {
  const workbench = readFileSync(new URL('../src/client/workspace/shell/workbench-shell.tsx', import.meta.url), 'utf8')
  const [offline, live] = [{ id: 'a', live: false }, { id: 'a', live: true }]
  let step = advanceLiveConnections(new Set(), [offline])
  assert.deepEqual(step.newlyLive, [])
  step = advanceLiveConnections(step.nextLive, [live])
  assert.deepEqual(step.newlyLive, ['a'])
  // 用户手动折叠后仍是同一在线会话，后续快照更新不能再触发自动展开。
  step = advanceLiveConnections(step.nextLive, [live])
  assert.deepEqual(step.newlyLive, [])
  // 自动恢复保留上次在线标记，恢复完成不重复展开。
  step = advanceLiveConnections(step.nextLive, [{ id: 'a', live: false, lifecycle: { kind: 'recover', status: 'running' } }])
  assert.deepEqual([...step.nextLive], ['a'])
  step = advanceLiveConnections(step.nextLive, [live])
  assert.deepEqual(step.newlyLive, [])
  // 真正断开后重连，重新视为首次上线。
  step = advanceLiveConnections(step.nextLive, [{ id: 'a', live: false }])
  assert.deepEqual([...step.nextLive], [])
  step = advanceLiveConnections(step.nextLive, [live])
  assert.deepEqual(step.newlyLive, ['a'])
  // 挂载时已在线：previousLive 初始化已包含，不算新上线。
  assert.deepEqual(advanceLiveConnections(new Set(['b']), [{ id: 'b', live: true }]).newlyLive, [])
  assert.match(workbench, /previousLive\.current = new Set\(connections\.filter\(item => item\.live\)/)
  assert.match(workbench, /const \{ newlyLive, nextLive \} = advanceLiveConnections\(previous, connections\)/)
  assert.match(workbench, /const next = \[\.\.\.ids, \.\.\.newlyLive\.filter\(id => !ids\.includes\(id\)\)\]/)
  assert.doesNotMatch(workbench, /连接成功后不自动展开/)
})

test('left tree opens catalog object tabs only on double click', () => {
  const action = readFileSync(new URL('../src/client/workspace/workspace-action.ts', import.meta.url), 'utf8')
  const catalogTree = readFileSync(new URL('../src/client/kafka/catalog-tree.tsx', import.meta.url), 'utf8')
  const workbench = readFileSync(new URL('../src/client/workspace/shell/workbench-shell.tsx', import.meta.url), 'utf8')
  assert.match(action, /kind:'open-catalog-object'/)
  assert.match(catalogTree, /onSelect=\{\(\) => onSelectObject\?\./)
  assert.match(catalogTree, /onDoubleClick=\{event => \{[\s\S]*onOpenObject\?\.\(root\.id/)
  const catalogBranch = workbench.slice(workbench.indexOf("if (payload.kind === 'catalog')"), workbench.indexOf("if (payload.kind === 'open-catalog-object')"))
  assert.match(catalogBranch, /focusCatalogObject/)
  assert.doesNotMatch(catalogBranch, /openCatalogObject|workbenchTabs\.open/)
  assert.match(catalogBranch, /updateHomeList\(item\.id, \{ category: catalogCategory\(payload\.root\) \}\)/)
  assert.match(catalogBranch, /workbenchTabs\.setActive\(OBJECT_LIST_TAB_ID\)/)
  const openBranch = workbench.slice(workbench.indexOf("if (payload.kind === 'open-catalog-object')"), workbench.indexOf("if (payload.kind === 'focus')"))
  assert.match(openBranch, /openCatalogObject\(item, payload\.root, payload\.selection\)/)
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

test('连接行第二行只给类型名：不再带 IP / 端口 / 库名', () => {
  const base = { generation: 'g1', live: true, name: 'x', environment: 'sit', version: '1.0' }
  const cases = [
    ['mysql', 'MySQL'], ['postgresql', 'PostgreSQL'], ['sqlite', 'SQLite'], ['sqlserver', 'SQL Server'], ['oracle', 'Oracle'],
    ['oceanbase-mysql', 'OceanBase'], ['oceanbase-oracle', 'OceanBase'], ['redis', 'Redis'], ['kafka', 'Kafka'], ['nacos', 'Nacos'],
  ]
  for (const [dialect, code] of cases) {
    const tag = connectionTypeTag({ ...base, dialect })
    assert.equal(tag.code, code)
    // 用户 2026-12-12 裁决：行内类型名十个字以内，完整类型名只进 title / 无障碍。
    assert.ok(tag.code.length <= 10, `${dialect} 行内类型名超长：${tag.code}`)
    assert.ok(tag.label.length > 0)
    assert.doesNotMatch(tag.code, /\d/)
  }
  // 地址与库名仍在连接设置里，行内不再拼接，避免和名称抢字。
  assert.equal(connectionTypeTag({ ...base, dialect: 'sqlserver' }).code, 'SQL Server')
})
