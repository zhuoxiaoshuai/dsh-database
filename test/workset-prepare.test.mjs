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
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createControlledService, connectionOf } from './helpers/ai-tool-harness.mjs'
import { connectionInput, temporaryDirectory } from './helpers.mjs'
import { ConnectionService } from '../src/host/connection-service.ts'
import { ExecutionStore } from '../src/host/execution-store.ts'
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

test('should reuse the shared dialect default schema instead of hardcoding MySQL', async () => {
  const control = serviceOf({
    connections: [connectionOf({ id: 'ora-a', name: 'Oracle', dialect: 'oracle', generation: 'gen-o', database: 'ORCL_SERVICE', settings: { username: 'SCOTT', database: 'ORCL_SERVICE', environment: 'sit' } })],
  })
  const preparer = new WorksetPreparer(control.service)

  await preparer.prepare({ sessionId: 's1', revision: 1, warm: true, targets: [{ id: 'ora-a', tables: ['EMP'] }] })

  assert.equal(warms(control)[0].input.schema, 'SCOTT', 'Oracle 的默认 schema 是登录用户')
  preparer.dispose()
})

test('should cancel a single-table warm when the generation changes during the wait', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  const control = serviceOf({
    catalog: async () => {
      // 等待期间连接重连：最后一张表的执行返回后必须再查代次。
      control.connections[0] = { ...control.connections[0], generation: 'gen-a2' }
      await gate
      return { items: [] }
    },
  })
  const preparer = new WorksetPreparer(control.service)

  const pending = preparer.prepare({ sessionId: 's1', revision: 1, warm: true, targets: [{ id: 'sql-a', tables: ['orders'] }] })
  await delay(5)
  release()
  const result = await pending

  assert.equal(result.results[0].status, 'cancelled', '单表期间换代不能报告 ready')
  assert.notEqual(result.results[0].remote, 'verified')
  preparer.dispose()
})

test('should cancel the warm when the last table wait sees a new generation', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  let calls = 0
  const control = serviceOf({
    catalog: async () => {
      calls += 1
      if (calls === 2) control.connections[0] = { ...control.connections[0], generation: 'gen-a2' }
      await gate
      return { items: [] }
    },
  })
  const preparer = new WorksetPreparer(control.service)

  const pending = preparer.prepare({ sessionId: 's1', revision: 1, warm: true, targets: [{ id: 'sql-a', tables: ['a', 'b'] }] })
  await delay(10)
  release()
  const result = await pending

  assert.equal(result.results[0].status, 'cancelled', '最后一张表等待期间换代必须在汇总前发现')
  assert.notEqual(result.results[0].remote, 'verified')
  preparer.dispose()
})

test('should not reuse a cancelled result for the same revision', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  const control = serviceOf({ catalog: async () => { await gate; return { items: [] } } })
  const preparer = new WorksetPreparer(control.service)
  const input = { sessionId: 's1', revision: 4, warm: true, targets: [{ id: 'sql-a', tables: ['orders'] }] }
  const controller = new AbortController()

  const pending = preparer.prepare(input, controller.signal)
  await delay(5)
  controller.abort()
  release()
  const cancelled = await pending
  assert.equal(cancelled.results[0].status, 'cancelled')

  const second = await preparer.prepare(input)
  assert.equal(second.reused, false, '已取消的结果不得命中复用')
  assert.equal(second.results[0].status, 'ready')
  assert.equal(warms(control).length, 2)
  preparer.dispose()
})

test('should keep the cache when an unrelated connection reconnects', async () => {
  const control = serviceOf({
    connections: [
      connectionOf({ id: 'sql-a', name: 'A', generation: 'gen-a' }),
      connectionOf({ id: 'sql-b', name: 'B', generation: 'gen-b' }),
    ],
  })
  const preparer = new WorksetPreparer(control.service)
  const input = { sessionId: 's1', revision: 6, warm: true, targets: [{ id: 'sql-a', tables: ['orders'] }] }

  await preparer.prepare(input)
  // sql-b 不在方案里：它的重连不应让 sql-a 的结果失效。
  control.connections[1] = { ...control.connections[1], generation: 'gen-b2' }
  const second = await preparer.prepare(input)

  assert.equal(second.reused, true)
  assert.equal(warms(control).length, 1)
  preparer.dispose()
})

