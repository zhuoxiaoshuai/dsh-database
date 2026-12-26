import test from 'node:test'
import assert from 'node:assert/strict'
import { searchTemplates } from '../../../src/host/sql-template-similarity.ts'
import { SqlTemplateStore } from '../../../src/host/sql-template-store.ts'
import { listKafkaGroups, listKafkaTopics } from '../../../src/host/data-sources/kafka/driver.mjs'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
import { createHookRuntime, loadTsxModule, createStub } from '../../support/tsx-harness.mjs'

// ---- object-list-search.test.mjs ----
{
function template(overrides = {}) {
  return {
    id: 't1', familyId: 'f1', version: 1, title: '', summary: '', tags: [], normalizedSql: '', fingerprint: 'fp',
    features: { tables: [], columns: [], conditions: [], joins: [], parseOk: true }, archived: false, usageCount: 0,
    updatedAt: '2026-12-17T00:00:00.000Z', dialect: 'mysql', connectionId: 'c1',
    ...overrides,
  }
}

test('searchTemplates uses fuzzy multi-term matching and excludes unmatched templates with usage history', () => {
  const userOrders = template({
    id: 'user-orders', title: '查询用户订单', summary: '按用户筛选订单', tags: ['orders'],
    features: { tables: ['t_user_order_item'], columns: ['user_id', 'order_no'], conditions: [], joins: [], parseOk: true },
  })
  const unrelated = template({ id: 'unrelated', title: '探活语句', features: { tables: ['dual'], columns: [], conditions: [], joins: [], parseOk: true }, usageCount: 20 })
  const items = [userOrders, unrelated]

  assert.deepEqual(searchTemplates('usr ord', items).map(item => item.id), ['user-orders'])
  assert.deepEqual(searchTemplates('user order', items).map(item => item.id), ['user-orders'])
  assert.deepEqual(searchTemplates('订单 usr', items).map(item => item.id), ['user-orders'])
  assert.deepEqual(searchTemplates('支付', items).map(item => item.id), [])
  // 空查询保持原有列表行为（按使用次数排序，全部返回）。
  assert.deepEqual(searchTemplates('', items).map(item => item.id), ['unrelated', 'user-orders'])
})

test('searchTemplates keeps archived, connection and dialect filters', () => {
  const base = { title: '查订单', features: { tables: ['orders'], columns: [], conditions: [], joins: [], parseOk: true } }
  const items = [
    template({ ...base, id: 'ok' }),
    template({ ...base, id: 'archived', archived: true }),
    template({ ...base, id: 'other-connection', connectionId: 'c2' }),
    template({ ...base, id: 'other-dialect', dialect: 'postgresql' }),
  ]
  assert.deepEqual(searchTemplates('订单', items, 'mysql', 'c1').map(item => item.id), ['ok'])
})

test('searchKnowledge matches fuzzy multi-term queries across title, summary, text and tags', t => {
  const store = new SqlTemplateStore(temporaryDirectory(t, 'object-search-'))
  const order = store.publishKnowledge({ sourceId: 'redis', connectionId: 'a', text: 'GET user:order:1', title: '查看用户订单', tags: ['orders'] })
  const ping = store.publishKnowledge({ sourceId: 'redis', connectionId: 'a', text: 'PING', title: '探活' })

  assert.deepEqual(store.searchKnowledge('redis', 'a', 'usr ord').map(item => item.id), [order.id])
  assert.deepEqual(store.searchKnowledge('redis', 'a', '订单 GET').map(item => item.id), [order.id])
  assert.deepEqual(store.searchKnowledge('redis', 'a', 'ping').map(item => item.id), [ping.id])
  assert.deepEqual(store.searchKnowledge('redis', 'a', '不存在').map(item => item.id), [])
  assert.deepEqual(store.searchKnowledge('redis', 'a').map(item => item.id).sort(), [order.id, ping.id].sort())
  assert.deepEqual(store.searchKnowledge('kafka', 'a', 'usr').map(item => item.id), [])
})

test('Kafka topic and group listing apply fuzzy search with stable pagination metadata', async () => {
  const topics = ['orders.created', 'user.account.settings', 'payments', ...Array.from({ length: 105 }, (_, index) => `item-${String(index).padStart(3, '0')}`)]
  const groups = ['order-consumer', 'billing', 'user-sync']
  const runtime = { admin: {
    async listTopics() { return topics },
    async listGroups() { return { groups: groups.map(groupId => ({ groupId })) } },
  } }

  assert.deepEqual((await listKafkaTopics(runtime, { search: 'usr set' })).topics, ['user.account.settings'])
  assert.deepEqual((await listKafkaTopics(runtime, { search: 'ord' })).topics, ['orders.created'])
  assert.deepEqual((await listKafkaGroups(runtime, { search: 'usr' })).groups, ['user-sync'])
  assert.deepEqual((await listKafkaGroups(runtime, { search: 'ord cns' })).groups, ['order-consumer'])

  const first = await listKafkaTopics(runtime, { search: 'itm' })
  assert.equal(first.search, 'itm')
  assert.equal(first.topics.length, 100)
  assert.equal(first.nextCursor, '100')
  const second = await listKafkaTopics(runtime, { search: 'itm', cursor: first.nextCursor })
  assert.equal(second.search, 'itm')
  assert.equal(second.topics.length, 5)
  assert.equal(second.nextCursor, undefined)
})
}

