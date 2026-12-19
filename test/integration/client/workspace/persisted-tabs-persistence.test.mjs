import test from 'node:test'
import assert from 'node:assert/strict'
import { createHookRuntime, loadTsxModule } from '../../../../test/support/tsx-harness.mjs'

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

test('writer persists only SQL tabs, reads drafts from the runtime, and subscribes to draft/budget changes', async () => {
  const runtime = createHookRuntime()
  const navigationMod = await loadNavigation(runtime)
  const writerMod = await loadTsxModule(new URL('../../../../src/client/workspace/shell/use-persisted-tabs-writer.ts', import.meta.url), runtime)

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
  runtime.render(writerMod.usePersistedTabsWriter, navigation, true, input => saves.push(input))

  assert.equal(subscriptions.drafts, 1, 'writer registers a draft-change listener')
  assert.equal(subscriptions.budget, 1, 'writer registers a budget-change listener')

  await new Promise(resolve => setTimeout(resolve, 600))
  assert.equal(saves.length, 1, 'debounced save fires once after the quiet window')
  assert.deepEqual(saves[0].tabs.map(tab => tab.id), ['sql:1'], 'non-SQL tabs are excluded from persistence')
  assert.equal(saves[0].tabs[0].sql, 'SELECT 1', 'SQL draft is read from the tab runtime')
})
