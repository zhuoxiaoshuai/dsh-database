import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { transform } from 'esbuild'

// A small controlled hook runtime: these regressions exercise the actual client
// modules without a browser, host, database, or extra test dependencies.
function hookRuntime() {
  let cursor = 0, states = [], refs = [], effects = [], memos = [], ids = 0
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
      if (old?.cleanup) old.cleanup()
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
    useContext() { return undefined }, useId() { return `id-${ids++}` }, createContext: () => ({ Provider: stub }),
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
        effect.done = true
        effect.cleanup = effect.run()
      }
      return value
    },
    flush() {
      for (const effect of effects) if (effect && !effect.done) { effect.done = true; effect.cleanup = effect.run() }
    },
    unmount() { for (const effect of effects) effect?.cleanup?.() },
  }
}

const jsxRuntime = { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }), Fragment: Symbol('Fragment') }
const stub = new Proxy(function Stub() {}, { get: (target, key) => key === '__esModule' ? true : target[key] || (target[key] = new Proxy(function Stub() {}, { get: () => stub })) })
async function loadModule(path, runtime, overrides = {}) {
  const code = await transform(readFileSync(new URL(path, import.meta.url), 'utf8'), { loader: path.endsWith('tsx') ? 'tsx' : 'ts', format: 'cjs', jsx: 'automatic' })
  const module = { exports: {} }
  const require = id => {
    if (id === 'react') return runtime.react
    if (id === 'react/jsx-runtime') return jsxRuntime
    if (id in overrides) return overrides[id]
    if (id.startsWith('.')) {
      if (id.endsWith('tab-host.tsx')) return { useTabVisible: () => true, useTabUsage: () => {}, useTabMemory: () => ({ value: undefined, save: () => {} }), useForgetTabMemory: () => () => {} }
      if (id.endsWith('use-tab-execution.ts')) return overrides.execution
      if (id.endsWith('use-sql-tab-knowledge.ts')) return { useSqlTabKnowledge: () => ({
        title: '', setTitle() {}, meta: { summary: '', tags: '' }, setMeta() {}, remote: undefined, unavailable: false, similarHits: [], dirty: false,
        saveOpen: false, setSaveOpen() {}, saveError: '', setSaveError() {}, applyRemote() {}, saveBound: async () => true, saveAsNew: async () => true,
      }) }
      if (id.endsWith('sql-tab-result-actions.tsx')) return {
        SqlTabToolbarExtras: props => ({ type: 'button', props: { className: 'db-sql-keep-result', onClick: () => props.setKeepResults(true) } }),
        SqlTabResultActions: () => null,
      }
      return stub
    }
    return stub
  }
  new Function('require', 'module', 'exports', code.code)(require, module, module.exports)
  return module.exports
}
const tick = () => new Promise(resolve => setImmediate(resolve))
const connection = (generation = 'g1') => ({ id: 'kafka', generation, live: true, dialect: 'kafka', environment: 'sit' })
const emptyPage = { nodes: [] }
const groupSummary = (topic, lag) => ({ memberCount: 1, activeMembers: 1, topicCount: 1, totalLag: lag, complete: true, topics: [{ topic, totalLag: lag, complete: true }] })

