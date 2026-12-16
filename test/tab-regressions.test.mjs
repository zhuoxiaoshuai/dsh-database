import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { transform } from 'esbuild'

import { closeFallbackId, correctActiveTab, mergeDefaultTabs } from '../src/client/workspace/source/navigation-policy.ts'
import { OBJECT_LIST_TAB_ID, ensureHomeTab, patchHomeList, readHomeList } from '../src/client/workspace/source/object-list.ts'

/**
 * 两个页签回归的最小运行时：
 * - 不复用浏览器，只执行被测组件本身的 hooks；
 * - 子组件保持 JSX 元素对象，不递归执行，避免引入无关依赖。
 */
function hookRuntime() {
  let cursor = 0, states = [], refs = [], effects = [], memos = []
  const same = (a, b) => a && b && a.length === b.length && a.every((value, i) => Object.is(value, b[i]))
  const runEffect = (slot, run) => {
    if (slot?.cleanup) slot.cleanup()
    slot.done = true
    slot.cleanup = run()
  }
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
    useLayoutEffect(run, deps) {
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
    useContext() { return undefined }, useId() { return `id-${cursor++}` }, createContext: () => ({ Provider: stub }),
    Component: class { constructor(props) { this.props = props; this.state = {} } setState(state) { this.updater?.enqueueSetState(this, state) } },
    forwardRef: fn => fn, memo: fn => fn,
  }
  react.default = react
  return {
    react,
    render(fn, ...args) {
      cursor = 0
      const value = fn(...args)
      for (const effect of effects) {
        if (!effect || effect.done !== false) continue
        runEffect(effect, effect.run)
      }
      return value
    },
    unmount() { for (const effect of effects) effect?.cleanup?.() },
  }
}

const jsxRuntime = { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }), Fragment: Symbol('Fragment') }
const stub = new Proxy(function Stub() {}, { get: (target, key) => key === '__esModule' ? true : target[key] || (target[key] = new Proxy(function Stub() {}, { get: () => stub })) })

async function loadModule(path, runtime, overrides = {}) {
  const code = await transform(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    loader: path.endsWith('tsx') ? 'tsx' : 'ts', format: 'cjs', jsx: 'automatic',
  })
  const module = { exports: {} }
  const require = id => {
    if (id === 'react') return runtime.react
    if (id === 'react/jsx-runtime') return jsxRuntime
    if (id in overrides) return overrides[id]
    if (id.endsWith('use-persisted-tab-restore.ts')) return { usePersistedTabRestore: (persistedTabs, persistedActiveTabId, setTabs, setActive) => {
      const tabSeeded = runtime.react.useRef(false)
      runtime.react.useEffect(() => {
        if (tabSeeded.current || persistedTabs === undefined) return
        tabSeeded.current = true
        const restored = persistedTabs.map(tab => ({ id: tab.id, kind: 'sql', name: tab.name, sql: tab.sql, target: tab.target, sequence: tab.sequence, binding: tab.binding, bindingConnectionId: tab.bindingConnectionId, ownerConnectionId: tab.target.connectionId }))
        setTabs(previous => { const kept = previous.filter(tab => !restored.some(item => item.id === tab.id)); return kept.length ? [...kept, ...restored] : restored })
        setActive(current => (persistedActiveTabId && restored.some(tab => tab.id === persistedActiveTabId)) ? persistedActiveTabId : (current || restored[0]?.id || ''))
      }, [persistedTabs, persistedActiveTabId, setTabs, setActive])
      return { tabSeeded }
    } }
    if (id.endsWith('use-persisted-tabs-writer.ts')) return { usePersistedTabsWriter: () => {} }
    if (id.endsWith('workspace-host.ts')) return { createWorkspaceHost: bridge => bridge }
    if (id.endsWith('workspace-tree.ts')) return { catalogChildren: item => (item.catalog?.children || item.workbench?.catalog?.children || []), noArrange: () => undefined }
    if (id.endsWith('connection-schema.ts')) return { resolveConnectionSchema: target => target.workbench?.schema || target.database || '' }
    if (id.endsWith('workbench-tab-description.tsx')) return { describeOwnedWorkspaceTab: item => ({ id: item.id, dirty: !!item.dirty, kind: item.kind, closable: true, label: item.label || item.name || item.id, title: item.label || item.name }) }
    if (id.startsWith('.')) return stub
    return stub
  }
  new Function('require', 'module', 'exports', code.code)(require, module, module.exports)
  return module.exports
}

function findElement(node, predicate) {
  if (!node || typeof node !== 'object') return undefined
  if (predicate(node)) return node
  for (const value of Object.values(node)) {
    const hit = findElement(value, predicate)
    if (hit) return hit
  }
  return undefined
}

function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  return textOf(node.props?.children)
}

function fakeNavigation(initialTabs = [{ id: 'sql:shared' }]) {
  const state = { tabs: initialTabs, active: initialTabs[0]?.id || '', initializeCalls: 0, config: undefined }
  return {
    state,
    get tabs() { return state.tabs },
    get active() { return state.active },
    setTabs(value) { state.tabs = typeof value === 'function' ? value(state.tabs) : value },
    setActive(value) { state.active = typeof value === 'function' ? value(state.active) : value },
    open(item) { if (!state.tabs.some(tab => tab.id === item.id)) state.tabs = [...state.tabs, item]; state.active = item.id },
    close() {},
    configure(ownerId, config) { state.config = config || ownerId },
    initialize() { state.initializeCalls += 1; state.tabs = state.config.initialItems; state.active = state.config.initialActive },
  }
}

const commandDocument = () => ({
  document: { text: '', context: {}, revision: 0, controller: 'ai', controllerReason: '' },
  unsaved: false, text: '', error: undefined, busy: false, controlling: false, saveState: 'idle',
  confirmedController: undefined, saveFailed: false, retrySave() {}, takeOver: async () => {}, returnToAi: async () => {},
  edit() {}, run: async () => ({}),
})

async function loadCommandWorkspace(runtime, probes = {}) {
  const policy = await import('../src/client/workspace/source/navigation-policy.ts')
  return loadModule('../src/client/workspace/source/source-workspace.tsx', runtime, {
    './workspace-navigation.ts': await loadModule('../src/client/workspace/source/workspace-navigation.ts', runtime, { './navigation-policy.ts': policy }),
    './navigation-policy.ts': policy,
    // 页签 id/kind 常量与命名规则必须用真模块：mock 成 stub 会让默认页签集合变成 [Stub, undefined]。
    './object-list.ts': await import('../src/client/workspace/source/object-list.ts'),
    '../../../shared/workbench-tabs.ts': await import('../src/shared/workbench-tabs.ts'),
    '../parts/retained-workspace.tsx': { useWorkspaceMemory: () => ({ value: undefined, save() {} }), useWorkspaceUsage() {}, useWorkspaceVisible: () => true },
    './use-execution-document.ts': { useExecutionDocument: commandDocument },
    '../../ai-query-bus.ts': { useDocumentResultBus: () => ({ current: undefined, stale: false, accept() {}, items: [] }) },
    '../knowledge/command-queries-page.tsx': { CommandQueriesPage: probes.CommandQueriesPage || function CommandQueriesPage() {} },
    '../knowledge/command-query-save.tsx': { useCommandQuerySave: () => ({ open() {}, close() {}, confirm: async () => {}, dialog: null, busy: false, error: '', success: '' }) },
  })
}

const commandProps = (navigation, externalNavigation) => ({
  bridge: {},
  connection: { id: 'redis-1', generation: 'g1', name: '缓存', dialect: 'redis', environment: 'sit', live: true },
  navigation,
  externalNavigation,
  sourceName: 'Redis',
  overview: () => null,
  Editor: () => null,
  Result: () => null,
  runText: async () => ({}),
})

test('命令工作区外部挂载不得清空共享查询页签，只补缺失默认项', async () => {
  const runtime = hookRuntime()
  const { CommandWorkspace } = await loadCommandWorkspace(runtime)
  const navigation = fakeNavigation()
  runtime.render(CommandWorkspace, commandProps(navigation, true))

  assert.equal(navigation.state.initializeCalls, 0, '外部持有页签时不得调用 initialize 整表重置')
  assert.ok(navigation.state.tabs.some(tab => tab.id === 'sql:shared'), '已有的共享查询页签必须保留')
  assert.ok(navigation.state.tabs.some(tab => tab.id === 'object-list'), '缺失的对象页签仍应补齐')
  assert.equal(navigation.state.active, 'sql:shared', '补默认项不得抢走当前活动页签')
})

test('命令工作区自持页签时仍按默认集合初始化', async () => {
  const runtime = hookRuntime()
  const { CommandWorkspace } = await loadCommandWorkspace(runtime)
  const navigation = fakeNavigation([])
  runtime.render(CommandWorkspace, commandProps(navigation, false))

  assert.equal(navigation.state.initializeCalls, 1)
  // 统一页签模型：命令源默认只有「对象」与「AI」，查询/经验库都按需打开，
  // 经验库已并入对象页签的「查询」分类，不再单独建页签。
  assert.deepEqual(navigation.state.tabs.map(tab => tab.id), ['object-list', 'ai:redis-1'])
  assert.equal(navigation.state.active, 'object-list')
})

test('关闭命令页签后重渲染不得被合并 effect 补回', async () => {
  const runtime = hookRuntime()
  const { CommandWorkspace } = await loadCommandWorkspace(runtime)
  const navigation = fakeNavigation([])
  runtime.render(CommandWorkspace, commandProps(navigation, true))
  // 模拟用户关闭 AI 页签：外部状态先移除，随后工作区重渲染。
  navigation.state.tabs = navigation.state.tabs.filter(tab => tab.id !== 'ai')
  runtime.render(CommandWorkspace, commandProps(navigation, true))

  assert.ok(!navigation.state.tabs.some(tab => tab.id === 'ai'), '已关闭的页签不得被 defaultItems 合并补回')
})

test('命令工作台查询分类: should 渲染列表页 when 切到查询', async () => {
  const runtime = hookRuntime()
  const probes = { CommandQueriesPage: function CommandQueriesPage() {} }
  const { CommandWorkspace } = await loadCommandWorkspace(runtime, probes)
  const navigation = fakeNavigation([])
  const frame = runtime.render(CommandWorkspace, { ...commandProps(navigation, false), objectScope: 'queries' })
  const homeTab = navigation.state.tabs.find(tab => tab.id === OBJECT_LIST_TAB_ID)
  const content = frame.props.pages.content(homeTab, true)
  const queries = findElement(content, node => node.type === probes.CommandQueriesPage)
  assert.ok(queries, '查询分类必须渲染列表页，而不是旧经验库')
  assert.equal(queries.props.active, true, '对象页签处于激活态时列表应可加载')
  assert.equal(typeof queries.props.onOpen, 'function', '列表必须能把条目打开到命令台')
  assert.equal(typeof queries.props.onNew, 'function', '列表必须提供新建查询入口')
})

