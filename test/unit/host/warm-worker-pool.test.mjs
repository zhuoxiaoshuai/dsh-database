import test from 'node:test'
import assert from 'node:assert/strict'
import { WarmWorkerPool } from '../../../src/host/warm-worker-pool.ts'

/** 只实现池会用到的 worker 表面：on/off/unref/terminate。 */
class FakeWorker {
  constructor(label) {
    this.label = label
    this.listeners = new Map()
    this.terminated = false
    this.unrefCalled = false
  }

  on(event, listener) {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set())
    this.listeners.get(event).add(listener)
    return this
  }

  off(event, listener) {
    this.listeners.get(event)?.delete(listener)
    return this
  }

  emit(event, ...args) {
    for (const listener of [...(this.listeners.get(event) || [])]) listener(...args)
  }

  unref() {
    this.unrefCalled = true
    return this
  }

  terminate() {
    this.terminated = true
    this.emit('exit', 0)
    return Promise.resolve(0)
  }
}

const url = new URL('../../fixtures/database-worker.mjs', import.meta.url)

function factory(workers) {
  return () => {
    const worker = new FakeWorker(`worker-${workers.length + 1}`)
    workers.push(worker)
    return worker
  }
}

test('should reuse one idle worker when it was warmed and not initialized', async () => {
  const workers = []
  const pool = new WarmWorkerPool(factory(workers), { enabled: true, idleMs: 60_000 })
  pool.warm(url)
  assert.equal(pool.size, 1)
  const worker = pool.acquire(url)
  assert.equal(worker, workers[0])
  assert.equal(pool.size, 0)
  assert.equal(workers.length, 1, '复用不应新建 worker')
  assert.equal(worker.unrefCalled, true, '空闲实例应 unref，避免阻止宿主退出')
  await pool.dispose()
})

test('should create a fresh worker when the idle one already exited', async () => {
  const workers = []
  const pool = new WarmWorkerPool(factory(workers), { enabled: true })
  pool.warm(url)
  workers[0].emit('exit', 1)
  assert.equal(pool.size, 0, '僵尸实例应被移出池')
  const worker = pool.acquire(url)
  assert.notEqual(worker, workers[0])
  assert.equal(workers.length, 2)
  await pool.dispose()
})

test('should drop an idle worker when it crashes before reuse', async () => {
  const workers = []
  const pool = new WarmWorkerPool(factory(workers), { enabled: true })
  pool.warm(url)
  workers[0].emit('error', new Error('boom'))
  assert.equal(pool.size, 0)
  const worker = pool.acquire(url)
  assert.equal(worker, workers[1])
  await pool.dispose()
})

test('should not warm anything when the pool is disabled', async () => {
  const workers = []
  const pool = new WarmWorkerPool(factory(workers), { enabled: false })
  pool.warm(url)
  assert.equal(pool.size, 0)
  assert.equal(workers.length, 0)
  const worker = pool.acquire(url)
  assert.equal(worker, workers[0])
  await pool.dispose()
})

test('should respect maxIdle when warming repeatedly', async () => {
  const workers = []
  const pool = new WarmWorkerPool(factory(workers), { enabled: true, maxIdle: 1 })
  pool.warm(url)
  pool.warm(url)
  assert.equal(pool.size, 1)
  assert.equal(workers.length, 1)
  await pool.dispose()
})

test('should terminate every idle worker on dispose', async () => {
  const workers = []
  const pool = new WarmWorkerPool(factory(workers), { enabled: true, maxIdle: 3 })
  pool.warm(url)
  pool.warm(url)
  await pool.dispose()
  assert.equal(pool.size, 0)
  assert.deepEqual(workers.map(item => item.terminated), [true, true])
})

test('should expire idle workers after idleMs', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const workers = []
  const pool = new WarmWorkerPool(factory(workers), { enabled: true, idleMs: 5_000 })
  pool.warm(url)
  assert.equal(pool.size, 1)
  t.mock.timers.tick(5_000)
  assert.equal(pool.size, 0)
  assert.equal(workers[0].terminated, true)
  await pool.dispose()
})

test('should ignore a worker the factory fails to create during warm', async () => {
  let calls = 0
  const pool = new WarmWorkerPool(() => {
    calls += 1
    throw new Error('spawn failed')
  }, { enabled: true })
  pool.warm(url)
  assert.equal(pool.size, 0)
  assert.equal(calls, 1)
  await pool.dispose()
})
