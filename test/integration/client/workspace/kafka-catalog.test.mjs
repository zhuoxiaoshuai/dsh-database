import test from 'node:test'
import assert from 'node:assert/strict'
import { createHookRuntime, loadTsxModule } from '../../../support/tsx-harness.mjs'
import * as builderModel from '../../../../src/client/kafka/builder-model.ts'

// ---- kafka-catalog-quick-select.test.mjs ----
{
const tick = () => new Promise(resolve => setImmediate(resolve))
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
const connection = (generation = 'g1') => ({ id: 'kafka', generation, live: true, dialect: 'kafka', environment: 'sit', name: 'Kafka SIT' })
const icon = () => null

function walk(node, visit, seen = new Set()) {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) { for (const item of node) walk(item, visit, seen); return }
  if (seen.has(node)) return
  seen.add(node)
  visit(node)
  for (const value of Object.values(node.props || {})) if (value && typeof value === 'object') walk(value, visit, seen)
}
function findNode(tree, predicate) {
  let found
  walk(tree, node => { if (!found && predicate(node)) found = node })
  return found
}
function findAll(tree, predicate) {
  const found = []
  walk(tree, node => { if (predicate(node)) found.push(node) })
  return found
}
function textOf(node) {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (!node || typeof node !== 'object') return ''
  if (Array.isArray(node)) return node.map(textOf).join('')
  return textOf(node.props?.children)
}

async function loadCatalogList() {
  const runtime = createHookRuntime()
  const mod = await loadTsxModule(new URL('../../../../src/client/kafka/catalog-list.tsx', import.meta.url), runtime, {
    overrides: {
      './catalog-stats.ts': { useKafkaCatalogStats: () => ({ groups: {}, topics: {}, partial: false, ready: true, busy: false }) },
      '../workspace/parts/layout/db-table.tsx': { DbTable: props => ({ type: 'DbTable', props }) },
      '../workspace/parts/feedback/resource-status.tsx': { ResourceStatus: () => ({ type: 'span', props: {} }) },
      '../workspace/parts/layout/resource-metrics.tsx': { ResourceMetrics: props => ({ type: 'ResourceMetrics', props }) },
      './group-summary.ts': { kafkaHealthTone: () => 'idle', kafkaStateTone: () => 'idle', kafkaStateLabel: () => '未知', kafkaLowerBound: () => '—' },
      './describe.ts': { kafkaInternalTopic: () => false, kafkaPeekCommand: () => '' },
    },
  })
  return { runtime, mod }
}

test('catalog list keeps filter toolbar in the table card and opens only on double click', async () => {
  const { runtime, mod } = await loadCatalogList()
  const opened = []
  const row = { ref: 'topic:orders', title: 'orders', kind: 'topic' }
  const bridge = { explorer: async () => ({ nodes: [row], complete: true }) }
  const props = { bridge, connection: connection(), mode: 'topics', refreshToken: 0, active: true, onOpen: node => opened.push(node) }

  let tree = runtime.render(mod.KafkaCatalogList, props)
  await tick(); await tick()
  tree = runtime.render(mod.KafkaCatalogList, props)

  const card = findNode(tree, node => typeof node.props?.className === 'string' && node.props.className.includes('db-kafka-catalog-card'))
  assert.ok(card, 'catalog table card is rendered')
  assert.ok(findNode(card, node => node.props?.className === 'db-kfk-toolbar'), 'filter toolbar lives inside the table card')
  assert.ok(findNode(card, node => node.props?.fixed === true && typeof node.props?.onRowDoubleClick === 'function'), 'table is inside the same card as the toolbar')
  assert.equal(findAll(tree, node => typeof node.props?.className === 'string' && /db-kfk-tabbar|db-object-scope-head/.test(node.props.className)).length, 0, 'redundant scopes/tabbar are gone')

  let table = findNode(tree, node => node.props?.fixed === true && typeof node.props?.onRowDoubleClick === 'function')
  assert.equal(table.props.rows.length, 1)
  table.props.onRowClick(row)
  assert.equal(opened.length, 0, 'single click never opens')
  tree = runtime.render(mod.KafkaCatalogList, props)
  table = findNode(tree, node => node.props?.fixed === true && typeof node.props?.onRowDoubleClick === 'function')
  assert.equal(table.props.activeKey, row.ref, 'single click only highlights the picked row')
  table.props.onRowDoubleClick(row)
  assert.deepEqual(opened, [row], 'double click opens the object tab')
})