test('命令台保存: should 调用 knowledge-publish and 空标题不传 title when 确认保存', async () => {
  const runtime = hookRuntime()
  const calls = []
  const { useCommandQuerySave } = await loadModule('../src/client/workspace/knowledge/command-query-save.tsx', runtime)
  const bridge = { templates: async (action, body) => { calls.push([action, body]); return { id: 'k1', title: 'GET 操作' } } }
  const connection = { id: 'r1', generation: 'g1', name: '缓存', dialect: 'redis' }
  let saved
  runtime.render(useCommandQuerySave, bridge, connection).open('GET foo')
  await runtime.render(useCommandQuerySave, bridge, connection, item => { saved = item }).confirm('')
  const next = runtime.render(useCommandQuerySave, bridge, connection)

  assert.deepEqual(calls, [['knowledge-publish', { connectionId: 'r1', generation: 'g1', text: 'GET foo' }]])
  assert.match(next.success, /已保存为/, '保存成功后应给出可见回执')
  assert.equal(saved.title, 'GET 操作', '保存回执应回传给调用方')
})

test('命令台页签: should 写入序号并显示 name when 无 target 的 query 页签', async () => {
  const runtime = hookRuntime()
  const probes = { CommandQueriesPage: function CommandQueriesPage() {} }
  const { CommandWorkspace } = await loadCommandWorkspace(runtime, probes)
  const navigation = fakeNavigation([])
  const frame = runtime.render(CommandWorkspace, { ...commandProps(navigation, false), objectScope: 'queries' })
  const homeTab = navigation.state.tabs.find(tab => tab.id === OBJECT_LIST_TAB_ID)
  const queries = findElement(frame.props.pages.content(homeTab, true), node => node.type === probes.CommandQueriesPage)
  queries.props.onNew()
  const created = navigation.state.tabs.filter(tab => tab.kind === 'query')
  assert.equal(created.length, 1, '应新建一个命令台页签')
  assert.equal(created[0].sequence, 1, '命令台页签必须写入序号')
  const description = await loadModule('../src/client/workspace/shell/workbench-tab-description.tsx', runtime, {
    '../../../shared/workbench-tabs.ts': await import('../src/shared/workbench-tabs.ts'),
  })
  const described = description.describeOwnedWorkspaceTab(created[0], [{ id: 'redis-1', name: '缓存', dialect: 'redis' }])
  assert.match(textOf(described.label), /1/, '标签应显示序号')
  assert.match(textOf(described.label), /缓存 1/, '标签应显示 page.name 而不是只剩连接名')
  assert.match(described.title, /缓存 1/)
  runtime.unmount()
})

test('mergeDefaultTabs: should 只追加缺失项 and 无缺失时返回原引用 when 关闭页签后重渲染', () => {
  const cases = [
    {
      name: '无缺失时保持原引用',
      previous: [{ id: 'overview' }],
      defaults: [{ id: 'overview' }],
      expected: [{ id: 'overview' }],
      sameReference: true,
    },
    {
      name: '按默认顺序补齐缺失项',
      previous: [{ id: 'shared' }],
      defaults: [{ id: 'overview' }, { id: 'ai' }],
      expected: [{ id: 'shared' }, { id: 'overview' }, { id: 'ai' }],
    },
    {
      name: '已有项不重复、顺序不变',
      previous: [{ id: 'ai' }, { id: 'overview' }],
      defaults: [{ id: 'overview' }, { id: 'ai' }],
      expected: [{ id: 'ai' }, { id: 'overview' }],
      sameReference: true,
    },
  ]
  for (const item of cases) {
    const result = mergeDefaultTabs(item.previous, item.defaults)
    assert.deepEqual(result, item.expected, item.name)
    if (item.sameReference) assert.equal(result, item.previous, `${item.name}：应返回原数组引用`)
  }
})

test('correctActiveTab: should 只接受本源页签 when active 落到别的源', () => {
  const tabs = [
    { id: 'home:a', kind: 'home', ownerConnectionId: 'a' },
    { id: 'overview' },
    { id: 'home:b', kind: 'home', ownerConnectionId: 'b' },
  ]
  const ownIds = new Set(['home:a'])
  const cases = [
    { name: '保持本源 owner 页签', current: 'home:a', expected: 'home:a' },
    { name: '其他源 owner 页签回落到本源默认页', current: 'home:b', expected: 'home:a' },
    { name: '无主命令页签回落到本源默认页', current: 'overview', expected: 'home:a' },
  ]
  for (const item of cases) {
    const result = correctActiveTab({ current: item.current, tabs, ownIds, initialActive: 'home:a', ownerConnectionId: 'a' })
    assert.equal(result, item.expected, item.name)
  }
})

test('correctActiveTab: should 保留本源当前页签 when 它与 initialActive 不同', () => {
  const tabs = [
    { id: 'home:a', kind: 'home', ownerConnectionId: 'a' },
    { id: 'object:a', kind: 'object', ownerConnectionId: 'a' },
    { id: 'home:b', kind: 'home', ownerConnectionId: 'b' },
  ]
  const ownIds = new Set(['home:a'])
  // 当前页与默认页都属于本源：必须留在当前页，不能因为回退逻辑就跳回 initialActive。
  assert.equal(correctActiveTab({ current: 'object:a', tabs, ownIds, initialActive: 'home:a', ownerConnectionId: 'a' }), 'object:a')
  // 空 tabs：没有任何可回退项时保持当前值，不能返回空的 initialActive。
  assert.equal(correctActiveTab({ current: 'legacy', tabs: [], ownIds: new Set(), initialActive: '', ownerConnectionId: 'a' }), 'legacy')
  // owner 缺失的旧页签：只要 id 属于本源，仍应保留。
  const legacy = [{ id: 'legacy', kind: 'sql' }, { id: 'home:a', kind: 'home', ownerConnectionId: 'a' }]
  assert.equal(correctActiveTab({ current: 'legacy', tabs: legacy, ownIds: new Set(['legacy']), initialActive: 'home:a', ownerConnectionId: 'a' }), 'legacy')
  // initialActive 不属于本源时，回退到本源第一个页签，而不是 initialActive。
  assert.equal(correctActiveTab({ current: 'home:b', tabs, ownIds: new Set(['object:a']), initialActive: 'home:a', ownerConnectionId: 'a' }), 'object:a')
})

test('closeFallbackId: should 落到同源剩余末位 when 关闭当前源页签', () => {
  const tabs = [
    { id: 'home:a', kind: 'home', ownerConnectionId: 'a' },
    { id: 'object:a', kind: 'object', ownerConnectionId: 'a' },
    { id: 'home:b', kind: 'home', ownerConnectionId: 'b' },
    { id: 'sql:b', kind: 'sql', ownerConnectionId: 'b' },
  ]
  const cases = [
    { name: '关闭 A 源页签回退到 A 源末位，而非全局末位', closingId: 'object:a', fallback: 'home:a', expected: 'home:a' },
    { name: '关闭 B 源页签回退到 B 源末位', closingId: 'sql:b', fallback: 'home:b', expected: 'home:b' },
    { name: '无主页签只在无主组内回退', closingId: 'overview', fallback: 'overview', expected: 'overview' },
  ]
  for (const item of cases) {
    const result = closeFallbackId(tabs, item.closingId, item.fallback)
    assert.equal(result, item.expected, item.name)
  }
  // 无主组场景：全局末位是别的源的页签，也不能落过去。
  const mixed = [{ id: 'overview' }, { id: 'ai' }, { id: 'home:b', ownerConnectionId: 'b' }]
  assert.equal(closeFallbackId(mixed, 'ai', 'overview'), 'overview')
})

test('closeFallbackId: should 回退到本源剩余页签 when fallback 属于别的源', () => {
  const tabs = [
    { id: 'home:a', kind: 'home', ownerConnectionId: 'a' },
    { id: 'object:a', kind: 'object', ownerConnectionId: 'a' },
    { id: 'home:b', kind: 'home', ownerConnectionId: 'b' },
  ]
  // fallback 是别的连接的首页：必须忽略它，落到本源的剩余末位。
  assert.equal(closeFallbackId(tabs, 'object:a', 'home:b'), 'home:a')
  // 关闭不存在的 id：没有关闭项可分组，只能落回 fallback。
  assert.equal(closeFallbackId(tabs, 'missing', 'home:a'), 'home:a')
  assert.equal(closeFallbackId([], 'missing', 'home:a'), 'home:a')
  // 只剩不可关闭的 home 页签：仍应作为同源回退落点。
  assert.equal(closeFallbackId([{ id: 'home:a', ownerConnectionId: 'a' }, { id: 'object:a', ownerConnectionId: 'a' }], 'object:a', 'home:a'), 'home:a')
  // owner 缺失的旧页签：在无主组内回退，不能落到带 owner 的别的源。
  const legacy = [{ id: 'overview' }, { id: 'legacy' }, { id: 'home:b', ownerConnectionId: 'b' }]
  assert.equal(closeFallbackId(legacy, 'legacy', 'home:b'), 'overview')
})

test('closeFallbackId: should 不落到 AI when 同源剩余只有 AI', () => {
  const tabs = [
    { id: 'config:N', kind: 'config', ownerConnectionId: 'N' },
    { id: 'ai:N', kind: 'ai', ownerConnectionId: 'N' },
  ]
  assert.equal(closeFallbackId(tabs, 'config:N', 'object-list'), 'object-list')
})

test('页签关闭: should 按页签所属连接执行 beforeClose/onClose', async () => {
  const runtime = hookRuntime()
  const navigationModule = await loadModule('../src/client/workspace/source/workspace-navigation.ts', runtime, { './navigation-policy.ts': await import('../src/client/workspace/source/navigation-policy.ts') })
  let nav
  const Probe = () => { nav = navigationModule.useWorkspaceNavigation(); return null }
  runtime.render(Probe)
  nav.setTabs([{ id: 'a1', kind: 'config', ownerConnectionId: 'A' }, { id: 'b1', kind: 'object', ownerConnectionId: 'B' }])
  runtime.render(Probe)
  const calls = []
  nav.configure('A', { initialItems: [], initialActive: '', fallback: 'object-list', beforeClose: () => { calls.push('beforeA'); return true }, onClose: () => calls.push('closeA') })
  nav.configure('B', { initialItems: [], initialActive: '', fallback: 'object-list', beforeClose: () => { calls.push('beforeB'); return true }, onClose: () => calls.push('closeB') })
  runtime.render(Probe)
  await nav.close('a1')
  assert.deepEqual(calls, ['beforeA', 'closeA'], '关闭 A 页签只命中 A 连接配置，B 晚配置不得覆盖')
  runtime.unmount()
})

