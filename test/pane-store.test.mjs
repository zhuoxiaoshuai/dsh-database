import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  PANE_FILE_LIMIT,
  PaneClosedError,
  PaneLimitError,
  PaneStore,
  normalizePaneId,
  paneFileName,
  sanitizePaneRecord,
} from '../src/host/pane-store.ts'
import { ConnectionWorkspaceProjection } from '../src/host/connection-workspace-projection.ts'
import { temporaryDirectory } from './helpers.mjs'

/** 最小页签：目标连接必填（sanitizeWorkbenchTabs 会丢掉没有 target 的项）。 */
const tab = (id, overrides = {}) => ({ id, name: `SQL ${id}`, sql: 'select 1', target: { connectionId: 'c1', schema: 'app' }, sequence: 1, ...overrides })

function makeStore(t) {
  const root = temporaryDirectory(t, 'pane-store-')
  return { store: new PaneStore(root), root, panes: join(root, 'panes') }
}

/* ---------------- paneId 与文件名 ---------------- */

test('P-1 paneId 归一化：非字符串、空、超长、控制字符一律视为没有页签', () => {
  assert.equal(normalizePaneId('tab-7'), 'tab-7')
  assert.equal(normalizePaneId('  tab-7  '), 'tab-7')
  assert.equal(normalizePaneId(''), undefined)
  assert.equal(normalizePaneId('   '), undefined)
  assert.equal(normalizePaneId(undefined), undefined)
  assert.equal(normalizePaneId(42), undefined)
  assert.equal(normalizePaneId('a'.repeat(201)), undefined)
  // 换行会污染日志与 JSON，必须拒绝而不是截断。
  assert.equal(normalizePaneId('tab\n7'), undefined)
  assert.equal(normalizePaneId('tab\u00007'), undefined)
})

test('P-2 文件名取 sha256 前 32 位，原文含路径字符也不落到路径上', () => {
  const name = paneFileName('../../etc/passwd')
  assert.match(name, /^[0-9a-f]{32}\.json$/)
  assert.equal(name, paneFileName('../../etc/passwd'), '同名必须得到同一个文件名')
  assert.notEqual(name, paneFileName('../../etc/passwd2'))
})

/* ---------------- 读写 ---------------- */

test('P-3 首次读写：ensure 建空记录，update 落盘字段按白名单裁剪', t => {
  const { store, panes } = makeStore(t)
  const created = store.ensure('tab-1')
  assert.equal(created.paneId, 'tab-1')
  assert.deepEqual(created.queryTabs, [])
  assert.ok(existsSync(join(panes, paneFileName('tab-1'))))

  store.update('tab-1', {
    connectionId: 'c1',
    schema: 'app',
    view: 'query',
    queryTabs: [tab('sql:1'), tab('sql:2')],
    activeTabId: 'sql:2',
    visibleSchemas: ['app', 'report'],
  })
  const disk = JSON.parse(readFileSync(join(panes, paneFileName('tab-1')), 'utf8'))
  assert.equal(disk.version, 1)
  assert.equal(disk.paneId, 'tab-1')
  assert.equal(disk.connectionId, 'c1')
  assert.equal(disk.schema, 'app')
  assert.equal(disk.view, 'query')
  assert.deepEqual(disk.queryTabs.map(row => row.id), ['sql:1', 'sql:2'])
  assert.equal(disk.activeTabId, 'sql:2')
  assert.deepEqual(disk.visibleSchemas, ['app', 'report'])
  assert.equal(typeof disk.updatedAt, 'string')
  // 白名单字段之外的东西不落盘。
  assert.deepEqual(Object.keys(disk).sort(), ['activeTabId', 'connectionId', 'paneId', 'queryTabs', 'schema', 'updatedAt', 'version', 'view', 'visibleSchemas'].sort())
})

test('P-4 单页签 queryTabs 上限 8，重开后同一 paneId 读到同一份布局', t => {
  const { store, root } = makeStore(t)
  store.ensure('tab-1')
  store.update('tab-1', { queryTabs: Array.from({ length: 12 }, (_, index) => tab(`sql:${index}`)) })
  assert.equal(store.read('tab-1').queryTabs.length, 8)
  // 新建实例读同一目录：文件是唯一真相，不靠内存缓存。
  assert.equal(new PaneStore(root).read('tab-1')?.queryTabs.length, 8)
  assert.equal(new PaneStore(root).read('tab-2'), undefined)
})

