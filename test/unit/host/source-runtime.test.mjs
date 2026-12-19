import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createSourceRuntime, sourceAdapter, trackSourceOperation } from '../../../src/host/source-runtime.mjs'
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