test('Nacos 配置页签: should 在 Nacos pane 隐藏时仍由工作台顶层确认关闭', async () => {
  const runtime = hookRuntime()
  const retained = function RetainedWorkspaces() {}
  const nav = liveNavigation([
    { id: 'sql:1', kind: 'sql', name: 'S', sql: 'select 1', target: { connectionId: 'A', schema: 'app' }, ownerConnectionId: 'A' },
    { id: 'config:N:ns:g:d', kind: 'config', name: 'd', dataId: 'd', ownerConnectionId: 'N', namespaceId: 'ns', group: 'g', dirty: true },
  ])
  const descriptor = dialect => dialect === 'nacos' ? { showsSchemaTree: false, family: 'nacos' } : { showsSchemaTree: true, family: 'sql' }
  const { WorkbenchShell } = await loadWorkbenchShell(runtime, retained, descriptor, { navigation: { useWorkspaceNavigation: () => nav.navigation } })
  const nacos = connection('N', { name: 'Nacos', dialect: 'nacos' })
  const a = connection('A', { name: '订单库' })
  const props = { ...shellProps([nacos, a], [], undefined), tabs: undefined, activeTabId: undefined }
  runtime.render(WorkbenchShell, props)
  let tree = runtime.render(WorkbenchShell, props)
  const strip = findElement(tree, node => node.type === WorkspaceTabsProbe)
  assert.ok(strip.props.tabs.some(tab => tab.id === 'config:N:ns:g:d'), 'Nacos 配置页签应在页签条上')
  strip.props.onClose('config:N:ns:g:d')
  await tick0()
  tree = runtime.render(WorkbenchShell, props)
  const dialog = findElement(tree, node => node?.props?.title === '未保存的修改' && node?.props?.footer)
  assert.ok(dialog, 'Nacos pane 隐藏时关闭脏配置页签也必须弹出顶层确认')
  assert.match(textOf(dialog.props.footer), /放弃并关闭/)
  assert.ok(nav.state.tabs.some(tab => tab.id === 'config:N:ns:g:d'), '确认前页签保留')
  const cancel = findElement(dialog.props.footer, node => node?.type === 'button' && textOf(node) === '取消')
  cancel.props.onClick()
  await tick0()
  tree = runtime.render(WorkbenchShell, props)
  assert.equal(findElement(tree, node => node?.props?.title === '未保存的修改' && node?.props?.footer), undefined, '取消后确认框关闭')
  assert.ok(nav.state.tabs.some(tab => tab.id === 'config:N:ns:g:d'), '取消后页签保留')
  strip.props.onClose('config:N:ns:g:d')
  await tick0()
  tree = runtime.render(WorkbenchShell, props)
  const dialog2 = findElement(tree, node => node?.props?.title === '未保存的修改' && node?.props?.footer)
  const discard = findElement(dialog2.props.footer, node => node?.type === 'button' && textOf(node) === '放弃并关闭')
  discard.props.onClick()
  await tick0()
  await tick0()
  assert.ok(!nav.state.tabs.some(tab => tab.id === 'config:N:ns:g:d'), '放弃后页签关闭')
  runtime.unmount()
})

const connection = (id, extra = {}) => ({ id, name: id, dialect: 'mysql', generation: 'g1', live: false, environment: 'sit', ...extra })

/** 探针：把外层 / 内层页签条的 describe 结果原样留在元素树上供断言。 */
function WorkspaceTabsProbe() {}

async function loadWorkbenchShell(runtime, retained, descriptor = { showsSchemaTree: false }, extra = {}) {
  const policy = await import('../src/client/workspace/source/navigation-policy.ts')
  const catalogOverrides = { '../../sql/catalog-controller.ts': extra.catalogController || { useSqlCatalogController: () => undefined }, '../../../shared/data-sources/registry.ts': { clientWorkspaceDescriptor: dialect => typeof descriptor === 'function' ? descriptor(dialect) : descriptor }, '../../workspace-sources.tsx': { workspaceSources: { get: () => ({ render: () => null }) } } }
  return loadModule('../src/client/workspace/shell/workbench-shell.tsx', runtime, {
    './workbench-source-content.tsx': await loadModule('../src/client/workspace/shell/workbench-source-content.tsx', runtime, catalogOverrides),
    '../source/workspace-navigation.ts': extra.navigation || (await loadModule('../src/client/workspace/source/workspace-navigation.ts', runtime, { './navigation-policy.ts': policy })),
    '../source/object-list.ts': await import('../src/client/workspace/source/object-list.ts'),
    '../../../shared/workbench-tabs.ts': await import('../src/shared/workbench-tabs.ts'),
    '../../../shared/workbench.ts': await import('../src/shared/workbench.ts'),
    '../../kafka/object-tab.ts': await import('../src/client/kafka/object-tab.ts'),
    '../../data-sources/registry.ts': extra.clientModules || { clientModules: { get: () => ({ tree: undefined }) } },
    '../../sql/workspace-catalogs.ts': { useWorkspaceCatalogs: () => ({ cache: { schemasStatus: () => undefined }, cacheTick: 0 }) },
    './connection-search.tsx': { ConnectionSearchNotice: () => null, useConnectionSearch: () => ({ query: '', index: { connections: new Map() }, status: 'idle', start() {}, cancel() {} }) },
    '../parts/retained-workspace.tsx': { RetainedWorkspaces: retained },
    '../parts/layout/workspace-tabs.tsx': { WorkspaceTabs: WorkspaceTabsProbe },
    '../connection-workspace-bridge.ts': { createConnectionWorkspaceBridge: () => ({}) },
    '../parts/hooks/use-panel-size.ts': { usePanelSize: () => ({ width: 1200 }) },
    '../parts/overlay/use-drawer-focus.ts': { useDrawerFocus() {} },
    '../../workspace-sources.tsx': { workspaceSources: { get: () => ({ render: () => null }) } },
    '../../../shared/data-sources/registry.ts': { clientWorkspaceDescriptor: dialect => typeof descriptor === 'function' ? descriptor(dialect) : descriptor },
    '../../sql/catalog-controller.ts': extra.catalogController || { useSqlCatalogController: () => undefined },
  })
}

function shellProps(connections, tabs, activeTabId) {
  return {
    bridge: {}, connection: connections[0], connections, folders: [],
    onPick() {}, onAdd() {}, onEdit() {}, onCopy() {}, onConnect() {}, onDisconnect() {}, onDelete() {},
    tabs, activeTabId, onSaveTabs() {}, onWorkbench() {},
  }
}

test('活跃页签指向存在但从未打开过的连接时，内容区不得崩溃', async () => {
  const runtime = hookRuntime()
  const retained = function RetainedWorkspaces() {}
  const { WorkbenchShell } = await loadWorkbenchShell(runtime, retained)
  const a = connection('A', { name: '订单库' })
  const b = connection('B', { name: '账单库' })
  const props = shellProps([a, b], [{ id: 'sql:1', name: 'S', sql: 'select 1', target: { connectionId: 'B', schema: '' } }], 'sql:1')

  runtime.render(WorkbenchShell, props)
  const element = findElement(runtime.render(WorkbenchShell, props), node => node.type === retained)
  assert.ok(element, '应渲染保留工作区容器')
  let pane
  assert.doesNotThrow(() => { pane = element.props.render('B', null) }, '目标连接存在时取上下文不得抛错')
  assert.ok(pane, '目标连接应能按需建出工作区内容')
  assert.doesNotMatch(textOf(pane), /目标连接已删除/, '存在的目标连接必须建出真实容器，不能退化成缺失占位')
  runtime.unmount()
})

test('活跃页签指向已删除连接时给出可见占位而不是崩溃', async () => {
  const runtime = hookRuntime()
  const retained = function RetainedWorkspaces() {}
  const { WorkbenchShell } = await loadWorkbenchShell(runtime, retained)
  const a = connection('A', { name: '订单库' })
  const props = shellProps([a], [{ id: 'sql:1', name: 'S', sql: 'select 1', target: { connectionId: 'gone', schema: '' } }], 'sql:1')

  runtime.render(WorkbenchShell, props)
  const element = findElement(runtime.render(WorkbenchShell, props), node => node.type === retained)
  assert.ok(element, '应渲染保留工作区容器')
  let pane
  assert.doesNotThrow(() => { pane = element.props.render('gone', null) }, '目标连接不存在时不得抛错')
  assert.match(textOf(pane), /目标连接已删除|不存在/, '应给出可见提示')
  assert.match(textOf(pane), /select 1/, '缺失目标的 SQL 页签必须继续显示只读正文')
  assert.equal(findElement(pane, node => node?.type === 'pre')?.props?.children, 'select 1')
  assert.match(textOf(pane), /复制 SQL/)
  assert.match(textOf(pane), /另存为 \.sql/)
  assert.match(textOf(pane), /关闭页签/)
  runtime.unmount()
})

test('缺失目标连接: should 显示提示与关闭 when 非 SQL 页签所属连接已删除', async () => {
  const runtime = hookRuntime()
  const retained = function RetainedWorkspaces() {}
  const nav = liveNavigation([{ id: 'object:gone:app:table:t', kind: 'object', ownerConnectionId: 'gone', schema: 'app', name: 't' }])
  const { WorkbenchShell } = await loadWorkbenchShell(runtime, retained, { showsSchemaTree: true, family: 'sql' }, { navigation: { useWorkspaceNavigation: () => nav.navigation } })
  const a = connection('A', { name: '订单库' })
  const props = { ...shellProps([a], [], undefined), tabs: undefined, activeTabId: undefined }
  runtime.render(WorkbenchShell, props)
  const tree = runtime.render(WorkbenchShell, props)
  const element = findElement(tree, node => node.type === retained)
  assert.ok(element, '应渲染保留工作区容器')
  const pane = element.props.render('gone', null)
  assert.match(textOf(pane), /目标连接已删除|所属连接已删除/)
  assert.match(textOf(pane), /关闭页签/)
  const strip = findElement(tree, node => node.type === WorkspaceTabsProbe)
  assert.ok(strip.props.tabs.some(tab => tab.id === 'object:gone:app:table:t'), '所属连接已删除的页签仍应出现在页签条，便于关闭')
  runtime.unmount()
})

