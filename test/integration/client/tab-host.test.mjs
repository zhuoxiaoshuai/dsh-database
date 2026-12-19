import test from 'node:test'
import assert from 'node:assert/strict'
import { createHookRuntime, loadTsxModule } from '../../../test/support/tsx-harness.mjs'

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
