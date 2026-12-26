import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createSourceRuntime, sourceAdapter, trackSourceOperation } from '../../../src/host/source-runtime.mjs'
import { WarmWorkerPool } from '../../../src/host/warm-worker-pool.ts'
import { workerExchange } from '../../../src/host/worker-exchange.ts'
import { registerNavigationGuard, allowNavigation } from '../../../src/client/workspace/parts/navigation-guard.ts'
import { ConnectionRecovery } from '../../../src/host/connection-recovery.ts'
import { ConnectionRuntime } from '../../../src/host/connection-runtime.ts'
import { LaneMetrics, resultBytes, workerChannel, SAMPLE_LIMIT } from '../../../src/host/worker-lane.ts'
import { resolveDockScopeBase, resolveDockTarget, resolveObjectTarget, structureScopeKey, targetMatchesScope } from '../../../src/client/workspace-structure-scope.ts'
import { createWorkspaceSync } from '../../../src/client/workspace/shell/workspace-sync.ts'

// ---- source-runtime.test.mjs ----
{
const tick = () => new Promise(resolve => setImmediate(resolve))

test('registered source runtime isolates cancelled resources, retains native work and rejects stale resource events', async t => {
  const port = new EventEmitter(), replies = [], gates = new Map()
  port.postMessage = reply => replies.push(reply)
  let initialized = 0, closed = 0, ran = 0
  const adapter = sourceAdapter(async (request, context) => {
    ran++
    if (request.action === 'hold') {
      await trackSourceOperation(context.signal, new Promise(resolve => gates.set(request.requestId, resolve)))
      return {result:{late:true},cancelled:context.signal.aborted}
    }
    return {result:{ok:true}}
  }, {initialize:async ({report})=>{initialized++;report('catalog','ready',undefined,1)}, close:async()=>{closed++}})
  const runtime = createSourceRuntime({port, adapter, resourceFor:request=>request.input.resource})
  t.after(()=>runtime.close())
  await runtime.start()
  port.emit('message',{requestId:'a',action:'hold',input:{resource:'catalog'}})
  port.emit('message',{requestId:'a',cancel:true})
  port.emit('message',{requestId:'a2',action:'read',input:{resource:'catalog'}})
  port.emit('message',{requestId:'b',action:'read',input:{resource:'query'}})
  await tick()
  assert.equal(runtime.inflight.has('a'),true)
  assert.equal(replies.find(reply=>reply.requestId==='a2').code,'connection_busy')
  assert.equal(replies.find(reply=>reply.requestId==='b').result.ok,true)
  assert.equal(ran,2)
  gates.get('a')(); await tick()
  assert.equal(runtime.inflight.size,0)
  runtime.report('catalog','ready',undefined,2)
  runtime.report('catalog','degraded',{category:'network'},1)
  assert.equal(runtime.resources.get('catalog').state,'ready')
  assert.equal(runtime.resources.get('catalog').epoch,2)
  assert.equal(initialized,1)
  await runtime.close(); await runtime.close()
  assert.equal(closed,1)
})

test('shared resource cancellation detaches the request without quarantining the resource or the Worker', async t => {
  t.mock.timers.enable({apis:['setTimeout','Date'],now:1000})
  const port = new EventEmitter(), replies = []
  port.postMessage = reply => replies.push(reply)
  let release
  const adapter = sourceAdapter(async (request, _context) => {
    if (request.action === 'hold') await new Promise(resolve => { release = resolve })
    return { result: { ok: true } }
  }, { initialize: async () => {} })
  const runtime = createSourceRuntime({ port, adapter, resourceFor: () => 'transport', sharedResource: () => true })
  t.after(() => runtime.close())
  await runtime.start()
  port.emit('message', { requestId: 'a', action: 'hold' })
  port.emit('message', { requestId: 'a', cancel: true })
  await tick()
  assert.equal(runtime.inflight.has('a'), true)
  port.emit('message', { requestId: 'b', action: 'read' })
  await tick()
  assert.equal(replies.find(reply => reply.requestId === 'b').result.ok, true)
  assert.equal(replies.find(reply => reply.requestId === 'b').code, undefined)
  t.mock.timers.tick(60000)
  await tick()
  assert.equal(replies.some(reply => reply.closed), false)
  release()
  await tick()
  await runtime.close()
})

test('idle source runtime does not schedule probes or reinitialize healthy resources', async t => {
  t.mock.timers.enable({apis:['setTimeout','setInterval','Date'],now:1000})
  const port = new EventEmitter(); port.postMessage=()=>{}
  let calls=0
  const runtime=createSourceRuntime({port,adapter:sourceAdapter(async()=>{calls++;return {result:{}}},{initialize:async()=>{}})})
  await runtime.start()
  t.mock.timers.tick(600000)
  await tick()
  assert.equal(calls,0)
  await runtime.close()
})

test('failed native cleanup publishes the trustworthy result before escalating the Worker', async () => {
  const port=new EventEmitter(),replies=[];port.postMessage=reply=>replies.push(reply)
  const runtime=createSourceRuntime({port,adapter:sourceAdapter(async (_request,context)=>{
    await trackSourceOperation(context.signal,Promise.reject(new Error('cannot close native producer')),'producer',true).catch(()=>{})
    return {result:{acknowledged:true}}
  },{initialize:async()=>{}})})
  await runtime.start()
  port.emit('message',{requestId:'ack',action:'write'})
  await tick()
  assert.equal(replies[0].result.acknowledged,true)
  assert.equal(replies[1].cleanup.status,'failed')
  assert.equal(replies[2].closed,true)
  await runtime.close()
})

test('native cleanup that cannot be contained escalates once after the grace period', async t => {
  t.mock.timers.enable({apis:['setTimeout','Date'],now:1000})
  const port=new EventEmitter(),replies=[];port.postMessage=reply=>replies.push(reply)
  let release, closed=0
  const runtime=createSourceRuntime({port,adapter:sourceAdapter(async()=>{
    await new Promise(resolve=>{release=resolve});return {result:{}}
  },{initialize:async()=>{},close:async()=>{closed++}})})
  await runtime.start()
  port.emit('message',{requestId:'x',action:'read'})
  port.emit('message',{requestId:'x',cancel:true})
  t.mock.timers.tick(9999);assert.equal(closed,0)
  t.mock.timers.tick(1);await tick()
  assert.equal(closed,1);assert.equal(replies.filter(reply=>reply.closed).length,1)
  release();await tick()
  assert.equal(replies.some(reply=>reply.requestId==='x'),false)
})


test('ordinary adapter errors preserve consumed category, effect and resource identity',async()=>{
  const port=new EventEmitter(),replies=[];port.postMessage=reply=>replies.push(reply)
  const runtime=createSourceRuntime({port,adapter:sourceAdapter(async(_request,context)=>{
    context.bindResource('catalog',7)
    return {error:'native connection failed',databaseCode:'ECONNRESET',connectionCategory:'network',effect:'unknown'}
  },{initialize:async()=>{}})})
  await runtime.start();port.emit('message',{requestId:'failure',action:'read'});await tick()
  assert.equal(replies[0].connectionCategory,'network')
  assert.equal(replies[0].effect,'unknown')
  assert.equal(replies[0].databaseCode,'ECONNRESET')
  assert.deepEqual(replies[0].resources,[{id:'catalog',epoch:7}])
  assert.equal(replies[0].failure,undefined)
  await runtime.close()
})

// —— 失败域分级（A1）：只读 + 请求级资源（query:*）不升级关闭载体 ——

function requestScopedRuntime(adapter, overrides = {}) {
  const port = new EventEmitter(), replies = []
  port.postMessage = reply => replies.push(reply)
  const runtime = createSourceRuntime({ port, adapter,
    resourceFor: request => `query:${request.requestId}`, ...overrides })
  return { port, replies, runtime }
}

test('should keep the runtime alive when a read-only request-scoped query hangs past its cleanup grace', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 })
  let closed = 0, release
  const { port, replies, runtime } = requestScopedRuntime(
    sourceAdapter(async request => {
      if (request.action === 'hold') await new Promise(resolve => { release = resolve })
      return { result: { ok: true } }
    }, { initialize: async () => {}, close: async () => { closed++ } }))
  t.after(() => runtime.close())
  await runtime.start()
  // Arrange：只读请求占住请求级资源后被取消，清理回执悬置。
  port.emit('message', { requestId: 'ro', action: 'hold', readOnly: true })
  port.emit('message', { requestId: 'ro', cancel: true })
  await tick()
  // Act：清理宽限期（10s）整段快进。
  t.mock.timers.tick(60_000)
  await tick()
  // Assert：不广播 closed、不 close runtime，后续请求照常服务。
  assert.equal(replies.some(reply => reply.closed), false)
  assert.equal(closed, 0)
  port.emit('message', { requestId: 'next', action: 'read', readOnly: true })
  await tick()
  assert.equal(replies.find(reply => reply.requestId === 'next')?.result?.ok, true)
  release(); await runtime.close()
})

