import test from 'node:test'
import assert from 'node:assert/strict'
import { createHookRuntime, loadTsxModule } from '../../../../test/support/tsx-harness.mjs'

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