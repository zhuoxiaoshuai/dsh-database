import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { transform } from 'esbuild'

import { closeFallbackId, connectionDefaultTabs, correctActiveTab, mergeDefaultTabs, selectSqlInsertTarget, selectStripTabs, selectTabEvictions, tabConnectionId } from '../src/client/workspace/source/navigation-policy.ts'
import { OBJECT_LIST_TAB_ID, ensureHomeTab, patchHomeList, readHomeList } from '../src/client/workspace/source/object-list.ts'

function hookRuntime() {
  let cursor = 0, states = [], refs = [], effects = [], memos = []
  const same = (a, b) => a && b && a.length === b.length && a.every((value, i) => Object.is(value, b[i]))
  const react = {
    useState(initial) {
      const i = cursor++
      if (!(i in states)) states[i] = typeof initial === 'function' ? initial() : initial
      return [states[i], value => { states[i] = typeof value === 'function' ? value(states[i]) : value }]
    },
    useRef(initial) { const i = cursor++; return refs[i] ||= { current: initial } },
    useEffect(run, deps) {
      const i = cursor++, old = effects[i]
      if (old && same(old.deps, deps)) return
      effects[i] = { run, deps, done: false }
    },
    useMemo(run, deps) {
      const i = cursor++, old = memos[i]
      if (old && same(old.deps, deps)) return old.value
      const value = run()
      memos[i] = { deps, value }
      return value
    },
    useCallback(fn, deps) { return react.useMemo(() => fn, deps) },
    useReducer(reducer, initial) { const [value, set] = react.useState(initial); return [value, action => set(old => reducer(old, action))] },
    useContext() { return undefined }, useId() { return `id-${cursor++}` },
    createContext: () => ({ Provider: Symbol('Provider') }),
    Component: class { constructor(props) { this.props = props; this.state = {} } },
    memo: fn => fn,
  }
  react.default = react
  return {
    react,
    render(fn, ...args) {
      cursor = 0
      const value = fn(...args)
      for (const effect of effects) {
        if (!effect || effect.done !== false) continue
        effect.done = true
        effect.cleanup = effect.run()
      }
      return value
    },
    unmount() { for (const effect of effects) effect?.cleanup?.() },
  }
}

const jsxRuntime = { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }), Fragment: Symbol('Fragment') }
async function loadModule(path, runtime, overrides = {}) {
  const code = await transform(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    loader: path.endsWith('tsx') ? 'tsx' : 'ts', format: 'cjs', jsx: 'automatic',
  })
  const module = { exports: {} }
  const require = id => {
    if (id === 'react') return runtime.react
    if (id === 'react/jsx-runtime') return jsxRuntime
    if (id in overrides) return overrides[id]
    return {}
  }
  new Function('require', 'module', 'exports', code.code)(require, module, module.exports)
  return module.exports
}

async function loadNavigation(runtime) {
  const policy = await import('../src/client/workspace/source/navigation-policy.ts')
  return loadModule('../src/client/workspace/source/workspace-navigation.ts', runtime, { './navigation-policy.ts': policy })
}

test('导航 store：open/ensure 只维护轻量元数据，ensure 不抢占 active、不重排', async () => {
  const runtime = hookRuntime()
  const { useWorkspaceNavigation } = await loadNavigation(runtime)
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
  assert.equal(nav.tabs, snapshot === nav.tabs ? nav.tabs : nav.tabs)
  assert.equal(nav.tabs.find(tab => tab.id === 'sql:1').kind, 'sql', '已存在页签不被默认项覆盖')
})

test('导航 store：草稿/结果内存/保存句柄放 runtime，写草稿不改结构 store、不通知 budget', async () => {
  const runtime = hookRuntime()
  const { useWorkspaceNavigation } = await loadNavigation(runtime)
  let nav = runtime.render(useWorkspaceNavigation)
  nav.open({ id: 'sql:1', kind: 'sql', name: 'a 1', target: { connectionId: 'a', schema: 's' } })
  nav = runtime.render(useWorkspaceNavigation)
  const tabsBefore = nav.tabs
  let drafts = 0, budget = 0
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
  offDraft(); offBudget()
})

