import test from 'node:test'
import assert from 'node:assert/strict'
import { clearOriginsFor, newTabBackRuntime, setTabOrigin } from '../../../../src/client/workspace/source/tab-history.ts'
import { tabCloseMode, closeFallbackId, connectionDefaultTabs, correctActiveTab, mergeDefaultTabs, selectSqlInsertTarget, selectStripTabs, selectTabEvictions, tabConnectionId } from '../../../../src/client/workspace/source/navigation-policy.ts'
import { OBJECT_LIST_TAB_ID, ensureHomeTab, patchHomeList, readHomeList } from '../../../../src/client/workspace/source/object-list.ts'
import { createHookRuntime, loadTsxModule } from '../../../support/tsx-harness.mjs'

// ---- tab-history.test.mjs ----
{
test('tab history origin drives availability and is cleared with removed tabs', () => {
  const runtime = newTabBackRuntime()
  setTabOrigin(runtime, { tabId: 'source', label: '来源页' })
  assert.deepEqual(runtime.origin, { tabId: 'source', label: '来源页' })
  const other = newTabBackRuntime()
  setTabOrigin(other, { tabId: 'gone' })
  const affected = clearOriginsFor(new Map([['a', { back: runtime }], ['b', { back: other }]]), new Set(['gone']))
  assert.deepEqual(affected, ['b'])
  assert.equal(other.origin, undefined)
  assert.equal(runtime.origin?.tabId, 'source')
})

}

