import test from 'node:test'
import assert from 'node:assert/strict'
import {
  resolveDockScopeBase,
  resolveDockTarget,
  resolveObjectTarget,
  structureScopeKey,
  targetMatchesScope,
} from '../../../src/client/workspace-structure-scope.ts'

const connA = { id: 'conn-a', name: 'MySQL A', dialect: 'mysql', live: true }
const connB = { id: 'conn-b', name: 'MySQL B', dialect: 'mysql', live: true }
const connKafka = { id: 'conn-k', name: 'Kafka', dialect: 'kafka', live: true }
const sqlTabA = { id: 'tab-a', kind: 'sql', target: { connectionId: 'conn-a', schema: 'app' } }
const sqlTabB = { id: 'tab-b', kind: 'sql', target: { connectionId: 'conn-b', schema: 'shop' } }
const aiTabA = { id: 'ai-a', kind: 'ai', ownerConnectionId: 'conn-a' }
const emptyBrowsing = { schema: '', objects: [], highlight: '' }

const schemaOf = (owner, tab) => tab.target?.schema || owner.workbench?.schema || 'default'

test('dock scope resolves from active tab owner, not the sidebar browsing connection', () => {
  const scope = resolveDockScopeBase({
    activeTab: sqlTabA,
    connections: [connA, connB],
    browsingConnection: connB,
    resolveSchema: schemaOf,
    browsing: {
      schema: 'shop',
      treeFocus: { kind: 'table', schema: 'shop', table: 'orders', objectKind: 'table' },
      objects: [{ name: 'orders' }],
      highlight: 'orders',
    },
  })
  assert.ok(scope)
  assert.equal(scope.key, 'tab:tab-a')
  assert.equal(scope.tabId, 'tab-a')
  assert.equal(scope.connection.id, 'conn-a')
  assert.equal(scope.schema, 'app')
  assert.equal(scope.fallbackTarget, undefined, 'browsing B focus/list must not be borrowed by tab of conn A')
})

test('browsing connection fallback is only allowed when it matches the tab owner connection', () => {
  const scope = resolveDockScopeBase({
    activeTab: sqlTabA,
    connections: [connA, connB],
    browsingConnection: connA,
    resolveSchema: schemaOf,
    browsing: {
      schema: 'app',
      treeFocus: { kind: 'column', schema: 'app', table: 'demo', objectKind: 'table', column: 'id' },
      objects: [{ name: 'demo' }],
      highlight: 'demo',
    },
  })
  assert.deepEqual(scope?.fallbackTarget, { connectionId: 'conn-a', schema: 'app', table: 'demo' })

  const listOnly = resolveDockScopeBase({
    activeTab: sqlTabA,
    connections: [connA, connB],
    browsingConnection: connA,
    resolveSchema: schemaOf,
    browsing: { schema: 'app', objects: [{ name: 'demo' }, { name: 'other' }], highlight: 'demo' },
  })
  assert.deepEqual(listOnly?.fallbackTarget, { connectionId: 'conn-a', schema: 'app', table: 'demo' })
})

test('tab target carries connectionId and clear only suppresses its own scope', () => {
  const scope = resolveDockScopeBase({
    activeTab: sqlTabA,
    connections: [connA, connB],
    browsingConnection: connA,
    resolveSchema: schemaOf,
    browsing: { schema: 'app', treeFocus: { kind: 'table', schema: 'app', table: 'fallback', objectKind: 'table' }, objects: [], highlight: '' },
  })
  assert.ok(scope)
  // tab schema from resolver is conn-a:app in test helper; use matching target schema.
  const picked = { connectionId: 'conn-a', schema: scope.schema, table: 'demo' }
  assert.deepEqual(resolveDockTarget(scope, { target: picked, reveal: 1 }), picked)
  assert.equal(targetMatchesScope(picked, 'conn-a', scope.schema), true)
  assert.equal(targetMatchesScope(picked, 'conn-b', scope.schema), false)
  assert.equal(targetMatchesScope({ connectionId: 'conn-b', schema: scope.schema, table: 'demo' }, 'conn-a', scope.schema), false)

  assert.equal(resolveDockTarget(scope, { target: null, reveal: 1, clearedScope: structureScopeKey('conn-a', scope.schema) }), undefined)
  assert.deepEqual(
    resolveDockTarget(scope, { target: null, reveal: 1, clearedScope: structureScopeKey('conn-b', 'shop') }),
    { connectionId: 'conn-a', schema: 'app', table: 'fallback' },
  )
})