test('P-5 关闭即删：remove 后文件消失，晚到的 update 被拒且不重建文件', t => {
  const { store, panes } = makeStore(t)
  store.ensure('tab-1')
  store.update('tab-1', { queryTabs: [tab('sql:1')] })
  const path = join(panes, paneFileName('tab-1'))
  store.remove('tab-1')
  assert.equal(existsSync(path), false, '关闭必须删掉页签文件')

  assert.throws(() => store.update('tab-1', { queryTabs: [tab('sql:2')] }), PaneClosedError)
  assert.equal(existsSync(path), false, '晚到的写入不得重建文件（否则等于复活已关页签）')
  assert.equal(store.read('tab-1'), undefined)
})

test('P-6 损坏文件改名 .corrupt.<ts> 留证，读取降级为「没有记录」且不阻止再次打开', t => {
  const { store, panes } = makeStore(t)
  mkdirSync(panes, { recursive: true })
  writeFileSync(join(panes, paneFileName('tab-1')), '{ not json')
  assert.equal(store.read('tab-1'), undefined)
  assert.equal(store.storageDegraded, true)
  const quarantined = readdirSync(panes).filter(name => name.includes('.corrupt.'))
  assert.equal(quarantined.length, 1, '损坏文件必须留证')
  // 降级后仍能作为新页签打开。
  assert.equal(store.ensure('tab-1').paneId, 'tab-1')
})

/* ---------------- 字段白名单：拒绝会话键 ---------------- */

test('P-7 字段白名单：conversationId / sessionId 在写入与读取两侧都被拒绝', t => {
  const { store } = makeStore(t)
  store.ensure('tab-1')
  assert.throws(() => store.update('tab-1', { conversationId: 'conv-1' }), error => error.code === 'PANE_FIELD_FORBIDDEN')
  assert.throws(() => store.update('tab-1', { sessionId: 's-1' }), error => error.code === 'PANE_FIELD_FORBIDDEN')
  assert.throws(() => store.update('tab-1', { draft: { text: 'select 1', revision: 1, baseRevision: 1, connectionGeneration: 'g', conversationId: 'conv-1' } }),
    error => error.code === 'PANE_FIELD_FORBIDDEN')
  // 磁盘上出现会话键（旧版/手改）按损坏处理：改名留证，不把会话归属带进页签状态。
  assert.throws(() => sanitizePaneRecord({ paneId: 'tab-1', queryTabs: [], conversationId: 'conv-1' }, 'tab-1'), error => error.code === 'PANE_FIELD_FORBIDDEN')
})

test('P-8 页签文件里没有任何会话键：整份 JSON 不含 conversationId / sessionId', t => {
  const { store, panes } = makeStore(t)
  store.ensure('tab-1')
  store.update('tab-1', { connectionId: 'c1', queryTabs: [tab('sql:1')], draft: { text: 'select 1', revision: 3, baseRevision: 2, connectionGeneration: 'g-1' } })
  const text = readFileSync(join(panes, paneFileName('tab-1')), 'utf8')
  assert.equal(/conversationId|sessionId/.test(text), false)
})

/* ---------------- 上限 ---------------- */

test('P-9 页签文件达上限后拒绝新建，已存在的页签仍可读写', t => {
  const { store } = makeStore(t)
  for (let index = 0; index < PANE_FILE_LIMIT; index += 1) store.ensure(`tab-${index}`)
  assert.throws(() => store.ensure('tab-extra'), PaneLimitError)
  // 已在册的页签不淘汰：读与写照常。
  assert.equal(store.ensure('tab-0').paneId, 'tab-0')
  store.update('tab-0', { schema: 'app' })
  assert.equal(store.read('tab-0').schema, 'app')
})

/* ---------------- 布局按 paneId 隔离（投影层） ---------------- */