async function loadCatalogTree() {
  const runtime = createHookRuntime()
  const mod = await loadTsxModule(new URL('../../../../src/client/kafka/catalog-tree.tsx', import.meta.url), runtime, {
    overrides: {
      '../workspace/tree/solid-icons.tsx': { SolidDatabase: icon, SolidQueryGroup: icon, SolidTable: icon },
      '../workspace/knowledge/knowledge-revision.ts': { useKnowledgeRevision: () => 0 },
      './catalog-stats.ts': { useKafkaCatalogStats: () => ({ groups: {}, topics: {}, partial: false, ready: true, busy: false }) },
      '../../shared/workbench.ts': { visibleCatalogChildren: roots => roots },
    },
  })
  return { runtime, mod }
}

test('catalog tree object rows highlight locally on click and open only on double click', async () => {
  const { runtime, mod } = await loadCatalogTree()
  const node = { ref: 'topic:orders', title: 'orders', kind: 'topic' }
  const selected = [], opened = []
  const bridge = { explorer: async () => ({ nodes: [node], complete: true }) }
  const props = { bridge, connection: connection(), refreshToken: 0, onSelectObject: (...args) => selected.push(args), onOpenObject: (...args) => opened.push(args) }

  let tree = runtime.render(mod.KafkaCatalogTree, props)
  findNode(tree, item => item.props?.twistLabel === '展开 Topic').props.onToggle()
  await tick(); await tick()
  tree = runtime.render(mod.KafkaCatalogTree, props)

  let row = findNode(tree, item => item.props?.twistLabel === 'orders')
  assert.ok(row)
  row.props.onSelect()
  assert.equal(selected.length, 0, 'single click does not notify parent to focus the list')
  assert.equal(opened.length, 0)
  tree = runtime.render(mod.KafkaCatalogTree, props)
  row = findNode(tree, item => item.props?.twistLabel === 'orders')
  assert.equal(row.props.selected, true, 'single click keeps a local highlight')

  const hadWindow = Object.hasOwn(globalThis, 'window')
  const previousWindow = globalThis.window
  globalThis.window = { getSelection: () => null }
  try { row.props.onDoubleClick({ preventDefault() {} }) } finally {
    if (hadWindow) globalThis.window = previousWindow
    else delete globalThis.window
  }
  assert.deepEqual(opened, [['topics', { ref: 'topic:orders', title: 'orders', kind: 'topic' }]])
})

async function loadCandidates() {
  const runtime = createHookRuntime()
  const mod = await loadTsxModule(new URL('../../../../src/client/kafka/builder-candidates.tsx', import.meta.url), runtime, {
    overrides: { '../workspace/parts/controls/search-select.tsx': { SearchSelect: props => ({ type: 'SearchSelect', props }) } },
  })
  return { runtime, mod }
}