test('should let a foreground catalog read run alongside a warm of the same object', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  const control = serviceOf({ catalog: async () => { await delay(10); await gate; return { items: [] } } })
  const preparer = new WorksetPreparer(control.service)

  const warm = preparer.prepare({ sessionId: 's1', revision: 1, warm: true, targets: [{ id: 'sql-a', tables: ['orders'] }] })
  const foreground = control.service.executeCatalogTool('conversation-a', 'sql-a', 'gen-a', { kind: 'table', schema: 'order_db', table: 'orders' })
  release()
  const [warmResult, foregroundResult] = await Promise.all([warm, foreground])

  assert.equal(warmResult.results[0].status, 'ready')
  assert.equal(foregroundResult.ok === false, false, '前台读取不能被预热影响')
  assert.equal(warms(control).length, 2, '两次读取都要真实派发')
  preparer.dispose()
})

/**
 * F6-05 预热并发、取消与缓存复用（P01–P15）。
 *
 * 全部用可控 Promise 挂起与放行，不靠 setTimeout 猜时机：
 * 每次 `executeCatalogTool` 进入时挂起并计数，用例按「第几次派发」等待与放行。
 */
function deferred() {
  let resolve
  const promise = new Promise(ok => { resolve = ok })
  return { promise, resolve }
}

function dispatchGate() {
  let count = 0
  let closed = false
  const waiters = []
  const gates = []
  const wake = () => { for (const resolve of waiters.splice(0)) resolve() }
  return {
    count: () => count,
    enter() {
      count += 1
      const gate = deferred()
      // 收尾后仍然放行新派发：实现出错时用例应当快速失败，而不是挂住整轮测试。
      if (closed) gate.resolve()
      gates.push(gate)
      wake()
      return gate.promise
    },
    /** 等到第 times 次派发真正进入：每次派发都唤醒等待者，醒来后重新核对计数。 */
    async reached(times) {
      while (count < times) await new Promise(resolve => waiters.push(resolve))
    },
    release(index) { gates[index].resolve() },
    releaseAll() { for (const gate of gates) gate.resolve() },
    close() { closed = true; for (const gate of gates) gate.resolve() },
  }
}

/** 读取内部登记（`private` 只在编译期生效）：断言 entries 里登记的仍是新任务。 */
const registered = preparer => preparer.entries.get('s1')

test('P01 should warm once when the same revision is confirmed twice at the same time', async () => {
  const control = serviceOf()
  const preparer = new WorksetPreparer(control.service)
  const input = { sessionId: 's1', revision: 7, warm: true, targets: [{ id: 'sql-a', tables: ['orders'] }] }

  const [first, second] = await Promise.all([preparer.prepare(input), preparer.prepare(input)])

  assert.equal(first.reused, false, '第一个确认负责真实准备')
  assert.equal(second.reused, true, '重复确认必须共享进行中的任务')
  assert.equal(warms(control).length, 1, '同版本重复确认不得重复预热')
  assert.deepEqual(first.results, second.results)
  preparer.dispose()
})

test('P02 should keep a single task when three waiters confirm the same revision', async () => {
  const gate = dispatchGate()
  const control = serviceOf({ catalog: async () => gate.enter() })
  const preparer = new WorksetPreparer(control.service)
  const input = { sessionId: 's1', revision: 2, warm: true, targets: [{ id: 'sql-a', tables: ['orders'] }] }

  const waiters = Promise.all([preparer.prepare(input), preparer.prepare(input), preparer.prepare(input)])
  await gate.reached(1)
  gate.close()
  const results = await waiters

  assert.equal(gate.count(), 1, '三个等待者只能有一个有效任务')
  assert.deepEqual(results.map(item => item.reused), [false, true, true])
  assert.deepEqual(results.map(item => item.results[0].status), ['ready', 'ready', 'ready'])
  assert.equal(preparer.entries.size, 1)
  preparer.dispose()
})