function workspaceFixture(t) {
  const { store } = makeStore(t)
  /** 全局连接行布局：连接定义侧的老位置，页签不应再改写它。 */
  const layout = { workbenches: { c1: { schema: 'legacy-schema' }, c2: {} } }
  const rows = new Map([
    ['c1', { id: 'c1' }],
    ['c2', { id: 'c2' }],
  ])
  let bumps = 0
  const projection = new ConnectionWorkspaceProjection({
    closed: () => false,
    ensure: () => rows,
    layout: () => layout,
    bump: () => { bumps += 1 },
    panes: store,
    entry: () => undefined,
    liveConnection: () => undefined,
    project: (row, source) => ({
      id: row.id, name: row.id, dialect: 'mysql', database: 'db', version: '', environment: 'sit', live: true,
      workbench: source.workbenches[row.id] ? { ...source.workbenches[row.id] } : {},
    }),
    conversations: { save() {} },
    folders: [],
    passwordStorage: false,
    revision: 1,
    structureRevision: 1,
    getLastActiveId: () => undefined,
    commit() {},
  })
  return { store, layout, projection, bumps: () => bumps }
}

test('P-10 快照带 paneId：布局取自页签记录，连接定义仍是全局那份', t => {
  const { projection, layout } = workspaceFixture(t)
  const empty = projection.snapshot(true, 'pane-a')
  assert.deepEqual(empty.tabs, undefined, '新页签是空布局')
  assert.equal(empty.pane.paneId, 'pane-a')
  assert.equal(empty.connections.length, 2, '连接列表仍然全局共享')

  projection.saveWorkbenchTabs({ tabs: [tab('sql:1')], activeTabId: 'sql:1' }, 'pane-a')
  projection.activate('c2', 'pane-a')
  projection.saveWorkbench('c2', { schema: 'app' }, 'pane-a')
  projection.saveVisibleSchemas('c2', ['app'], 'pane-a')

  const snapshot = projection.snapshot(true, 'pane-a')
  assert.deepEqual(snapshot.tabs.map(row => row.id), ['sql:1'])
  assert.equal(snapshot.activeTabId, 'sql:1')
  assert.equal(snapshot.lastActiveId, 'c2')
  const c2 = snapshot.connections.find(row => row.id === 'c2')
  assert.equal(c2.workbench.schema, 'app')
  assert.deepEqual(c2.workbench.visibleSchemas, ['app'])
  // 全局布局没有被页签写脏。
  assert.equal(layout.workbenches.c2.schema, undefined)
  assert.equal(layout.lastActiveId, undefined)
  assert.equal(layout.tabs, undefined)
})

test('P-11 两个页签互不影响：连接、schema、可见库、页签各自独立', t => {
  const { projection, layout } = workspaceFixture(t)
  projection.activate('c1', 'pane-a')
  projection.activate('c2', 'pane-b')
  projection.saveWorkbench('c1', { schema: 'app' }, 'pane-a')
  projection.saveWorkbench('c2', { schema: 'report' }, 'pane-b')
  projection.saveVisibleSchemas('c1', ['app'], 'pane-a')
  projection.saveWorkbenchTabs({ tabs: [tab('sql:a')] }, 'pane-a')

  const a = projection.snapshot(true, 'pane-a')
  const b = projection.snapshot(true, 'pane-b')
  assert.equal(a.lastActiveId, 'c1')
  assert.equal(b.lastActiveId, 'c2')
  assert.deepEqual(a.tabs.map(row => row.id), ['sql:a'])
  assert.equal(b.tabs, undefined)
  assert.equal(a.connections.find(row => row.id === 'c1').workbench.schema, 'app')
  // 页签记录只存自己的激活连接与 schema：非激活连接仍用连接行上的保存值（连接定义是全局共享的）。
  assert.equal(b.connections.find(row => row.id === 'c1').workbench.schema, 'legacy-schema')
  assert.equal(b.connections.find(row => row.id === 'c2').workbench.schema, 'report')
  // 可见库过滤是页签私有的：没有记录的页签不继承连接行上的全局旧值。
  assert.deepEqual(b.connections.find(row => row.id === 'c2').workbench.visibleSchemas, [])
  assert.deepEqual(a.connections.find(row => row.id === 'c1').workbench.visibleSchemas, ['app'])
  // 切连接/改布局都不 bump 全局 revision（不再广播给所有页签）。
  assert.equal(layout.lastActiveId, undefined)
})

test('P-12 关闭页签：记录删除，之后的布局写入按「记录不存在」拒绝', t => {
  const { projection, store } = workspaceFixture(t)
  projection.saveWorkbenchTabs({ tabs: [tab('sql:1')] }, 'pane-a')
  projection.closePane('pane-a')
  assert.equal(store.read('pane-a'), undefined)
  assert.throws(() => projection.saveWorkbenchTabs({ tabs: [tab('sql:2')] }, 'pane-a'), PaneClosedError)
})

