import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { ConnectionService } from '../src/host/connection-service.ts'
import { publicConnection } from '../src/host/saved-connections.ts'
import { memoryPasswordProtector } from './helpers/memory-password-protector.ts'
import { createSourceRuntime, sourceAdapter } from '../src/host/source-runtime.mjs'
import { createReadonlyQueryPool } from '../src/host/query-pool.mjs'
import { createSessionManager } from '../src/host/session-manager.mjs'
import { read as readObCatalog } from '../src/host/data-sources/oceanbase-oracle/catalog.mjs'
import { connectionFailure } from '../src/host/connection-failure.mjs'
import { read as readOracleCatalog } from '../src/host/data-sources/oracle/catalog.mjs'
import { connectionInput, temporaryDirectory } from './helpers.mjs'
const tick = () => new Promise(resolve => setImmediate(resolve))
function setup(t, protector = memoryPasswordProtector, owners = new Set(['a','b'])) {
  const workers = []
  class FixtureWorker extends EventEmitter {
    requests = []; initial; dead = false
    postMessage(message) {
      if (message.cancel) return
      if (message.action === 'shutdown') {queueMicrotask(()=>this.emit('message',{requestId:message.requestId,result:{closed:true}}));return}
      if (!message.requestId) {this.initial = structuredClone(message.input); queueMicrotask(()=>this.emit('message',{ready:true,result:{version:'fixture',database:'app',elapsedMs:1,resources:[{id:'catalog',epoch:1,state:'ready'}]}}))}
      else this.requests.push(message)
    }
    async terminate() {if(!this.dead){this.dead=true;this.emit('exit',0)}return 0}
  }
  const service = new ConnectionService(owner=>owners.has(owner),temporaryDirectory(t,'connection-complete-'),undefined,protector,undefined,undefined,()=>{const worker=new FixtureWorker();workers.push(worker);return worker})
  t.after(()=>service.dispose())
  return {service,workers,owners}
}
test('candidate exit while password protection is pending cannot publish an online connection',async t=>{
  let release
  const {service,workers}=setup(t,{...memoryPasswordProtector,protect:async value=>{await new Promise(resolve=>{release=resolve});return memoryPasswordProtector.protect(value)}})
  const pending=service.open(connectionInput({rememberPassword:true}),false)
  const outcome=pending.catch(error=>error)
  for(let index=0;index<100&&!release;index++)await tick()
  if(!release)throw await outcome
  await workers[0].terminate();release()
  assert.ok(await outcome instanceof Error)
  assert.equal(service.list().some(row=>row.live),false)
})
test('a folder move during password protection is preserved by the pending edit',async t=>{
  let release,block=false
  const {service}=setup(t,{...memoryPasswordProtector,protect:async value=>{if(block)await new Promise(resolve=>{release=resolve});return memoryPasswordProtector.protect(value)}})
  const original=await service.open(connectionInput({rememberPassword:true}),false)
  service.organizeWorkspace({folders:[{id:'f',name:'Folder'}],connections:[{id:original.id}]})
  block=true
  const pending=service.update(original.id,connectionInput({name:'edited',host:'other.test',rememberPassword:true}))
  const outcome=pending.catch(error=>error)
  for(let index=0;index<100&&!release;index++)await tick()
  if(!release)throw await outcome
  const before=service.snapshot()
  service.moveConnection({id:original.id,revision:before.structureRevision,beforeId:null,folderId:'f'})
  release()
  const updated=await outcome
  assert.equal(updated.name,'edited')
  assert.equal(service.list()[0].folderId,'f')
  assert.equal(service.list()[0].name,'edited')
})

