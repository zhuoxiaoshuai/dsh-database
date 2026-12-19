import test from 'node:test'
import assert from 'node:assert/strict'
import { createHookRuntime, loadTsxModule } from '../../../../test/support/tsx-harness.mjs'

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
