import test from 'node:test'
import assert from 'node:assert/strict'
import { createHookRuntime, loadTsxModule } from '../../../../test/support/tsx-harness.mjs'
import * as builderModel from '../../../../src/client/kafka/builder-model.ts'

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