for (const action of ['close', 'clear']) test(`B-56 ${action} during a multi-result run cannot leave execution permanently busy`, async () => {
  globalThis.window ||= { addEventListener() {}, removeEventListener() {}, setTimeout, clearTimeout }
  const runtime = hookRuntime()
  const execution = await loadModule('../src/client/sql/use-tab-execution.ts', runtime, {
    '../workspace/tab-host.tsx': { useTabUsage: () => {}, useTabMemory: () => ({ value: undefined, save: () => {} }) },
    '../../shared/sql-batch.ts': await import('../src/shared/sql-batch.ts'),
    './run-snapshot.ts': await import('../src/client/sql/run-snapshot.ts'),
  })
  const releases = []
  const bridge = { executeManual: () => new Promise(resolve => { releases.push(resolve) }) }
  const cache = { warmSchema() {} }
  const props = { bridge, connection: { ...connection(), dialect: 'mysql' }, schema: 'app', schemas: [], cache, initialSql: 'select 1; select 2', onStatus() {}, onSql() {}, onSavedExperience() {}, onSchemaChange() {} }
  let contents
  const memo = fn => { contents = fn; return fn }
  const originalLoad = runtime.react.memo
  runtime.react.memo = memo
  // Reload with memo capturing the private contents component.
  const captured = await loadModule('../src/client/sql-workspace-tab.tsx', runtime, {
    execution,
    './sql/result-sets.ts': await import('../src/client/sql/result-sets.ts'),
    './workspace-structure-context.tsx': { useWorkspaceStructure: () => ({ target: null, pick() {} }) },
    // V8 条目头是独立 hook 片段（含浮层/窄屏测量），这里只验证执行状态机，整体浅替身。
    './sql/sql-tab-knowledge-header.tsx': { useSqlTabKnowledgeHeader: () => ({ title: null, entryActions: null, context: null, end: null, overlays: null, banners: null }) },
    './workspace/parts/hooks/live-render.ts': { useLiveCallbacks: value => value, sameDisplayProps: () => true },
    './workspace/tab-host.tsx': { useTabVisible: () => true, useTabUsage: () => {} },
    './sql/use-query-maintenance.ts': { useQueryMaintenance: () => ({ capability: undefined, setCapability() {}, capabilityBusy: false, maintenanceReason: '', detectEditable: async () => {}, ensureMaintenance: async () => ({ ok: true }), invalidateCapability() {} }) },
    './sql/use-grid-save.ts': { useGridSave: () => ({ saving: false, confirmWrite: false, setConfirmWrite() {}, uncertainSave: { current: false }, unknownWrite: undefined, discard() {}, verifiedRead() {}, prepare() {}, async submit() {} }) },
    './workspace/parts/overlay/confirm.tsx': { useWorkbenchConfirm: () => ({ confirmation: null }) },
    './sql-result-foot.tsx': { resultFoot: () => ({ status: '', summary: '' }), RESULT_FOOT_CLASS: '', RESULT_FOOT_KEEP: false },
    '../shared/sql-batch.ts': await import('../src/shared/sql-batch.ts'),
  })
  runtime.react.memo = originalLoad
  runtime.render(captured.SqlWorkspaceTab, props)
  let tree = runtime.render(contents, props)
  const find = (node, predicate) => {
    if (!node || typeof node !== 'object') return undefined
    if (predicate(node)) return node
    for (const value of Object.values(node)) { const hit = find(value, predicate); if (hit) return hit }
    return undefined
  }
  const workspace = () => find(tree, node => node.props?.onRun)
  workspace().props.onRun('select 1; select 2', 'all')
  await tick()
  tree = runtime.render(contents, props)
  assert.equal(workspace().props.busy, true)
  if (action === 'close') {
    const frame = find(tree, node => node.props?.onResultTabClose)
    assert.equal(frame.props.canCloseResultTab, false, 'destructive result close must be disabled while running')
    frame.props.onResultTabClose('0')
  } else workspace().props.onClear()
  tree = runtime.render(contents, props)
  assert.equal(workspace().props.busy, action === 'clear' ? false : true, action === 'clear' ? 'clear must synchronously release busy' : 'guarded close must leave the active run intact')
  releases[0]({ columns: [], rows: [], elapsedMs: 1, batch: [{ columns: [], rows: [] }, { columns: [], rows: [] }] })
  await tick()
  tree = runtime.render(contents, props)
  if (action === 'clear') {
    assert.equal(workspace().props.busy, false)
    workspace().props.onRun('select 3', 'all')
    await tick()
    releases[0]({ columns: [], rows: [], elapsedMs: 1 })
    await tick()
    tree = runtime.render(contents, props)
    assert.equal(workspace().props.busy, true, 'the replacement run must remain busy')
    workspace().props.onRun('select 4', 'all')
    assert.equal(releases.length, 2, 'an old finally must not unlock a replacement run')
    releases[1]({ columns: [], rows: [], elapsedMs: 1 })
    await tick()
    tree = runtime.render(contents, props)
  }
  assert.equal(workspace().props.busy, false, 'late receipt must not restore busy')
  if (action === 'close') assert.equal(find(tree, node => node.props?.onResultTabClose).props.canCloseResultTab, true, 'normal completion re-enables result closing')
  if (action === 'clear') {
    const keep = find(tree, node => node.props?.className === 'db-sql-keep-result')
    // 工具栏已拆成独立组件（浅渲染不执行子组件）；直接调用 V8 卡头透传的保留结果开关。
    if (keep) keep.props.onClick()
    else workspace().props.onToggleKeepResults()
    tree = runtime.render(contents, props)
    workspace().props.onRun('select 4; select 5', 'all')
    await tick()
    tree = runtime.render(contents, props)
    const archivedTabs = find(tree, node => node.props?.archived && node.props?.onRemove)
    assert.equal(archivedTabs.props.archived.length, 1)
    assert.equal(archivedTabs.props.removable, false, 'archived results cannot be removed during a replacement run')
    releases[2]({ columns: [], rows: [], elapsedMs: 1, batch: [{ columns: [], rows: [] }, { columns: [], rows: [] }] })
    await tick()
    tree = runtime.render(contents, props)
    assert.equal(find(tree, node => node.props?.archived && node.props?.onRemove).props.removable, true)
  }
})