test('connection snapshots include independent cloned resource states',()=>{
  const resources=[{id:'catalog',epoch:2,state:'degraded',category:'network'}]
  const result=publicConnection({id:'c',settings:connectionInput()},{id:'c',live:true,resources,configRevision:3})
  assert.deepEqual(result.resources,resources);assert.equal(result.configRevision,3)
  result.resources[0].state='ready';assert.equal(resources[0].state,'degraded')
})
test('replacing a saved login preserves folder ownership',async t=>{
  const {service}=setup(t)
  const original=await service.open(connectionInput(),false)
  service.organizeWorkspace({folders:[{id:'f',name:'Folder'}],connections:[{id:original.id,folderId:'f'}]})
  await service.update(original.id,connectionInput({host:'other.test'}))
  assert.equal(service.list()[0].folderId,'f')
})
test('same login policy updates stamp current policy and configuration revision on new dispatches',async t=>{
  const {service,workers}=setup(t)
  const original=await service.open(connectionInput({rememberPassword:true}),false)
  const updated=await service.update(original.id,connectionInput({password:'',useSavedPassword:true,rememberPassword:true,environment:'uat'}))
  const pending=service.catalog(original.id,original.generation,{kind:'schemas'})
  await tick()
  const request=workers[0].requests.shift()
  workers[0].emit('message',{requestId:request.requestId,result:{items:[]}})
  await pending
  assert.equal(workers.length,1);assert.equal(request.policy.environment,'uat')
  assert.equal(request.policy.configRevision,updated.configRevision)
  assert.ok(updated.configRevision>original.configRevision)
})
test('resource recovery survives removal of the conversation that accepted the login',async t=>{
  const {service,workers,owners}=setup(t)
  await service.open(connectionInput({rememberPassword:true}),false)
  owners.delete('a');await service.releaseOwner('a')
  t.mock.timers.enable({apis:['setTimeout','Date'],now:1000})
  workers[0].emit('message',{resource:{id:'catalog',epoch:1,state:'degraded',category:'network'}})
  t.mock.timers.tick(service.list()[0].lifecycle.nextRetryAt-Date.now());await tick()
  const request=workers[0].requests.shift()
  assert.equal(request?.action,'revive')
  workers[0].emit('message',{requestId:request.requestId,result:{version:'fixture',database:'app'}})
  await tick()
})
test('native cancellation is a separate settlement and keeps a resource reserved',async t=>{
  const port=new EventEmitter(),replies=[];port.postMessage=reply=>replies.push(reply)
  let finishExecute,finishCleanup
  const runtime=createSourceRuntime({port,adapter:sourceAdapter(async()=>{await new Promise(resolve=>{finishExecute=resolve});return {cancelled:true,error:'cancelled'}},
    {initialize:async()=>{},cancel:async()=>{await new Promise(resolve=>{finishCleanup=resolve});return {status:'released'}}})})
  t.after(()=>runtime.close());await runtime.start()
  port.emit('message',{requestId:'one',action:'read'});port.emit('message',{requestId:'one',cancel:true})
  await tick();finishExecute();await tick()
  assert.equal(runtime.inflight.has('one'),true)
  assert.equal(replies.find(reply=>reply.requestId==='one')?.cleanupPending,true)
  finishCleanup();await tick()
  assert.equal(runtime.inflight.has('one'),false)
  assert.equal(replies.find(reply=>reply.cleanup)?.cleanup.status,'released')
})
test('failed physical destruction closes the pool without releasing a fictional free slot',async()=>{
  let created=0,unsafe=0
  const pool=createReadonlyQueryPool({size:1,create:async()=>({id:++created}),prepare:async()=>{},reset:async()=>{},destroy:async()=>{throw new Error('native close failed')},onUnsafe:()=>unsafe++})
  const lease=await pool.acquire('app');await lease.discard();await tick()
  assert.equal(pool.stats().live,1);assert.equal(pool.stats().closed,true)
  await assert.rejects(pool.acquire('app'));assert.equal(created,1);assert.equal(unsafe,1)
})
test('catalog close failure cannot reopen another physical catalog',async()=>{
  let created=0
  const sessions=createSessionManager({dialect:'mysql',createCatalog:async()=>({id:++created}),probe:async()=>({identity:'same'}),destroy:async()=>{throw new Error('native close failed')},
    recovery:{isFatalCatalog:()=>true,discardOnCancel:true,discardOnTimeout:()=>false}})
  await sessions.ensureCatalog();await sessions.withCatalog(async()=>{throw new Error('network loss')}).catch(()=>{})
  await assert.rejects(sessions.recoverCatalog());assert.equal(created,1)
})
test('OceanBase optional dictionaries propagate a native transport failure',async()=>{
  const db={closed:false,client:{closed:false},execute:async sql=>{
    if(sql.startsWith('SELECT c.column_name'))return {metaData:[{name:'NAME'},{name:'TYPE'}],rows:[['ID','NUMBER']]}
    throw Object.assign(new Error('native timeout'),{code:'OB_BRIDGE_TIMEOUT',category:'network'})
  }}
  await assert.rejects(readObCatalog(db,{kind:'table',schema:'APP',table:'T'}),error=>error.code==='OB_BRIDGE_TIMEOUT')
})
test('HTTP endpoint server rejection is not evidence that the Nacos transport or login failed',()=>{
  assert.equal(connectionFailure({code:'remote',message:'Nacos 请求失败（HTTP 500）。'}),'operation')
})
test('common runtime and Oracle optional budget return completed fields before the hard deadline',async t=>{
  await import('oracledb')
  t.mock.timers.enable({apis:['setTimeout','Date'],now:1000})
  const port=new EventEmitter(),replies=[];port.postMessage=reply=>replies.push(reply)
  const db={callTimeout:10000,execute:async sql=>{
    const allowance=db.callTimeout
    await new Promise(resolve=>setTimeout(resolve,Math.min(3000,allowance)))
    if(allowance<3000)throw Object.assign(new Error('DPI-1067 call timeout'),{code:'DPI-1067'})
    return {rows:/^SELECT\s+(?:\/\*\+\s*NO_PARALLEL\s*\*\/\s+)?c\.column_name/.test(sql)?[{NAME:'ID',TYPE:'NUMBER'}]:[]}
  }}
  const runtime=createSourceRuntime({port,resourceFor:()=> 'catalog',adapter:sourceAdapter(async(_request,context)=>({result:await readOracleCatalog(db,{kind:'table',schema:'APP',table:'T',detailScope:'full'},context.signal)}),{initialize:async()=>{}})})
  t.after(()=>runtime.close());await runtime.start()
  port.emit('message',{requestId:'budget',action:'catalog'});await tick()
  for(let index=0;index<3;index++){t.mock.timers.tick(3000);await tick()}
  t.mock.timers.tick(1000);await tick()
  const reply=replies.find(message=>message.requestId==='budget')
  assert.equal(reply?.result?.columns[0].name,'ID')
  assert.equal(reply.result.storage.status,'unavailable')
  assert.equal(replies.some(message=>message.closed),false)
})