test('should not publish closed when a read-only request-scoped native cleanup fails', async () => {
  const { port, replies, runtime } = requestScopedRuntime(
    sourceAdapter(async (_request, context) => {
      await trackSourceOperation(context.signal, Promise.reject(new Error('cannot close native session')), 'query:ack', true).catch(() => {})
      return { result: { acknowledged: true } }
    }, { initialize: async () => {} }))
  await runtime.start()
  // Arrange/Act：只读请求的 native 清理失败（unsafe）。
  port.emit('message', { requestId: 'ack', action: 'read', readOnly: true })
  await tick()
  // Assert：结果照常回执，无 cleanupPending 申报、无 closed 广播。
  assert.equal(replies[0].result.acknowledged, true)
  assert.equal(replies[0].cleanupPending, undefined)
  assert.equal(replies.some(reply => reply.closed), false)
  await runtime.close()
})

test('should not arm the grace bomb when a read-only request-scoped query hits its deadline', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 })
  let closed = 0, release
  const { port, replies, runtime } = requestScopedRuntime(
    sourceAdapter(async request => {
      if (request.action === 'hold') await new Promise(resolve => { release = resolve })
      return { result: { ok: true } }
    }, { initialize: async () => {}, close: async () => { closed++ } }))
  t.after(() => runtime.close())
  await runtime.start()
  // Arrange：只读慢查询，deadline 50ms。
  port.emit('message', { requestId: 'slow', action: 'hold', readOnly: true, deadline: 1050 })
  await tick()
  // Act：超过 deadline 与清理宽限期。
  t.mock.timers.tick(60_000)
  await tick()
  // Assert：任务被中止（无结果回执）且不升级关载体；release 后 inflight 正常清空。
  assert.equal(replies.some(reply => reply.requestId === 'slow'), false)
  assert.equal(replies.some(reply => reply.closed), false)
  assert.equal(closed, 0)
  release(); await tick()
  assert.equal(runtime.inflight.has('slow'), false)
  await runtime.close()
})

