import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { ConnectionService } from '../../../src/host/connection-service.ts'
import { memoryPasswordProtector } from '../../support/memory-password-protector.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
import { connectionInput } from '../../support/connection.mjs'
import { mergeWorkspaceConnections } from '../../../src/client/schema/refresh.ts'
import { HOST_TIMEOUTS } from '../../../src/host/request-timeouts.mjs'

function setup(t) {
  const workers = [], gates = new Map()
  class FixtureWorker extends EventEmitter {
    requests = []
    terminated = false
    postMessage(message) {
      if (message.cancel) { if (!this.ignoreCancel) this.emit('message', { requestId: message.requestId, cancelled: true }); return }
      if (!message.requestId) {
        const reply = () => this.emit('message', { ready: true, result: { version: 'fixture', database: 'app', databases: [], elapsedMs: 1 } })
        if (gates.has(message.input.name)) gates.get(message.input.name).push(reply)
        else queueMicrotask(reply)
      } else this.requests.push(message)
    }
    async terminate() { if (!this.terminated) { this.terminated = true; this.emit('exit', 0) } return 0 }
    reply() { for (const request of this.requests.splice(0)) this.emit('message', { requestId: request.requestId, result: { items: [] }, health: 'ready' }) }
  }
  const service = new ConnectionService(() => true, temporaryDirectory(t, 'connection-isolation-'), undefined, memoryPasswordProtector, undefined, undefined,
    () => { const worker = new FixtureWorker(); workers.push(worker); return worker })
  t.after(() => service.dispose())
  return { service, workers, gates }
}
const tick = () => new Promise(resolve => setImmediate(resolve))

test('disconnect cancels an offline profile connection attempt and ignores late ready', async t => {
  const { service, gates } = setup(t)
  const first = await service.open(connectionInput(), false)
  await service.disconnect(first.id)
  gates.set('slow', [])
  const pending = service.update(first.id, connectionInput({ name: 'slow' }))
  const settled = pending.catch(error => error)
  await tick()
  await service.disconnect(first.id)
  for (const release of gates.get('slow')) release()
  assert.ok(await settled instanceof Error)
  assert.equal(service.list()[0].live, false)
  assert.equal(service.list()[0].desiredState, 'offline')
})

test('same connection update is reserved before the first await', async t => {
  const { service, workers, gates } = setup(t)
  const first = await service.open(connectionInput(), false)
  gates.set('slow', [])
  const pending = service.update(first.id, connectionInput({ name: 'slow' }))
  const duplicate = service.update(first.id, connectionInput({ name: 'slow' }))
  await assert.rejects(duplicate, /正在|busy/)
  await tick()
  assert.equal(workers.length, 2)
  gates.get('slow').forEach(release => release())
  await pending
})

test('simultaneous reads atomically reserve the per connection quota', async t => {
  const { service, workers } = setup(t)
  const first = await service.open(connectionInput(), false)
  const reads = Array.from({ length: 4 }, () => service.request(first.id, first.generation, 'browse', { schema: 'app' }))
  await tick()
  assert.equal(workers[0].requests.length, 3)
  workers[0].reply()
  await tick()
  assert.equal(workers[0].requests.length, 1)
  workers[0].reply()
  await Promise.all(reads)
})

test('idle worker errors only take their connection offline', async t => {
  const { service, workers } = setup(t)
  const first = await service.open(connectionInput(), false)
  const second = await service.open(connectionInput({ name: 'other' }), false)
  assert.doesNotThrow(() => workers[0].emit('error', new Error('fixture worker crashed')))
  assert.equal(service.list().find(row => row.id === first.id).live, false)
  assert.equal(service.list().find(row => row.id === second.id).live, true)
})

test('background start is idempotent and independent of another slow handshake', async t => {
  const { service, workers, gates } = setup(t)
  gates.set('slow', [])
  const started = service.startConnection(connectionInput({ name: 'slow' }), 'operation-a')
  const repeated = service.startConnection(connectionInput({ name: 'slow' }), 'operation-a')
  assert.equal(started.connectionId, repeated.connectionId)
  await tick()
  const fast = await service.open(connectionInput({ name: 'fast' }), false)
  assert.equal(fast.live, true)
  assert.equal(workers.length, 2)
  await service.cancelConnection(started.connectionId, started.operationId)
  gates.get('slow').forEach(release => release())
  await tick()
  const row = service.list().find(row => row.id === started.connectionId)
  assert.equal(row.live, false)
  assert.equal(row.lifecycle.status, 'cancelled')
})