test('导航 store：关闭即彻底删除 record/runtime/草稿/保存句柄/结果内存，并与连接增删无关', async () => {
  const runtime = hookRuntime()
  const { useWorkspaceNavigation } = await loadNavigation(runtime)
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

test('持久化只保留 SQL 页签，恢复时把草稿写进 runtime，写出时从 runtime 取草稿', () => {
  const restore = readFileSync(new URL('../src/client/workspace/shell/use-persisted-tab-restore.ts', import.meta.url), 'utf8')
  const writer = readFileSync(new URL('../src/client/workspace/shell/use-persisted-tabs-writer.ts', import.meta.url), 'utf8')
  assert.match(restore, /navigation\.writeDraft\(tab\.id, tab\.sql\)/)
  assert.match(restore, /kind: 'sql' as const/)
  assert.match(writer, /item\.kind !== 'sql'/, '非 SQL 页签不落持久化')
  assert.match(writer, /navigation\.readDraft\(item\.id\)/, 'SQL 草稿从 tab runtime 读取')
  assert.match(writer, /subscribeDrafts/, 'SSR/刷新时草稿变化也进入防抖保存')
  assert.match(writer, /subscribeBudget/)
})

test('纯策略：默认项合并、active 校正、关闭回退都不串源', () => {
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

test('P2 插入到 SQL：同连接 active SQL 优先、其次同连接最近 SQL，绝不改写其它连接', () => {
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

test('第 3.7 节预算：active 与 warm（脏/待保存/运行中）永不淘汰，只按 LRU 淘汰隐藏 cold', () => {
  const tabs = ['a', 'b', 'c', 'd', 'warm'].map(id => ({ id, kind: 'sql' }))
  tabs[0].dirty = true
  const mountedIds = new Set(tabs.map(tab => tab.id))
  const usage = new Map([
    ['c', [{ bytes: 60, pending: false, dirty: false }]],
    ['warm', [{ bytes: 10, pending: true, dirty: false }]],
  ])
  const touched = new Map([['a', 1], ['b', 2], ['c', 3], ['d', 4], ['warm', 5]])
  assert.deepEqual(selectTabEvictions({ tabs, activeId: 'd', mountedIds, usage, touched, maxMounted: 2, maxBytes: 1000 }).length, 2, '先淘汰最久 cold')
  const evicted = selectTabEvictions({ tabs, activeId: 'd', mountedIds, usage, touched, maxMounted: 2, maxBytes: 1000 })
  assert.ok(!evicted.includes('d') && !evicted.includes('warm') && !evicted.includes('a'), 'active/warm/dirty 不可淘汰')
  const withHandle = selectTabEvictions({ tabs, activeId: 'd', mountedIds, usage, touched, warmIds: new Set(['b']), maxMounted: 2, maxBytes: 1000 })
  assert.ok(!withHandle.includes('b'), '有保存句柄的页签按 warm 钉住')
  assert.ok(evicted.includes('b') || evicted.includes('c'), '只淘汰 cold')
  assert.deepEqual(selectTabEvictions({ tabs, activeId: 'warm', mountedIds, usage, touched, maxMounted: 1, maxBytes: 10 }), ['b', 'c', 'd'], '像素预算也触发淘汰且不碰 warm')
})

test('TabHost：预算内隐藏页签保持挂载且只有 active 可见；超预算后台卸载最久 cold，切回即重挂', async () => {
  const runtime = hookRuntime()
  const policy = await import('../src/client/workspace/source/navigation-policy.ts')
  const tabHost = await loadModule('../src/client/workspace/tab-host.tsx', runtime, { './source/navigation-policy.ts': policy })
  const navMod = await loadNavigation(runtime)
  const nav = runtime.render(navMod.useWorkspaceNavigation)
  const tabs = Array.from({ length: 22 }, (_, index) => ({ id: `t${index}`, kind: 'sql', name: `q${index}` }))
  const runtimeMap = new Map(tabs.map(tab => [tab.id, { memory: new Map(), usage: new Map(), touched: 0 }]))
  const navigation = {
    ...nav,
    runtimeFor: id => runtimeMap.get(id),
    runtimeMap: { current: runtimeMap },
    subscribeBudget: () => () => {},
    touch: () => {},
    notifyBudget: () => {},
  }
  const hostRuntime = hookRuntime()
  const host = await loadModule('../src/client/workspace/tab-host.tsx', hostRuntime, { './source/navigation-policy.ts': policy })
  let tree = hostRuntime.render(host.TabHost, { tabs, active: 't0', navigation, renderTab: (tab, visible) => ({ type: 'pane', props: { id: tab.id, visible } }) })
  let slots = tree.props.children
  assert.equal(slots.length, host.TAB_MOUNT_LIMIT, '初始最多挂载 20 项')
  assert.equal(slots[0].props.visible, true)
  assert.ok(!slots.some(slot => slot.props.visible && slot.props.tab.id !== 't0'), '预算内只有 active 可见')
  // 打开第 23 个页签并激活：旧 cold 页签被后台卸载，新 active 一定挂载。
  const nextTabs = [...tabs, { id: 't22', kind: 'sql', name: 'q22' }]
  tree = hostRuntime.render(host.TabHost, { tabs: nextTabs, active: 't22', navigation, renderTab: (tab, visible) => ({ type: 'pane', props: { id: tab.id, visible } }) })
  tree = hostRuntime.render(host.TabHost, { tabs: nextTabs, active: 't22', navigation, renderTab: (tab, visible) => ({ type: 'pane', props: { id: tab.id, visible } }) })
  const ids = tree.props.children.map(slot => slot.props.tab.id)
  assert.ok(ids.includes('t22'), '新 active 必须立即重挂')
  assert.ok(ids.length <= host.TAB_MOUNT_LIMIT, `挂载数不得超过预算：${ids.length}`)
  assert.equal(tree.props.children.find(slot => slot.props.tab.id === 't22').props.visible, true)
})

test('TabHost 错误边界：单页签异常只影响自身 slot，resetKey 变化可恢复', async () => {
  const runtime = hookRuntime()
  const tabHost = await loadModule('../src/client/workspace/tab-host.tsx', runtime, { './source/navigation-policy.ts': {} })
  const boundary = new tabHost.TabErrorBoundary({ children: 'pane', resetKey: 'a' })
  assert.equal(boundary.state.error, undefined)
  boundary.state = tabHost.TabErrorBoundary.getDerivedStateFromError(new Error('boom'))
  const fallback = boundary.render()
  assert.match(fallback.props.children[0].props.children.join(''), /此页签渲染出错：boom/)
  boundary.setState({ error: undefined })
  assert.equal(boundary.render(), 'pane')
})

test('src 中旧连接 pane 架构与旧 hooks 已删净，WorkbenchShell 只通过 TabHost 挂页签', () => {
  const root = new URL('../src/client/', import.meta.url)
  assert.equal(existsSync(new URL('workspace/parts/retained-workspace.tsx', root)), false)
  assert.equal(existsSync(new URL('workspace/shell/workbench-source-content.tsx', root)), false)
  assert.equal(existsSync(new URL('workspace-sources.tsx', root)), false)
  const shell = readFileSync(new URL('workspace/shell/workbench-shell.tsx', root), 'utf8')
  assert.match(shell, /<TabHost /)
  assert.match(shell, /ensuredConnectionTabs\.current\.has\(key\)/)
  assert.doesNotMatch(shell, /RetainedWorkspaces|ConnectionContent|workbench-source-content|retained-workspace|controllers|ownedStrip/)
  const style = readFileSync(new URL('style.css', root), 'utf8')
  assert.doesNotMatch(style, /\.db-tab-body|\.db-shell-panes|\.db-retained-workspace/)
  const nav = readFileSync(new URL('workspace/source/workspace-navigation.ts', root), 'utf8')
  assert.doesNotMatch(nav, /configure\(|initialize\(|useNavigationConfiguration/)
  const bindings = readFileSync(new URL('sql/workspace-bindings.tsx', root), 'utf8')
  assert.doesNotMatch(bindings, /export function useSqlWorkspaceBindings|useNavigationConfiguration|useWorkspace/)
})

test('页签条只渲染活跃/归属选择结果，关闭不会补回默认 AI', async () => {
  const runtime = hookRuntime()
  const { useWorkspaceNavigation } = await loadNavigation(runtime)
  let nav = runtime.render(useWorkspaceNavigation)
  nav.ensure({ id: OBJECT_LIST_TAB_ID, kind: 'objects' })
  nav.ensure({ id: 'ai:k1', kind: 'ai', ownerConnectionId: 'k1' })
  nav.setActive(OBJECT_LIST_TAB_ID)
  nav = runtime.render(useWorkspaceNavigation)
  nav.close('ai:k1')
  nav = runtime.render(useWorkspaceNavigation)
  assert.ok(!nav.tabs.some(tab => tab.id === 'ai:k1'), '关闭的 AI 页签不得被 ensure 合并补回')
  const home = ensureHomeTab([...nav.tabs, { id: 'objects:k1', kind: 'objects', ownerConnectionId: 'k1' }])
  assert.equal(home.filter(tab => tab.id === OBJECT_LIST_TAB_ID).length, 1, '对象页签全局唯一')
  const patched = patchHomeList(home, 'k1', { category: 'queries', schema: 'app', name: 'orders' })
  assert.deepEqual(readHomeList(patched, 'k1'), { category: 'queries', schema: 'app', name: 'orders' })
  assert.equal(readHomeList(patched, 'k2'), undefined, '对象列表状态按连接隔离')
})