// ---- query-result-frame-keep-body.test.mjs ----
{
const stub = createStub()

async function loadFrame(runtime) {
  return loadTsxModule(new URL('../../../src/client/workspace/parts/layout/query-result-frame.tsx', import.meta.url), runtime, {
    overrides: {
      '../../../dock-split-context.ts': { useDockSplit: () => ({}) },
      '../../../result-head-context.ts': { ResultCopyContext: { Provider: stub }, ResultRowDeleteContext: { Provider: stub }, moveResultTabFocus() {} },
      '../feedback/empty-state.tsx': { EmptyState: stub },
      'lucide-react': { ChevronRight: stub, Copy: stub, X: stub },
    },
  })
}

function walk(node, visit) {
  if (Array.isArray(node)) { for (const item of node) walk(item, visit); return }
  if (!node || typeof node !== 'object') return
  visit(node)
  walk(node.props?.children, visit)
}

function find(tree, predicate) {
  const hits = []
  walk(tree, node => { if (predicate(node)) hits.push(node) })
  return hits
}

test('keeps the result body mounted but hidden when the message pane is active', async () => {
  const runtime = createHookRuntime()
  const QueryResultFrame = (await loadFrame(runtime)).QueryResultFrame
  const children = { type: 'span', props: { id: 'grid' } }
  const tree = runtime.render(QueryResultFrame, { keepBody: true, pane: 'message', onPaneChange() {}, message: { type: 'span', props: { id: 'msg' } }, children })
  const [keep] = find(tree, node => node.props?.className === 'db-query-result-keep')
  assert.ok(keep, 'keepBody 必须渲染常驻容器')
  assert.equal(keep.props.hidden, true, '消息页签下结果主体只隐藏')
  assert.deepEqual(find(keep, node => !!node.props?.id).map(node => node.props.id), ['grid'], '结果主体不能被卸载')
  assert.equal(find(tree, node => node.props?.id === 'msg').length, 1, '消息内容仍要渲染')
})

test('shows the same result body when the result pane is active', async () => {
  const runtime = createHookRuntime()
  const QueryResultFrame = (await loadFrame(runtime)).QueryResultFrame
  const tree = runtime.render(QueryResultFrame, { keepBody: true, pane: 'result', onPaneChange() {}, children: { type: 'span', props: { id: 'grid' } } })
  const [keep] = find(tree, node => node.props?.className === 'db-query-result-keep')
  assert.ok(keep)
  assert.notEqual(keep.props.hidden, true, '结果页签下常驻容器必须可见')
  assert.equal(find(keep, node => node.props?.id === 'grid').length, 1)
})

test('keeps unmounting the body for callers that do not opt in', async () => {
  // 默认行为不变：其他结果区（对象页/系统页）仍按页签二选一渲染，避免多挂一份重内容。
  const runtime = createHookRuntime()
  const QueryResultFrame = (await loadFrame(runtime)).QueryResultFrame
  const tree = runtime.render(QueryResultFrame, { pane: 'message', onPaneChange() {}, message: { type: 'span', props: { id: 'msg' } }, children: { type: 'span', props: { id: 'grid' } } })
  assert.equal(find(tree, node => node.props?.className === 'db-query-result-keep').length, 0)
  assert.equal(find(tree, node => node.props?.id === 'grid').length, 0)
  assert.equal(find(tree, node => node.props?.id === 'msg').length, 1)
})
}