test('status read cannot reconnect an explicitly disconnected remembered profile', async t => {
  const { service, workers } = setup(t)
  const first = await service.open(connectionInput({ rememberPassword: true }), false)
  await service.disconnect(first.id)
  service.snapshot()
  await tick()
  assert.equal(workers.length, 1)
  assert.equal(service.list()[0].live, false)
})

test('network recovery continues beyond four attempts then stops on authentication', async t => {
  const { service, workers } = setup(t)
  const first = await service.open(connectionInput({rememberPassword:true}), false)
  t.mock.timers.enable({apis:['setTimeout','Date'], now:1000})
  workers[0].emit('message', {health:'degraded', category:'network'})
  for (let index = 0; index < 8; index++) {
    const row = service.list()[0]
    const delay = row.lifecycle.nextRetryAt - Date.now()
    const expected = [500,1000,2000,5000,15000,30000,60000,60000][index]
    assert.ok(delay >= expected * .8 && delay <= expected * 1.2)
    t.mock.timers.tick(delay)
    await tick()
    const request = workers[0].requests.shift()
    assert.equal(request.action, 'revive')
    workers[0].emit('message', {requestId:request.requestId, error:'ECONNRESET', connectionCategory:'network', health:'degraded'})
    await tick()
    assert.equal(service.list()[0].generation, first.generation)
  }
  t.mock.timers.tick(service.list()[0].lifecycle.nextRetryAt - Date.now())
  await tick()
  const request = workers[0].requests.shift()
  workers[0].emit('message', {requestId:request.requestId, error:'wrong password', connectionCategory:'authentication', health:'degraded'})
  await tick()
  assert.equal(service.list()[0].lifecycle.nextRetryAt, undefined)
  t.mock.timers.tick(300_000)
  await tick()
  assert.equal(workers[0].requests.length, 0)
})

test('failed and cancelled candidates preserve the original online worker and settings', async t => {
  const { service, workers, gates } = setup(t)
  const original = await service.open(connectionInput(), false)
  gates.set('candidate', [])
  const operation = service.startConnection(connectionInput({name:'candidate'}), 'candidate-op', original.id)
  await tick()
  await service.cancelConnection(original.id, operation.operationId)
  gates.get('candidate').forEach(release => release())
  await tick()
  const row = service.list()[0]
  assert.equal(row.generation, original.generation)
  assert.equal(row.name, original.name)
  assert.equal(row.live, true)
  assert.equal(workers[0].terminated, false)
  assert.equal(workers[1].terminated, true)
})

test('snapshot merge observes lifecycle even when availability has not changed', () => {
  const row = {id:'a', live:false, health:'offline', lifecycle:{operationId:'op',kind:'connect',status:'queued'}}
  const fresh = {...row, lifecycle:{...row.lifecycle,status:'running'}}
  assert.equal(mergeWorkspaceConnections([row], [fresh])[0].lifecycle.status, 'running')
})

test('a native operation that ignores cancellation is quarantined and only its worker is retired', async t => {
  const {service, workers} = setup(t)
  const a = await service.open(connectionInput(), false)
  const b = await service.open(connectionInput({name:'b'}), false)
  workers[0].ignoreCancel = true
  t.mock.timers.enable({apis:['setTimeout','Date'], now:1000})
  const controller = new AbortController()
  const pending = service.request(a.id,a.generation,'browse',{schema:'app'},controller.signal)
  await tick()
  controller.abort()
  await assert.rejects(pending, /取消/)
  const more = Array.from({length:2},()=>service.request(a.id,a.generation,'browse',{schema:'app'}).catch(error=>error))
  const blocked = service.request(a.id,a.generation,'browse',{schema:'app'})
  const rejected = assert.rejects(blocked)
  await tick()
  assert.equal(workers[0].requests.length,3,'quarantined work must retain a slot and preserve the three request limit')
  t.mock.timers.tick(10000)
  await rejected
  await Promise.all(more)
  assert.equal(workers[0].terminated,true)
  assert.equal(service.list().find(row => row.id === b.id).live,true)
  assert.equal(workers[1].terminated,false)
})