test('P03 should not revive the old revision when a shared waiter resumes after a plan switch', async () => {
  const gate = dispatchGate()
  const control = serviceOf({ catalog: async () => gate.enter() })
  const preparer = new WorksetPreparer(control.service)
  const firstRevision = { sessionId: 's1', revision: 1, warm: true, targets: [{ id: 'sql-a', tables: ['a', 'b'] }] }

  // T1–T2：第一次预热开始并挂起。
  const first = preparer.prepare(firstRevision)
  await gate.reached(1)
  // T3–T4：重复确认复用第一个 Promise。
  const second = preparer.prepare(firstRevision)
  // T5：换到新修订，旧任务被取消。
  const third = preparer.prepare({ sessionId: 's1', revision: 2, warm: true, targets: [{ id: 'sql-a', tables: ['c'] }] })
  // T6–T10：放行旧任务，它返回 cancelled 后第二个等待者不得自行重启。
  gate.releaseAll()
  await gate.reached(2)
  gate.close()
  const [oldResult, waiterResult, newResult] = await Promise.all([first, second, third])

  assert.equal(gate.count(), 2, '旧等待者不得触发第三次派发')
  assert.equal(oldResult.results[0].status, 'cancelled')
  assert.equal(waiterResult.reused, false)
  assert.equal(waiterResult.results[0].status, 'cancelled', '旧等待者只交回失效结果')
  assert.equal(waiterResult.stale, true, '已登记的修订更新时，旧等待者看到的是过期结果')
  assert.equal(newResult.results[0].status, 'ready')
  assert.equal(registered(preparer).revision, 2, 'entries 里登记的仍是新修订')

  const again = await preparer.prepare({ sessionId: 's1', revision: 2, warm: true, targets: [{ id: 'sql-a', tables: ['c'] }] })
  assert.equal(again.reused, true, '新修订的结果可以被后续确认复用')
  assert.equal(gate.count(), 2)
  preparer.dispose()
})

test('P04 should not restart a cancelled session from a shared waiter', async () => {
  const gate = dispatchGate()
  const control = serviceOf({ catalog: async () => gate.enter() })
  const preparer = new WorksetPreparer(control.service)
  const input = { sessionId: 's1', revision: 3, warm: true, targets: [{ id: 'sql-a', tables: ['a', 'b'] }] }

  const first = preparer.prepare(input)
  await gate.reached(1)
  const second = preparer.prepare(input)
  preparer.cancelSession('s1')
  gate.close()
  const [oldResult, waiterResult] = await Promise.all([first, second])

  assert.equal(gate.count(), 1, '取消会话后旧等待者不得重新派发')
  assert.equal(oldResult.results[0].status, 'cancelled')
  assert.equal(waiterResult.results[0].status, 'cancelled')
  assert.equal(waiterResult.stale, false, '取消不是换版，不能被报告成过期修订')
  assert.equal(preparer.entries.has('s1'), false, '取消后不得留下登记')
  preparer.dispose()
})

test('P05 should never start a warm again after dispose', async () => {
  const gate = dispatchGate()
  const control = serviceOf({ catalog: async () => gate.enter() })
  const preparer = new WorksetPreparer(control.service)
  const input = { sessionId: 's1', revision: 4, warm: true, targets: [{ id: 'sql-a', tables: ['a', 'b'] }] }

  const first = preparer.prepare(input)
  await gate.reached(1)
  const second = preparer.prepare(input)
  preparer.dispose()
  gate.close()
  const [oldResult, waiterResult] = await Promise.all([first, second])

  assert.equal(gate.count(), 1, '卸载后旧等待者不得重新派发')
  assert.equal(oldResult.results[0].status, 'cancelled')
  assert.equal(waiterResult.results[0].status, 'cancelled')

  const after = await preparer.prepare({ sessionId: 's1', revision: 5, warm: true, targets: [{ id: 'sql-a', tables: ['c'] }] })
  assert.equal(after.reused, false)
  assert.equal(after.results[0].status, 'cancelled', '卸载后不得再启动准备')
  assert.equal(gate.count(), 1, '卸载后零派发')
  assert.equal(preparer.entries.size, 0)

  const resumed = new WorksetPreparer(control.service)
  const fresh = resumed.prepare({ sessionId: 's1', revision: 5, warm: true, targets: [{ id: 'sql-a', tables: ['c'] }] })
  await gate.reached(2)
  gate.releaseAll()
  assert.equal((await fresh).results[0].status, 'ready', '新实例可以重新准备')
  resumed.dispose()
})