test('name quick-select loads candidates, filters through search, allows custom input and survives failures', async () => {
  const { runtime, mod } = await loadCandidates()
  const calls = [], picked = []
  const bridge = { explorer: async (_c, _a, input) => { calls.push(input); return { nodes: [{ title: input.search ? 'orders-archive' : 'orders' }, { title: 'orders' }] } } }
  const props = { bridge, connection: connection(), category: 'topics', value: '', onChange: value => picked.push(value), label: 'Topic' }

  const selectPicker = tree => findNode(tree, node => node.props && typeof node.props.allowCustom === 'boolean' && Array.isArray(node.props.options) && typeof node.props.onPick === 'function')

  let tree = runtime.render(mod.KafkaNameInput, props)
  let select = selectPicker(tree)
  assert.equal(select.props.allowCustom, true, 'arbitrary input is always allowed')
  select.props.onOpen()
  runtime.render(mod.KafkaNameInput, props)
  await delay(30)
  tree = runtime.render(mod.KafkaNameInput, props)
  select = selectPicker(tree)
  assert.deepEqual(calls.at(-1), { search: '' })
  assert.ok(select.props.options.includes('orders'), 'clicking loads candidates')
  select.props.onSearch('ord')
  runtime.render(mod.KafkaNameInput, props)
  await delay(300)
  tree = runtime.render(mod.KafkaNameInput, props)
  select = selectPicker(tree)
  assert.deepEqual(calls.at(-1), { search: 'ord' }, 'typing triggers fuzzy server search')
  assert.ok(select.props.options.includes('orders-archive'))
  select.props.onPick('orders-archive')
  assert.deepEqual(picked, ['orders-archive'], 'selecting fills the value')

  const failing = await loadCandidates()
  const failingProps = { ...props, bridge: { explorer: async () => { throw new Error('离线') } } }
  let failedTree = failing.runtime.render(failing.mod.KafkaNameInput, failingProps)
  selectPicker(failedTree).props.onOpen()
  failing.runtime.render(failing.mod.KafkaNameInput, failingProps)
  await delay(30)
  failedTree = failing.runtime.render(failing.mod.KafkaNameInput, failingProps)
  const failedSelect = selectPicker(failedTree)
  assert.match(String(failedSelect.props.error), /离线/)
  assert.equal(failedSelect.props.allowCustom, true)
  failedSelect.props.onPick('manually-typed')
  assert.deepEqual(picked, ['orders-archive', 'manually-typed'], 'failed candidate read still allows free input')

  const partitionTree = runtime.render(mod.KafkaPartitionInput, { value: '', onChange: value => picked.push(value), candidates: [2, 0, 1, 2], label: '分区' })
  const partition = selectPicker(partitionTree)
  assert.deepEqual(partition.props.options, ['2', '0', '1'])
  assert.equal(partition.props.allowCustom, true)
  partition.props.onPick('2')
  assert.deepEqual(picked.at(-1), '2')
})

async function loadQuickCreate() {
  const runtime = createHookRuntime()
  const partitionCalls = []
  const mod = await loadTsxModule(new URL('../../../../src/client/kafka/quick-create.tsx', import.meta.url), runtime, {
    overrides: {
      './builder-model.ts': builderModel,
      './builder-candidates.tsx': {
        KafkaNameInput: props => ({ type: 'KafkaNameInput', props }),
        KafkaPartitionInput: props => ({ type: 'KafkaPartitionInput', props }),
        useKafkaPartitions: (bridge, connection, topic, enabled) => {
          partitionCalls.push({ topic, enabled })
          return { items: [0, 1, 2], loading: false, error: '', retry() {} }
        },
      },
      '../workspace/parts/controls/button.tsx': { Button: props => ({ type: 'Button', props }) },
    },
  })
  return { runtime, mod, partitionCalls }
}

function withDocument(run) {
  const had = Object.hasOwn(globalThis, 'document')
  const previous = globalThis.document
  globalThis.document = { activeElement: null, body: { style: {} }, addEventListener() {}, removeEventListener() {}, contains: () => false }
  try { return run() } finally {
    if (had) globalThis.document = previous
    else delete globalThis.document
  }
}