test('deleting an accepted profile prevents late success and snapshots cannot alter runtime state', async t => {
  const {service,gates} = setup(t)
  gates.set('slow',[])
  const started = service.startConnection(connectionInput({name:'slow'}),'delete-op')
  const snapshot = service.list()[0]
  snapshot.lifecycle.status = 'succeeded'
  assert.throws(() => service.startConnection(connectionInput(),'another-op',started.connectionId), error => error.code === 'connection_busy')
  await tick()
  await service.remove(started.connectionId)
  gates.get('slow').forEach(release => release())
  await tick()
  assert.equal(service.list().length,0)
})

test('failed update validation leaves the old worker and configuration intact', async t => {
  const {service,workers,gates} = setup(t)
  const original = await service.open(connectionInput(),false)
  gates.set('candidate',[])
  const pending = service.update(original.id,connectionInput({name:'candidate'}))
  const rejected = assert.rejects(pending,/invalid configuration/)
  await tick()
  workers[1].emit('message',{ready:false,error:'invalid configuration',category:'configuration'})
  await rejected
  const row = service.list()[0]
  assert.equal(row.name,original.name); assert.equal(row.generation,original.generation); assert.equal(row.live,true)
  assert.equal(workers[0].terminated,false); assert.equal(workers[1].terminated,true)
})

test('pending logical connections reserve the twenty connection limit synchronously', async t => {
  const {service,gates,workers} = setup(t)
  gates.set('slow',[])
  for (let i = 0; i < 20; i++) service.startConnection(connectionInput({name:'slow'}),'limit-'+i)
  assert.throws(() => service.startConnection(connectionInput(),'overflow'),error => error.code === 'connection_busy')
  await tick()
  assert.equal(workers.length,6)
  assert.equal(service.list().length,20)
})

test('Host limits preloads across workbenches and admits another connection foreground read', async t => {
  const {service,workers} = setup(t)
  const connections = await Promise.all(Array.from({length:6},(_,i)=>service.open(connectionInput({name:String(i),host:`10.0.0.${i + 1}`}),false)))
  const preloads = connections.slice(0,5).map(row => service.catalog(row.id,row.generation,{kind:'schemas',background:true}))
  await tick()
  assert.equal(workers.reduce((sum,worker)=>sum+worker.requests.length,0),4)
  const foreground = service.catalog(connections[5].id,connections[5].generation,{kind:'schemas'})
  await tick()
  assert.equal(workers[5].requests.length,1)
  workers[5].reply(); await foreground
  workers[0].reply(); await tick()
  assert.equal(workers[4].requests.length,1)
  workers.forEach(worker=>worker.reply()); await Promise.all(preloads)
})

test('catalog timeout with a cleanup receipt preserves the Worker, generation and independent query channel', async t => {
  const {service,workers}=setup(t)
  const a=await service.open(connectionInput(),false)
  const b=await service.open(connectionInput({name:'b'}),false)
  workers[0].emit('message',{resource:{id:'catalog',epoch:1,state:'ready'}})
  workers[0].emit('message',{resource:{id:'query',epoch:1,state:'ready'}})
  t.mock.timers.enable({apis:['setTimeout','Date'],now:1000})
  const metadata=service.request(a.id,a.generation,'catalog',{kind:'table',schema:'app',table:'slow'})
  const rejected=assert.rejects(metadata,/元数据超过/)
  await tick();t.mock.timers.tick(HOST_TIMEOUTS.catalog);await rejected
  assert.equal(workers[0].terminated,false)
  assert.equal(service.list().find(row=>row.id===a.id).generation,a.generation)
  workers[0].requests=[]
  const query=service.request(b.id,b.generation,'browse',{schema:'app'})
  await tick();workers[1].reply();await query
  assert.equal(workers[1].terminated,false)
})