test('保留工作区: should 保留 scope 面板 when scope 不在 knownIds', async () => {
  const runtime = hookRuntime()
  const retained = await loadModule('../src/client/workspace/parts/retained-workspace.tsx', runtime)
  const tree = runtime.render(retained.RetainedWorkspaces, { scope: 'gone', connectionId: 'gone', knownIds: ['A'], mounted: ['A'], children: null, render: key => `pane:${key}` })
  const panes = collect(tree, node => node?.props?.pane)
  assert.ok(panes.some(pane => pane.props.visible && pane.props.pane.connectionId === 'gone' && pane.props.node === 'pane:gone'), 'scope 指向已删除连接时当前面板仍须保留并可见')
  runtime.unmount()
})

test('保留工作区: should 隔离单个 pane 的渲染错误并可重新加载', async () => {
  const runtime = hookRuntime()
  const retained = await loadModule('../src/client/workspace/parts/retained-workspace.tsx', runtime)
  const { PaneErrorBoundary } = retained
  // RetainedPane 必须把内容包进错误边界。
  const tree = runtime.render(retained.RetainedWorkspaces, { scope: 'A', connectionId: 'A', knownIds: ['A'], mounted: ['A'], children: null, render: key => `pane:${key}` })
  const paneElement = collect(tree, node => node?.props?.pane)[0]
  assert.ok(paneElement, '应渲染 RetainedPane')
  const renderedPane = runtime.render(paneElement.type, paneElement.props)
  assert.ok(findElement(renderedPane, node => node.type === PaneErrorBoundary && node.props.children === 'pane:A'), 'pane 内容必须包在错误边界里')

  // 边界捕获后给出可见错误与重新加载入口，重置后恢复内容。
  const instance = new PaneErrorBoundary({ children: 'pane:A', resetKey: 'A:visible' })
  instance.updater = { enqueueSetState: (target, state) => { target.state = { ...target.state, ...(typeof state === 'function' ? state(target.state) : state) } } }
  instance.state = PaneErrorBoundary.getDerivedStateFromError(new Error('boom'))
  const failed = instance.render()
  assert.match(textOf(failed), /此页签渲染出错：boom/)
  const retry = findElement(failed, node => node?.type === 'button' && textOf(node) === '重新加载此页签')
  assert.ok(retry, '应提供重新加载此页签按钮')
  retry.props.onClick()
  assert.equal(instance.render(), 'pane:A', '重置后应恢复原页签内容')
  runtime.unmount()
})

test('外层查询页签条: should 每个 SQL 页签都可关闭 when 页签条渲染', async () => {
  // Arrange：工作台级页签条只收 SQL 页签（首页签不在此列），关闭能力不能随 refactor 丢失。
  const runtime = hookRuntime()
  const { WorkbenchShell } = await loadWorkbenchShell(runtime, function RetainedWorkspaces() {})
  const a = connection('A', { name: '订单库' })
  const props = shellProps([a], [{ id: 'sql:1', name: 'S', sql: 'select 1', target: { connectionId: 'A', schema: 'app' } }], 'sql:1')

  // Act：首次渲染后恢复 effect 播种页签，再渲染一次拿到真实页签条。
  runtime.render(WorkbenchShell, props)
  const strip = findElement(runtime.render(WorkbenchShell, props), node => node.type === WorkspaceTabsProbe)

  // Assert
  assert.ok(strip, '应渲染外层查询页签条')
  // 统一页签模型：对象固定最前，其后是每条连接唯一的 AI，再往后才是查询页签。
  assert.equal(strip.props.tabs.length, 3)
  assert.equal(strip.props.tabs[0].kind, 'objects')
  assert.equal(strip.props.tabs[1].kind, 'ai')
  assert.equal(strip.props.tabs[2].kind, 'sql')
  assert.equal(strip.props.tabs[2].closable, true, '外层 SQL 页签必须可关闭')
  runtime.unmount()
})

test('外层页签条: should 保留新建按钮占位 when 当前连接没有新建入口（Nacos）', async () => {
  // Arrange：Nacos 没有独立查询编辑器，但 + 号位置必须保留，切换连接时页签条不能横向跳动。
  const runtime = hookRuntime()
  const { WorkbenchShell } = await loadWorkbenchShell(runtime, function RetainedWorkspaces() {}, { showsSchemaTree: false, family: 'nacos' })
  const nacos = connection('N', { name: 'Nacos', dialect: 'nacos' })
  const props = shellProps([nacos], [], undefined)

  // Act
  runtime.render(WorkbenchShell, props)
  const strip = findElement(runtime.render(WorkbenchShell, props), node => node.type === WorkspaceTabsProbe)

  // Assert
  assert.ok(strip, '应渲染外层页签条')
  assert.equal(strip.props.actions.length, 1, 'Nacos 仍传递一个动作以占住 + 号位置')
  assert.equal(strip.props.actions[0].hidden, true, '占位动作不显示')
  assert.deepEqual(strip.props.tabs.filter(tab => tab.kind === 'ai'), [], 'Nacos 不生成 AI 页签')
  assert.deepEqual(strip.props.tabs.map(tab => tab.kind), ['objects'], 'Nacos 页签条只有对象页签')

  runtime.unmount()
})

/* ---------------- §17.2 对象列表 / 对象详情的行为级用例 ---------------- */

/** 元素树里收集所有满足条件的节点（不执行子组件，只看 JSX 元素对象）。 */
function collect(node, predicate, out = []) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const item of node) collect(item, predicate, out)
    return out
  }
  if (predicate(node)) out.push(node)
  for (const value of Object.values(node)) collect(value, predicate, out)
  return out
}

async function loadNavigationModule(runtime) {
  const policy = await import('../src/client/workspace/source/navigation-policy.ts')
  return loadModule('../src/client/workspace/source/workspace-navigation.ts', runtime, { './navigation-policy.ts': policy })
}

const sqlCollabDocument = () => ({
  text: '', document: { context: { schema: '' }, revision: 0, controller: 'ai', controllerReason: '' },
  unsaved: false, confirmedController: undefined, saveState: 'idle', controlling: false, saveFailed: false,
  retrySave() {}, takeOver: async () => {}, returnToAi: async () => {}, edit() {}, run: async () => ({}),
})

function fakeSqlCatalog() {
  return {
    schema: 'app', treeBusy: false, treeFocus: undefined,
    onSchema() {}, onTreeBusy() {}, onTreeFocus() {},
    actionsRef: { current: undefined },
    cache: {
      schemasSnapshot: () => [], tablesSnapshot: () => undefined,
      statsRevision: () => 0, statsSnapshot: () => undefined, tablesStatus: () => undefined,
      subscribe: () => () => {}, loadSchemas: async () => [], loadTables: async () => [],
    },
  }
}

/** 加载真实 SQL bindings；只替换会发请求/画 DOM 的子模块，保留 §17 的簿记逻辑。 */
async function loadSqlBindings(runtime, probes) {
  const shared = {
    workbench: await import('../src/shared/workbench.ts'),
    capabilities: await import('../src/shared/dialect-capabilities.ts'),
    sqlText: await import('../src/shared/sql-text.ts'),
    errors: await import('../src/shared/connection-errors.ts'),
    tabs: await import('../src/shared/workbench-tabs.ts'),
    objectList: await import('../src/client/workspace/source/object-list.ts'),
  }
  return loadModule('../src/client/sql/workspace-bindings.tsx', runtime, {
    '../workspace/parts/feedback/clipboard.ts': { copyText: async () => true },
    '../object-workspace.tsx': { ObjectWorkspace: probes.ObjectWorkspace, objectWorkspaceMemoryKey: () => 'object' },
    '../workspace/parts/retained-workspace.tsx': { useForgetWorkspaceMemory: () => () => {} },
    '../sql-workspace-tab.tsx': { SqlWorkspaceTab: function SqlWorkspaceTab() {} },
    '../ai-executions.tsx': { AiActivityBanner: function AiActivityBanner() {}, AiExecutions: function AiExecutions() {} },
    './queries-page.tsx': { QueriesPage: probes.QueriesPage },
    './knowledge-revision.ts': { bumpKnowledge() {} },
    '../object-home.tsx': { ObjectHome: probes.ObjectHome },
    '../workspace-detail-dock.tsx': { WorkspaceDetailDock: function WorkspaceDetailDock() {} },
    '../structure-form.tsx': { StructureForm: function StructureForm() {} },
    '../workspace/source/use-execution-document.ts': { useExecutionDocument: () => sqlCollabDocument() },
    '../ai-query-bus.ts': { useDocumentResultBus: () => ({ items: [], stale: false, display: undefined, current: undefined, error: undefined, accept() {} }) },
    '../workspace/source/object-list.ts': shared.objectList,
    '../../shared/workbench.ts': shared.workbench,
    '../../shared/dialect-capabilities.ts': shared.capabilities,
    '../../shared/sql-text.ts': shared.sqlText,
    '../../shared/connection-errors.ts': shared.errors,
    '../../shared/workbench-tabs.ts': shared.tabs,
    '../workspace/parts/feedback/notice-toast.tsx': { NoticeToast: function NoticeToast() {} },
    '../workspace/tree/tree-menu.tsx': { TreeMenu: function TreeMenu() {}, TreeMenuSeparator: function TreeMenuSeparator() {} },
  })
}

function sqlBindingsContext(navigation, catalog) {
  const connection = { id: 'A', name: '订单库', dialect: 'mysql', generation: 'g1', live: false, environment: 'sit', workbench: { schema: 'app' } }
  return {
    connection, catalog, sql: catalog, navigation, connections: [connection], host: {},
    hostFor: () => ({}), requestCloseTab() {}, registerSaveHandle() {}, onWorkbench() {}, openQuery() {},
    refreshToken: 0, catalogRoot: '', onHomeList() {}, onCatalogRoot() {},
  }
}