test('quick create uses quick-select inputs for topic, group and partitions while create-topic stays free input', async () => {
  const { runtime, mod, partitionCalls } = await loadQuickCreate()
  const props = { bridge: { explorer: async () => ({ nodes: [] }) }, connection: connection(), open: true, onClose() {}, onFill() {}, onExecute() {} }
  withDocument(() => {
    let tree = runtime.render(mod.QuickCreateDialog, props)
    const namePicker = (tree, label, category) => findNode(tree, node => node.props?.label === label && node.props?.category === category && typeof node.props?.onChange === 'function')
    const partitionPicker = tree => findNode(tree, node => Array.isArray(node.props?.candidates) && typeof node.props?.onChange === 'function' && typeof node.props?.label === 'string')
    const topic = namePicker(tree, 'Topic', 'topics')
    assert.ok(topic, 'peek topic uses quick-select name input')
    const partition = partitionPicker(tree)
    assert.ok(partition, 'peek partition uses quick-select partition input')
    assert.deepEqual(partition.props.candidates, [0, 1, 2])
    partition.props.onChange('2')
    tree = runtime.render(mod.QuickCreateDialog, props)
    const updated = partitionPicker(tree)
    assert.equal(updated.props.value, '2', 'selecting a candidate fills the draft')
    topic.props.onChange('orders')
    tree = runtime.render(mod.QuickCreateDialog, props)
    assert.ok(partitionCalls.some(call => call.topic === 'orders' && call.enabled === true), 'partition candidates refresh from the typed topic')

    const groupOp = findNode(tree, node => typeof node.props?.className === 'string' && node.props.className.includes('db-kfk-qc-item') && textOf(node).includes('消费进度'))
    assert.ok(groupOp)
    groupOp.props.onClick()
    tree = runtime.render(mod.QuickCreateDialog, props)
    assert.ok(namePicker(tree, 'Topic', 'topics'))
    assert.ok(namePicker(tree, '消费组', 'groups'))

    const createOp = findNode(tree, node => typeof node.props?.className === 'string' && node.props.className.includes('db-kfk-qc-item') && textOf(node).includes('创建 Topic'))
    assert.ok(createOp)
    createOp.props.onClick()
    tree = runtime.render(mod.QuickCreateDialog, props)
    assert.equal(namePicker(tree, 'Topic', 'topics'), undefined, 'create-topic keeps a free-form topic field')
    assert.ok(findNode(tree, node => node.props?.['aria-label'] === 'Topic' && node.type === 'input'))
  })
})
}

// ---- kafka-catalog-tree-query.test.mjs ----
{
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
}