test('resource recovery runs alongside a healthy query and rejects old resource receipts', async t => {
  const {service,workers}=setup(t)
  const a=await service.open(connectionInput(),false)
  const worker=workers[0]
  worker.emit('message',{resource:{id:'catalog',epoch:1,state:'ready'}})
  worker.emit('message',{resource:{id:'query',epoch:1,state:'ready'}})
  t.mock.timers.enable({apis:['setTimeout','Date'],now:1000})
  const query=service.request(a.id,a.generation,'browse',{schema:'app'})
  await tick()
  worker.emit('message',{resource:{id:'catalog',epoch:1,state:'degraded',category:'network'}})
  const row=service.list()[0]
  t.mock.timers.tick(row.lifecycle.nextRetryAt-Date.now());await tick()
  assert.equal(worker.requests.length,2,'recovery must not wait for the healthy business request')
  const recovery=worker.requests.find(request=>request.action==='revive')
  assert.deepEqual(recovery.input.resources,['catalog'])
  worker.emit('message',{resource:{id:'catalog',epoch:2,state:'ready'}})
  worker.emit('message',{requestId:recovery.requestId,resourceId:'catalog',resourceEpoch:2,result:{}})
  await tick()
  worker.emit('message',{resource:{id:'catalog',epoch:1,state:'degraded',category:'network'}})
  assert.equal(service.list()[0].health,'ready')
  assert.equal(service.list()[0].generation,a.generation)
  const request=worker.requests.find(request=>request.action==='browse')
  worker.emit('message',{requestId:request.requestId,result:{items:[]}});await query
  const stale=service.request(a.id,a.generation,'catalog',{kind:'schemas'})
  const rejected=assert.rejects(stale,/资源已变化/)
  await tick()
  const last=worker.requests.at(-1)
  worker.emit('message',{requestId:last.requestId,resourceId:'catalog',resourceEpoch:1,result:{items:[]}})
  await rejected
})

test('cancelled native work keeps its quota while another healthy slot remains usable', async t => {
  const {service,workers}=setup(t)
  const a=await service.open(connectionInput(),false)
  const worker=workers[0];worker.ignoreCancel=true
  worker.emit('message',{resource:{id:'query',epoch:1,state:'ready'}})
  const controller=new AbortController()
  const first=service.request(a.id,a.generation,'browse',{schema:'app'},controller.signal)
  const rejected=assert.rejects(first,/取消/)
  const rest=Array.from({length:2},()=>service.request(a.id,a.generation,'browse',{schema:'app'}))
  await tick();controller.abort();await rejected
  const fourth=service.request(a.id,a.generation,'browse',{schema:'app'})
  await tick();assert.equal(worker.requests.length,3)
  worker.emit('message',{requestId:worker.requests[0].requestId,cancelled:true})
  await tick();assert.equal(worker.requests.length,4)
  worker.reply();await Promise.all([...rest,fourth])
  assert.equal(worker.terminated,false)
})

test('disconnect cancels the old catalog read while draining', async t => {
  const {service,workers}=setup(t)
  const c=await service.open(connectionInput(),false)
  const pending=service.catalog(c.id,c.generation,{kind:'schemas'})
  const settled=assert.rejects(pending,/取消|变化|迟到/)
  await tick()
  const disconnect=service.disconnect(c.id)
  await tick()
  workers[0].reply()
  await settled
  await disconnect
  assert.equal(service.list()[0].live,false)
})

test('dispatch failures expose the worker connection category at the service boundary', async t => {
  const { service, workers } = setup(t)
  const connection = await service.open(connectionInput(), false)
  const worker = workers[0]
  const failWith = async reply => {
    const pending = service.catalog(connection.id, connection.generation, { kind: 'schemas', refresh: true })
    const captured = pending.catch(error => error)
    await tick()
    const request = worker.requests.shift()
    worker.emit('message', { requestId: request.requestId, ...reply })
    return captured
  }
  const timeout = await failWith({ error: '数据库在限定时间内没有返回结果，已按超时处理；可重试该操作。', connectionCategory: 'operation' })
  assert.match(timeout.message, /超时/)
  assert.equal(timeout.category, 'operation')
  assert.equal(timeout.connectionCategory, 'operation')
  const lost = await failWith({ error: 'Connection lost: The server closed the connection.', category: 'network', connectionCategory: 'network' })
  assert.equal(lost.category, 'network')
  assert.equal(lost.connectionCategory, 'network')
})

