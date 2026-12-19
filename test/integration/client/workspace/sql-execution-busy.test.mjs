import test from 'node:test'
import assert from 'node:assert/strict'
import { createHookRuntime, loadTsxModule } from '../../../../test/support/tsx-harness.mjs'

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
