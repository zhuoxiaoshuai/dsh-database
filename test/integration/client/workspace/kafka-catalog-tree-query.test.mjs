import test from 'node:test'
import assert from 'node:assert/strict'
import { createHookRuntime, loadTsxModule } from '../../../../test/support/tsx-harness.mjs'

const tick = () => new Promise(resolve => setImmediate(resolve))
const connection = { id: 'k1', generation: 'g1', dialect: 'kafka', environment: 'sit', live: true }
const icon = () => null

async function loadCatalogTree(revisionRef) {
  const runtime = createHookRuntime()
  const mod = await loadTsxModule(new URL('../../../../src/client/kafka/catalog-tree.tsx', import.meta.url), runtime, {
    overrides: {
      '../workspace/tree/solid-icons.tsx': { SolidDatabase: icon, SolidQueryGroup: icon, SolidTable: icon },
      '../workspace/knowledge/knowledge-revision.ts': { useKnowledgeRevision: () => revisionRef.value },
      './catalog-stats.ts': { useKafkaCatalogStats: () => ({ groups: {}, topics: {}, partial: false, ready: true, busy: false }) },
      '../../shared/workbench.ts': { visibleCatalogChildren: roots => roots },
    },
  })
  return { runtime, mod }
}

function walk(node, visit, seen = new Set()) {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) { for (const item of node) walk(item, visit, seen); return }
  if (seen.has(node)) return
  seen.add(node)
  visit(node)
  for (const value of Object.values(node.props || {})) {
    if (value && typeof value === 'object') walk(value, visit, seen)
  }
}

function findNode(tree, predicate) {
  let found
  walk(tree, node => { if (!found && predicate(node)) found = node })
  return found
}

test('query group loads saved queries and double click opens the bound query', async () => {
  const revisionRef = { value: 0 }
  const { runtime, mod } = await loadCatalogTree(revisionRef)
  const calls = []
  const opened = []
  const items = [{ id: 'q1', title: '订单查询', text: 'TOPICS\nGROUPS', version: 2, connectionId: 'k1', updatedAt: '2026-12-18T00:00:00.000Z' }]
  const bridge = {
    explorer: async () => ({ nodes: [] }),
    templates: async (action, input) => { calls.push({ action, input }); return { items } },
  }
  const props = {
    bridge, connection, refreshToken: 0,
    onOpenQuery: item => opened.push(item),
    selectedQueryId: 'q1',
  }

  let tree = runtime.render(mod.KafkaCatalogTree, props)
  const toggle = findNode(tree, node => node.props?.twistLabel === '展开 查询')
  assert.ok(toggle, 'query group has an expand control')
  toggle.props.onToggle()
  await tick(); await tick()
  tree = runtime.render(mod.KafkaCatalogTree, props)

  assert.deepEqual(calls, [{ action: 'knowledge-search', input: { connectionId: 'k1', generation: 'g1', query: '' } }])
  const queryNode = findNode(tree, node => node.props?.twistLabel === '订单查询')
  assert.ok(queryNode, 'saved query is listed under the query group')
  assert.equal(queryNode.props.expanded, false)
  const hadWindow = Object.hasOwn(globalThis, 'window')
  const previousWindow = globalThis.window
  globalThis.window = { getSelection: () => null }
  try { queryNode.props.onDoubleClick({ preventDefault() {} }) } finally {
    if (hadWindow) globalThis.window = previousWindow
    else delete globalThis.window
  }
  assert.deepEqual(opened, [items[0]])

  const selected = findNode(tree, node => node.props?.['data-query-id'] === 'q1')
  assert.ok(selected)
  const meta = findNode(tree, node => node.props?.className === 'db-kafka-row-meta')
  assert.ok(meta, 'query row keeps version and command preview')
  assert.deepEqual(meta.props.children, ['v', 2, ' · ', 'TOPICS'])
})

test('query group refreshes when knowledge revision advances', async () => {
  const revisionRef = { value: 0 }
  const { runtime, mod } = await loadCatalogTree(revisionRef)
  let items = [{ id: 'q1', title: '第一版', text: 'TOPICS', version: 1, connectionId: 'k1' }]
  const bridge = { explorer: async () => ({ nodes: [] }), templates: async () => ({ items }) }
  const props = { bridge, connection, refreshToken: 0 }
  let tree = runtime.render(mod.KafkaCatalogTree, props)
  findNode(tree, node => node.props?.twistLabel === '展开 查询').props.onToggle()
  await tick(); await tick()
  tree = runtime.render(mod.KafkaCatalogTree, props)
  assert.ok(findNode(tree, node => node.props?.twistLabel === '第一版'))

  items = [{ id: 'q1', title: '第二版', text: 'GROUPS', version: 2, connectionId: 'k1' }]
  revisionRef.value = 1
  runtime.render(mod.KafkaCatalogTree, props)
  await tick(); await tick()
  tree = runtime.render(mod.KafkaCatalogTree, props)
  assert.ok(findNode(tree, node => node.props?.twistLabel === '第二版'))
})