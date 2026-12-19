import test from 'node:test'
import assert from 'node:assert/strict'
import { createHookRuntime, loadTsxModule } from '../../support/tsx-harness.mjs'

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

test('tab back hook keeps history across cold unmount and remount without losing restore', async () => {
  const { navigation } = await loadNavigation()
  navigation.open({ id: 'tab-1', kind: 'sql' })
  navBackController(navigation).register('tab-1', 'page', () => true)
  const first = await loadBackHook()
  const restore = () => true
  first.runtime.render(first.useTabBackLocation, 'page', { key: 'a', data: 'a' }, restore, { tabId: 'tab-1', controller: navBackController(navigation) })
  first.runtime.render(first.useTabBackLocation, 'page', { key: 'b', data: 'b' }, restore, { tabId: 'tab-1', controller: navBackController(navigation) })
  assert.match(navigation.backController.snapshot('tab-1'), /:1:0$/)
  first.runtime.unmount()
  // 冷卸载后历史保留，只是没有可执行 handler；重新挂载后从当前基线继续。
  assert.match(navigation.backController.snapshot('tab-1'), /:0:0$/)
  const second = await loadBackHook()
  let current = 'b'
  second.runtime.render(second.useTabBackLocation, 'page', { key: current, data: current }, data => {
    current = String(data)
    return true
  }, { tabId: 'tab-1', controller: navBackController(navigation) })
  assert.match(navigation.backController.snapshot('tab-1'), /:1:0$/)
  const pending = navigation.back('tab-1')
  second.runtime.render(second.useTabBackLocation, 'page', { key: current, data: current }, data => {
    current = String(data)
    return true
  }, { tabId: 'tab-1', controller: navBackController(navigation) })
  assert.equal(await pending, true)
  assert.equal(current, 'a')
  assert.match(navigation.backController.snapshot('tab-1'), /:0:0$/)
})

function navBackController(navigation) {
  return navigation.backController
}

test('tab back restores provider state and consumes pending without adding history', async () => {
  const { navigation } = await loadNavigation()
  navigation.open({ id: 'tab-1', kind: 'sql' })
  const { runtime, useTabBackLocation } = await loadBackHook()
  let current = 'list'
  const options = { tabId: 'tab-1', controller: navigation.backController }
  const snap = value => ({ key: value, data: value, label: value })
  const restore = data => { current = String(data); return true }
  runtime.render(useTabBackLocation, 'view', snap(current), restore, options)
  runtime.render(useTabBackLocation, 'view', snap('detail'), restore, options)
  assert.match(navigation.backController.snapshot('tab-1'), /:1:0$/)
  const pending = navigation.back('tab-1')
  runtime.render(useTabBackLocation, 'view', snap(current), restore, options)
  assert.equal(await pending, true)
  assert.equal(current, 'list')
  assert.match(navigation.backController.snapshot('tab-1'), /:0:0$/)
})

test('tab back falls back to origin tab and clearing origin when source closes', async () => {
  const { navigation } = await loadNavigation()
  navigation.open({ id: 'source', kind: 'sql' })
  navigation.open({ id: 'target', kind: 'object' }, { fromTabId: 'source' })
  assert.equal(navigation.currentActive(), 'target')
  assert.equal(await navigation.back('target'), true)
  assert.equal(navigation.currentActive(), 'source')
  assert.match(navigation.backController.snapshot('target'), /:0:0$/)
  navigation.activateFromPage('target', 'source')
  assert.equal(navigation.currentActive(), 'target')
  navigation.close('source')
  assert.match(navigation.backController.snapshot('target'), /:0:0$/)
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
  let snapshot = '3:1:0'
  const controller = {
    back: tabId => { calls.push(tabId); return Promise.resolve(true) },
    subscribeBack: () => () => {},
    snapshot: () => snapshot,
    title: () => '返回：字段',
  }
  const scope = { tabId: 'tab-1', back: controller }
  const { runtime, TabBackButton } = await loadBackHook(() => scope)
  let tree = runtime.render(TabBackButton, { className: 'extra' })
  assert.equal(tree.type, 'button')
  assert.equal(tree.props['aria-label'], '返回上一页')
  assert.equal(tree.props.className, 'db-tab-back extra')
  assert.equal(tree.props.disabled, false)
  let prevented = false
  let stopped = false
  tree.props.onClick({ preventDefault() { prevented = true }, stopPropagation() { stopped = true } })
  assert.deepEqual(calls, ['tab-1'])
  assert.equal(prevented, true)
  assert.equal(stopped, true)
  snapshot = '4:0:0'
  tree = runtime.render(TabBackButton, {})
  assert.equal(tree.props.disabled, true)
  assert.equal(tree.props.title, '返回：字段')
})