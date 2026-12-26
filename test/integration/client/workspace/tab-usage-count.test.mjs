import test from 'node:test'
import assert from 'node:assert/strict'
import { createHookRuntime, loadTsxModule, createStub } from '../../../support/tsx-harness.mjs'

// ---- oracle-ref-lifecycle.test.mjs ----
{
const connection = (generation = 'g1') => ({ id: 'kafka', generation, live: true, dialect: 'kafka', environment: 'sit' })
const result = ref => ({ columns: ['v'], rows: [['x']], cellStates: [{ row: 0, column: 0, ref, group: 'g', status: 'partial' }] })

async function loadOraclePanel(runtime) {
  return loadTsxModule(new URL('../../../../src/client/oracle-value-panel.tsx', import.meta.url), runtime, {
    overrides: {
      './workspace/parts/feedback/download.ts': { downloadBlob() {} },
      '../shared/base64-bytes.ts': { base64FromBytes() {}, bytesFromBase64() {} },
      '../shared/sha256.ts': { sha256Hex() {} },
    },
  })
}

test('oracle refs are released only on deletion, generation change, or owner unmount', async () => {
  const runtime = createHookRuntime()
  const released = []
  const bridge = { sourceRequest: async (c, _s, input) => { released.push([c.generation, input.ref]) } }
  const mod = await loadOraclePanel(runtime)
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

test('result switching alone does not release oracle refs retained by other steps', async () => {
  const runtime = createHookRuntime()
  const released = []
  const context = { bridge: { sourceRequest: async (_c, _s, input) => { released.push(input.ref) } }, connection: connection() }
  const cellValue = await import('../../../../src/shared/cell-value.ts')
  const stub = createStub()
  const mod = await loadTsxModule(new URL('../../../../src/client/query-result-grid.tsx', import.meta.url), runtime, {
    overrides: {
      './oracle-value-panel.tsx': { useOracleValue: () => ({}), OracleValuePanel: stub },
      './sql/result-columns.ts': { useResultColumns: () => undefined },
      './data-grid.tsx': { DataGrid: stub },
      './grid-copy/shell.tsx': { GridCopyShell: stub },
      './grid-search/use-find-shortcut.ts': { useFindShortcut() {} },
      './dock-split-context.ts': { useDockSplit: () => ({ beginSteal() {}, stealEditor() {} }) },
      './grid-search/match.ts': { searchCells: () => [], searchColumns: () => [] },
      './grid-search/reveal.ts': { revealInScroller() {} },
      '../shared/cell-value.ts': cellValue,
    },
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

test('archived oracle grids receive the same-generation value context', async () => {
  const runtime = createHookRuntime()
  const sqlBatch = await import('../../../../src/shared/sql-batch.ts')
  const stub = createStub()
  const mod = await loadTsxModule(new URL('../../../../src/client/sql/archived-result-view.tsx', import.meta.url), runtime, {
    overrides: {
      '../query-result-grid.tsx': { QueryResultGrid: stub },
      './sql-receipts.tsx': { SqlReceipts: stub },
      '../../shared/sql-batch.ts': sqlBatch,
    },
  })
  const context = { bridge: {}, connection: connection() }
  const set = { id: 'a', label: 'old', steps: [{ status: 'ok', result: { columns: ['v'], rows: [['x']] } }] }
  const tree = runtime.render(mod.ArchivedResultView, { set, connection: context.connection, valueContext: context, pane: 'result', onPaneChange() {} })
  const grid = tree.props.children
  assert.equal(grid.props.valueContext, context)
  assert.equal(grid.props.retainOracleRefs, true)
})
}

// ---- persisted-tabs-persistence.test.mjs ----
{
async function loadNavigation(runtime) {
  return loadTsxModule(new URL('../../../../src/client/workspace/source/workspace-navigation.ts', import.meta.url), runtime, {
    overrides: {
      './navigation-policy.ts': await import('../../../../src/client/workspace/source/navigation-policy.ts'),
      './tab-history.ts': await import('../../../../src/client/workspace/source/tab-history.ts'),
    },
  })
}

test('restore writes restored SQL drafts back into the navigation runtime', async () => {
  const runtime = createHookRuntime()
  const navigationMod = await loadNavigation(runtime)
  const restoreMod = await loadTsxModule(new URL('../../../../src/client/workspace/shell/use-persisted-tab-restore.ts', import.meta.url), runtime)

  const persisted = [{
    id: 'sql:1',
    name: 'one',
    sql: 'SELECT 1',
    target: { connectionId: 'a', schema: 'app' },
    sequence: 1,
  }]
  runtime.render(restoreMod.usePersistedTabRestore, persisted, 'sql:1', navigationMod.useWorkspaceNavigation())
  const nav = runtime.render(navigationMod.useWorkspaceNavigation)

  assert.equal(nav.readDraft('sql:1'), 'SELECT 1', 'restore replays the persisted SQL into the tab draft')
  assert.ok(nav.tabs.some(tab => tab.id === 'sql:1' && tab.kind === 'sql'), 'restored tab registers as SQL')
  assert.equal(nav.active, 'sql:1', 'restored active tab is restored on the navigation runtime')
})

test('writer persists only SQL tabs, reads drafts from the runtime, and subscribes to drafts independently of the result budget', async () => {
  const runtime = createHookRuntime()
  const navigationMod = await loadNavigation(runtime)
  // 导航与写入器是两组独立的 hook，分开渲染以免复用同一组 ref。
  const writerRuntime = createHookRuntime()
  const writerMod = await loadTsxModule(new URL('../../../../src/client/workspace/shell/use-persisted-tabs-writer.ts', import.meta.url), writerRuntime)

  let nav = runtime.render(navigationMod.useWorkspaceNavigation)
  nav.setTabs([
    { id: 'ai:a', kind: 'ai', ownerConnectionId: 'a' },
    { id: 'sql:1', kind: 'sql', target: { connectionId: 'a', schema: 'app' } },
  ])
  nav.writeDraft('sql:1', 'SELECT 1')
  nav = runtime.render(navigationMod.useWorkspaceNavigation)

  const subscriptions = { drafts: 0, budget: 0 }
  const navigation = {
    ...nav,
    subscribeDrafts: listener => { subscriptions.drafts += 1; return nav.subscribeDrafts(listener) },
    subscribeBudget: listener => { subscriptions.budget += 1; return nav.subscribeBudget(listener) },
  }
  const saves = []
  writerRuntime.render(writerMod.usePersistedTabsWriter, navigation, true, input => saves.push(input))

  assert.equal(subscriptions.drafts, 1, 'writer registers a draft-change listener')
  assert.equal(subscriptions.budget, 0, 'result memory changes must not postpone a draft save')

  await new Promise(resolve => setTimeout(resolve, 600))
  writerRuntime.unmount()
  assert.equal(saves.length, 1, 'debounced save fires once after the quiet window')
  assert.deepEqual(saves[0].tabs.map(tab => tab.id), ['sql:1'], 'non-SQL tabs are excluded from persistence')
  assert.equal(saves[0].tabs[0].sql, 'SELECT 1', 'SQL draft is read from the tab runtime')
})
}

// ---- sql-execution-busy.test.mjs ----
{
const tick = () => new Promise(resolve => setImmediate(resolve))
const connection = (generation = 'g1') => ({ id: 'kafka', generation, live: true, dialect: 'kafka', environment: 'sit' })

function find(node, predicate) {
  if (!node || typeof node !== 'object') return undefined
  if (predicate(node)) return node
  for (const value of Object.values(node)) { const hit = find(value, predicate); if (hit) return hit }
  return undefined
}

async function loadExecution(runtime) {
  return loadTsxModule(new URL('../../../../src/client/sql/use-tab-execution.ts', import.meta.url), runtime, {
    overrides: {
      '../workspace/tab-host.tsx': {
        useTabUsage: () => {},
        useTabMemory: () => ({ value: undefined, save: () => {} }),
      },
      '../../shared/sql-batch.ts': await import('../../../../src/shared/sql-batch.ts'),
      './run-snapshot.ts': await import('../../../../src/client/sql/run-snapshot.ts'),
    },
  })
}

async function loadTab(runtime, execution) {
  return loadTsxModule(new URL('../../../../src/client/sql-workspace-tab.tsx', import.meta.url), runtime, {
    overrides: {
      './sql/use-tab-execution.ts': execution,
      './editable-grid-state.ts': await import('../../../../src/client/editable-grid-state.ts'),
      './sql/result-sets.ts': await import('../../../../src/client/sql/result-sets.ts'),
      './workspace-structure-context.tsx': { useWorkspaceStructure: () => ({ target: null, pick() {} }) },
      './sql/sql-tab-knowledge-header.tsx': { useSqlTabKnowledgeHeader: () => ({ title: null, entryActions: null, context: null, end: null, overlays: null, banners: null }) },
      './sql/use-sql-tab-knowledge.ts': { useSqlTabKnowledge: () => ({
        title: '', setTitle() {}, meta: { summary: '', tags: '' }, setMeta() {}, remote: undefined, unavailable: false, similarHits: [], dirty: false,
        saveOpen: false, setSaveOpen() {}, saveError: '', setSaveError() {}, applyRemote() {}, saveBound: async () => true, saveAsNew: async () => true,
      }) },
      './workspace/parts/hooks/live-render.ts': { useLiveCallbacks: value => value, sameDisplayProps: () => true },
      './workspace/tab-host.tsx': { useTabVisible: () => true, useTabUsage: () => {} },
      './sql/use-query-maintenance.ts': {
        useQueryMaintenance: () => ({ capability: undefined, setCapability() {}, capabilityBusy: false, maintenanceReason: '', detectEditable: async () => {}, ensureMaintenance: async () => ({ ok: true }), invalidateCapability() {} }),
      },
      './sql/use-grid-save.ts': {
        useGridSave: () => ({ saving: false, confirmWrite: false, setConfirmWrite() {}, uncertainSave: { current: false }, unknownWrite: undefined, discard() {}, verifiedRead() {}, prepare() {}, async submit() {} }),
      },
      './workspace/parts/overlay/confirm.tsx': { useWorkbenchConfirm: () => ({ confirmation: null }) },
      './sql-result-foot.tsx': { resultFoot: () => ({ status: '', summary: '' }), RESULT_FOOT_CLASS: '', RESULT_FOOT_KEEP: false },
      '../shared/sql-batch.ts': await import('../../../../src/shared/sql-batch.ts'),
      './sql/sql-tab-result-actions.tsx': {
        SqlTabToolbarExtras: props => ({ type: 'button', props: { className: 'db-sql-keep-result', onClick: () => props.setKeepResults(true) } }),
        SqlTabResultActions: () => null,
      },
    },
  })
}

for (const action of ['close', 'clear']) {
  test(`execution busy state machine: ${action} during a multi-result run cannot leave execution permanently busy`, async () => {
    globalThis.window ||= { addEventListener() {}, removeEventListener() {}, setTimeout, clearTimeout }
    const runtime = createHookRuntime()
    const execution = await loadExecution(runtime)
    const releases = []
    const bridge = { executeManual: () => new Promise(resolve => { releases.push(resolve) }) }
    const cache = { warmSchema() {} }
    const props = {
      bridge,
      connection: { ...connection(), dialect: 'mysql' },
      schema: 'app',
      schemas: [],
      cache,
      initialSql: 'select 1; select 2',
      onStatus() {},
      onSql() {},
      onSavedExperience() {},
      onSchemaChange() {},
    }
    const tabMod = await loadTab(runtime, execution)
    const outer = runtime.render(tabMod.SqlWorkspaceTab, props)
    const Contents = outer.type
    let tree = runtime.render(Contents, outer.props)
    const workspace = () => find(tree, node => node.props?.onRun)

    workspace().props.onRun('select 1; select 2', 'all')
    await tick()
    tree = runtime.render(Contents, outer.props)
    assert.equal(workspace().props.busy, true, 'the first run is busy')

    if (action === 'close') {
      const frame = find(tree, node => node.props?.onResultTabClose)
      assert.equal(frame.props.canCloseResultTab, false, 'destructive result close must be disabled while running')
      frame.props.onResultTabClose('0')
    } else {
      workspace().props.onClear()
    }
    tree = runtime.render(Contents, outer.props)
    assert.equal(workspace().props.busy, action === 'clear' ? false : true,
      action === 'clear' ? 'clear must synchronously release busy' : 'guarded close must leave the active run intact')

    releases[0]({ columns: [], rows: [], elapsedMs: 1, batch: [{ columns: [], rows: [] }, { columns: [], rows: [] }] })
    await tick()
    tree = runtime.render(Contents, outer.props)

    if (action === 'clear') {
      assert.equal(workspace().props.busy, false)
      workspace().props.onRun('select 3', 'all')
      await tick()
      releases[0]({ columns: [], rows: [], elapsedMs: 1 })
      await tick()
      tree = runtime.render(Contents, outer.props)
      assert.equal(workspace().props.busy, true, 'the replacement run must remain busy')
      workspace().props.onRun('select 4', 'all')
      assert.equal(releases.length, 2, 'an old finally must not unlock a replacement run')
      releases[1]({ columns: [], rows: [], elapsedMs: 1 })
      await tick()
      tree = runtime.render(Contents, outer.props)
    }
    assert.equal(workspace().props.busy, false, 'late receipt must not restore busy')

    if (action === 'close') {
      assert.equal(find(tree, node => node.props?.onResultTabClose).props.canCloseResultTab, true, 'normal completion re-enables result closing')
    }
    if (action === 'clear') {
      const keep = find(tree, node => node.props?.className === 'db-sql-keep-result')
      if (keep) keep.props.onClick()
      else workspace().props.onToggleKeepResults()
      tree = runtime.render(Contents, outer.props)
      workspace().props.onRun('select 4; select 5', 'all')
      await tick()
      tree = runtime.render(Contents, outer.props)
      const archivedTabs = find(tree, node => node.props?.archived && node.props?.onRemove)
      assert.equal(archivedTabs.props.archived.length, 1)
      assert.equal(archivedTabs.props.removable, false, 'archived results cannot be removed during a replacement run')
      releases[2]({ columns: [], rows: [], elapsedMs: 1, batch: [{ columns: [], rows: [] }, { columns: [], rows: [] }] })
      await tick()
      tree = runtime.render(Contents, outer.props)
      assert.equal(find(tree, node => node.props?.archived && node.props?.onRemove).props.removable, true, 'archived result becomes removable after completion')
    }
  })
}
}

// ---- tab-usage-count.test.mjs ----
{
test('workspace usage counts current and archived results exactly once', async () => {
  const runtime = createHookRuntime()
  const policy = await import('../../../../src/client/workspace/source/navigation-policy.ts')
  const tabHost = await loadTsxModule(new URL('../../../../src/client/workspace/tab-host.tsx', import.meta.url), runtime, {
    overrides: { './source/navigation-policy.ts': policy },
  })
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
})

test('execution hook does not register its own usage record', async () => {
  const runtime = createHookRuntime()
  const usageCalls = []
  const execMod = await loadTsxModule(new URL('../../../../src/client/sql/use-tab-execution.ts', import.meta.url), runtime, {
    overrides: {
      '../workspace/tab-host.tsx': {
        useTabMemory: () => ({ value: undefined, save: () => {} }),
        useTabUsage: (...args) => { usageCalls.push(args) },
      },
      '../../shared/sql-batch.ts': await import('../../../../src/shared/sql-batch.ts'),
      './run-snapshot.ts': await import('../../../../src/client/sql/run-snapshot.ts'),
    },
  })
  const identity = JSON.stringify(['a', 'g1', 'app', 'tab-1'])
  runtime.render(execMod.useTabExecution, identity, () => {})
  assert.equal(usageCalls.length, 0, 'execution hook must not double-count current steps')
})
}

test('failed layout persistence retries an unchanged snapshot once', async () => {
  const runtime = createHookRuntime()
  const writer = await loadTsxModule(new URL('../../../../src/client/workspace/shell/use-persisted-tabs-writer.ts', import.meta.url), runtime)
  const nav = { currentTabs: () => [], currentActive: () => '', subscribeDrafts: () => () => {} }
  let attempts = 0
  runtime.render(writer.usePersistedTabsWriter, nav, true, async () => ++attempts > 1)
  await new Promise(resolve => setTimeout(resolve, 1300))
  runtime.unmount()
  assert.equal(attempts, 2)
})

test('lost acknowledgement does not suppress an undo to the previous layout', async () => {
  const runtime = createHookRuntime()
  const writer = await loadTsxModule(new URL('../../../../src/client/workspace/shell/use-persisted-tabs-writer.ts', import.meta.url), runtime)
  const delayed = Promise.withResolvers()
  const saved = []
  let draft = 'SELECT 1'
  let notify
  const nav = {
    currentTabs: () => [{ id: 'q', kind: 'sql', target: { connectionId: 'a', schema: 'app' } }],
    currentActive: () => 'q', readDraft: () => draft, subscribeDrafts(listener) { notify = listener; return () => {} },
  }
  runtime.render(writer.usePersistedTabsWriter, nav, true, async ({ tabs }) => {
    saved.push(tabs[0].sql)
    return saved.length === 2 ? delayed.promise : true
  })
  const flush = () => new Promise(resolve => setTimeout(resolve, 620))
  await flush()
  draft = 'SELECT 2'
  notify()
  await flush()
  draft = 'SELECT 1'
  notify()
  delayed.resolve(false)
  await flush()
  runtime.unmount()
  assert.deepEqual(saved, ['SELECT 1', 'SELECT 2', 'SELECT 1'])
})
