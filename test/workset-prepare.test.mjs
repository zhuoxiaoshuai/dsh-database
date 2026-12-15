/**
 * A3 工作集能力（数据库侧）· 第二段：准备与预热。
 *
 * 断言口径（方案 §6.2）：
 * - 未开启预热时零远端派发；
 * - 每次方案最多 8 个对象、同时最多 2 个目标、同连接串行；
 * - 同修订重复确认不重复预热；
 * - 新修订会取消旧任务，旧结果不能覆盖现状；
 * - 单表失败不阻塞其它表，离线目标不派发。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createControlledService, connectionOf } from './helpers/ai-tool-harness.mjs'
import { WorksetPreparer } from '../src/host/workset-prepare.ts'

const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

function serviceOf({ connections, catalog } = {}) {
  return createControlledService({
    connections: connections ?? [connectionOf({ id: 'sql-a', name: '订单库', generation: 'gen-a', database: 'order_db' })],
    catalog,
  })
}

const warms = control => control.dispatch.filter(record => record.method === 'executeCatalogTool')

test('should not touch the database when warm is off', async () => {
  const control = serviceOf()
  const preparer = new WorksetPreparer(control.service)

  const result = await preparer.prepare({ sessionId: 's1', revision: 1, targets: [{ id: 'sql-a', tables: ['orders'] }] })

  assert.equal(result.results[0].status, 'ready')
  assert.equal(result.results[0].remote, 'not-attempted')
  assert.deepEqual(control.dispatch, [], '未开启预热时不得登录或读取元数据')
  preparer.dispose()
})

test('should warm at most eight tables per plan', async () => {
  const control = serviceOf()
  const preparer = new WorksetPreparer(control.service)
  const tables = Array.from({ length: 10 }, (_, i) => `t${i}`)

  const result = await preparer.prepare({ sessionId: 's1', revision: 1, warm: true, targets: [{ id: 'sql-a', tables }] })

  assert.equal(warms(control).length, 8)
  assert.equal(result.results[0].warmed, 8)
  assert.equal(result.results[0].skipped, 2)
  assert.equal(result.results[0].reason, 'OBJECT_BUDGET_EXHAUSTED')
  assert.equal(result.results[0].status, 'partial', '被预算截断不能报告为完整就绪')
  assert.deepEqual(result.budget, { maxObjects: 8, concurrency: 2, perConnection: 1 })
  preparer.dispose()
})

test('should run at most two targets in parallel', async () => {
  let active = 0
  let peak = 0
  const control = serviceOf({
    connections: [
      connectionOf({ id: 'sql-a', name: 'A', generation: 'gen-a' }),
      connectionOf({ id: 'sql-b', name: 'B', generation: 'gen-b' }),
      connectionOf({ id: 'sql-c', name: 'C', generation: 'gen-c' }),
    ],
    catalog: async () => {
      active += 1
      peak = Math.max(peak, active)
      await delay(20)
      active -= 1
      return { items: [] }
    },
  })
  const preparer = new WorksetPreparer(control.service)

  const result = await preparer.prepare({
    sessionId: 's1',
    revision: 1,
    warm: true,
    targets: [
      { id: 'sql-a', tables: ['a'] },
      { id: 'sql-b', tables: ['b'] },
      { id: 'sql-c', tables: ['c'] },
    ],
  })

  assert.equal(peak, 2, '并发上限为 2')
  assert.equal(result.results.length, 3)
  assert.deepEqual(result.results.map(item => item.status), ['ready', 'ready', 'ready'])
  preparer.dispose()
})

test('should serialize warms on the same connection', async () => {
  let active = 0
  let peak = 0
  const control = serviceOf({
    catalog: async () => {
      active += 1
      peak = Math.max(peak, active)
      await delay(15)
      active -= 1
      return { items: [] }
    },
  })
  const preparer = new WorksetPreparer(control.service)

  await preparer.prepare({
    sessionId: 's1',
    revision: 1,
    warm: true,
    targets: [
      { id: 'sql-a', tables: ['a'] },
      { id: 'sql-a', tables: ['b'] },
    ],
  })

  assert.equal(peak, 1, '同一连接的对象必须串行准备')
  preparer.dispose()
})

test('should reuse the same revision instead of warming twice', async () => {
  const control = serviceOf()
  const preparer = new WorksetPreparer(control.service)
  const input = { sessionId: 's1', revision: 7, warm: true, targets: [{ id: 'sql-a', tables: ['orders'] }] }

  const first = await preparer.prepare(input)
  const second = await preparer.prepare(input)

  assert.equal(first.reused, false)
  assert.equal(second.reused, true)
  assert.equal(warms(control).length, 1, '同修订重复确认不得重复预热')
  preparer.dispose()
})

test('should cancel the old revision when a new one is confirmed', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  let calls = 0
  const control = serviceOf({
    catalog: async () => {
      calls += 1
      await gate
      return { items: [] }
    },
  })
  const preparer = new WorksetPreparer(control.service)

  const first = preparer.prepare({ sessionId: 's1', revision: 1, warm: true, targets: [{ id: 'sql-a', tables: ['a', 'b'] }] })
  // 同连接串行会经过一段微任务链，等第一张表真正派发后再换版。
  await delay(5)
  assert.equal(calls, 1, '第一张表已派发')
  const second = preparer.prepare({ sessionId: 's1', revision: 2, warm: true, targets: [{ id: 'sql-a', tables: ['c'] }] })
  release()
  const [oldResult, newResult] = await Promise.all([first, second])

  assert.equal(oldResult.results[0].status, 'cancelled')
  assert.equal(newResult.results[0].status, 'ready')
  assert.equal(newResult.results[0].warmed, 1)
  assert.equal(calls, 2, '旧修订的第二张表不得再派发')
  preparer.dispose()
})

test('should mark offline targets without dispatching', async () => {
  const control = serviceOf({ connections: [{ ...connectionOf({ id: 'sql-a', generation: 'gen-a' }), live: false }] })
  const preparer = new WorksetPreparer(control.service)

  const result = await preparer.prepare({ sessionId: 's1', revision: 1, warm: true, targets: [{ id: 'sql-a', tables: ['orders'] }] })

  assert.equal(result.results[0].status, 'offline')
  assert.deepEqual(control.dispatch, [])
  preparer.dispose()
})

test('should keep a single table failure from blocking the others', async () => {
  const control = serviceOf({
    catalog: async input => {
      if (input.table === 'bad') throw new Error('表不存在。')
      return { items: [] }
    },
  })
  const preparer = new WorksetPreparer(control.service)

  const result = await preparer.prepare({ sessionId: 's1', revision: 1, warm: true, targets: [{ id: 'sql-a', tables: ['ok', 'bad'] }] })

  assert.equal(result.results[0].status, 'partial')
  assert.equal(result.results[0].warmed, 1)
  assert.deepEqual(result.results[0].errors, [{ table: 'bad', message: '表不存在。' }])
  preparer.dispose()
})

test('should not reuse a prepared result after the connection reconnects', async () => {
  const control = serviceOf()
  const preparer = new WorksetPreparer(control.service)
  const input = { sessionId: 's1', revision: 5, warm: true, targets: [{ id: 'sql-a', tables: ['orders'] }] }

  await preparer.prepare(input)
  control.connections[0] = { ...control.connections[0], generation: 'gen-a2' }
  const second = await preparer.prepare(input)

  assert.equal(second.reused, false, '重连后同修订也不能复用旧结果')
  assert.equal(warms(control).length, 2)
  preparer.dispose()
})

test('should not let an older revision cancel a newer one', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  const control = serviceOf({ catalog: async () => { await gate; return { items: [] } } })
  const preparer = new WorksetPreparer(control.service)

  const newer = preparer.prepare({ sessionId: 's1', revision: 3, warm: true, targets: [{ id: 'sql-a', tables: ['a'] }] })
  await delay(5)
  const older = await preparer.prepare({ sessionId: 's1', revision: 2, warm: true, targets: [{ id: 'sql-a', tables: ['b'] }] })

  assert.equal(older.stale, true)
  assert.equal(older.results[0].status, 'cancelled')
  release()
  const result = await newer
  assert.equal(result.results[0].status, 'ready', '新修订不能被旧修订取消')
  preparer.dispose()
})

test('should stop dispatching queued tables when the caller cancels', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  let calls = 0
  const control = serviceOf({ catalog: async () => { calls += 1; await gate; return { items: [] } } })
  const preparer = new WorksetPreparer(control.service)
  const controller = new AbortController()

  const pending = preparer.prepare({ sessionId: 's1', revision: 1, warm: true, targets: [{ id: 'sql-a', tables: ['a', 'b'] }] }, controller.signal)
  await delay(5)
  controller.abort()
  release()
  const result = await pending

  assert.equal(result.results[0].status, 'cancelled')
  assert.equal(calls, 1, '取消后排队中的表不得再派发')
  preparer.dispose()
})

test('should cancel the warm when the connection generation changes', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  let calls = 0
  const control = serviceOf({ catalog: async () => { calls += 1; await gate; return { items: [] } } })
  const preparer = new WorksetPreparer(control.service)

  const pending = preparer.prepare({ sessionId: 's1', revision: 1, warm: true, targets: [{ id: 'sql-a', tables: ['a', 'b'] }] })
  await delay(5)
  control.connections[0] = { ...control.connections[0], generation: 'gen-a2' }
  release()
  const result = await pending

  assert.equal(result.results[0].status, 'cancelled')
  assert.equal(calls, 1, '换代后旧任务不得继续派发')
  preparer.dispose()
})

test('should report budget exhaustion on the second target', async () => {
  const control = serviceOf({
    connections: [
      connectionOf({ id: 'sql-a', name: 'A', generation: 'gen-a' }),
      connectionOf({ id: 'sql-b', name: 'B', generation: 'gen-b' }),
    ],
  })
  const preparer = new WorksetPreparer(control.service)
  const tables = Array.from({ length: 8 }, (_, i) => `t${i}`)

  const result = await preparer.prepare({
    sessionId: 's1', revision: 1, warm: true,
    targets: [{ id: 'sql-a', tables }, { id: 'sql-b', tables: ['x'] }],
  })

  const [a, b] = result.results
  assert.equal(a.status, 'ready')
  assert.equal(a.warmed, 8)
  assert.equal(b.status, 'partial')
  assert.equal(b.warmed, 0)
  assert.equal(b.skipped, 1)
  assert.equal(b.reason, 'OBJECT_BUDGET_EXHAUSTED')
  assert.equal(b.remote, 'not-attempted', '没有预热的目标不得报 verified')
  preparer.dispose()
})

test('should use the connection default schema when the plan omits it', async () => {
  const control = serviceOf()
  const preparer = new WorksetPreparer(control.service)

  await preparer.prepare({ sessionId: 's1', revision: 1, warm: true, targets: [{ id: 'sql-a', tables: ['orders'] }] })

  assert.equal(warms(control)[0].input.schema, 'order_db')
  preparer.dispose()
})