test('SQL 源侧页签条: should 不重复渲染对象列表页签 when 工作台已统一渲染', async () => {
  const runtime = hookRuntime()
  const probes = { ObjectHome: function ObjectHome() {}, QueriesPage: function QueriesPage() {}, ObjectWorkspace: function ObjectWorkspace() {} }
  const { useSqlWorkspaceBindings } = await loadSqlBindings(runtime, probes)
  const navigation = fakeNavigation([{ id: OBJECT_LIST_TAB_ID, kind: 'objects', ownerConnectionId: 'A' }])
  const bindings = runtime.render(useSqlWorkspaceBindings, sqlBindingsContext(navigation, fakeSqlCatalog()))

  // 内层页签条已整体移除：源侧只声明「哪些页签的正文归本工作区渲染」，不再提供条级过滤。
  const { keepTab } = bindings.pages
  assert.equal(keepTab({ id: 'sql:1', kind: 'sql' }), false, '查询页签由外层渲染，源侧不得重复出正文')
  assert.equal(keepTab({ id: OBJECT_LIST_TAB_ID, kind: 'objects' }), true, '对象列表属于本源的页签名册')
  assert.equal(keepTab({ id: 'object:A:app:table:t1', kind: 'object' }), true)
  assert.equal(keepTab({ id: 'ai:A', kind: 'ai' }), true)
  assert.equal(keepTab({ id: 'queries:A:app', kind: 'queries' }), false, '查询列表不再是页签 kind')
  runtime.unmount()
})

// 内层页签条已整体移除（改用工作台级唯一页签条），原「内层条无条件排除对象列表」用例随之作废。

test('SQL 对象页签: should 各按自己连接渲染 when 两个连接存在同名表', async () => {
  const runtime = hookRuntime()
  const probes = { ObjectHome: function ObjectHome() {}, QueriesPage: function QueriesPage() {}, ObjectWorkspace: function ObjectWorkspace() {} }
  const { useSqlWorkspaceBindings } = await loadSqlBindings(runtime, probes)
  const a = { id: 'A', name: '订单库', dialect: 'mysql', generation: 'g1', live: true, environment: 'sit', workbench: { schema: 'app' } }
  const b = { id: 'B', name: '报表库', dialect: 'postgresql', generation: 'g2', live: true, environment: 'sit', workbench: { schema: 'app' } }
  const objectTab = (connectionId, name) => ({ id: `object:${connectionId}:app:table:${name}`, kind: 'object', schema: 'app', name, objectKind: 'table', sub: 'data', ownerConnectionId: connectionId })
  const navigation = fakeNavigation([objectTab('A', 'orders'), objectTab('B', 'orders')])
  const context = { ...sqlBindingsContext(navigation, fakeSqlCatalog()), connections: [a, b], hostFor: id => ({ id }) }
  const bindings = runtime.render(useSqlWorkspaceBindings, context)
  // 同名表在两个连接下必须是两个页签，且正文各自绑定打开时的连接，不能跟着当前浏览连接走。
  assert.deepEqual(navigation.state.tabs.map(tab => tab.id), ['object:A:app:table:orders', 'object:B:app:table:orders'])
  for (const tab of navigation.state.tabs) {
    const workspace = findElement(bindings.pages.content(tab, true), node => node.type === probes.ObjectWorkspace)
    assert.ok(workspace, '对象页签应渲染对象页')
    assert.equal(workspace.props.connection.id, tab.ownerConnectionId, '正文必须用页签自己的连接')
    assert.equal(workspace.props.table, 'orders')
    assert.equal(workspace.props.navigationId, tab.id, '每个页签独立导航身份，不共用实例')
  }
  runtime.unmount()
})

test('SQL 对象列表: should 只更新列表选中/分类且不新建页签、不改 active when 点表行与类型筛选', async () => {
  const runtime = hookRuntime()
  const probes = { ObjectHome: function ObjectHome() {}, QueriesPage: function QueriesPage() {}, ObjectWorkspace: function ObjectWorkspace() {} }
  const { useSqlWorkspaceBindings } = await loadSqlBindings(runtime, probes)
  const navigation = fakeNavigation([
    { id: OBJECT_LIST_TAB_ID, kind: 'objects', ownerConnectionId: 'A' },
    { id: 'sql:shared', kind: 'sql', name: 'S', sql: 'select 1', target: { connectionId: 'A', schema: 'app' } },
  ])
  navigation.state.active = 'sql:shared'
  const context = sqlBindingsContext(navigation, fakeSqlCatalog())
  const bindings = runtime.render(useSqlWorkspaceBindings, context)
  const beforeIds = navigation.state.tabs.map(tab => tab.id)

  // 点左树/列表里的表行：只写 state.lists 的选中项。
  const homeTab = navigation.state.tabs.find(tab => tab.id === OBJECT_LIST_TAB_ID)
  const home = findElement(bindings.pages.content(homeTab, true), node => node.type === probes.ObjectHome)
  assert.ok(home, '对象页签应渲染对象列表')
  home.props.onHighlight('t1', 'table')

  assert.deepEqual(readHomeList(navigation.state.tabs, 'A'), { category: 'tables', schema: 'app', name: 't1' })
  assert.deepEqual(navigation.state.tabs.map(tab => tab.id), beforeIds, '写列表不得新建页签')
  assert.equal(navigation.state.active, 'sql:shared', '写列表不得抢走当前激活')

  // 类型筛选「查询」：仍是同一个对象页签内的列表分类。
  assert.deepEqual(home.props.tabs.map(tab => tab.label), ['表', '视图', '查询'])
  assert.equal(home.props.activeTab, 'tables', '当前分类由列表状态决定')
  home.props.onTab('queries')

  assert.deepEqual(readHomeList(navigation.state.tabs, 'A'), { category: 'queries', schema: 'app' })
  assert.deepEqual(navigation.state.tabs.map(tab => tab.id), beforeIds, '类型筛选不得开新页签')
  assert.equal(navigation.state.active, 'sql:shared', '类型筛选不得改变当前激活')
  assert.ok(!navigation.state.tabs.some(tab => String(tab.id).startsWith('queries:')), '查询列表不得再使用 queries: 页签 id')
  runtime.unmount()
})

test('SQL 查询列表: should 在对象页签内渲染且不占独立页签 when 切到查询分类', async () => {
  const runtime = hookRuntime()
  const probes = { ObjectHome: function ObjectHome() {}, QueriesPage: function QueriesPage() {}, ObjectWorkspace: function ObjectWorkspace() {} }
  const { useSqlWorkspaceBindings } = await loadSqlBindings(runtime, probes)
  const navigation = fakeNavigation([{ id: OBJECT_LIST_TAB_ID, kind: 'objects', ownerConnectionId: 'A', state: { lists: { A: { category: 'queries', schema: 'app' } } } }])
  const bindings = runtime.render(useSqlWorkspaceBindings, sqlBindingsContext(navigation, fakeSqlCatalog()))
  const homeTab = navigation.state.tabs.find(tab => tab.id === OBJECT_LIST_TAB_ID)

  const home = bindings.pages.content(homeTab, true)
  const queries = findElement(home, node => node.type === probes.QueriesPage)
  assert.ok(queries, '查询分类应在对象页签内渲染查询列表')
  assert.equal(findElement(home, node => node.type === probes.ObjectHome), undefined, '查询分类不得混入表列表')
  assert.equal(navigation.state.tabs.length, 1, '查询列表不占页签')
  assert.equal(queries.props.activeTab, 'queries')
  assert.deepEqual(queries.props.tabs.map(tab => tab.id), ['tables', 'views', 'queries'], '查询列表复用同一套类型筛选')
  runtime.unmount()
})

test('SQL 对象详情: should 复用同一详情页签并激活 when 重复打开同一张表', async () => {
  const runtime = hookRuntime()
  const probes = { ObjectHome: function ObjectHome() {}, QueriesPage: function QueriesPage() {}, ObjectWorkspace: function ObjectWorkspace() {} }
  const { useSqlWorkspaceBindings } = await loadSqlBindings(runtime, probes)
  const navigation = fakeNavigation([{ id: OBJECT_LIST_TAB_ID, kind: 'objects', ownerConnectionId: 'A' }])
  navigation.state.active = OBJECT_LIST_TAB_ID
  const catalog = fakeSqlCatalog()
  const bindings = runtime.render(useSqlWorkspaceBindings, sqlBindingsContext(navigation, catalog))

  catalog.actionsRef.current.openObject('app', 't1', 'table')
  const objectId = 'object:A:app:table:t1'
  assert.deepEqual(navigation.state.tabs.map(tab => tab.id), [OBJECT_LIST_TAB_ID, objectId])
  assert.equal(navigation.state.active, objectId, '打开详情必须激活详情页签')
  assert.deepEqual(readHomeList(navigation.state.tabs, 'A'), { category: 'tables', schema: 'app', name: 't1' }, '打开详情同步选中列表行')

  // 重复打开：命中同一 id 只复用并重新激活，不重复开。
  navigation.state.active = OBJECT_LIST_TAB_ID
  catalog.actionsRef.current.openObject('app', 't1', 'table')
  assert.equal(navigation.state.tabs.filter(tab => tab.id === objectId).length, 1, '同一对象不得重复开页签')
  assert.equal(navigation.state.active, objectId, '命中已有详情应重新激活')

  const objectTab = navigation.state.tabs.find(tab => tab.id === objectId)
  const homeTab = navigation.state.tabs.find(tab => tab.id === OBJECT_LIST_TAB_ID)
  assert.equal(bindings.pages.describe(homeTab).closable, false, '对象列表页签不可关闭')
  assert.equal(bindings.pages.describe(homeTab).label, '对象')
  assert.equal(bindings.pages.describe(objectTab).closable, true, '对象详情页签可关闭')
  assert.equal(bindings.pages.describe(objectTab).label, 'app.t1')
  assert.ok(findElement(bindings.pages.content(objectTab, true), node => node.type === probes.ObjectWorkspace), '详情页签应渲染对象详情')
  runtime.unmount()
})

test('对象列表页签: should 拒绝关闭 fallback 页签（home）when 关闭请求指向它', async () => {
  const runtime = hookRuntime()
  const { useWorkspaceNavigation } = await loadNavigationModule(runtime)
  const Nav = () => useWorkspaceNavigation()
  const nav = runtime.render(Nav)
  nav.configure('A', {
    initialItems: [
      { id: 'home:A', kind: 'home', ownerConnectionId: 'A' },
      { id: 'object:A', kind: 'object', ownerConnectionId: 'A' },
    ],
    initialActive: 'home:A', fallback: 'home:A',
  })
  nav.initialize('A')

  await nav.close('home:A')
  let current = runtime.render(Nav)
  assert.deepEqual(current.tabs.map(tab => tab.id), ['home:A', 'object:A'], '对象列表页签不可关闭')
  assert.equal(current.active, 'home:A', '拒绝关闭不得改变 active')

  await current.close('object:A')
  current = runtime.render(Nav)
  assert.deepEqual(current.tabs.map(tab => tab.id), ['home:A'], '对象详情页签仍可关闭')
  assert.equal(current.active, 'home:A', '关闭详情后回退到对象列表页签')
  runtime.unmount()
})