// ---- kafka-catalog.test.mjs ----
{
const tick = () => new Promise(resolve => setImmediate(resolve))
const connection = (generation = 'g1') => ({ id: 'kafka', generation, live: true, dialect: 'kafka', environment: 'sit' })
const emptyPage = { nodes: [] }
const groupSummary = (topic, lag) => ({ memberCount: 1, activeMembers: 1, topicCount: 1, totalLag: lag, complete: true, topics: [{ topic, totalLag: lag, complete: true }] })

async function loadList(statsArgs) {
  const runtime = createHookRuntime()
  const mod = await loadTsxModule(new URL('../../../../src/client/kafka/catalog-list.tsx', import.meta.url), runtime, {
    overrides: {
      './catalog-stats.ts': { useKafkaCatalogStats: (...args) => { statsArgs.push(args); return { groups: {}, topics: {}, partial: false, ready: true, busy: false } } },
      '../workspace/parts/layout/db-table.tsx': { DbTable: () => ({ type: 'div', props: {} }) },
      '../workspace/parts/feedback/resource-status.tsx': { ResourceStatus: () => ({ type: 'span', props: {} }) },
      './group-summary.ts': {
        kafkaHealthTone: () => 'idle',
        kafkaStateTone: () => 'idle',
        kafkaStateLabel: () => '未知',
        kafkaLowerBound: () => '—',
      },
      './describe.ts': { kafkaInternalTopic: () => false, kafkaPeekCommand: () => '' },
    },
  })
  return { runtime, mod }
}

async function loadStats() {
  const runtime = createHookRuntime()
  const mod = await loadTsxModule(new URL('../../../../src/client/kafka/catalog-stats.ts', import.meta.url), runtime)
  return { runtime, mod }
}

function findRefreshButton(node) {
  if (!node || typeof node !== 'object') return undefined
  if (typeof node.props?.onClick === 'function' && node.props['aria-label'] === '刷新列表与统计') return node
  for (const value of Object.values(node)) { const hit = findRefreshButton(value); if (hit) return hit }
  return undefined
}

test('list forwards refreshToken and local stats retry to the stats hook', async () => {
  const statsArgs = []
  const { runtime, mod } = await loadList(statsArgs)
  const bridge = { explorer: async () => emptyPage }

  const props = { bridge, connection: connection(), mode: 'groups', refreshToken: 0, active: true, onOpen() {} }
  const tree = runtime.render(mod.KafkaCatalogList, props)
  assert.equal(statsArgs.length, 1)
  assert.equal(statsArgs.at(-1)[2], 0, 'refreshToken prop must reach the stats hook')
  assert.equal(statsArgs.at(-1)[4], 0, 'initial local retry is zero')

  const refresh = findRefreshButton(tree)
  assert.ok(refresh, 'the list renders its own refresh action')
  refresh.props.onClick()
  runtime.render(mod.KafkaCatalogList, props)
  assert.equal(statsArgs.at(-1)[4], 1, 'refresh bumps the local stats retry handed to the hook')

  runtime.render(mod.KafkaCatalogList, { ...props, refreshToken: 1 })
  assert.equal(statsArgs.at(-1)[2], 1, 'a changed refreshToken prop reaches the stats hook')
})

test('partial group failures remain partial and failed scans are retryable', async () => {
  const { runtime, mod } = await loadStats()
  let calls = 0
  let fail = true
  const bridge = { explorer: async () => { calls++; if (fail) throw new Error('offline'); return emptyPage } }
  const hook = mod.useKafkaCatalogStats
  let tree = runtime.render(hook, bridge, connection(), 101, true)
  await tick()
  tree = runtime.render(hook, bridge, connection(), 101, true)
  assert.equal(tree.ready, false, 'a failed full scan is not a ready empty success')
  assert.equal(tree.partial, true)
  fail = false
  tree = runtime.render(hook, bridge, connection(), 102, true)
  await tick()
  tree = runtime.render(hook, bridge, connection(), 102, true)
  assert.equal(calls, 2, 'refresh must retry rather than reuse the failed cache entry')
  assert.equal(tree.ready, true)
  assert.equal(tree.partial, false)
  assert.equal(typeof mod.collectKafkaCatalogStats, 'function')

  const partialBridge = { explorer: async (_c, kind, input) => kind === 'list'
    ? { nodes: [{ title: 'ok' }, { title: 'bad' }] }
    : input.ref.endsWith('ok') ? groupSummary('t', '4') : Promise.reject(new Error('failed')) }
  const partial = await mod.collectKafkaCatalogStats(partialBridge, connection(), 1)
  assert.equal(partial.partial, true)
  assert.equal(partial.ready, true)
  assert.deepEqual(partial.groups.ok.lag, '4')
  assert.equal(partial.groups.bad, undefined)
  assert.equal(partial.topics.t.partial, true, 'topic lag from a successful subset is only a lower bound')

  const specialBridge = { explorer: async (_c, kind, input) => kind === 'list'
    ? { nodes: [{ title: '__proto__' }, { title: 'constructor' }] }
    : groupSummary('__proto__', '2') }
  const special = await mod.collectKafkaCatalogStats(specialBridge, connection(), 1)
  assert.equal(Object.hasOwn(special.groups, '__proto__'), true)
  assert.equal(special.groups.__proto__.lag, '2')
  assert.equal(special.groups.constructor.lag, '2')
  assert.equal(Object.hasOwn(special.topics, '__proto__'), true)
  assert.equal(special.topics.__proto__.lag, '4')
})

test('pending stats are keyed by connection generation and late requests cannot cross keys', async () => {
  const { runtime, mod } = await loadStats()
  const pending = new Map()
  const bridge = { explorer: async (c, kind, input) => {
    if (kind === 'list') return { nodes: [{ title: c.generation === 'g1' ? 'old' : `new-${c.generation}` }] }
    return groupSummary('t', '1')
  } }
  const original = bridge.explorer
  bridge.explorer = async (c, kind, input, signal) => {
    if (c.generation === 'g2' && kind === 'list') await new Promise(resolve => pending.set('g2', resolve))
    return original(c, kind, input, signal)
  }
  const render = generation => runtime.render(mod.useKafkaCatalogStats, bridge, connection(generation), 201, true)
  let tree = render('g1')
  await tick()
  tree = render('g1')
  assert.equal(tree.groups.old?.lag, '1')
  tree = render('g2')
  assert.equal(tree.groups.old, undefined, 'new generation pending state must not expose previous groups')
  assert.equal(tree.busy, true)
  tree = render('g3')
  assert.equal(tree.groups.old, undefined)
  assert.equal(tree.busy, true)
  pending.get('g2')()
  await tick()
  tree = render('g3')
  assert.equal(tree.groups.old, undefined)
  assert.equal(tree.groups['new-g2'], undefined, 'late g2 receipt must not populate g3')
  await tick()
  tree = render('g3')
  assert.equal(tree.groups['new-g3']?.lag, '1')
})
}