test('capacity refusal does not permanently block remembered recovery',async t=>{
  const {service,workers}=setup(t)
  const target=await service.open(connectionInput({rememberPassword:true}),false)
  for(let i=0;i<19;i++)await service.open(connectionInput({name:'other-'+i,host:'db'+i+'.test'}),false)
  await workers[0].terminate()
  const replacement=await service.open(connectionInput({name:'replacement',host:'replacement.test'}),false)
  await new Promise(done=>setTimeout(done,700))
  await service.disconnect(replacement.id)
  const until=Date.now()+4000
  while(!service.list().find(c=>c.id===target.id)?.live && Date.now()<until)await new Promise(done=>setTimeout(done,25))
  assert.equal(service.list().find(c=>c.id===target.id)?.live,true)
})

test('catalog pages accumulate authorization and a cached page skips a blocked catalog permit', async t => {
  const { service, workers } = setup(t)
  const connection = await service.open(connectionInput(), false)
  const worker = workers[0]
  const read = input => service.catalog(connection.id, connection.generation, input)
  const reply = async (pending, items) => {
    await tick()
    const request = worker.requests.shift()
    assert.ok(request)
    worker.emit('message', {requestId:request.requestId, result:{items}})
    return await pending
  }
  await reply(read({kind:'schemas',offset:0}), [{name:'page_one'}])
  await reply(read({kind:'schemas',offset:1,search:'two'}), [{name:'page_two'}])
  await reply(read({kind:'schemas',offset:2}), [])
  const slow = read({kind:'tables',schema:'page_one'})
  await tick()
  assert.equal(worker.requests.length, 1)
  const controller = new AbortController()
  const cached = service.catalog(connection.id,connection.generation,{kind:'schemas',offset:0},controller.signal)
  setImmediate(() => controller.abort())
  assert.deepEqual((await cached).items, [{name:'page_one'}])
  const browse = service.request(connection.id,connection.generation,'browse',{schema:'page_two',table:'demo',filterSql:''})
  await tick()
  assert.equal(worker.requests.length, 2)
  const request = worker.requests.pop()
  assert.equal(request.action, 'browse')
  worker.emit('message',{requestId:request.requestId,result:{rows:[[1]],elapsedMs:1}})
  assert.deepEqual((await browse).rows, [[1]])
  await reply(slow, [])
  await assert.rejects(read({kind:'tables',schema:'unlisted'}), /无权访问/)
})

test('stopping directory recovery keeps the online carrier and generation', async t => {
  const {service,workers}=setup(t)
  const connection=await service.open(connectionInput(),false)
  workers[0].emit('message',{resource:{id:'catalog',epoch:1,state:'degraded',category:'network'}})
  await service.cancelConnection(connection.id,connection.lifecycle.operationId)
  const current=service.list()[0]
  assert.equal(current.live,true)
  assert.equal(current.generation,connection.generation)
  assert.equal(workers[0].terminated,false)
})

test('offline AI login reconnects with saved credentials without approval', async t => {
  const {service,workers}=setup(t)
  const original=await service.open(connectionInput({rememberPassword:true}),false)
  await service.disconnect(original.id)
  await service.ensureAiConnection(original.id)
  assert.equal(service.list()[0].desiredState,'online')
  assert.equal(workers.length,2)
})

test('AI caller cancellation stops waiting on a shared recovery without cancelling it', async t => {
  const {service,workers,gates}=setup(t)
  const original=await service.open(connectionInput({rememberPassword:true}),false)
  t.mock.timers.enable({apis:['setTimeout','Date'],now:1000})
  gates.set('fixture',[])
  await workers[0].terminate()
  t.mock.timers.tick(service.list()[0].lifecycle.nextRetryAt-Date.now())
  await tick()
  assert.equal(service.list()[0].live,false)
  assert.equal(service.list()[0].lifecycle.status,'running')
  const controller=new AbortController(), reason=new Error('AI caller cancelled')
  const waiting=service.ensureAiConnection(original.id,controller.signal)
  await tick()
  controller.abort(reason)
  await assert.rejects(waiting,error=>error===reason)
  assert.equal(workers[1].terminated,false)
  gates.get('fixture').forEach(release=>release())
  for (let attempt = 0; attempt < 100 && !service.list()[0].live; attempt++) await tick()
  assert.equal(service.list()[0].live,true)
})