test('P06 should keep the newer entry when the same revision changes its parameters', async () => {
  const gate = dispatchGate()
  const control = serviceOf({ catalog: async () => gate.enter() })
  const preparer = new WorksetPreparer(control.service)
  const oldInput = { sessionId: 's1', revision: 7, warm: true, targets: [{ id: 'sql-a', tables: ['orders'] }] }
  const newInput = { sessionId: 's1', revision: 7, warm: true, targets: [{ id: 'sql-a', tables: ['refunds'] }] }

  const stale = preparer.prepare(oldInput)
  await gate.reached(1)
  const current = preparer.prepare(newInput)
  const duplicate = preparer.prepare(newInput)
  gate.releaseAll()
  await gate.reached(2)
  gate.close()
  const [staleResult, currentResult, duplicateResult] = await Promise.all([stale, current, duplicate])

  assert.equal(gate.count(), 2, '同修订换参数只重跑一次，旧任务不得再派发')
  assert.equal(staleResult.results[0].status, 'cancelled', '旧 entry 不能覆盖同修订的新 entry')
  assert.equal(currentResult.results[0].status, 'ready')
  assert.equal(duplicateResult.reused, true, '新 entry 才是可复用的那一个')
  assert.equal(registered(preparer).revision, 7)
  assert.equal(registered(preparer).controller.signal.aborted, false, '登记的必须是未中止的新任务')
  assert.equal(warms(control).length, 2)
  preparer.dispose()
})

test('P07 should drop the verified result of a target that reconnected while another target was still warming', async () => {
  const gate = dispatchGate()
  const control = serviceOf({
    connections: [
      connectionOf({ id: 'sql-a', name: 'A', generation: 'gen-a' }),
      connectionOf({ id: 'sql-b', name: 'B', generation: 'gen-b' }),
      connectionOf({ id: 'sql-c', name: 'C', generation: 'gen-c' }),
    ],
    catalog: async () => gate.enter(),
  })
  const preparer = new WorksetPreparer(control.service)

  const pending = preparer.prepare({
    sessionId: 's1', revision: 1, warm: true,
    targets: [{ id: 'sql-a', tables: ['a'] }, { id: 'sql-b', tables: ['b'] }, { id: 'sql-c', tables: ['c'] }],
  })
  await gate.reached(2)
  gate.release(0)
  // 第三个目标只有在 A 完成后才会拿到并发名额：此刻 A 的 ready 已经定稿。
  await gate.reached(3)
  control.connections[0] = { ...control.connections[0], generation: 'gen-a2' }
  gate.releaseAll()
  const result = await pending
  const [a, b, c] = result.results

  assert.equal(a.status, 'cancelled', 'A 在等待期间重连，不能返回旧的 ready')
  assert.notEqual(a.remote, 'verified', 'A 不能返回旧 verified')
  assert.equal(b.status, 'ready', 'B 的正常结果必须保留')
  assert.equal(b.remote, 'verified')
  assert.equal(c.status, 'ready')
  preparer.dispose()
})

test('P08 should not dispatch queued tables after the caller cancels', async () => {
  const gate = dispatchGate()
  const control = serviceOf({ catalog: async () => gate.enter() })
  const preparer = new WorksetPreparer(control.service)
  const controller = new AbortController()

  const pending = preparer.prepare({ sessionId: 's1', revision: 1, warm: true, targets: [{ id: 'sql-a', tables: ['a', 'b'] }] }, controller.signal)
  await gate.reached(1)
  controller.abort()
  gate.close()
  const result = await pending

  assert.equal(gate.count(), 1, '取消后排队中的表不得再派发')
  assert.equal(result.results[0].status, 'cancelled')
  assert.notEqual(result.results[0].remote, 'verified')
  preparer.dispose()
})

