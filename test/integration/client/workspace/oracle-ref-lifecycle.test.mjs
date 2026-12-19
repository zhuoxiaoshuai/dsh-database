import test from 'node:test'
import assert from 'node:assert/strict'
import { createHookRuntime, loadTsxModule, createStub } from '../../../../test/support/tsx-harness.mjs'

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