// ---- kafka-query-save.test.mjs ----
{
const connection = (generation = 'g1') => ({ id: 'k1', generation, dialect: 'kafka', environment: 'sit', live: true })

async function loadSaveHook() {
  const runtime = createHookRuntime()
  const mod = await loadTsxModule(new URL('../../../../src/client/workspace/knowledge/command-query-save.tsx', import.meta.url), runtime, {
    overrides: {
      '../parts/overlay/dialog-frame.tsx': { DialogFrame: () => null },
      '../parts/controls/button.tsx': { Button: () => null },
      '../parts/feedback/resource-error.tsx': { ResourceError: () => null },
    },
  })
  return { runtime, mod }
}

test('bound query save publishes in place with the previous version', async () => {
  const { runtime, mod } = await loadSaveHook()
  const calls = []
  const bridge = {
    templates: async (action, input) => {
      calls.push({ action, input })
      return { id: input.id, text: input.text, title: input.title || '订单查询', version: 2, updatedAt: '2026-12-18T00:00:00.000Z' }
    },
  }
  const saved = []
  let state = runtime.render(mod.useCommandQuerySave, bridge, connection(), item => saved.push(item))

  const result = await state.updateBound({ text: '  TOPICS\nGROUPS  ', entryId: 'q1', version: 1 })
  assert.deepEqual(calls, [{ action: 'knowledge-publish', input: { connectionId: 'k1', generation: 'g1', text: 'TOPICS\nGROUPS', id: 'q1', expectedVersion: 1 } }])
  assert.equal(result.version, 2)

  state = runtime.render(mod.useCommandQuerySave, bridge, connection(), item => saved.push(item))
  assert.equal(state.boundBusy, false)
  assert.equal(state.boundError, '')
  assert.equal(saved.length, 0)
})

test('bound query save surfaces version conflicts and clears them on request or connection switch', async () => {
  const { runtime, mod } = await loadSaveHook()
  let fail = true
  const bridge = {
    templates: async () => {
      if (fail) throw new Error('查询已在别处更新，请先刷新。')
      return { id: 'q1', text: 'TOPICS', title: '订单查询', version: 2 }
    },
  }
  let state = runtime.render(mod.useCommandQuerySave, bridge, connection())

  await assert.rejects(() => state.updateBound({ text: 'TOPICS', entryId: 'q1', version: 1 }), /已在别处更新/)
  state = runtime.render(mod.useCommandQuerySave, bridge, connection())
  assert.equal(state.boundError, '查询已在别处更新，请先刷新。')

  state.clearBoundError()
  state = runtime.render(mod.useCommandQuerySave, bridge, connection())
  assert.equal(state.boundError, '')

  fail = true
  await assert.rejects(() => state.updateBound({ text: 'TOPICS', entryId: 'q1', version: 1 }), /已在别处更新/)
  state = runtime.render(mod.useCommandQuerySave, bridge, connection())
  assert.notEqual(state.boundError, '')
  runtime.render(mod.useCommandQuerySave, bridge, connection('g2'))
  await new Promise(resolve => setImmediate(resolve))
  state = runtime.render(mod.useCommandQuerySave, bridge, connection('g2'))
  assert.equal(state.boundError, '', 'switching connection drops the previous binding error')
  assert.equal(state.boundBusy, false)
})
}