test('should still escalate when a read-only request holds a connection-scoped resource', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 })
  let closed = 0, release
  const port = new EventEmitter(), replies = []
  port.postMessage = reply => replies.push(reply)
  const runtime = createSourceRuntime({
    port,
    adapter: sourceAdapter(async request => {
      if (request.action === 'hold') await new Promise(resolve => { release = resolve })
      return { result: { ok: true } }
    }, { initialize: async () => {}, close: async () => { closed++ } }),
    resourceFor: () => 'catalog',
  })
  t.after(() => runtime.close())
  await runtime.start()
  // Arrange：只读但占连接级资源（catalog），取消后清理悬置。
  port.emit('message', { requestId: 'cat', action: 'hold', readOnly: true })
  port.emit('message', { requestId: 'cat', cancel: true })
  await tick()
  // Act：清理宽限期快进。
  t.mock.timers.tick(10_001)
  await tick()
  // Assert：升级关载体行为与现状一致（分级不得过宽）。
  assert.equal(closed, 1)
  assert.equal(replies.filter(reply => reply.closed).length, 1)
  release(); await runtime.close()
})
}

// ---- warm-worker-pool.test.mjs ----
{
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
}

// ---- worker-exchange.test.mjs ----
{
/** 假共享载体：记录发出的消息、terminate 与 unref/ref 次数。 */
function fakeWorker() {
  const worker = new EventEmitter()
  worker.sent = []
  worker.terminated = 0
  worker.unrefs = 0
  worker.refs = 0
  worker.threadId = 7
  worker.postMessage = value => { worker.sent.push(value) }
  worker.terminate = () => { worker.terminated += 1; worker.threadId = -1; return Promise.resolve(0) }
  worker.unref = () => { worker.unrefs += 1 }
  worker.ref = () => { worker.refs += 1 }
  return worker
}

function recoveryFor(worker, sharedIdleMs) {
  const sharedWorkers = new Map([['redis-worker.mjs', { worker, refs: 1 }]])
  const host = {
    closed: false, inflight: 0, rows: new Map([['c1', { desiredState: 'online', settings: { dialect: 'redis' } }]]), runtime: new ConnectionRuntime(),
    requestDepth: () => 0, sharedWorkers, maintaining: new Set(),
    readSlots: { active: () => 0 }, catalogSlots: { active: () => 0 },
    laneMetrics: { tracing: false, record() {} },
    bump() {}, layout: () => ({ workbenches: {} }),
    reconnect() { throw new Error('unexpected') },
    idleGap: () => undefined, markIdle() {}, busyAdd() {}, busyDone() {},
    quarantineRequest: async () => {}, assertAttempt() {},
  }
  return { recovery: new ConnectionRecovery(host, { sharedIdleMs }), sharedWorkers }
}

test('worker transport ignores unrelated malformed messages and rejects invalid correlated headers', async () => {
  const worker = new EventEmitter()
  const outcome = workerExchange(worker, 'a', 100, undefined, finish => ({
    message: reply => finish(undefined, reply.result), exit: () => finish(Error('exit')), timeout: () => finish(Error('timeout')),
    send: () => { worker.emit('message', null); worker.emit('message', { requestId: 'other', error: 42 }); worker.emit('message', { requestId: 'a', cancelled: 'false' }) },
  }))
  await assert.rejects(outcome, error => error.code === 'PROTOCOL_INVALID' && error.effect === 'unknown')
  assert.equal(worker.listenerCount('message'), 0)
  assert.equal(worker.listenerCount('error'), 0)
})

test('worker exchange isolates request ids, keeps progress nonterminal and releases listeners', async () => {
  const worker = new EventEmitter(), seen = []
  const result = workerExchange(worker, 'a', 100, undefined, finish => ({ message: reply => { seen.push(reply); if (reply.result) finish(undefined, reply.result) }, exit: () => finish(Error('exit')), timeout: () => finish(Error('timeout')), send: () => { worker.emit('message', { requestId: 'b', result: 'wrong' }); worker.emit('message', { requestId: 'a', progress: 1 }); queueMicrotask(() => worker.emit('message', { requestId: 'a', result: 'right' })) } }))
  assert.equal(await result, 'right'); assert.equal(seen.length, 2); assert.equal(worker.listenerCount('message'), 0); assert.equal(worker.listenerCount('exit'), 0)
})

test('worker exchange cleans abort and timeout handlers; late replies cannot settle twice', async () => {
  for (const mode of ['abort', 'timeout', 'exit', 'send']) { const worker = new EventEmitter(), controller = new AbortController(); let finishes = 0
  const result = workerExchange(worker, 'a', 5, controller.signal, finish => ({ message: reply => { finishes++; finish(undefined, reply.result) }, exit: () => finish(Error('exit')), timeout: () => finish(Error('timeout')), abort: () => finish(Error('abort')), send: () => { if (mode === 'send') throw Error('send'); if (mode === 'abort') controller.abort(); if (mode === 'exit') worker.emit('exit') } }))
  await assert.rejects(result, new RegExp(mode)); worker.emit('message', { requestId: 'a', result: 'late' }); assert.equal(finishes, 0); assert.equal(worker.listenerCount('message'), 0); assert.equal(worker.listenerCount('exit'), 0) }
})

test('navigation cancellation stops action and guard cleanup is isolated by connection', async () => {
  const stopA = registerNavigationGuard('draft-a', () => false, 'a'), stopB = registerNavigationGuard('draft-b', () => true, 'b')
  assert.equal(await allowNavigation({ connectionId: 'a' }), false); assert.equal(await allowNavigation({ connectionId: 'b' }), true); stopA(); assert.equal(await allowNavigation({ connectionId: 'a' }), true); stopB()
})

test('worker exchange refuses already-aborted sends and safely handles setup settlement', async () => {
  const worker = new EventEmitter(), controller = new AbortController(); controller.abort(); let sends = 0
  await assert.rejects(workerExchange(worker, 'a', 100, controller.signal, finish => ({ message: () => {}, exit: () => finish(Error()), timeout: () => finish(Error()), send: () => sends++ })), /取消/)
  assert.equal(sends, 0); assert.equal(worker.listenerCount('error'), 0)
  assert.equal(await workerExchange(worker, 'a', 100, undefined, finish => { finish(undefined, 'early'); return { message: () => {}, exit: () => {}, timeout: () => {}, send: () => sends++ } }), 'early')
  assert.equal(sends, 0); assert.equal(worker.listenerCount('message'), 0)
})

test('共享载体末位释放只销毁桶，线程进入空闲保活', async () => {
  const worker = fakeWorker()
  const { recovery, sharedWorkers } = recoveryFor(worker, 60_000)
  await recovery.releaseWorker(worker, 'c1')
  assert.equal(worker.terminated, 0, '末位释放不能立刻销毁线程，否则下一次连接要重付驱动加载')
  assert.deepEqual(worker.sent, [{ requestId: 'release-c1', action: 'shutdown', connectionId: 'c1' }], '必须仍按连接关闭桶，凭据与物理连接不能留着')
  assert.equal(sharedWorkers.get('redis-worker.mjs')?.refs, 0, '空闲载体要保留登记，下一次连接才能 reuse')
  assert.equal(worker.unrefs, 1, '保活期间不阻塞宿主退出')
})

test('空闲保活到期后回收线程并摘除登记', async () => {
  const worker = fakeWorker()
  const { recovery, sharedWorkers } = recoveryFor(worker, 20)
  await recovery.releaseWorker(worker, 'c1')
  await new Promise(resolve => setTimeout(resolve, 60))
  assert.equal(worker.terminated, 1)
  assert.equal(sharedWorkers.has('redis-worker.mjs'), false)
})

test('新连接接手空闲载体时撤销保活并重新计入进程存活', async () => {
  const worker = fakeWorker()
  const { recovery, sharedWorkers } = recoveryFor(worker, 20)
  await recovery.releaseWorker(worker, 'c1')
  sharedWorkers.get('redis-worker.mjs').refs = 1
  recovery.clearSharedIdle(worker)
  assert.equal(worker.refs, 1)
  await new Promise(resolve => setTimeout(resolve, 60))
  assert.equal(worker.terminated, 0, '已接手的载体不能被保活计时器回收')
  assert.equal(sharedWorkers.has('redis-worker.mjs'), true)
})

test('空闲载体线程自行退出后不留在登记里', async () => {
  const worker = fakeWorker()
  const { recovery, sharedWorkers } = recoveryFor(worker, 60_000)
  await recovery.releaseWorker(worker, 'c1')
  worker.threadId = -1
  worker.emit('exit', 0)
  assert.equal(sharedWorkers.has('redis-worker.mjs'), false, '死载体必须摘掉，否则下一次连接会把消息投进已退出的线程')
})
}

