import test from 'node:test'
import assert from 'node:assert/strict'
import { registerNavigationGuard, allowNavigation } from '../../../src/client/workspace/parts/navigation-guard.ts'
import { createWorkspaceSync } from '../../../src/client/workspace/shell/workspace-sync.ts'

class FakeClock {
  time = 0
  #seq = 0
  #tasks = new Map()
  now() { return this.time }
  setTimeout(run, ms) { const id = ++this.#seq; this.#tasks.set(id, { at: this.time + ms, run }); return id }
  clearTimeout(id) { this.#tasks.delete(id) }
  async advance(ms) {
    const target = this.time + ms
    while (true) {
      let next
      for (const [id, task] of this.#tasks) if (task.at <= target && (!next || task.at < next.task.at)) next = { id, task }
      if (!next) break
      this.#tasks.delete(next.id)
      this.time = next.task.at
      next.task.run()
      await new Promise(resolve => setTimeout(resolve, 0))
    }
    this.time = target
  }
}

function fixture(overrides = {}) {
  const clock = new FakeClock()
  let revision = 0
  let snapshots = 0
  let receipts = 0
  const sync = createWorkspaceSync({
    clock,
    alive: () => true,
    mutation: () => 0,
    applySnapshot: () => { snapshots += 1 },
    applyReceipt: () => { receipts += 1 },
    hasOperations: () => false,
    onError: () => {},
    isHidden: () => false,
    bridge: {
      listWorkspace: async () => ({ revision, connections: [] }),
      connectionState: async () => ({ connection: { id: 'c', name: 'c', dialect: 'mysql', environment: 'sit', database: 'db', version: '', live: false, lifecycle: { status: 'running' } } }),
    },
    ...overrides,
  })
  return { sync, clock, snapshots: () => snapshots, receipts: () => receipts, bumpRevision: () => { revision += 1 } }
}

test('deleting one connection checks only its own dirty editors', async () => {
  const calls = []
  const removeA = registerNavigationGuard('page-a', () => { calls.push('a'); return false }, 'a')
  const removeB = registerNavigationGuard('page-b', () => { calls.push('b'); return true }, 'b')
  try {
    assert.equal(await allowNavigation({ connectionId: 'a' }, 'switch-connection'), true)
    assert.deepEqual(calls, [])
    assert.equal(await allowNavigation({ connectionId: 'b' }), true)
    assert.deepEqual(calls, ['b'])
    assert.equal(await allowNavigation({ connectionId: 'a' }), false)
    assert.deepEqual(calls, ['b', 'a'])
  } finally { removeA(); removeB() }
})

test('guard replacement and cleanup cannot unregister the newer guard', async () => {
  const old = registerNavigationGuard('page', () => false, 'a')
  const current = registerNavigationGuard('page', () => true, 'a')
  try {
    old()
    assert.equal(await allowNavigation({ connectionId: 'a' }), true)
  } finally { current() }
})

test('start loads once, dirty keeps a 400ms active window, idle settles to 4s', async () => {
  const f = fixture()
  f.sync.start()
  await f.clock.advance(0)
  assert.equal(f.snapshots(), 1, 'start 应只做一次全量')

  f.bumpRevision()
  f.sync.markDirty()
  await f.clock.advance(400)
  assert.equal(f.snapshots(), 2, '动作后 400ms 内应补一次')

  // 同一 revision 不重复应用。
  await f.clock.advance(4000)
  assert.equal(f.snapshots(), 2, '空闲轮询在 revision 未变时不该重复应用')
})

test('follow polls with backoff and stops after 4 attempts', async () => {
  const f = fixture()
  f.sync.start()
  await f.clock.advance(0)
  f.sync.follow('c')
  await f.clock.advance(8000)
  assert.equal(f.receipts(), 4, `跟随次数 ${f.receipts()}，应封顶 4 次`)
})

test('hidden tab does not poll the workspace', async () => {
  const f = fixture({ isHidden: () => true })
  f.sync.start()
  await f.clock.advance(0)
  assert.equal(f.snapshots(), 0, '隐藏页签不应拉取快照')
})