test('wrong-connection target never overrides tab scope fallback', () => {
  const scope = resolveDockScopeBase({
    activeTab: sqlTabA,
    connections: [connA, connB],
    browsingConnection: connA,
    resolveSchema: () => 'app',
    browsing: { schema: 'app', treeFocus: { kind: 'table', schema: 'app', table: 'fallback', objectKind: 'table' }, objects: [], highlight: '' },
  })
  assert.ok(scope)
  assert.deepEqual(
    resolveDockTarget(scope, { target: { connectionId: 'conn-b', schema: 'app', table: 'ghost' }, reveal: 1 }),
    { connectionId: 'conn-a', schema: 'app', table: 'fallback' },
  )
})

test('AI tab uses ownerConnectionId and resolves schema against the owner connection', () => {
  const scope = resolveDockScopeBase({
    activeTab: aiTabA,
    connections: [connA, connB],
    browsingConnection: connB,
    resolveSchema: schemaOf,
    browsing: emptyBrowsing,
  })
  assert.ok(scope)
  assert.equal(scope.key, 'tab:ai-a')
  assert.equal(scope.connection.id, 'conn-a')
  assert.equal(scope.schema, 'default')
})

test('dock scope stays hidden for non-tab pages, missing owners and non-SQL families', () => {
  assert.equal(resolveDockScopeBase({
    activeTab: { id: 'object', kind: 'object-list' },
    connections: [connA],
    browsingConnection: connA,
    resolveSchema: schemaOf,
    browsing: emptyBrowsing,
  }), undefined)
  assert.equal(resolveDockScopeBase({
    activeTab: { id: 'tab-missing', kind: 'sql', target: { connectionId: 'deleted', schema: 'app' } },
    connections: [connA],
    browsingConnection: connA,
    resolveSchema: schemaOf,
    browsing: emptyBrowsing,
  }), undefined)
  assert.equal(resolveDockScopeBase({
    activeTab: { id: 'tab-k', kind: 'ai', ownerConnectionId: 'conn-k' },
    connections: [connKafka],
    browsingConnection: connKafka,
    resolveSchema: schemaOf,
    browsing: emptyBrowsing,
  }), undefined)
})

test('object scope resolves by browsing connection and selected object only', () => {
  const tree = { kind: 'table', schema: 'app', table: 'demo', objectKind: 'table' }
  assert.deepEqual(
    resolveObjectTarget({ connectionId: 'conn-a', schema: 'app', treeFocus: tree, objects: [{ name: 'demo' }], highlight: 'demo' }),
    { connectionId: 'conn-a', schema: 'app', table: 'demo' },
  )
  // Tree focus from another schema is ignored; list selection of current schema still wins.
  assert.deepEqual(
    resolveObjectTarget({
      connectionId: 'conn-a',
      schema: 'app',
      treeFocus: { kind: 'table', schema: 'shop', table: 'orders', objectKind: 'table' },
      objects: [{ name: 'demo' }],
      highlight: 'demo',
    }),
    { connectionId: 'conn-a', schema: 'app', table: 'demo' },
  )
  assert.equal(resolveObjectTarget({ connectionId: 'conn-a', schema: 'app', objects: [{ name: 'demo' }], highlight: 'missing' }), undefined)
  assert.equal(resolveObjectTarget({ connectionId: '', schema: 'app', objects: [], highlight: 'demo' }), undefined)
  assert.deepEqual(
    resolveObjectTarget({ connectionId: 'conn-b', schema: 'shop', objects: [{ name: 'orders' }], highlight: 'orders' }),
    { connectionId: 'conn-b', schema: 'shop', table: 'orders' },
  )
})

test('tab B and tab A resolve their own entries independently', () => {
  const scopeA = resolveDockScopeBase({ activeTab: sqlTabA, connections: [connA, connB], browsingConnection: connA, resolveSchema: () => 'app', browsing: emptyBrowsing })
  const scopeB = resolveDockScopeBase({ activeTab: sqlTabB, connections: [connA, connB], browsingConnection: connA, resolveSchema: () => 'shop', browsing: emptyBrowsing })
  assert.ok(scopeA && scopeB)
  assert.equal(scopeA.key === scopeB.key, false)
  const entryA = { target: { connectionId: 'conn-a', schema: 'app', table: 'demo' }, reveal: 2 }
  const entryB = { target: { connectionId: 'conn-b', schema: 'shop', table: 'orders' }, reveal: 1 }
  assert.deepEqual(resolveDockTarget(scopeA, entryA), { connectionId: 'conn-a', schema: 'app', table: 'demo' })
  assert.deepEqual(resolveDockTarget(scopeB, entryB), { connectionId: 'conn-b', schema: 'shop', table: 'orders' })
  assert.equal(resolveDockTarget(scopeB, entryA), undefined, 'tab A target does not match tab B scope')
})