test('local recovery does not commit unchanged configuration', async t => {
  const {service,workers}=setup(t)
  const original=await service.open(connectionInput(),false)
  t.mock.timers.enable({apis:['setTimeout','Date'],now:1000})
  service.commitConnections=()=>{throw new Error('config store unavailable')}
  workers[0].emit('message',{resource:{id:'catalog',epoch:1,state:'degraded',category:'network'}})
  t.mock.timers.tick(service.list()[0].lifecycle.nextRetryAt-Date.now())
  await tick()
  const revive=workers[0].requests.shift()
  assert.equal(revive.action,'revive')
  workers[0].emit('message',{resource:{id:'catalog',epoch:2,state:'ready'}})
  workers[0].emit('message',{requestId:revive.requestId,result:{}})
  await tick()
  assert.equal(service.list()[0].generation,original.generation)
  assert.equal(service.list()[0].health,'ready')
})

test('dispose joins the cooperative close of a replaced worker', async t => {
  const {service,workers}=setup(t)
  const original=await service.open(connectionInput(),false)
  const old=workers[0]
  service.connectionRuntime.records.get(original.id).entry.cooperative=true
  await service.update(original.id,connectionInput({host:'new.example'}))
  let disposed=false
  const shutdown=service.dispose().then(()=>{disposed=true})
  await tick()
  assert.equal(disposed,false)
  assert.equal(old.requests[0]?.action,'shutdown')
  old.reply()
  await shutdown
  assert.equal(old.terminated,true)
})

test('disconnect stops new work and keeps a dispatched write receipt during drain', async t => {
  const {service,workers}=setup(t)
  const row=await service.open(connectionInput(),false)
  const pending=service.request(row.id,row.generation,'maintenance',{kind:'execute'})
  await tick()
  assert.equal(workers[0].requests[0]?.action,'maintenance')
  const closing=service.disconnect(row.id)
  await tick()
  assert.equal(service.snapshot().connections[0].closing,true)
  await assert.rejects(service.catalog(row.id,row.generation,{kind:'schemas'}),/变化/)
  const request=workers[0].requests.shift()
  workers[0].emit('message',{requestId:request.requestId,result:{status:'success'}})
  assert.equal((await pending).status,'success')
  await closing
  assert.equal(workers[0].terminated,true)
})

test('a carrier exit keeps the logical connection identity instead of looking like a new connection', async t => {
  const { service, workers } = setup(t)
  const connection = await service.open(connectionInput(), false)
  await workers[0].terminate()
  await tick()
  const row = service.list()[0]
  assert.equal(row.live, false)
  // 代次/配置版本是“逻辑连接身份”：载体崩溃或空闲回收后客户端仍应把它当成同一条连接，保留已加载目录。
  assert.equal(row.generation, connection.generation)
  assert.equal(row.configRevision, connection.configRevision)
})

test('a cloned catalog result holds the permit through cleanup, drops cancelled waiters and rechecks the cache', async t => {
  const { service, workers } = setup(t)
  const { id, generation } = await service.open(connectionInput(), false)
  const worker = workers[0], initial = worker.listenerCount('message')
  const read = (table, signal) => service.catalog(id, generation, { kind: 'table', schema: 'app', table }, signal)
  const controller = new AbortController()
  const first = read('a'), cancelled = read('b', controller.signal), duplicate = read('a'), next = read('c')
  await tick()
  controller.abort()
  await assert.rejects(cancelled, /取消/)
  assert.equal(worker.requests.length, 1)
  const { requestId } = worker.requests[0]
  worker.emit('message', { requestId, result: { items: [{name:'original'}] }, cleanupPending: true })
  const result = await first
  result.items[0].name = 'modified'
  assert.ok(result.cleanup instanceof Promise)
  assert.deepEqual(Object.keys(result), ['items'])
  worker.emit('message', { requestId, cleanup: {status:'isolated'} })
  await tick()
  assert.equal(worker.requests.length, 1)
  worker.emit('message', { requestId, cleanup: {status:'released'} })
  await tick()
  assert.deepEqual(await duplicate, {items:[{name:'original'}]})
  assert.deepEqual(worker.requests.map(row => row.input.table), ['a', 'c'])
  worker.reply()
  await next
  assert.equal(worker.listenerCount('message'), initial)
})