// ---- tab-back.test.mjs ----
{
async function loadBackHook(scope = () => undefined) {
  const runtime = createHookRuntime()
  const module = await loadTsxModule(new URL('../../../src/client/workspace/tab-back.tsx', import.meta.url), runtime, {
    overrides: { './tab-host.tsx': { useTabBackScope: scope } },
  })
  return { runtime, ...module }
}

async function loadNavigation() {
  const runtime = createHookRuntime()
  const policy = await import('../../../src/client/workspace/source/navigation-policy.ts')
  const history = await import('../../../src/client/workspace/source/tab-history.ts')
  const module = await loadTsxModule(new URL('../../../src/client/workspace/source/workspace-navigation.ts', import.meta.url), runtime, {
    overrides: { './navigation-policy.ts': policy, './tab-history.ts': history },
  })
  const navigation = runtime.render(module.useWorkspaceNavigation)
  return { navigation, history }
}

test('remounting a back button preserves its origin until consumed', async () => {
  const { navigation: nav } = await loadNavigation()
  nav.open({ id: 'source' })
  nav.open({ id: 'target' })
  const scope = () => ({ tabId: 'target', back: nav.backController })
  const first = await loadBackHook(scope)
  assert.equal(first.runtime.render(first.TabBackButton, {}).props.disabled, false)
  first.runtime.unmount()
  const second = await loadBackHook(scope)
  const button = second.runtime.render(second.TabBackButton, {})
  assert.equal(button.props.disabled, false)
  button.props.onClick({ preventDefault() {}, stopPropagation() {} })
  assert.equal(nav.currentActive(), 'source')
  assert.equal(second.runtime.render(second.TabBackButton, {}).props.disabled, true)
})

test('command creation keeps distinct drafts and sequences for same-name connections', async () => {
  const { navigation: nav } = await loadNavigation()
  const runtime = createHookRuntime()
  const { createCommandQueryTab } = await loadTsxModule(new URL('../../../src/client/workspace/source/source-workspace.tsx', import.meta.url), runtime, {
    overrides: {
      './object-list.ts': await import('../../../src/client/workspace/source/object-list.ts'),
      '../../../shared/workbench-tabs.ts': await import('../../../src/shared/workbench-tabs.ts'),
    },
  })
  const a = createCommandQueryTab(nav, { id: 'a', name: 'cache' }, 'PING')
  const b = createCommandQueryTab(nav, { id: 'b', name: 'cache' }, 'INFO', () => 'cache')
  assert.notEqual(a.id, b.id)
  assert.deepEqual([a.sequence, b.sequence], [1, 2])
  assert.deepEqual(b.target, { connectionId: 'b', schema: '' })
  assert.equal(nav.readDraft(a.id), 'PING')
  assert.equal(nav.readDraft(b.id), 'INFO')
  assert.equal(nav.currentActive(), b.id)
})

for (const protectedId of ['source', 'duplicate', 'closed']) {
  test('merge acknowledgement preserves local work when ' + protectedId + ' changes while loading', async () => {
    const { navigation } = await loadNavigation()
    const runtime = createHookRuntime()
    const { useSqlWorkbenchTools } = await loadTsxModule(new URL('../../../src/client/sql/workspace-bindings.tsx', import.meta.url), runtime)
    const reply = Promise.withResolvers()
    const tools = runtime.render(useSqlWorkbenchTools, {
      navigation, connections: [], hostFor: () => ({ templates: () => reply.promise }), showHint() {},
    })
    for (const id of ['source', 'duplicate']) {
      navigation.open({ id, kind: 'sql', target: { connectionId: 'a', schema: 'app' }, binding: { entryId: id } })
      navigation.writeDraft(id, id)
    }
    const loading = tools.rebindMerged('a', 'source', 'duplicate')
    if (protectedId === 'closed') navigation.close('source')
    else navigation.patchTab(protectedId, { dirty: true })
    reply.resolve({ id: 'duplicate', originalSql: 'merged', version: 2, title: 'result' })
    await loading
    assert.equal(navigation.readDraft('duplicate'), 'duplicate')
    assert.equal(navigation.readDraft('source'), protectedId === 'closed' ? '' : 'source')
    assert.equal(navigation.runtimeMap.current.has('source'), protectedId !== 'closed')
  })
}

test('manual switches preserve the latest page origin and back consumes it once', async () => {
  const { navigation: nav } = await loadNavigation()
  nav.open({ id: 'a' })
  nav.open({ id: 'b' })
  nav.open({ id: 'target' })
  nav.activateFromPage('target', 'a')
  nav.setActive('b')
  nav.setActive('target')
  assert.equal(await nav.back('target'), true)
  assert.equal(nav.currentActive(), 'a')
  assert.equal(await nav.back('target'), false)
})

test('tab back falls back to origin tab and clearing origin when source closes', async () => {
  const { navigation } = await loadNavigation()
  navigation.open({ id: 'source', kind: 'sql' })
  navigation.open({ id: 'target', kind: 'object' }, { fromTabId: 'source' })
  assert.equal(navigation.currentActive(), 'target')
  assert.equal(await navigation.back('target'), true)
  assert.equal(navigation.currentActive(), 'source')
  assert.equal(navigation.backController.snapshot('target'), undefined)
  navigation.activateFromPage('target', 'source')
  assert.equal(navigation.currentActive(), 'target')
  navigation.close('source')
  assert.equal(navigation.backController.snapshot('target'), undefined)
  assert.equal(await navigation.back('target'), false)
})

test('tab back button renders null outside tab context', async () => {
  let scope
  const { runtime, TabBackButton } = await loadBackHook(() => scope)
  scope = undefined
  assert.equal(runtime.render(TabBackButton, {}), null)
})

test('tab back button reflects availability and invokes back once', async () => {
  const calls = []
  let snapshot = { tabId: 'source', label: '字段' }
  const controller = {
    back: tabId => { calls.push(tabId); return Promise.resolve(true) },
    subscribeBack: () => () => {},
    snapshot: () => snapshot,
  }
  const scope = { tabId: 'tab-1', back: controller }
  const { runtime, TabBackButton } = await loadBackHook(() => scope)
  let tree = runtime.render(TabBackButton, { className: 'extra' })
  assert.equal(tree.type, 'button')
  assert.equal(tree.props['aria-label'], '返回上一页')
  assert.equal(tree.props.className, 'db-tab-back extra')
  assert.equal(tree.props.disabled, false)
  assert.equal(tree.props.title, '返回：字段')
  let prevented = false
  let stopped = false
  tree.props.onClick({ preventDefault() { prevented = true }, stopPropagation() { stopped = true } })
  assert.deepEqual(calls, ['tab-1'])
  assert.equal(prevented, true)
  assert.equal(stopped, true)
  snapshot = undefined
  tree = runtime.render(TabBackButton, {})
  assert.equal(tree.props.disabled, true)
  assert.equal(tree.props.title, '返回上一页')
})
}