// ---- worker-lane.test.mjs ----
{
test('should classify read-only catalog, stats, browse, probe and preview as light when routed', () => {
  for (const kind of ['schemas', 'tables', 'schema', 'indexes', 'table', 'columns']) assert.equal(workerChannel('catalog', { kind }), 'light')
  assert.equal(workerChannel('table-stats', {}), 'light')
  assert.equal(workerChannel('browse', {}), 'light')
  assert.equal(workerChannel('redis-key-suggest', {}), 'light')
  assert.equal(workerChannel('redis-scan', {}), 'light')
  assert.equal(workerChannel('redis-metadata', {}), 'light')
  assert.equal(workerChannel('redis-key', {}), 'light')
  assert.equal(workerChannel('redis-key', { operation: 'read' }), 'light')
  assert.equal(workerChannel('nacos-request', { operation: 'nacos-preview' }), 'light')
  assert.equal(workerChannel('revive', {}), 'light')
  assert.equal(workerChannel('connect', {}), 'light')
  assert.equal(workerChannel('connectTest', {}), 'light')
  for (const kind of ['preview', 'ddl-preview', 'capability', 'enable', 'reject']) assert.equal(workerChannel('maintenance', { kind }), 'light')
  assert.equal(workerChannel('unknown-action', {}), 'light')
})

test('should classify user sql, maintenance commit and every write action as heavy when routed', () => {
  assert.equal(workerChannel('query', {}), 'heavy')
  assert.equal(workerChannel('manual-query', {}), 'heavy')
  assert.equal(workerChannel('oracle-value', {}), 'heavy')
  assert.equal(workerChannel('maintenance', { kind: 'execute' }), 'heavy')
  assert.equal(workerChannel('redis-command', {}), 'heavy')
  for (const operation of ['rename', 'delete', 'persist', 'expire']) assert.equal(workerChannel('redis-key', { operation }), 'heavy')
  assert.equal(workerChannel('nacos-write', {}), 'heavy')
  assert.equal(workerChannel('nacos-instance-write', {}), 'heavy')
  for (const action of ['kafka-produce', 'kafka-produce-batch', 'kafka-tombstone', 'kafka-create-topic',
    'kafka-create-partitions', 'kafka-delete-topic', 'kafka-create-acls', 'kafka-set-group-offsets']) {
    assert.equal(workerChannel(action, {}), 'heavy')
  }
})

test('should aggregate count, p50, p95, max, failures, queue and concurrency per action when recording', () => {
  const metrics = new LaneMetrics()
  for (const [index, duration] of [10, 20, 30, 40].entries()) {
    metrics.record({ action: 'catalog', channel: 'light', ms: duration, failed: index === 3, queueMs: duration / 10, inflight: index + 1, depth: index === 3 ? 6 : 1 })
  }
  metrics.record({ action: 'maintenance', channel: 'heavy', ms: 500, failed: true, code: 'ER_LOCK_WAIT_TIMEOUT', queueMs: 120 })
  const rows = metrics.snapshot()
  assert.deepEqual(rows.map(row => `${row.channel}:${row.action}:${row.count}:${row.failed}`), ['heavy:maintenance:1:1', 'light:catalog:4:1'])
  const [maintenance, catalog] = rows
  assert.equal(catalog.p50Ms, 20)
  assert.equal(catalog.p95Ms, 40)
  assert.equal(catalog.maxMs, 40)
  assert.equal(catalog.p50QueueMs, 2)
  assert.equal(catalog.maxQueueMs, 4)
  assert.equal(catalog.maxInflight, 4)
  assert.equal(catalog.maxDepth, 6)
  assert.equal(catalog.sampled, 4)
  assert.equal(catalog.truncated, false)
  assert.equal(maintenance.p50Ms, 500)
  assert.equal(maintenance.lastCode, 'ER_LOCK_WAIT_TIMEOUT')
  assert.equal(maintenance.maxQueueMs, 120)
})

test('should expose sample truncation when more than the limit is recorded', () => {
  const metrics = new LaneMetrics()
  for (let index = 0; index < SAMPLE_LIMIT + 2; index += 1) metrics.record({ action: 'table-stats', channel: 'light', ms: index })
  const [row] = metrics.snapshot()
  assert.equal(row.count, SAMPLE_LIMIT + 2)
  assert.equal(row.sampled, SAMPLE_LIMIT)
  assert.equal(row.truncated, true)
})

test('should emit one trace line with attribution, queue split and concurrency when tracing', () => {
  const lines = []
  const tracing = new LaneMetrics({ trace: line => lines.push(line) })
  tracing.record({ action: 'query', channel: 'heavy', ms: 12.34, queueMs: 2.5, bytes: 2048, idleMs: 87.6, connection: 'conn-1', worker: 7, inflight: 3, depth: 2 })
  assert.equal(lines.length, 1)
  assert.match(lines[0], /action=query channel=heavy connection=conn-1 worker=7 ms=12\.3 queue=2\.5 exec=9\.8 outcome=ok code=- bytes=2048 idle=88 inflight=3 depth=2 count=1/)
  const silent = new LaneMetrics()
  silent.record({ action: 'query', channel: 'heavy', ms: 12.34 })
  assert.equal(silent.tracing, false)
  const [row] = silent.snapshot()
  assert.equal(row.count, 1)
  assert.equal(row.sampled, 1)
  assert.equal('lastBytes' in row, false)
  assert.equal('lastCode' in row, false)
})

test('should keep the largest idle gap and last connection per action without inventing absent fields', () => {
  const metrics = new LaneMetrics()
  metrics.record({ action: 'catalog', channel: 'light', ms: 5, idleMs: 120.2, connection: 'conn-a', worker: 1 })
  metrics.record({ action: 'catalog', channel: 'light', ms: 6, idleMs: 980.7, connection: 'conn-b', worker: 2 })
  metrics.record({ action: 'table-stats', channel: 'light', ms: 7 })
  const [catalog, stats] = metrics.snapshot()
  assert.equal(catalog.maxIdleMs, 981)
  assert.equal(catalog.lastConnection, 'conn-b')
  assert.deepEqual(catalog.workers, [1, 2])
  assert.equal('maxIdleMs' in stats, false)
  assert.equal('lastConnection' in stats, false)
  assert.deepEqual(stats.workers, [])
})

test('should skip byte accounting when tracing is disabled', () => {
  assert.equal(resultBytes(false, { rows: 500 }), undefined)
  assert.equal(resultBytes(true, { rows: 500 }), Buffer.byteLength(JSON.stringify({ rows: 500 })))
  const circular = {}
  circular.self = circular
  assert.equal(resultBytes(true, circular), undefined)
})
}

