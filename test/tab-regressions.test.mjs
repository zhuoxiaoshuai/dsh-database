import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { transform } from 'esbuild'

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
    configure(config) { state.config = config },
    initialize() { state.initializeCalls += 1; state.tabs = state.config.initialItems; state.active = state.config.initialActive },
  }
}

const commandDocument = () => ({
  document: { text: '', context: {}, revision: 0, controller: 'ai', controllerReason: '' },
  unsaved: false, text: '', error: undefined, busy: false, controlling: false, saveState: 'idle',
  confirmedController: undefined, saveFailed: false, retrySave() {}, takeOver: async () => {}, returnToAi: async () => {},
  edit() {}, run: async () => ({}),
})
const emptyKnowledge = () => ({
  items: [], actions: [], selectedId: undefined, select() {}, analysis: undefined, onRefresh() {},
  search: '', setSearch() {}, title: '', setTitle() {}, summary: '', setSummary() {}, tags: '', setTags() {},
  busy: false, editorDisabled: false, error: '', runError: '', text: '', setText() {},
  tryRun: async () => {}, save: async () => {}, archive: async () => {}, useForQuery() {}, tidy: {}, executionInfo: undefined, result: undefined,
})

async function loadCommandWorkspace(runtime) {
  return loadModule('../src/client/workspace/source/source-workspace.tsx', runtime, {
    './workspace-navigation.ts': await loadModule('../src/client/workspace/source/workspace-navigation.ts', runtime),
    './default-tabs.ts': await import('../src/client/workspace/source/default-tabs.ts'),
    '../parts/retained-workspace.tsx': { useWorkspaceMemory: () => ({ value: undefined, save() {} }), useWorkspaceUsage() {}, useWorkspaceVisible: () => true },
    './use-execution-document.ts': { useExecutionDocument: commandDocument },
    '../../ai-query-bus.ts': { useDocumentResultBus: () => ({ current: undefined, stale: false, accept() {}, items: [] }) },
    '../knowledge/use-knowledge-library.ts': { useKnowledgeLibrary: emptyKnowledge },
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
  assert.ok(navigation.state.tabs.some(tab => tab.id === 'overview'), '缺失的命令默认页签仍应补齐')
  assert.equal(navigation.state.active, 'sql:shared', '补默认项不得抢走当前活动页签')
})

test('命令工作区自持页签时仍按默认集合初始化', async () => {
  const runtime = hookRuntime()
  const { CommandWorkspace } = await loadCommandWorkspace(runtime)
  const navigation = fakeNavigation([])
  runtime.render(CommandWorkspace, commandProps(navigation, false))

  assert.equal(navigation.state.initializeCalls, 1)
  assert.deepEqual(navigation.state.tabs.map(tab => tab.id), ['overview', 'ai', 'knowledge'])
  assert.equal(navigation.state.active, 'overview')
})

const connection = (id, extra = {}) => ({ id, name: id, dialect: 'mysql', generation: 'g1', live: false, environment: 'sit', ...extra })

async function loadWorkbenchShell(runtime, retained) {
  return loadModule('../src/client/workspace/shell/workbench-shell.tsx', runtime, {
    '../source/workspace-navigation.ts': await loadModule('../src/client/workspace/source/workspace-navigation.ts', runtime),
    '../../../shared/workbench-tabs.ts': await import('../src/shared/workbench-tabs.ts'),
    '../../../shared/workbench.ts': await import('../src/shared/workbench.ts'),
    '../../data-sources/registry.ts': { clientModules: { get: () => ({ tree: undefined }) } },
    '../../sql/workspace-catalogs.ts': { useWorkspaceCatalogs: () => ({ cache: { schemasStatus: () => undefined }, cacheTick: 0 }) },
    './connection-search.tsx': { ConnectionSearchNotice: () => null, useConnectionSearch: () => ({ query: '', index: { connections: new Map() }, status: 'idle', start() {}, cancel() {} }) },
    '../parts/retained-workspace.tsx': { RetainedWorkspaces: retained },
    '../connection-workspace-bridge.ts': { createConnectionWorkspaceBridge: () => ({}) },
    '../parts/hooks/use-panel-size.ts': { usePanelSize: () => ({ width: 1200 }) },
    '../parts/overlay/use-drawer-focus.ts': { useDrawerFocus() {} },
    '../../../shared/data-sources/registry.ts': { clientWorkspaceDescriptor: () => ({ showsSchemaTree: false }) },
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
  runtime.unmount()
})