/** 加载真实 Kafka bindings；列表组件换成探针，保留页签/列表写入逻辑。 */
async function loadKafkaModule(runtime, probes) {
  return loadModule('../src/client/data-sources/kafka.tsx', runtime, {
    '../workspace/parts/overlay/confirm.tsx': { useWorkbenchConfirm: () => ({ confirm: async () => true, confirmation: null }) },
    '../../shared/data-sources/kafka.ts': await import('../src/shared/data-sources/kafka.ts'),
    '../kafka/connection-fields.tsx': { kafkaConnectionForm: function kafkaConnectionForm() {} },
    '../kafka/overview.tsx': { KafkaOverview: probes.KafkaOverview },
    '../kafka/object-list.tsx': { KafkaObjectList: probes.KafkaObjectList },
    '../kafka/object-tab.ts': await import('../src/client/kafka/object-tab.ts'),
    '../kafka/catalog-tree.tsx': { KafkaCatalogTree: function KafkaCatalogTree() {} },
    '../kafka/editor.tsx': { KafkaCommandEditor: function KafkaCommandEditor() {} },
    '../kafka/query-workspace.tsx': { KafkaQueryWorkspace: function KafkaQueryWorkspace() {} },
    '../kafka/results.tsx': { KafkaResultView: function KafkaResultView() {} },
    '../kafka/completion.ts': { kafkaParameterHint: () => undefined },
    '../kafka/name-cache.ts': { mergeKafkaNames: (before, incoming) => ({ ...before, ...incoming }), namesFromKafkaResult: () => ({ topics: [], groups: [] }) },
    '../kafka/history-view.tsx': { kafkaHistory: {} },
    '../workspace/source/object-list.ts': await import('../src/client/workspace/source/object-list.ts'),
  })
}

test('Kafka 对象列表: should 打开/复用 Topic 与消费组详情并激活 when 列表内双击', async () => {
  const runtime = hookRuntime()
  const probes = {
    KafkaObjectList: function KafkaObjectList() {},
    KafkaOverview: function KafkaOverview() {},
  }
  const module = await loadKafkaModule(runtime, probes)
  const connection = { id: 'k1', name: 'Kafka 生产', dialect: 'kafka', generation: 'g1', live: false, environment: 'sit' }
  const navigation = fakeNavigation([{ id: OBJECT_LIST_TAB_ID, kind: 'objects', ownerConnectionId: 'k1', state: { lists: { k1: { category: 'topics' } } } }])
  navigation.state.active = OBJECT_LIST_TAB_ID
  const context = {
    host: {}, connection, navigation, refreshToken: 0, catalogRoot: '',
    onHomeList: list => navigation.setTabs(previous => patchHomeList(previous, 'k1', list)),
    onCatalogRoot() {},
  }
  const bindings = runtime.render(module.kafkaModule.workspace.useBindings, context)

  assert.equal(bindings.homeTab.id, OBJECT_LIST_TAB_ID, '对象页签全工作台唯一')
  assert.equal(bindings.homeTab.label, '对象')
  assert.equal(bindings.keepTab({ id: 'overview' }), false, 'Kafka 不再复用共享 overview')
  assert.equal(bindings.keepTab({ id: OBJECT_LIST_TAB_ID }), true)
  assert.equal(bindings.keepTab({ id: 'object:k1:topics:topic:orders', kind: 'object' }), true)

  const list = bindings.overview(() => {}, true)
  assert.equal(list.type, probes.KafkaObjectList)

  // Topic 双击：打开详情页签并激活，同时写列表选中。
  list.props.onOpenTopic('orders')
  const objectId = 'object:k1:topics:topic:orders'
  assert.deepEqual(navigation.state.tabs.map(tab => tab.id), [OBJECT_LIST_TAB_ID, objectId])
  assert.equal(navigation.state.active, objectId, '打开 Topic 详情必须激活')
  assert.deepEqual(readHomeList(navigation.state.tabs, 'k1'), { category: 'topics', name: 'orders' })

  // 重复打开同一 Topic：复用同一页签并重新激活。
  navigation.state.active = OBJECT_LIST_TAB_ID
  list.props.onOpenTopic('orders')
  assert.equal(navigation.state.tabs.filter(tab => tab.id === objectId).length, 1, '同一 Topic 不得重复开详情')
  assert.equal(navigation.state.active, objectId)

  // 消费组双击：与 Topic 一致，打开详情页签、激活并写列表选中。
  navigation.state.active = OBJECT_LIST_TAB_ID
  list.props.onOpenGroup('billing-group')
  const groupId = 'object:k1:groups:group:billing-group'
  assert.deepEqual(readHomeList(navigation.state.tabs, 'k1'), { category: 'groups', name: 'billing-group' })
  assert.ok(navigation.state.tabs.some(tab => tab.id === groupId), '消费组双击必须打开详情页签')
  assert.equal(navigation.state.active, groupId, '打开消费组详情必须激活')
  assert.equal(navigation.state.tabs.filter(tab => tab.id === OBJECT_LIST_TAB_ID).length, 1)

  const objectTab = navigation.state.tabs.find(tab => tab.id === objectId)
  const described = bindings.extraTabs.describe(objectTab)
  assert.equal(described.label, 'topics.orders')
  assert.equal(described.closable, true)
  assert.equal(bindings.extraTabs.content({ id: OBJECT_LIST_TAB_ID, kind: 'objects' }), undefined, '列表页签不渲染详情')
  assert.equal(bindings.extraTabs.content(objectTab).type, probes.KafkaOverview, '详情页签渲染 Topic 详情')

  const groupTab = navigation.state.tabs.find(tab => tab.id === groupId)
  assert.equal(bindings.extraTabs.describe(groupTab).label, '消费组 · billing-group', '消费组页签标题必须标明类型')
  const groupContent = bindings.extraTabs.content(groupTab)
  assert.equal(groupContent.type, probes.KafkaOverview, '消费组详情复用同一套 Kafka 详情组件')
  assert.equal(groupContent.props.group, 'billing-group', '消费组详情按固定组打开')
  assert.equal(groupContent.props.catalog, 'groups')
  runtime.unmount()
})

test('工作台: should 只保留一个对象列表页签且不改变当前激活 when 点连接行', async () => {
  const runtime = hookRuntime()
  const retained = function RetainedWorkspaces() {}
  const { WorkbenchShell } = await loadWorkbenchShell(runtime, retained, { showsSchemaTree: true, family: 'sql' })
  const a = connection('A', { name: '订单库' })
  const b = connection('B', { name: '账单库' })
  const props = shellProps([a, b], [{ id: 'sql:1', name: 'S', sql: 'select 1', target: { connectionId: 'A', schema: 'app' } }], 'sql:1')
  // 首次渲染：effects 里完成持久化页签播种，并补唯一的对象页签。
  runtime.render(WorkbenchShell, props)
  const first = runtime.render(WorkbenchShell, props)
  // 点连接行 → onPick → pickConnection(B)：SQL 连接不激活、不跟随，也不新增页签。
  const tree = findElement(first, node => typeof node?.props?.renderConnection === 'function')
  assert.ok(tree, '应渲染连接树')
  tree.props.renderConnection(b, undefined, 0, false, () => {}).props.onPick()
  await new Promise(resolve => setTimeout(resolve, 0))

  const container = findElement(runtime.render(WorkbenchShell, props), node => node.type === retained)
  const content = container.props.render('A', null)
  const navigation = findElement(content, node => node?.props?.context?.navigation)?.props.context.navigation
  assert.ok(navigation, '应能读到工作台页签集合')
  assert.equal(navigation.active, 'sql:1', '点连接行不得改变当前激活')
  assert.equal(navigation.tabs.filter(tab => tab.id === OBJECT_LIST_TAB_ID).length, 1, '全工作台只有一个对象页签')
  assert.ok(!navigation.tabs.some(tab => String(tab.id).startsWith('home:')), '不再按连接补对象列表页签')
  assert.equal(readHomeList(navigation.tabs, 'B'), undefined, '点连接行不得写列表状态')
  assert.ok(!navigation.tabs.some(tab => String(tab.id).startsWith('object:')), '点连接行不得打开对象详情')
  runtime.unmount()
})

test('工作台左树: should 在库下保留查询分组且不新建查询页签 when 展开连接', async () => {
  const runtime = hookRuntime()
  const retained = function RetainedWorkspaces() {}
  const { WorkbenchShell } = await loadWorkbenchShell(runtime, retained, { showsSchemaTree: true, family: 'sql' })
  const a = connection('A', { name: '订单库' })
  const props = shellProps([a], [{ id: 'sql:1', name: 'S', sql: 'select 1', target: { connectionId: 'A', schema: 'app' } }], 'sql:1')
  const first = runtime.render(WorkbenchShell, props)
  const tree = findElement(first, node => typeof node?.props?.renderConnection === 'function')
  assert.ok(tree, '应渲染连接树')
  // 展开连接后 SQL 树才挂载；查询分组与表/视图同级挂在库节点下。
  tree.props.renderConnection(a, undefined, 0, false, () => {}).props.onToggleExpanded()
  const expandedTree = findElement(runtime.render(WorkbenchShell, props), node => typeof node?.props?.renderConnection === 'function')
  const sqlTree = findElement(expandedTree.props.renderConnection(a, undefined, 0, false, () => {}), node => typeof node?.props?.onFocus === 'function' && node.props.item?.id === 'A')
  assert.ok(sqlTree, '展开连接后应渲染 SQL 目录树')
  assert.equal(typeof sqlTree.props.onQueries, 'function', '左树应暴露查询分组入口')
  assert.equal(typeof sqlTree.props.onNewQuery, 'function', '左树应暴露新建查询入口')
  assert.equal(typeof sqlTree.props.onKnowledge, 'function', '左树应暴露查询条目动作')

  const source = readFileSync(new URL('../src/client/sql/connection-tree.tsx', import.meta.url), 'utf8')
  assert.ok(source.includes('template-search'), '查询分组按连接取一次条目')
  assert.ok(source.includes('db-queries-node'), '库节点下应渲染查询分组')

  const container = findElement(runtime.render(WorkbenchShell, props), node => node.type === retained)
  const navigation = container.props.render('A', null).props.context.navigation
  assert.equal(navigation.active, 'sql:1', '展开连接不得改变当前激活')
  assert.ok(!navigation.tabs.some(tab => String(tab.id).startsWith('queries:')), '不得新建 queries 页签')
  assert.equal(navigation.tabs.filter(tab => tab.id === OBJECT_LIST_TAB_ID).length, 1, '对象页签仍唯一')
  runtime.unmount()
})