// ---- tab-host.test.mjs ----
{
async function loadTabHost(runtime) {
  const policy = await import('../../../src/client/workspace/source/navigation-policy.ts')
  return loadTsxModule(new URL('../../../src/client/workspace/tab-host.tsx', import.meta.url), runtime, {
    overrides: { './source/navigation-policy.ts': policy },
  })
}

test('hidden tabs stay mounted within budget and only the active tab is visible; overflow evicts cold tabs', async () => {
  const navRuntime = createHookRuntime()
  const policy = await import('../../../src/client/workspace/source/navigation-policy.ts')
  const history = await import('../../../src/client/workspace/source/tab-history.ts')
  const navMod = await loadTsxModule(new URL('../../../src/client/workspace/source/workspace-navigation.ts', import.meta.url), navRuntime, {
    overrides: { './navigation-policy.ts': policy, './tab-history.ts': history },
  })
  const nav = navRuntime.render(navMod.useWorkspaceNavigation)
  const tabs = Array.from({ length: 22 }, (_, index) => ({ id: `t${index}`, kind: 'sql', name: `q${index}` }))
  const runtimeMap = new Map(tabs.map(tab => [tab.id, { memory: new Map(), usage: new Map(), touched: 0 }]))
  const navigation = {
    ...nav,
    runtimeFor: id => runtimeMap.get(id),
    runtimeMap: { current: runtimeMap },
    subscribeBudget: () => () => {},
    touch: () => {},
    notifyBudget: () => {},
  }
  const hostRuntime = createHookRuntime()
  const host = await loadTabHost(hostRuntime)
  let tree = hostRuntime.render(host.TabHost, { tabs, active: 't0', navigation, renderTab: (tab, visible) => ({ type: 'pane', props: { id: tab.id, visible } }) })
  let slots = tree.props.children
  assert.equal(slots.length, host.TAB_MOUNT_LIMIT, '初始最多挂载 20 项')
  assert.equal(slots[0].props.visible, true)
  assert.ok(!slots.some(slot => slot.props.visible && slot.props.tab.id !== 't0'), '预算内只有 active 可见')
  // 打开第 23 个页签并激活：旧 cold 页签被后台卸载，新 active 一定挂载。
  const nextTabs = [...tabs, { id: 't22', kind: 'sql', name: 'q22' }]
  tree = hostRuntime.render(host.TabHost, { tabs: nextTabs, active: 't22', navigation, renderTab: (tab, visible) => ({ type: 'pane', props: { id: tab.id, visible } }) })
  tree = hostRuntime.render(host.TabHost, { tabs: nextTabs, active: 't22', navigation, renderTab: (tab, visible) => ({ type: 'pane', props: { id: tab.id, visible } }) })
  const ids = tree.props.children.map(slot => slot.props.tab.id)
  assert.ok(ids.includes('t22'), '新 active 必须立即重挂')
  assert.ok(ids.length <= host.TAB_MOUNT_LIMIT, `挂载数不得超过预算：${ids.length}`)
  assert.equal(tree.props.children.find(slot => slot.props.tab.id === 't22').props.visible, true)
})

test('tab error boundary isolates a failing slot and recovers when resetKey changes', async () => {
  const runtime = createHookRuntime()
  const tabHost = await loadTabHost(runtime)
  const boundary = new tabHost.TabErrorBoundary({ children: 'pane', resetKey: 'a' })
  assert.equal(boundary.state.error, undefined)
  boundary.state = tabHost.TabErrorBoundary.getDerivedStateFromError(new Error('boom'))
  const fallback = boundary.render()
  assert.match(fallback.props.children[0].props.children.join(''), /此页签渲染出错：boom/)
  boundary.setState({ error: undefined })
  assert.equal(boundary.render(), 'pane')
})
}