test('B-57 result switching alone does not release Oracle refs retained by other steps', async () => {
  const runtime = hookRuntime(), released = []
  const context = { bridge: { sourceRequest: async (_c, _s, input) => { released.push(input.ref) } }, connection: connection() }
  const result = ref => ({ columns: ['v'], rows: [['x']], cellStates: [{ row: 0, column: 0, ref, group: 'g', status: 'partial' }] })
  const mod = await loadModule('../src/client/query-result-grid.tsx', runtime, {
    './oracle-value-panel.tsx': { useOracleValue: () => ({}), OracleValuePanel: stub },
    './sql/result-columns.ts': { useResultColumns: () => undefined },
    './data-grid.tsx': { DataGrid: stub }, './grid-copy/shell.tsx': { GridCopyShell: stub },
    './grid-search/use-find-shortcut.ts': { useFindShortcut() {} }, './dock-split-context.ts': { useDockSplit: () => ({}) },
    './grid-search/match.ts': { searchCells: () => [], searchColumns: () => [] }, './grid-search/reveal.ts': { revealInScroller() {} },
    '../shared/cell-value.ts': await import('../src/shared/cell-value.ts'),
  })
  const props = { result: result('r1'), valueContext: context, retainOracleRefs: true, detailValue: 'x', readOnly: true }
  runtime.render(mod.QueryResultGrid, props)
  runtime.render(mod.QueryResultGrid, { ...props, result: result('r2') })
  assert.deepEqual(released, [], 'switching grids must not release refs still owned by the workspace')
  runtime.unmount()
  assert.deepEqual(released, [], 'grid unmount is not result deletion when the tab owns refs')
  runtime.render(mod.QueryResultGrid, { ...props, result: result('r3'), retainOracleRefs: false })
  runtime.render(mod.QueryResultGrid, { ...props, result: result('r4'), retainOracleRefs: false })
  assert.deepEqual(released, ['r3'], 'standalone grids retain their existing replacement cleanup')
  runtime.unmount()
  assert.deepEqual(released, ['r3', 'r4'])
})

test('B-57 Oracle refs are released only on deletion, generation change, or owner unmount', async () => {
  const runtime = hookRuntime(), released = []
  const bridge = { sourceRequest: async (c, _s, input) => { released.push([c.generation, input.ref]) } }
  const result = ref => ({ columns: ['v'], rows: [['x']], cellStates: [{ row: 0, column: 0, ref, group: 'g', status: 'partial' }] })
  const mod = await loadModule('../src/client/oracle-value-panel.tsx', runtime, {
    './workspace/parts/feedback/download.ts': { downloadBlob() {} },
    '../shared/base64-bytes.ts': { base64FromBytes() {}, bytesFromBase64() {} },
    '../shared/sha256.ts': { sha256Hex() {} },
  })
  const context = { bridge, connection: connection() }
  runtime.render(mod.useOracleResultRefs, context, [result('r1'), result('r2')])
  runtime.render(mod.useOracleResultRefs, context, [result('r2')])
  assert.deepEqual(released, [['g1', 'r1']])
  runtime.render(mod.useOracleResultRefs, context, [])
  assert.deepEqual(released, [['g1', 'r1'], ['g1', 'r2']])
  runtime.render(mod.useOracleResultRefs, context, [result('r3')])
  runtime.render(mod.useOracleResultRefs, { bridge, connection: connection('g2') }, [result('r3')])
  assert.deepEqual(released.at(-1), ['g1', 'r3'], 'old refs must be released through their owning generation')
  runtime.unmount()
  assert.deepEqual(released.at(-1), ['g2', 'r3'])
})