/* ---------------- §17 修复：隐藏浏览连接的对象列表与详情可达性 ---------------- */

const tick0 = () => new Promise(resolve => setTimeout(resolve, 0))

/** 与工作台共享同一份状态的导航探针：getter 让断言始终读到最新集合。 */
function liveNavigation(initialTabs = []) {
  const state = { tabs: initialTabs, active: initialTabs[0]?.id || '' }
  const navigation = {
    get tabs() { return state.tabs },
    get active() { return state.active },
    setTabs(value) { state.tabs = typeof value === 'function' ? value(state.tabs) : value },
    setActive(value) { state.active = typeof value === 'function' ? value(state.active) : value },
    open(item) { if (!state.tabs.some(tab => tab.id === item.id)) state.tabs = [...state.tabs, item]; state.active = item.id },
    ensure(item) { if (!state.tabs.some(tab => tab.id === item.id)) state.tabs = [...state.tabs, item] },
    close(id) { state.tabs = state.tabs.filter(tab => tab.id !== id) },
    configure() {}, initialize() {},
  }
  return { state, navigation }
}

/** 假 SQL 目录控制器：只保留动作消费端真正调用的入口。 */
function fakeSqlController(navigation) {
  return {
    schema: 'app', treeBusy: false, treeFocus: undefined, cache: {},
    actionsRef: { current: {
      activateSchema() {},
      focusTree(focus) { navigation.setTabs(previous => patchHomeList(previous, 'B', { category: 'tables', schema: focus.schema })) },
      openObject(schema, name, kind) {
        navigation.open({ id: `object:B:${schema}:${kind}:${name}`, kind: 'object', ownerConnectionId: 'B', schema, name, objectKind: kind })
      },
    } },
  }
}

/** 探针：让 shell 在展开 Kafka 连接时渲染出可派发 onSelectObject 的目录树。 */
function SourceTreeProbe() {}

test('保留工作区: should 隐藏挂载浏览连接且不被淘汰 when scope 指向别的连接', async () => {
  const runtime = hookRuntime()
  const retained = await loadModule('../src/client/workspace/parts/retained-workspace.tsx', runtime)
  // Arrange：22 个轮转 scope 会把挂载数推过 20 的上限，M 始终在 mounted 中。
  const keys = Array.from({ length: 22 }, (_, index) => `k${index}`)
  let tree
  for (const key of keys) {
    tree = runtime.render(retained.RetainedWorkspaces, { scope: key, connectionId: key, knownIds: [...keys, 'M'], mounted: ['M'], children: null, render: key => key })
  }

  // Assert
  const panes = collect(tree, node => node?.props?.pane)
  const byId = Object.fromEntries(panes.map(node => [node.props.pane.connectionId, node.props]))
  assert.ok(byId.M, '常驻挂载的连接必须保留面板')
  assert.equal(byId.M.visible, false, '非 scope 的常驻面板不得显示')
  assert.notEqual(byId.M.node, undefined, '常驻面板必须有挂载节点')
  assert.equal(byId.k21.visible, true, 'scope 仍应可见')
  runtime.unmount()
})

test('外层页签条: should 保留并高亮 active 页签 when 浏览连接切到别的连接', async () => {
  const runtime = hookRuntime()
  const retained = function RetainedWorkspaces() {}
  const nav = liveNavigation([{ id: 'object:A:app:table:t', kind: 'object', ownerConnectionId: 'A', schema: 'app', name: 't' }])
  const { WorkbenchShell } = await loadWorkbenchShell(runtime, retained, { showsSchemaTree: true, family: 'sql' }, { navigation: { useWorkspaceNavigation: () => nav.navigation } })
  const a = connection('A', { name: '订单库' })
  const b = connection('B', { name: '账单库' })
  const props = { ...shellProps([a, b], [], undefined), tabs: undefined, activeTabId: undefined }
  runtime.render(WorkbenchShell, props)
  const tree = runtime.render(WorkbenchShell, { ...props, connection: b })
  const strip = findElement(tree, node => node.type === WorkspaceTabsProbe)
  assert.ok(strip, '应渲染外层页签条')
  assert.equal(strip.props.active, 'object:A:app:table:t')
  assert.equal(strip.props.tabs.filter(tab => tab.id === 'object:A:app:table:t').length, 1, 'active 页签必须留在条上且不重复')
  const backTree = runtime.render(WorkbenchShell, { ...props, connection: a })
  const backStrip = findElement(backTree, node => node.type === WorkspaceTabsProbe)
  assert.equal(backStrip.props.tabs.filter(tab => tab.id === 'object:A:app:table:t').length, 1, '切回原连接也不得重复')
  runtime.unmount()
})

test('pane 上下文: 新建查询应绑定 pane 自身连接 when 浏览连接是另一个连接', async () => {
  const runtime = hookRuntime()
  const retained = function RetainedWorkspaces() {}
  const nav = liveNavigation([{ id: 'sql:1', kind: 'sql', name: 'S', sql: 'select 1', ownerConnectionId: 'A', target: { connectionId: 'A', schema: 'app' } }])
  const { WorkbenchShell } = await loadWorkbenchShell(runtime, retained, { showsSchemaTree: true, family: 'sql' }, { navigation: { useWorkspaceNavigation: () => nav.navigation } })
  const a = connection('A', { name: '订单库' })
  const b = connection('B', { name: '账单库' })
  const props = { ...shellProps([a, b], [], undefined), connection: b, tabs: undefined, activeTabId: undefined }
  runtime.render(WorkbenchShell, props)
  const container = findElement(runtime.render(WorkbenchShell, props), node => node.type === retained)
  const pane = container.props.render('A', null)
  const context = findElement(pane, node => node?.props?.context)?.props.context
  assert.ok(context, '应能取到 pane A 的上下文')
  context.openQuery('app', 'select 42')
  const created = nav.state.tabs.find(tab => tab.sql === 'select 42')
  assert.ok(created, '应新建查询页签')
  assert.equal(created.target?.connectionId, 'A', '新查询必须指向 pane 自身连接 A')
  assert.equal(created.ownerConnectionId, 'A')
  runtime.unmount()
})

test('外层页签条: should 始终只有一条对象页签并可点击激活 when 浏览连接切换', async () => {
  const runtime = hookRuntime()
  const retained = function RetainedWorkspaces() {}
  const { WorkbenchShell } = await loadWorkbenchShell(runtime, retained, { showsSchemaTree: true, family: 'sql' })
  const a = connection('A', { name: '订单库' })
  const b = connection('B', { name: '账单库' })
  const props = shellProps([a, b], [{ id: 'sql:1', name: 'S', sql: 'select 1', target: { connectionId: 'A', schema: 'app' } }], 'sql:1')

  // Arrange：先点 B 连接行（不激活），随后浏览连接切到 B。
  runtime.render(WorkbenchShell, props)
  findElement(runtime.render(WorkbenchShell, props), node => typeof node?.props?.renderConnection === 'function')
    .props.renderConnection(b, undefined, 0, false, () => {}).props.onPick()
  await tick0()
  const browse = { ...props, connection: b }

  // Act：取外层页签条并点击唯一的对象页签。
  const strip = findElement(runtime.render(WorkbenchShell, browse), node => node.type === WorkspaceTabsProbe)
  assert.ok(strip, '应渲染外层页签条')
  const objectTabs = strip.props.tabs.filter(tab => tab.id === OBJECT_LIST_TAB_ID)
  assert.equal(objectTabs.length, 1, '外层条只能有一个对象页签')
  assert.equal(objectTabs[0].label, '对象')
  assert.equal(objectTabs[0].title, '账单库', '对象页签标题只显示连接名，避免与页签文案「对象」混淆')
  assert.equal(objectTabs[0].closable, false, '对象页签不可关闭')
  assert.ok(!strip.props.tabs.some(tab => String(tab.id).startsWith('home:')), '不再按连接补对象页签')
  strip.props.onActivate(OBJECT_LIST_TAB_ID)

  // Assert
  const container = findElement(runtime.render(WorkbenchShell, browse), node => node.type === retained)
  const navigation = container.props.render('B', null).props.context.navigation
  assert.equal(navigation.active, OBJECT_LIST_TAB_ID, '只有点对象页签才切换激活')
  runtime.unmount()
})

test('外层页签条: should 全工作台最多一条对象页签 when 活跃页签是列表或详情', async () => {
  const runtime = hookRuntime()
  const retained = function RetainedWorkspaces() {}
  // Arrange：共享页签里同时有 SQL 查询页签与对象详情，不再有按连接生成的 home 页签。
  const live = liveNavigation([
    { id: 'object:A:app:table:t1', kind: 'object', ownerConnectionId: 'A' },
    { id: 'sql:1', kind: 'sql', name: 'S', sql: 'select 1', target: { connectionId: 'A', schema: 'app' }, ownerConnectionId: 'A' },
  ])
  const { WorkbenchShell } = await loadWorkbenchShell(runtime, retained,
    dialect => dialect === 'kafka' ? { showsSchemaTree: false, family: 'kafka' } : { showsSchemaTree: true, family: 'sql' },
    { navigation: { useWorkspaceNavigation: () => live.navigation } })
  const a = connection('A', { name: '111' })
  const k = connection('K', { name: 'Kafka · 127.0.0.1:9092', dialect: 'kafka' })
  const base = shellProps([a, k])
  const objectTabsOf = browsing => {
    const strip = findElement(runtime.render(WorkbenchShell, { ...base, connection: browsing, tabs: undefined, activeTabId: undefined }),
      node => node.type === WorkspaceTabsProbe)
    return (strip?.props.tabs || []).filter(tab => tab.id === OBJECT_LIST_TAB_ID)
  }

  // 活跃页签是对象详情：外层仍只有浏览连接的那一条对象页签。
  live.state.active = 'object:A:app:table:t1'
  let browsing = objectTabsOf(k)
  assert.equal(browsing.length, 1, '外层条最多只出现一个对象页签')
  assert.equal(browsing[0].title, 'Kafka · 127.0.0.1:9092', '对象页签 title 只显示浏览连接名')

  // 活跃页签是 SQL 查询页签：数量与归属都不变。
  live.state.active = 'sql:1'
  browsing = objectTabsOf(k)
  assert.equal(browsing.length, 1, '切换活跃页签不得新增对象页签')
  assert.equal(browsing[0].title, 'Kafka · 127.0.0.1:9092')

  // 浏览连接切回 111：仍是同一条全局对象页签，只是标题跟随。
  browsing = objectTabsOf(a)
  assert.equal(browsing.length, 1)
  assert.equal(browsing[0].title, '111')
  runtime.unmount()
})