test('P09 should not touch the remote when the caller cancels before confirming', async () => {
  const control = serviceOf()
  const preparer = new WorksetPreparer(control.service)
  const controller = new AbortController()
  controller.abort()
  const input = { sessionId: 's1', revision: 1, warm: true, targets: [{ id: 'sql-a', tables: ['orders'] }] }

  const result = await preparer.prepare(input, controller.signal)

  assert.deepEqual(control.dispatch, [], '提前取消不得派发')
  assert.equal(result.results[0].status, 'cancelled')
  assert.equal(result.reused, false)
  assert.equal(preparer.entries.has('s1'), false, '提前取消不登记任务')

  const again = await preparer.prepare(input)
  assert.equal(again.results[0].status, 'ready', '后续正常确认仍可准备')
  assert.equal(warms(control).length, 1)
  preparer.dispose()
})

test('P10 should prepare again when a new confirmation arrives after a cancel', async () => {
  const gate = dispatchGate()
  const control = serviceOf({ catalog: async () => gate.enter() })
  const preparer = new WorksetPreparer(control.service)
  const input = { sessionId: 's1', revision: 6, warm: true, targets: [{ id: 'sql-a', tables: ['orders'] }] }

  const first = preparer.prepare(input)
  await gate.reached(1)
  preparer.cancelSession('s1')
  gate.releaseAll()
  assert.equal((await first).results[0].status, 'cancelled')

  const second = preparer.prepare(input)
  await gate.reached(2)
  gate.close()
  const result = await second

  assert.equal(result.reused, false, '取消后同修订确认必须重新准备')
  assert.equal(result.results[0].status, 'ready')
  assert.equal(gate.count(), 2)
  preparer.dispose()
})

test('P11 should keep the current plan when an unselected connection reconnects', async () => {
  const gate = dispatchGate()
  const control = serviceOf({
    connections: [
      connectionOf({ id: 'sql-a', name: 'A', generation: 'gen-a' }),
      connectionOf({ id: 'sql-b', name: 'B', generation: 'gen-b' }),
    ],
    catalog: async () => gate.enter(),
  })
  const preparer = new WorksetPreparer(control.service)
  const input = { sessionId: 's1', revision: 3, warm: true, targets: [{ id: 'sql-a', tables: ['orders'] }] }

  const pending = preparer.prepare(input)
  await gate.reached(1)
  // sql-b 不在方案里：它的重连不影响正在跑的 sql-a。
  control.connections[1] = { ...control.connections[1], generation: 'gen-b2' }
  gate.close()
  const result = await pending

  assert.equal(result.results[0].status, 'ready')
  assert.equal(result.results[0].remote, 'verified')
  assert.equal(gate.count(), 1)

  const again = await preparer.prepare(input)
  assert.equal(again.reused, true, '未选目标的状态变化不影响复用')
  preparer.dispose()
})