test('P-13 页签草稿锚点：只落页签记录，文档 revision 前移时快照标出未同步', t => {
  const { projection, layout, store } = workspaceFixture(t)
  projection.activate('c1', 'pane-a')
  layout.workbenches.c1.aiDocument = { sourceId: 'mysql', text: 'select 1', context: {}, revision: 7, controller: 'ai' }
  projection.savePaneDraft('pane-a', { text: 'select 2', revision: 7, baseRevision: 7, connectionGeneration: 'g-1' })

  const synced = projection.snapshot(true, 'pane-a')
  assert.equal(synced.pane.draft.baseRevision, 7)
  assert.equal(synced.pane.draftBehind, false)
  assert.equal(synced.pane.documentRevision, 7)

  // 别的页签 / AI 把会话文档推进到 r9：本页签草稿仍基于 r7，标未同步但不覆盖文档。
  layout.workbenches.c1.aiDocument.revision = 9
  const behind = projection.snapshot(true, 'pane-a')
  assert.equal(behind.pane.draftBehind, true)
  assert.equal(behind.pane.documentRevision, 9)
  assert.equal(layout.workbenches.c1.aiDocument.text, 'select 1', '页签草稿不写回会话文档')
  // 草稿里没有会话归属。
  assert.equal(/conversationId|sessionId/.test(JSON.stringify(store.read('pane-a'))), false)
})

test('P-14 不带 paneId 的调用仍读遗留工作区布局（AI 工具与窗口页路径不变）', t => {
  const { projection, layout } = workspaceFixture(t)
  layout.tabs = [tab('sql:legacy')]
  layout.activeTabId = 'sql:legacy'
  layout.lastActiveId = 'c1'
  const snapshot = projection.snapshot(true)
  assert.deepEqual(snapshot.tabs.map(row => row.id), ['sql:legacy'])
  assert.equal(snapshot.pane, undefined)
  assert.equal(snapshot.lastActiveId, 'c1')
})

/* ---------------- 客户端接线：paneId 取宿主 tab.id、关闭即删、隐藏停写 ---------------- */

const source = path => readFileSync(new URL(path, import.meta.url), 'utf8')

test('P-15 客户端页签身份：paneId 取宿主 tab.id，取不到降级 local- 且不抛错', () => {
  const entry = source('../src/client/index.tsx')
  const body = entry.slice(entry.indexOf('const LiveWorkspaceBody'), entry.indexOf('const openWorkbench'))
  assert.ok(body.includes('paneId: tab.id'), '必须把宿主 tab.id 作为 paneId 下传')
  assert.match(body, /props\.paneId \|\| .*local-/, '取不到 tab.id 时降级为 local-<uiKey>')
  // 降级路径不能 throw：旧宿主没有 tab.id，抛错等于整块白屏。
  const derive = body.slice(body.indexOf('const paneId'), body.indexOf('return h('))
  assert.equal(/throw/.test(derive), false, 'paneId 缺失不得抛错')
  // 布局请求带 paneId、不带 conversationId。
  const bridge = source('../src/client/connection-bridge.ts')
  assert.ok(bridge.includes("params.push(`paneId="))
  assert.match(bridge, /CONVERSATION_SCOPED_ACTIONS/, '会话 id 只在会话侧动作里出现')
})

test('P-16 关闭即删与隐藏停写：卸载删记录、隐藏只留内存态', () => {
  const workspace = source('../src/client/workspace/shell/database-workspace.tsx')
  assert.ok(workspace.includes('paneClosed.current = true'), '卸载必须先立闭包标志')
  assert.ok(workspace.includes('closePaneRef.current()'), '卸载要删本页签记录')
  assert.match(workspace, /if \(!canPersistLayout\(\)\) return/, '隐藏/关闭后布局写入被拦下')
  assert.match(workspace, /visibilityRef\.current !== false/, '隐藏页签不写盘')
  // 取消挂起 debounce：卸载清理函数里清定时器，不做事后回写。
  const bindings = source('../src/client/sql/workspace-bindings.tsx')
  assert.ok(bindings.includes('return () => clearTimeout(timer)'))
  assert.equal(/return \(\) => \{\s*const patch = persistPatch\.current/.test(bindings), false, '卸载不得回写布局')
})