test('confirmed business receipts retain Host query permits until independent cleanup receipts',async t=>{
  const {service,workers}=setup(t)
  const connection=await service.open(connectionInput(),false),worker=workers[0]
  const first=Array.from({length:3},()=>service.request(connection.id,connection.generation,'manual-query',{schema:'app',sql:'SELECT 1'}))
  await tick();assert.equal(worker.requests.length,3)
  const requests=worker.requests.splice(0)
  for(const request of requests)worker.emit('message',{requestId:request.requestId,result:{columns:['id'],rows:[['1']],elapsedMs:1,truncated:false},cleanupPending:true})
  await Promise.all(first)
  const fourth=service.request(connection.id,connection.generation,'manual-query',{schema:'app',sql:'SELECT 2'})
  await tick();assert.equal(worker.requests.length,0)
  worker.emit('message',{requestId:requests[0].requestId,cleanup:{status:'released'}})
  await tick();assert.equal(worker.requests.length,1)
  const request=worker.requests.shift();worker.emit('message',{requestId:request.requestId,result:{columns:['id'],rows:[['2']],elapsedMs:1,truncated:false}})
  await fourth
  for(const request of requests.slice(1))worker.emit('message',{requestId:request.requestId,cleanup:{status:'released'}})
})

test('retired resources reject delayed events and newer physical epochs can become ready',async t=>{
  const {service,workers}=setup(t);await service.open(connectionInput(),false)
  const worker=workers[0],emit=resource=>worker.emit('message',{resource})
  emit({id:'catalog',epoch:1,state:'retired'})
  emit({id:'catalog',epoch:1,state:'degraded',category:'network'})
  assert.deepEqual(service.list()[0].resources,[])
  emit({id:'catalog',epoch:2,state:'ready'})
  emit({id:'catalog',epoch:1,state:'degraded',category:'network'})
  assert.equal(service.list()[0].resources[0].epoch,2)
  assert.equal(service.list()[0].health,'ready')
})

test('resources recover independently and only the remaining damaged resource is retried',async t=>{
  const {service,workers}=setup(t);await service.open(connectionInput({rememberPassword:true}),false)
  t.mock.timers.enable({apis:['setTimeout','Date'],now:1000})
  const worker=workers[0]
  for(const id of ['catalog','query'])worker.emit('message',{resource:{id,epoch:1,state:'degraded',category:'network'}})
  t.mock.timers.tick(5000);await tick()
  const first=worker.requests.shift();assert.deepEqual(first.input.resources.sort(),['catalog','query'])
  worker.emit('message',{resource:{id:'query',epoch:2,state:'ready'}})
  worker.emit('message',{requestId:first.requestId,error:'catalog unavailable',connectionCategory:'network'})
  await tick()
  const next=service.list()[0].lifecycle.nextRetryAt
  t.mock.timers.tick(Math.max(1,next-Date.now()));await tick()
  const second=worker.requests.shift();assert.deepEqual(second.input.resources,['catalog'])
  worker.emit('message',{resource:{id:'catalog',epoch:2,state:'ready'}})
  worker.emit('message',{requestId:second.requestId,result:{version:'fixture',database:'app'}})
  await tick();assert.equal(service.list()[0].health,'ready')
})


test('cleanup grace expiry retains the reservation until the execution carrier confirms exit',async t=>{
  const {service,workers}=setup(t),connection=await service.open(connectionInput(),false),worker=workers[0]
  t.mock.timers.enable({apis:['setTimeout','Date'],now:1000})
  const pending=service.request(connection.id,connection.generation,'manual-query',{schema:'app',sql:'SELECT 1'})
  await tick();const request=worker.requests.shift()
  let finishExit,terminateCalls=0;worker.terminate=()=>{if(worker.dead||++terminateCalls>1){worker.dead=true;worker.emit('exit',0);return Promise.resolve(0)}return new Promise(resolve=>{finishExit=()=>{worker.dead=true;worker.emit('exit',0);resolve(0)}})}
  worker.emit('message',{requestId:request.requestId,result:{columns:['id'],rows:[['1']],elapsedMs:1,truncated:false},cleanupPending:true})
  const result=await pending;let released=false;void result.cleanup.then(()=>{released=true})
  t.mock.timers.tick(10000);await tick()
  assert.equal(typeof finishExit,'function');assert.equal(released,false)
  finishExit();await tick();assert.equal(released,true)
})