// ---- kafka-result-actions.test.mjs ----
{
async function loadResults() {
  const runtime = createHookRuntime()
  const mod = await loadTsxModule(new URL('../../../../src/client/kafka/results.tsx', import.meta.url), runtime, {
    overrides: {
      '../workspace/parts/layout/resource-list.tsx': { ResourceHeading: () => null },
      '../workspace/parts/layout/db-table.tsx': { DbTable: props => ({ type: 'div', props: { 'data-db-table': true, columns: props.columns, rows: props.rows, activeKey: props.activeKey } }) },
      '../workspace/parts/feedback/clipboard.ts': { copyText: async () => true },
      '../workspace/parts/feedback/download.ts': { downloadBlob: () => {} },
      '../object-detail-pane.tsx': { formatDate: value => String(value) },
      './group-detail.tsx': {
        KafkaGroupDetail: () => null,
        KafkaGroupTopicDetail: props => ({ type: 'div', props: { 'data-group-topic-detail': true, heading: props.heading, onOpenDrawer: props.onOpenDrawer } }),
      },
      './describe-table.tsx': { KafkaDescribeTable: () => null },
      './consumption-drawer.tsx': { ConsumptionDrawer: props => ({ type: 'div', props: { 'data-consumption-drawer': true, ...props } }) },
    },
  })
  return { runtime, mod }
}

function resolve(node) {
  if (Array.isArray(node)) return node.map(resolve)
  if (!node || typeof node !== 'object') return node
  if (typeof node.type === 'function') return resolve(node.type(node.props || {}))
  return { ...node, props: { ...node.props, children: resolve(node.props?.children) } }
}

function walk(node, visit) {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) { for (const item of node) walk(item, visit); return }
  visit(node)
  walk(node.props?.children, visit)
}

function findNode(tree, predicate) {
  let found
  walk(tree, node => { if (!found && predicate(node)) found = node })
  return found
}

function textOf(node) {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (node && typeof node === 'object') return textOf(node.props?.children)
  return ''
}

function actionButtons(tree, columns, row) {
  const actions = columns.find(column => column.key === 'actions')
  assert.ok(actions, 'result table has an actions column')
  const rendered = resolve(actions.render(row))
  const buttons = []
  walk(rendered, node => { if (node.type === 'button') buttons.push(node) })
  return buttons
}

test('topic result actions open the existing topic object tabs by sub view', async () => {
  const { runtime, mod } = await loadResults()
  const opened = []
  const tree = resolve(runtime.render(mod.KafkaResultView, {
    result: { kind: 'topics', topics: ['orders', 'payments'] },
    onUse() {},
    onOpenObject: (kind, name, sub) => opened.push([kind, name, sub]),
  }))
  const table = findNode(tree, node => node.props?.['data-db-table'])
  assert.deepEqual(table.props.rows, ['orders', 'payments'])
  const buttons = actionButtons(tree, table.props.columns, 'orders')
  assert.deepEqual(buttons.map(textOf), ['分区', '消费概览'])
  buttons[0].props.onClick()
  buttons[1].props.onClick()
  assert.deepEqual(opened, [['topic', 'orders', 'partitions'], ['topic', 'orders', 'consumption']])
})

test('group result actions open the existing group object tabs by sub view', async () => {
  const { runtime, mod } = await loadResults()
  const opened = []
  const tree = resolve(runtime.render(mod.KafkaResultView, {
    result: { kind: 'groups', groups: ['billing'] },
    onUse() {},
    onOpenObject: (kind, name, sub) => opened.push([kind, name, sub]),
  }))
  const table = findNode(tree, node => node.props?.['data-db-table'])
  const buttons = actionButtons(tree, table.props.columns, 'billing')
  assert.deepEqual(buttons.map(textOf), ['成员', 'Topic 汇总'])
  buttons[0].props.onClick()
  buttons[1].props.onClick()
  assert.deepEqual(opened, [['group', 'billing', 'members'], ['group', 'billing', 'topics']])
})