test('P12 should dispatch the same object to the real worker once when a foreground read races the warm', async t => {
  const directory = temporaryDirectory(t, 'workset-prepare-cache-')
  const previous = process.env.DSH_DB_WORKER_DISPATCH_LOG
  const dispatchLog = join(directory, 'worker-dispatch.log')
  process.env.DSH_DB_WORKER_DISPATCH_LOG = dispatchLog
  const workerUrl = pathToFileURL(join(process.cwd(), 'test/fixtures/database-worker.mjs'))
  const service = new ConnectionService(() => true, directory, workerUrl, undefined, new ExecutionStore(directory))
  const preparer = new WorksetPreparer(service)
  t.after(async () => {
    preparer.dispose()
    await service.dispose()
    if (previous === undefined) delete process.env.DSH_DB_WORKER_DISPATCH_LOG
    else process.env.DSH_DB_WORKER_DISPATCH_LOG = previous
  })
  const connection = await service.open(connectionInput({ name: '缓存库', database: 'app' }), false)
  let executeCalls = 0
  const execute = service.executeCatalogTool.bind(service)
  service.executeCatalogTool = async (...args) => { executeCalls += 1; return execute(...args) }
  /** Worker 打点文件里的真实目录请求（连接握手不计）。 */
  const dispatches = () => readFileSync(dispatchLog, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
    .filter(record => record.action === 'catalog')

  // 参照：同一个连接上单次冷读取会派发几次（table + indexes）。
  const single = dispatches().length
  await service.executeCatalogTool('conversation-a', connection.id, connection.generation, { kind: 'table', table: 'cold', schema: 'app' })
  const perRead = dispatches().length - single

  const racing = dispatches().length
  const warm = preparer.prepare({ sessionId: 's1', revision: 1, warm: true, targets: [{ id: connection.id, schema: 'app', tables: ['records'] }] })
  const foreground = service.executeCatalogTool('conversation-a', connection.id, connection.generation, { kind: 'table', table: 'records', schema: 'app' })
  const [warmResult, foregroundResult] = await Promise.all([warm, foreground])

  assert.equal(warmResult.results[0].status, 'ready')
  assert.equal(warmResult.results[0].remote, 'verified')
  assert.notEqual(foregroundResult.ok, false)
  assert.equal(executeCalls, 3, '服务层：参照读取 1 次 + 预热与前台各 1 次')
  assert.equal(dispatches().length - racing, perRead, '同一代次同一对象只真实派发一次，第二次服务调用全部命中缓存')
  preparer.dispose()
})

test('P13 should keep the skip semantics when the budget covers eight plus one objects', async () => {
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

  assert.equal(warms(control).length, 8, '预算只允许 8 次真实预热')
  assert.equal(a.status, 'ready')
  assert.equal(a.warmed, 8)
  assert.equal(b.status, 'partial')
  assert.equal(b.warmed, 0)
  assert.equal(b.skipped, 1)
  assert.equal(b.reason, 'OBJECT_BUDGET_EXHAUSTED')
  assert.equal(b.remote, 'not-attempted', '没有预热的目标不得报 verified')
  preparer.dispose()
})

test('P14 should serialize two targets on the same connection', async () => {
  const gate = dispatchGate()
  const control = serviceOf({ catalog: async () => gate.enter() })
  const preparer = new WorksetPreparer(control.service)

  const pending = preparer.prepare({
    sessionId: 's1', revision: 1, warm: true,
    targets: [{ id: 'sql-a', tables: ['a'] }, { id: 'sql-a', tables: ['b'] }],
  })
  await gate.reached(1)
  assert.equal(gate.count(), 1, '同连接的第二条目标必须排队')
  gate.releaseAll()
  await gate.reached(2)
  gate.close()
  const result = await pending

  assert.equal(gate.count(), 2, '两条目标各预热一次，且不并发')
  assert.deepEqual(result.results.map(item => item.status), ['ready', 'ready'])
  preparer.dispose()
})

test('P15 should still cap target concurrency at two', async () => {
  const gate = dispatchGate()
  const control = serviceOf({
    connections: [
      connectionOf({ id: 'sql-a', name: 'A', generation: 'gen-a' }),
      connectionOf({ id: 'sql-b', name: 'B', generation: 'gen-b' }),
      connectionOf({ id: 'sql-c', name: 'C', generation: 'gen-c' }),
    ],
    catalog: async () => gate.enter(),
  })
  const preparer = new WorksetPreparer(control.service)

  const pending = preparer.prepare({
    sessionId: 's1', revision: 1, warm: true,
    targets: [{ id: 'sql-a', tables: ['a'] }, { id: 'sql-b', tables: ['b'] }, { id: 'sql-c', tables: ['c'] }],
  })
  await gate.reached(2)
  assert.equal(gate.count(), 2, '第三个目标必须等前面的目标让出名额')
  gate.releaseAll()
  await gate.reached(3)
  gate.close()
  const result = await pending

  assert.equal(gate.count(), 3)
  assert.deepEqual(result.results.map(item => item.status), ['ready', 'ready', 'ready'])
  preparer.dispose()
})