test('跨连接 focus: should 被隐藏挂载的浏览连接消费且不改变 active when 活跃页签属于别的连接', async () => {
  const runtime = hookRuntime()
  const retained = function RetainedWorkspaces() {}
  const live = liveNavigation()
  const { WorkbenchShell } = await loadWorkbenchShell(runtime, retained, { showsSchemaTree: true, family: 'sql' }, {
    navigation: { useWorkspaceNavigation: () => live.navigation },
    catalogController: { useSqlCatalogController: () => fakeSqlController(live.navigation) },
  })
  const a = connection('A', { name: '订单库' })
  const b = connection('B', { name: '账单库' })
  const props = shellProps([a, b], [{ id: 'sql:1', name: 'S', sql: 'select 1', target: { connectionId: 'A', schema: 'app' } }], 'sql:1')
  runtime.render(WorkbenchShell, props)
  findElement(runtime.render(WorkbenchShell, props), node => typeof node?.props?.renderConnection === 'function')
    .props.renderConnection(b, undefined, 0, false, () => {}).props.onPick()
  await tick0()
  const browse = { ...props, connection: b }

  // Arrange：展开 B 的左树并派发一次 schema 焦点。
  let branch = findElement(runtime.render(WorkbenchShell, browse), node => typeof node?.props?.renderConnection === 'function')
  branch.props.renderConnection(b, undefined, 0, false, () => {}).props.onToggleExpanded()
  branch = findElement(runtime.render(WorkbenchShell, browse), node => typeof node?.props?.renderConnection === 'function')
  const sqlTree = findElement(branch.props.renderConnection(b, undefined, 0, false, () => {}), node => typeof node?.props?.onFocus === 'function')
  assert.ok(sqlTree, '展开后应渲染 SQL 目录树')
  sqlTree.props.onFocus({ kind: 'schema', schema: 'app' })
  await tick0()

  // Act：动作必须落到隐藏挂载的 B 容器，并由消费端写入对象列表。
  const container = findElement(runtime.render(WorkbenchShell, browse), node => node.type === retained)
  assert.deepEqual(container.props.mounted, ['B'], '浏览连接容器必须常驻挂载')
  const content = container.props.render('B', null)
  assert.equal(content.props.action?.payload?.kind, 'focus')
  const inner = runtime.render(content.type, content.props)
  runtime.render(inner.type, inner.props)

  // Assert
  assert.deepEqual(readHomeList(live.state.tabs, 'B'), { category: 'tables', schema: 'app' }, '跨连接 focus 必须被消费')
  assert.equal(live.navigation.active, 'sql:1', '后台 focus 不得改变 active')
  runtime.unmount()
})

test('未挂载连接的表详情: should 打开并激活对象页签 when 点该连接左树的表', async () => {
  const runtime = hookRuntime()
  const retained = function RetainedWorkspaces() {}
  const live = liveNavigation()
  const { WorkbenchShell } = await loadWorkbenchShell(runtime, retained, { showsSchemaTree: true, family: 'sql' }, {
    navigation: { useWorkspaceNavigation: () => live.navigation },
    catalogController: { useSqlCatalogController: () => fakeSqlController(live.navigation) },
  })
  const a = connection('A', { name: '订单库' })
  const b = connection('B', { name: '账单库' })
  const props = shellProps([a, b], [{ id: 'sql:1', name: 'S', sql: 'select 1', target: { connectionId: 'A', schema: 'app' } }], 'sql:1')
  runtime.render(WorkbenchShell, props)

  // Arrange：浏览仍在 A，B 的容器尚未挂载；展开 B 并点它的表。
  let branch = findElement(runtime.render(WorkbenchShell, props), node => typeof node?.props?.renderConnection === 'function')
  branch.props.renderConnection(b, undefined, 0, false, () => {}).props.onToggleExpanded()
  branch = findElement(runtime.render(WorkbenchShell, props), node => typeof node?.props?.renderConnection === 'function')
  const sqlTree = findElement(branch.props.renderConnection(b, undefined, 0, false, () => {}), node => typeof node?.props?.onOpen === 'function')
  assert.ok(sqlTree, '展开后应渲染 SQL 目录树')
  sqlTree.props.onOpen('app', 't1', 'table')
  await tick0()

  // Act：浏览连接切到 B，动作由新挂载的容器消费。
  const browse = { ...props, connection: b }
  const container = findElement(runtime.render(WorkbenchShell, browse), node => node.type === retained)
  assert.deepEqual(container.props.mounted, ['B'], '点击后浏览连接必须常驻挂载')
  const content = container.props.render('B', null)
  assert.equal(content.props.action?.payload?.kind, 'open-object')
  const inner = runtime.render(content.type, content.props)
  runtime.render(inner.type, inner.props)

  // Assert
  const objectId = 'object:B:app:table:t1'
  assert.ok(live.state.tabs.some(tab => tab.id === objectId), '表详情页签必须打开')
  assert.equal(live.navigation.active, objectId, '打开表详情必须激活')
  runtime.unmount()
})

test('未挂载连接的 Topic 详情: should 打开并激活对象页签 when 点该连接左树 Topic', async () => {
  const runtime = hookRuntime()
  const retained = function RetainedWorkspaces() {}
  const live = liveNavigation()
  const { WorkbenchShell } = await loadWorkbenchShell(runtime, retained,
    dialect => dialect === 'kafka' ? { showsSchemaTree: false, family: 'kafka' } : { showsSchemaTree: true, family: 'sql' },
    {
      navigation: { useWorkspaceNavigation: () => live.navigation },
      clientModules: { clientModules: { get: dialect => dialect === 'kafka' ? { tree: { render: SourceTreeProbe } } : { tree: undefined } } },
      catalogController: { useSqlCatalogController: () => fakeSqlController(live.navigation) },
    })
  const a = connection('A', { name: '订单库' })
  const k = connection('K', { name: 'Kafka 生产', dialect: 'kafka' })
  const props = shellProps([a, k], [{ id: 'sql:1', name: 'S', sql: 'select 1', target: { connectionId: 'A', schema: 'app' } }], 'sql:1')
  runtime.render(WorkbenchShell, props)

  // Arrange：浏览仍在 A，K 的容器尚未挂载；展开 K 并点 Topic。
  let branch = findElement(runtime.render(WorkbenchShell, props), node => typeof node?.props?.renderConnection === 'function')
  branch.props.renderConnection(k, undefined, 0, false, () => {}).props.onToggleExpanded()
  branch = findElement(runtime.render(WorkbenchShell, props), node => typeof node?.props?.renderConnection === 'function')
  const sourceTree = findElement(branch.props.renderConnection(k, undefined, 0, false, () => {}), node => node.type === SourceTreeProbe)
  assert.ok(sourceTree, '展开后应渲染 Kafka 目录树')
  sourceTree.props.onSelectObject('topics', { kind: 'topic', title: 'orders' })
  await tick0()

  // Act：浏览连接切到 K，动作由新挂载的容器消费。
  const browse = { ...props, connection: k }
  const container = findElement(runtime.render(WorkbenchShell, browse), node => node.type === retained)
  assert.deepEqual(container.props.mounted, ['K'], '点击后浏览连接必须常驻挂载')
  const content = container.props.render('K', null)
  assert.equal(content.props.action?.payload?.kind, 'catalog')
  const inner = runtime.render(content.type, content.props)
  runtime.render(inner.type, inner.props)

  // Assert
  const objectId = 'object:K:topics:topic:orders'
  assert.ok(live.state.tabs.some(tab => tab.id === objectId), 'Topic 详情页签必须打开')
  assert.equal(live.navigation.active, objectId, '打开 Topic 详情必须激活')
  assert.deepEqual(readHomeList(live.state.tabs, 'K'), { category: 'topics', name: 'orders' })
  runtime.unmount()
})

test('连接目录加载: should 提供取消并在无缓存时给出重试 when 正在读取数据库', async () => {
  const runtime = hookRuntime()
  const workbench = await import('../src/shared/workbench.ts')
  const dialects = await import('../src/shared/dialect-capabilities.ts')
  const filterCopy = await import('../src/client/workspace/shell/catalog-filter-copy.ts')
  const { TreeRetryHint } = await loadModule('../src/client/workspace/tree/tree-loading-icon.tsx', runtime)
  const { SqlConnectionTree } = await loadModule('../src/client/sql/connection-tree.tsx', runtime, {
    '../../shared/workbench.ts': workbench,
    '../../shared/dialect-capabilities.ts': dialects,
    '../workspace/shell/catalog-filter-copy.ts': filterCopy,
    '../workspace/tree/tree-loading-icon.tsx': { TreeRetryHint },
  })

  // Arrange：加载中且没有缓存快照。
  const state = { status: { status: 'loading' } }
  const calls = []
  const cache = {
    schemasSnapshot: () => undefined,
    schemasStatus: () => state.status,
    loadSchemas: (_connection, options) => { calls.push(options); return new Promise(() => {}) },
  }
  const props = {
    item: { id: 'A', generation: 'g', dialect: 'mysql', live: true, workbench: {} },
    cache, selected: true, schema: 'app', search: '',
    bridge: { templates: async () => ({ items: [] }) },
    onPick() {}, onFocus() {}, onOpen() {}, onMenu() {},
    onQueries() {}, onNewQuery() {}, onKnowledge() {},
  }
  const cancel = findElement(runtime.render(SqlConnectionTree, props), node => node?.type === 'button' && node.props?.children === '取消')
  assert.ok(cancel, '加载期间应提供取消入口')
  assert.equal(calls.length, 1)

  // Act：点击取消只中止本次请求，不透出原始 AbortError。
  cancel.props.onClick({ preventDefault() {}, stopPropagation() {} })
  assert.equal(calls[0].signal.aborted, true, '取消必须中止当前加载')
  state.status = undefined
  const cancelled = runtime.render(SqlConnectionTree, props)
  const hint = findElement(cancelled, node => node?.props?.text === '已取消读取数据库。')
  assert.ok(hint, '无缓存时取消后应给出可重试提示')
  assert.ok(!JSON.stringify(cancelled).includes('AbortError'), '不得向用户展示原始 AbortError')
  hint.props.onRetry()

  // Assert：重试使用新的 controller 显式刷新，取消提示消失。
  assert.equal(calls.length, 2)
  assert.equal(calls[1].refresh, true)
  assert.equal(calls[1].signal.aborted, false)
  assert.equal(findElement(runtime.render(SqlConnectionTree, props), node => node?.props?.text === '已取消读取数据库。'), undefined)
  runtime.unmount()
})