test('group-topic result reuses the consumption drawer with the selected partition and tab', async () => {
  const { runtime, mod } = await loadResults()
  const partition = { partition: 0, earliest: '0', current: '1', end: '3', lag: '2', consumer: 'worker' }
  const connection = { id: 'k1', name: 'Kafka fixture', dialect: 'kafka', environment: 'sit', live: true }
  const bridge = { mode: 'host' }
  const props = {
    result: { kind: 'group-topic', groupId: 'billing', topic: 'orders', state: 'Stable', partitions: [partition] },
    bridge, connection, canWrite: true,
  }
  let tree = resolve(runtime.render(mod.KafkaResultView, props))
  assert.equal(tree.type, 'div')
  const detail = findNode(tree, node => node.props?.['data-group-topic-detail'])
  assert.equal(detail.props.heading, false)

  detail.props.onOpenDrawer(partition, 'history')
  tree = resolve(runtime.render(mod.KafkaResultView, props))
  const drawer = findNode(tree, node => node.props?.['data-consumption-drawer'])
  assert.ok(drawer, 'drawer opens after selecting a partition action')
  assert.equal(drawer.props.bridge, bridge)
  assert.equal(drawer.props.connection, connection)
  assert.equal(drawer.props.topic, 'orders')
  assert.equal(drawer.props.groupId, 'billing')
  assert.equal(drawer.props.partition, partition)
  assert.equal(drawer.props.initialTab, 'history')
  assert.equal(drawer.props.canWrite, true)
})
}

// ---- maintenance-gate.test.mjs ----
{
const identity = JSON.stringify(['a', 'g1', 'app', 'tab-1'])
const snapshot = { identity, schema: 'app', seq: 1, connectionId: 'a', generation: 'g1', statements: ['SELECT 1'] }

async function loadHook() {
  const runtime = createHookRuntime()
  const mod = await loadTsxModule(new URL('../../../../src/client/sql/use-query-maintenance.ts', import.meta.url), runtime, {
    overrides: {
      '../../shared/maintenance-capability.ts': await import('../../../../src/shared/maintenance-capability.ts'),
    },
  })
  const connection = { id: 'a', generation: 'g1', live: true, dialect: 'mysql', environment: 'sit' }
  const owns = candidate => candidate?.identity === identity && candidate.seq === 1
  const calls = []
  const bridge = {
    maintenance: async (_connection, input) => {
      calls.push(input)
      if (input.kind === 'capability') return { canEnable: true, id: 'cap-1', reason: '' }
      return { enabled: true }
    },
  }
  const hook = runtime.render(mod.useQueryMaintenance, bridge, connection, identity, owns)
  return { runtime, hook, calls }
}

test('ensureMaintenance rejects missing or foreign snapshots before rebinding', async () => {
  const { hook } = await loadHook()

  const missing = await hook.ensureMaintenance(undefined)
  assert.equal(missing.ok, false, 'a missing snapshot cannot open maintenance')
  assert.match(missing.reason, /原结果已失效/)

  const foreign = { ...snapshot, identity: 'other', seq: 2 }
  const blocked = await hook.ensureMaintenance(foreign)
  assert.equal(blocked.ok, false, 'a snapshot owned by another target cannot open maintenance')
  assert.match(blocked.reason, /原结果已失效/)
})

test('detectEditable binds the owner snapshot and ensureMaintenance rebinds through it', async () => {
  const { hook, calls } = await loadHook()

  const capability = await hook.detectEditable('SELECT 1', { columns: ['v'] }, 'app', snapshot)
  assert.ok(capability, 'an owned editable result reports its maintenance capability')

  const gate = await hook.ensureMaintenance(snapshot)
  assert.equal(gate.ok, true, 'the owned snapshot passes the rebind gate')
  assert.equal(gate.reason, '')
  assert.equal(calls.at(-1).kind, 'enable', 'rebind goes through the host maintenance slot')

  const foreign = { ...snapshot, identity: 'other', seq: 2 }
  const blocked = await hook.ensureMaintenance(foreign)
  assert.equal(blocked.ok, false, 'a later foreign snapshot cannot revive the earlier capability owner')
})
}