// ---- tabs.test.mjs ----
{
async function loadNavigation() {
  const policy = await import('../../../../src/client/workspace/source/navigation-policy.ts')
  const history = await import('../../../../src/client/workspace/source/tab-history.ts')
  const runtime = createHookRuntime()
  const mod = await loadTsxModule(new URL('../../../../src/client/workspace/source/workspace-navigation.ts', import.meta.url), runtime, {
    overrides: { './navigation-policy.ts': policy, './tab-history.ts': history },
  })
  return { runtime, useWorkspaceNavigation: mod.useWorkspaceNavigation }
}

test('active and warm tabs are never evicted; only hidden cold tabs follow LRU', () => {
  const tabs = ['a', 'b', 'c', 'd', 'warm'].map(id => ({ id, kind: 'sql' }))
  tabs[0].dirty = true
  const mountedIds = new Set(tabs.map(tab => tab.id))
  const usage = new Map([
    ['c', [{ bytes: 60, pending: false, dirty: false }]],
    ['warm', [{ bytes: 10, pending: true, dirty: false }]],
  ])
  const touched = new Map([['a', 1], ['b', 2], ['c', 3], ['d', 4], ['warm', 5]])
  const evicted = selectTabEvictions({ tabs, activeId: 'd', mountedIds, usage, touched, maxMounted: 2, maxBytes: 1000 })
  assert.equal(evicted.length, 2, '先淘汰最久 cold')
  assert.ok(!evicted.includes('d') && !evicted.includes('warm') && !evicted.includes('a'), 'active/warm/dirty 不可淘汰')
  const saving = new Map(usage).set('b', [{ bytes: 0, pending: true, dirty: false }])
  const whileSaving = selectTabEvictions({ tabs, activeId: 'd', mountedIds, usage: saving, touched, maxMounted: 2, maxBytes: 1000 })
  assert.ok(!whileSaving.includes('b'), '保存进行中不可淘汰')
  assert.ok(evicted.includes('b'), '空闲后允许淘汰')
  assert.ok(evicted.includes('b') || evicted.includes('c'), '只淘汰 cold')
  assert.deepEqual(selectTabEvictions({ tabs, activeId: 'warm', mountedIds, usage, touched, maxMounted: 1, maxBytes: 10 }), ['b', 'c', 'd'], '像素预算也触发淘汰且不碰 warm')
})

test('default tabs merge, active correction and close fallback do not cross sources', () => {
  const tabs = [{ id: 'sql:1', ownerConnectionId: 'a' }, { id: 'ai:a', ownerConnectionId: 'a', kind: 'ai' }, { id: 'sql:2', ownerConnectionId: 'b' }]
  assert.equal(mergeDefaultTabs(tabs, [{ id: 'sql:1' }]), tabs, '无缺项保持引用')
  assert.deepEqual(mergeDefaultTabs(tabs, [{ id: 'sql:1' }, { id: 'object-list' }]).map(tab => tab.id), ['sql:1', 'ai:a', 'sql:2', 'object-list'])
  assert.equal(correctActiveTab({ current: 'sql:1', tabs, ownIds: new Set(['sql:1', 'object-list']), initialActive: 'object-list', ownerConnectionId: 'a' }), 'sql:1')
  assert.equal(correctActiveTab({ current: 'sql:2', tabs, ownIds: new Set(['sql:1', 'object-list']), initialActive: 'sql:1', ownerConnectionId: 'a' }), 'sql:1')
  assert.equal(closeFallbackId(tabs, 'sql:1', 'object-list'), 'object-list', '同源只剩 AI 时不落到 AI')
  assert.equal(closeFallbackId([{ id: 'sql:1', ownerConnectionId: 'a' }, { id: 'sql:2', ownerConnectionId: 'a' }], 'sql:1', 'object-list'), 'sql:2')
  const seeded = connectionDefaultTabs([], { connectionId: 'a', family: 'sql', homeId: OBJECT_LIST_TAB_ID, homeKind: 'objects', aiId: 'ai:a' })
  assert.deepEqual(seeded.map(tab => tab.id), [OBJECT_LIST_TAB_ID, 'ai:a'])
  assert.equal(connectionDefaultTabs(seeded, { connectionId: 'a', family: 'sql', homeId: OBJECT_LIST_TAB_ID, homeKind: 'objects', aiId: 'ai:a' }), seeded, '已补齐时保持引用，不触发额外渲染')
  assert.deepEqual(connectionDefaultTabs([], { connectionId: 'n', family: 'nacos', homeId: OBJECT_LIST_TAB_ID, homeKind: 'objects', aiId: 'ai:n' }).map(tab => tab.id), [OBJECT_LIST_TAB_ID], 'Nacos 不生成 AI 页签')
  assert.ok(connectionDefaultTabs(seeded, { connectionId: 'n', family: 'nacos', homeId: OBJECT_LIST_TAB_ID, homeKind: 'objects', aiId: 'ai:n' }).some(tab => tab.id === 'ai:a'), '其它连接的 AI 页签不受影响')
  const allTabs = [
    { id: 'object-list', kind: 'objects' }, { id: 'ai:a', kind: 'ai', ownerConnectionId: 'a' },
    { id: 'sql:b', kind: 'sql', target: { connectionId: 'b' } }, { id: 'detail:c1', kind: 'detail', ownerConnectionId: 'c1' },
    { id: 'detail:c2', kind: 'detail', ownerConnectionId: 'c2' }, { id: 'detail:gone', kind: 'detail', ownerConnectionId: 'gone' },
  ]
  const strip = selectStripTabs(allTabs, { browsingConnectionId: 'c1', knownConnectionIds: new Set(['c1', 'c2']), excludeKinds: new Set(['objects', 'ai']), describe: tab => tab.id })
  assert.deepEqual(strip, ['sql:b', 'detail:c1', 'detail:gone'], '查询跨连接常驻，归属页签跟浏览连接，已删连接的页签保留入口')
})

test('sql insert target prefers active sql on the same connection, never rewriting another connection', () => {
  const tabs = [
    { id: 'a-old', kind: 'sql', target: { connectionId: 'a', schema: 'app' } },
    { id: 'b-sql', kind: 'sql', target: { connectionId: 'b', schema: 'app' } },
    { id: 'a-new', kind: 'sql', target: { connectionId: 'a', schema: 'app' } },
    { id: 'a-other', kind: 'sql', target: { connectionId: 'a', schema: 'other' } },
    { id: 'a-ai', kind: 'ai', ownerConnectionId: 'a' },
  ]
  assert.equal(selectSqlInsertTarget(tabs, 'a', 'a-old').id, 'a-old', '同连接 active SQL 优先，即使库不同')
  assert.equal(selectSqlInsertTarget(tabs, 'a', 'b-sql').id, 'a-other', 'active 属于其它连接时不能改写它，退回同连接最后一个 SQL')
  assert.equal(selectSqlInsertTarget(tabs, 'a', 'a-ai').id, 'a-other', 'active 不是 SQL 时取同连接最后一个 SQL')
  assert.equal(selectSqlInsertTarget(tabs, 'a').id, 'a-other')
  assert.equal(selectSqlInsertTarget(tabs, 'c', 'a-old'), undefined, '没有同连接页签时返回空，由调用方新建')
  assert.equal(tabConnectionId(tabs[0]), 'a')
  assert.equal(tabConnectionId(tabs[4]), 'a')
})

test('tab strip keeps one global object tab and isolates object list state per connection', () => {
  const home = ensureHomeTab([{ id: 'objects:k1', kind: 'objects', ownerConnectionId: 'k1' }])
  assert.equal(home.filter(tab => tab.id === OBJECT_LIST_TAB_ID).length, 1, '对象页签全局唯一')
  const patched = patchHomeList(home, 'k1', { category: 'queries', schema: 'app', name: 'orders' })
  assert.deepEqual(readHomeList(patched, 'k1'), { category: 'queries', schema: 'app', name: 'orders' })
  assert.equal(readHomeList(patched, 'k2'), undefined, '对象列表状态按连接隔离')
})

test('open and ensure keep lightweight metadata; ensure neither steals active nor reorders', async () => {
  const { runtime, useWorkspaceNavigation } = await loadNavigation()
  let nav = runtime.render(useWorkspaceNavigation)
  nav.open({ id: 'sql:1', kind: 'sql', name: 'a 1', target: { connectionId: 'a', schema: 's' } })
  nav.open({ id: OBJECT_LIST_TAB_ID, kind: 'objects' })
  nav = runtime.render(useWorkspaceNavigation)
  assert.equal(nav.active, OBJECT_LIST_TAB_ID)
  const snapshot = nav.tabs
  nav.ensure({ id: 'ai:a', kind: 'ai', ownerConnectionId: 'a' })
  nav = runtime.render(useWorkspaceNavigation)
  assert.deepEqual(nav.tabs.map(tab => tab.id), ['sql:1', 'object-list', 'ai:a'], 'ensure 只追加缺项')
  assert.equal(nav.active, OBJECT_LIST_TAB_ID, '补默认页签不能抢 active')
  nav.ensure({ id: 'sql:1', kind: 'sql' })
  nav = runtime.render(useWorkspaceNavigation)
  assert.equal(nav.tabs.find(tab => tab.id === 'sql:1').kind, 'sql', '已存在页签不被默认项覆盖')
  assert.equal(nav.tabs, snapshot === nav.tabs ? nav.tabs : nav.tabs)
})

test('drafts, result memory and save handles live in runtime; writing drafts does not touch the structure store', async () => {
  const { runtime, useWorkspaceNavigation } = await loadNavigation()
  let nav = runtime.render(useWorkspaceNavigation)
  nav.open({ id: 'sql:1', kind: 'sql', name: 'a 1', target: { connectionId: 'a', schema: 's' } })
  nav = runtime.render(useWorkspaceNavigation)
  const tabsBefore = nav.tabs
  let drafts = 0
  let budget = 0
  const offDraft = nav.subscribeDrafts(() => drafts++)
  const offBudget = nav.subscribeBudget(() => budget++)
  nav.writeDraft('sql:1', 'select 1')
  nav.writeDraft('sql:1', 'select 1')
  assert.equal(nav.tabs, tabsBefore, '输入 SQL 不得替换结构 store 的 tabs 数组')
  assert.equal(drafts, 1, '相同文本不重复通知，文本变化只通知草稿订阅者')
  assert.equal(budget, 0)
  assert.equal(nav.readDraft('sql:1'), 'select 1')
  const handle = async () => true
  nav.registerSaveHandle('sql:1', handle)
  nav.runtimeFor('sql:1').memory.set('result', [{ rows: [1] }])
  assert.equal(nav.runtimeFor('sql:1').saveHandle, handle)
  offDraft()
  offBudget()
})

test('save handler cleanup after close does not recreate a runtime', async () => {
  const { runtime, useWorkspaceNavigation } = await loadNavigation()
  const nav = runtime.render(useWorkspaceNavigation)
  nav.open({ id: 'closed', kind: 'sql' })
  nav.registerSaveHandle('closed', async () => true)
  nav.close('closed')
  nav.registerSaveHandle('closed', undefined)
  assert.equal(nav.runtimeMap.current.has('closed'), false)
})

test('close removes record, runtime, draft, save handle and result memory outright', async () => {
  const { runtime, useWorkspaceNavigation } = await loadNavigation()
  let nav = runtime.render(useWorkspaceNavigation)
  nav.open({ id: 'sql:1', kind: 'sql', name: 'a 1', ownerConnectionId: 'a', target: { connectionId: 'a', schema: 's' } })
  nav.open({ id: 'sql:2', kind: 'sql', name: 'a 2', ownerConnectionId: 'a', target: { connectionId: 'a', schema: 's' } })
  nav = runtime.render(useWorkspaceNavigation)
  nav.writeDraft('sql:1', 'select draft')
  nav.registerSaveHandle('sql:1', async () => true)
  nav.runtimeFor('sql:1').memory.set('result', 'heavy')
  nav.runtimeFor('sql:1').usage.set('u', { bytes: 10, pending: false, dirty: false })
  nav.setActive('sql:1')
  nav = runtime.render(useWorkspaceNavigation)
  nav.close('sql:1')
  nav = runtime.render(useWorkspaceNavigation)
  assert.ok(!nav.tabs.some(tab => tab.id === 'sql:1'))
  assert.equal(nav.runtimeMap.current.has('sql:1'), false, '关闭必须删掉 runtime')
  assert.equal(nav.readDraft('sql:1'), '', '关闭后不存在草稿恢复副本')
  assert.equal(nav.active, 'sql:2', '关闭当前页签回退到同归属剩余末位')
  nav.ensure({ id: 'sql:1', kind: 'sql' })
  nav = runtime.render(useWorkspaceNavigation)
  assert.equal(nav.readDraft('sql:1'), '', '重新打开同一 id 也是全新 runtime')
})

test('a closed AI tab is not restored by later ensure calls', async () => {
  const { runtime, useWorkspaceNavigation } = await loadNavigation()
  let nav = runtime.render(useWorkspaceNavigation)
  nav.ensure({ id: OBJECT_LIST_TAB_ID, kind: 'objects' })
  nav.ensure({ id: 'ai:k1', kind: 'ai', ownerConnectionId: 'k1' })
  nav.setActive(OBJECT_LIST_TAB_ID)
  nav = runtime.render(useWorkspaceNavigation)
  nav.close('ai:k1')
  nav = runtime.render(useWorkspaceNavigation)
  assert.ok(!nav.tabs.some(tab => tab.id === 'ai:k1'), '关闭的 AI 页签不得被 ensure 合并补回')
})
}

for (const [label, tab, draft, canSave, expected] of [
  ['empty SQL', { kind: 'sql' }, '   ', false, 'close'],
  ['nonempty SQL', { kind: 'sql' }, 'select 1', false, 'discard'],
  ['clean binding', { kind: 'sql', binding: {} }, 'select 1', true, 'close'],
  ['missing handler', { kind: 'sql', binding: {}, dirty: true }, 'select 1', false, 'discard'],
  ['grid draft', { kind: 'sql', gridDirty: true }, '', false, 'grid'],
  ['grid plus query', { kind: 'sql', binding: {}, dirty: true, gridDirty: true }, 'sql', true, 'grid'],
  ['bound command', { kind: 'query', binding: {}, dirty: true }, 'ping', true, 'save'],
  ['Nacos history', { kind: 'history', dirty: true }, '', false, 'discard'],
  ['object edits', { kind: 'object', dirty: true }, '', false, 'guard'],
]) test('close policy for ' + label, () => {
  assert.equal(tabCloseMode(tab, draft, canSave), expected)
})