test('B-57 archived Oracle grids receive the same-generation value context', async () => {
  const runtime = hookRuntime()
  const mod = await loadModule('../src/client/sql/archived-result-view.tsx', runtime, {
    '../query-result-grid.tsx': { QueryResultGrid: stub },
    './sql-receipts.tsx': { SqlReceipts: stub },
    '../../shared/sql-batch.ts': await import('../src/shared/sql-batch.ts'),
  })
  const context = { bridge: {}, connection: connection() }
  const set = { id: 'a', label: 'old', steps: [{ status: 'ok', result: { columns: ['v'], rows: [['x']] } }] }
  const tree = runtime.render(mod.ArchivedResultView, { set, connection: context.connection, valueContext: context, pane: 'result', onPaneChange() {} })
  const grid = tree.props.children
  assert.equal(grid.props.valueContext, context)
  assert.equal(grid.props.retainOracleRefs, true)
})

test('B-58 workspace usage counts current and archived results exactly once', async () => {
  const runtime = hookRuntime()
  const tabHost = await loadModule('../src/client/workspace/tab-host.tsx', runtime)
  const runtimeScope = { memory: new Map(), usage: new Map(), touched: 0 }
  runtime.react.useContext = () => ({ runtime: runtimeScope, visible: true, notifyBudget() {}, tabId: 'tab' })
  const steps = [{ result: { rows: [['x'.repeat(1024)]] } }]
  const archived = [{ steps: [{ result: { rows: [['y'.repeat(2048)]] } }] }]
  runtime.render(tabHost.useTabUsage, [steps, archived], true, true)
  assert.equal(runtimeScope.usage.size, 1, 'current and archived results share one usage record')
  const usage = [...runtimeScope.usage.values()][0]
  assert.equal(usage.pending, true)
  assert.equal(usage.dirty, true)
  assert.ok(usage.bytes > 2048, `archived payload must contribute to the reported byte budget: ${JSON.stringify(usage)}`)
  const tab = readFileSync(new URL('../src/client/sql-workspace-tab.tsx', import.meta.url), 'utf8')
  const hook = readFileSync(new URL('../src/client/sql/use-tab-execution.ts', import.meta.url), 'utf8')
  assert.doesNotMatch(hook, /useTabUsage\(/, 'execution hook must not double-count current steps')
  assert.match(tab, /useTabUsage\(workspacePayload/, 'the tab must include archived payloads in the same usage report')
  assert.match(tab, /useMemo\(\(\) => \[steps, archived\], \[steps, archived\]\)/, 'usage payload identity must stay stable between result changes')

})

test('B-59 partial group failures remain partial and failed scans are retryable', async () => {
  const runtime = hookRuntime()
  const mod = await loadModule('../src/client/kafka/catalog-stats.ts', runtime)
  let calls = 0, fail = true
  const bridge = { explorer: async () => { calls++; if (fail) throw new Error('offline'); return emptyPage } }
  const hook = mod.useKafkaCatalogStats
  let tree = runtime.render(hook, bridge, connection(), 101, true)
  await tick(); tree = runtime.render(hook, bridge, connection(), 101, true)
  assert.equal(tree.ready, false, 'a failed full scan is not a ready empty success')
  assert.equal(tree.partial, true)
  fail = false
  tree = runtime.render(hook, bridge, connection(), 102, true)
  await tick(); tree = runtime.render(hook, bridge, connection(), 102, true)
  assert.equal(calls, 2, 'refresh must retry rather than reuse the failed cache entry')
  assert.equal(tree.ready, true)
  assert.equal(tree.partial, false)
  assert.equal(typeof mod.collectKafkaCatalogStats, 'function')
  const partialBridge = { explorer: async (_c, kind, input) => kind === 'list' ? { nodes: [{ title: 'ok' }, { title: 'bad' }] } : input.ref.endsWith('ok') ? groupSummary('t', '4') : Promise.reject(new Error('failed')) }
  const partial = await mod.collectKafkaCatalogStats(partialBridge, connection(), 1)
  assert.equal(partial.partial, true)
  assert.equal(partial.ready, true)
  assert.deepEqual(partial.groups.ok.lag, '4')
  assert.equal(partial.groups.bad, undefined)
  assert.equal(partial.topics.t.partial, true, 'topic lag from a successful subset is only a lower bound')
  const specialBridge = { explorer: async (_c, kind, input) => kind === 'list' ? { nodes: [{ title: '__proto__' }, { title: 'constructor' }] } : groupSummary('__proto__', '2') }
  const special = await mod.collectKafkaCatalogStats(specialBridge, connection(), 1)
  assert.equal(Object.hasOwn(special.groups, '__proto__'), true)
  assert.equal(special.groups.__proto__.lag, '2')
  assert.equal(special.groups.constructor.lag, '2')
  assert.equal(Object.hasOwn(special.topics, '__proto__'), true)
  assert.equal(special.topics.__proto__.lag, '4')
})

test('B-59 list refresh invalidates the shared statistics key as well as reloading nodes', async () => {
  const runtime = hookRuntime()
  const retries = []
  const mod = await loadModule('../src/client/kafka/catalog-list.tsx', runtime, {
    './catalog-stats.ts': { useKafkaCatalogStats: (...args) => { retries.push(args[4]); return { groups: {}, topics: {}, partial: false, ready: true, busy: false } } },
    '../workspace/parts/layout/db-table.tsx': { DbTable: stub },
    '../workspace/parts/feedback/resource-status.tsx': { ResourceStatus: stub },
    './group-summary.ts': { kafkaHealthTone() {}, kafkaStateTone() {} },
    './describe.ts': { kafkaInternalTopic: () => false },
  })
  const bridge = { explorer: async () => emptyPage }
  const props = { bridge, connection: connection(), mode: 'groups', refreshToken: 0, active: true, onOpen() {} }
  const tree = runtime.render(mod.KafkaCatalogList, props)
  // 刷新按钮由统一外壳的 actions 描述，不在列表组件里直接渲染。
  const findShell = node => {
    if (!node || typeof node !== 'object') return undefined
    if (Array.isArray(node.props?.actions) && node.props.actions.some(action => action.id === 'refresh')) return node
    for (const value of Object.values(node)) { const hit = findShell(value); if (hit) return hit }
  }
  const shell = findShell(tree)
  assert.ok(shell, '统一外壳应提供刷新动作')
  const refresh = shell.props.actions.find(action => action.id === 'refresh')
  assert.equal(refresh.label, '刷新')
  assert.equal(retries.at(-1), 0)
  refresh.onClick()
  runtime.render(mod.KafkaCatalogList, props)
  assert.equal(retries.at(-1), 1)
})

test('B-60 pending stats are keyed by connection generation and late requests cannot cross keys', async () => {
  const runtime = hookRuntime()
  const mod = await loadModule('../src/client/kafka/catalog-stats.ts', runtime)
  const pending = new Map()
  const bridge = { explorer: async (c, kind, input) => {
    if (kind === 'list') return { nodes: [{ title: c.generation === 'g1' ? 'old' : `new-${c.generation}` }] }
    return groupSummary('t', '1')
  } }
  // Keep generation g2 pending while g3 starts.
  const original = bridge.explorer
  bridge.explorer = async (c, kind, input, signal) => {
    if (c.generation === 'g2' && kind === 'list') await new Promise(resolve => pending.set('g2', resolve))
    return original(c, kind, input, signal)
  }
  const render = generation => runtime.render(mod.useKafkaCatalogStats, bridge, connection(generation), 201, true)
  let tree = render('g1'); await tick(); tree = render('g1')
  assert.equal(tree.groups.old?.lag, '1')
  tree = render('g2')
  assert.equal(tree.groups.old, undefined, 'new generation pending state must not expose previous groups')
  assert.equal(tree.busy, true)
  tree = render('g3')
  assert.equal(tree.groups.old, undefined)
  assert.equal(tree.busy, true)
  pending.get('g2')()
  await tick(); tree = render('g3')
  assert.equal(tree.groups.old, undefined)
  assert.equal(tree.groups['new-g2'], undefined, 'late g2 receipt must not populate g3')
  await tick(); tree = render('g3')
  assert.equal(tree.groups['new-g3']?.lag, '1')
})