// ---- workspace-structure-scope.test.mjs ----
{
const connA = { id: 'conn-a', name: 'MySQL A', dialect: 'mysql', live: true }
const connB = { id: 'conn-b', name: 'MySQL B', dialect: 'mysql', live: true }
const connKafka = { id: 'conn-k', name: 'Kafka', dialect: 'kafka', live: true }
const sqlTabA = { id: 'tab-a', kind: 'sql', target: { connectionId: 'conn-a', schema: 'app' } }
const sqlTabB = { id: 'tab-b', kind: 'sql', target: { connectionId: 'conn-b', schema: 'shop' } }
const aiTabA = { id: 'ai-a', kind: 'ai', ownerConnectionId: 'conn-a' }
const emptyBrowsing = { schema: '', objects: [], highlight: '' }

const schemaOf = (owner, tab) => tab.target?.schema || owner.workbench?.schema || 'default'

test('dock scope resolves from active tab owner, not the sidebar browsing connection', () => {
  const scope = resolveDockScopeBase({
    activeTab: sqlTabA,
    connections: [connA, connB],
    browsingConnection: connB,
    resolveSchema: schemaOf,
    browsing: {
      schema: 'shop',
      treeFocus: { kind: 'table', schema: 'shop', table: 'orders', objectKind: 'table' },
      objects: [{ name: 'orders' }],
      highlight: 'orders',
    },
  })
  assert.ok(scope)
  assert.equal(scope.key, 'tab:tab-a')
  assert.equal(scope.tabId, 'tab-a')
  assert.equal(scope.connection.id, 'conn-a')
  assert.equal(scope.schema, 'app')
  assert.equal(scope.fallbackTarget, undefined, 'browsing B focus/list must not be borrowed by tab of conn A')
})

test('browsing connection fallback is only allowed when it matches the tab owner connection', () => {
  const scope = resolveDockScopeBase({
    activeTab: sqlTabA,
    connections: [connA, connB],
    browsingConnection: connA,
    resolveSchema: schemaOf,
    browsing: {
      schema: 'app',
      treeFocus: { kind: 'column', schema: 'app', table: 'demo', objectKind: 'table', column: 'id' },
      objects: [{ name: 'demo' }],
      highlight: 'demo',
    },
  })
  assert.deepEqual(scope?.fallbackTarget, { connectionId: 'conn-a', schema: 'app', table: 'demo' })

  const listOnly = resolveDockScopeBase({
    activeTab: sqlTabA,
    connections: [connA, connB],
    browsingConnection: connA,
    resolveSchema: schemaOf,
    browsing: { schema: 'app', objects: [{ name: 'demo' }, { name: 'other' }], highlight: 'demo' },
  })
  assert.deepEqual(listOnly?.fallbackTarget, { connectionId: 'conn-a', schema: 'app', table: 'demo' })
})

test('tab target carries connectionId and clear only suppresses its own scope', () => {
  const scope = resolveDockScopeBase({
    activeTab: sqlTabA,
    connections: [connA, connB],
    browsingConnection: connA,
    resolveSchema: schemaOf,
    browsing: { schema: 'app', treeFocus: { kind: 'table', schema: 'app', table: 'fallback', objectKind: 'table' }, objects: [], highlight: '' },
  })
  assert.ok(scope)
  // tab schema from resolver is conn-a:app in test helper; use matching target schema.
  const picked = { connectionId: 'conn-a', schema: scope.schema, table: 'demo' }
  assert.deepEqual(resolveDockTarget(scope, { target: picked, reveal: 1 }), picked)
  assert.equal(targetMatchesScope(picked, 'conn-a', scope.schema), true)
  assert.equal(targetMatchesScope(picked, 'conn-b', scope.schema), false)
  assert.equal(targetMatchesScope({ connectionId: 'conn-b', schema: scope.schema, table: 'demo' }, 'conn-a', scope.schema), false)

  assert.equal(resolveDockTarget(scope, { target: null, reveal: 1, clearedScope: structureScopeKey('conn-a', scope.schema) }), undefined)
  assert.deepEqual(
    resolveDockTarget(scope, { target: null, reveal: 1, clearedScope: structureScopeKey('conn-b', 'shop') }),
    { connectionId: 'conn-a', schema: 'app', table: 'fallback' },
  )
})

test('wrong-connection target never overrides tab scope fallback', () => {
  const scope = resolveDockScopeBase({
    activeTab: sqlTabA,
    connections: [connA, connB],
    browsingConnection: connA,
    resolveSchema: () => 'app',
    browsing: { schema: 'app', treeFocus: { kind: 'table', schema: 'app', table: 'fallback', objectKind: 'table' }, objects: [], highlight: '' },
  })
  assert.ok(scope)
  assert.deepEqual(
    resolveDockTarget(scope, { target: { connectionId: 'conn-b', schema: 'app', table: 'ghost' }, reveal: 1 }),
    { connectionId: 'conn-a', schema: 'app', table: 'fallback' },
  )
})

test('AI tab uses ownerConnectionId and resolves schema against the owner connection', () => {
  const scope = resolveDockScopeBase({
    activeTab: aiTabA,
    connections: [connA, connB],
    browsingConnection: connB,
    resolveSchema: schemaOf,
    browsing: emptyBrowsing,
  })
  assert.ok(scope)
  assert.equal(scope.key, 'tab:ai-a')
  assert.equal(scope.connection.id, 'conn-a')
  assert.equal(scope.schema, 'default')
})

test('dock scope stays hidden for non-tab pages, missing owners and non-SQL families', () => {
  assert.equal(resolveDockScopeBase({
    activeTab: { id: 'object', kind: 'object-list' },
    connections: [connA],
    browsingConnection: connA,
    resolveSchema: schemaOf,
    browsing: emptyBrowsing,
  }), undefined)
  assert.equal(resolveDockScopeBase({
    activeTab: { id: 'tab-missing', kind: 'sql', target: { connectionId: 'deleted', schema: 'app' } },
    connections: [connA],
    browsingConnection: connA,
    resolveSchema: schemaOf,
    browsing: emptyBrowsing,
  }), undefined)
  assert.equal(resolveDockScopeBase({
    activeTab: { id: 'tab-k', kind: 'ai', ownerConnectionId: 'conn-k' },
    connections: [connKafka],
    browsingConnection: connKafka,
    resolveSchema: schemaOf,
    browsing: emptyBrowsing,
  }), undefined)
})

test('object scope resolves by browsing connection and selected object only', () => {
  const tree = { kind: 'table', schema: 'app', table: 'demo', objectKind: 'table' }
  assert.deepEqual(
    resolveObjectTarget({ connectionId: 'conn-a', schema: 'app', treeFocus: tree, objects: [{ name: 'demo' }], highlight: 'demo' }),
    { connectionId: 'conn-a', schema: 'app', table: 'demo' },
  )
  // Tree focus from another schema is ignored; list selection of current schema still wins.
  assert.deepEqual(
    resolveObjectTarget({
      connectionId: 'conn-a',
      schema: 'app',
      treeFocus: { kind: 'table', schema: 'shop', table: 'orders', objectKind: 'table' },
      objects: [{ name: 'demo' }],
      highlight: 'demo',
    }),
    { connectionId: 'conn-a', schema: 'app', table: 'demo' },
  )
  assert.equal(resolveObjectTarget({ connectionId: 'conn-a', schema: 'app', objects: [{ name: 'demo' }], highlight: 'missing' }), undefined)
  assert.equal(resolveObjectTarget({ connectionId: '', schema: 'app', objects: [], highlight: 'demo' }), undefined)
  assert.deepEqual(
    resolveObjectTarget({ connectionId: 'conn-b', schema: 'shop', objects: [{ name: 'orders' }], highlight: 'orders' }),
    { connectionId: 'conn-b', schema: 'shop', table: 'orders' },
  )
})

test('tab B and tab A resolve their own entries independently', () => {
  const scopeA = resolveDockScopeBase({ activeTab: sqlTabA, connections: [connA, connB], browsingConnection: connA, resolveSchema: () => 'app', browsing: emptyBrowsing })
  const scopeB = resolveDockScopeBase({ activeTab: sqlTabB, connections: [connA, connB], browsingConnection: connA, resolveSchema: () => 'shop', browsing: emptyBrowsing })
  assert.ok(scopeA && scopeB)
  assert.equal(scopeA.key === scopeB.key, false)
  const entryA = { target: { connectionId: 'conn-a', schema: 'app', table: 'demo' }, reveal: 2 }
  const entryB = { target: { connectionId: 'conn-b', schema: 'shop', table: 'orders' }, reveal: 1 }
  assert.deepEqual(resolveDockTarget(scopeA, entryA), { connectionId: 'conn-a', schema: 'app', table: 'demo' })
  assert.deepEqual(resolveDockTarget(scopeB, entryB), { connectionId: 'conn-b', schema: 'shop', table: 'orders' })
  assert.equal(resolveDockTarget(scopeB, entryA), undefined, 'tab A target does not match tab B scope')
})
}

// ---- workspace.test.mjs ----
{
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

test('allowNavigation does not re-run a same-page guard re-registered while an earlier guard is awaiting confirmation', async () => {
  const calls = []
  let confirmDialog
  const first = registerNavigationGuard('page-confirm', () => { calls.push('first'); return new Promise(resolve => { confirmDialog = resolve }) }, 'a')
  const pending = allowNavigation({ connectionId: 'a', pageId: 'page-confirm' }, 'close-page')
  // 确认弹窗打开会让组件重渲染：旧 guard 注销、同页新 guard 登记，模拟 useNavigationGuard 的 effect。
  first()
  const replacement = registerNavigationGuard('page-confirm', () => { calls.push('replacement'); return false }, 'a')
  try {
    confirmDialog(true)
    assert.equal(await pending, true)
    assert.deepEqual(calls, ['first'])
  } finally { replacement() }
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
}
