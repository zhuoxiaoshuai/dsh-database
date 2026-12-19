import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { read } from '../../../src/host/data-sources/oracle/catalog.mjs'
import { oracleDialect } from '../../../src/host/data-sources/oracle/driver.mjs'
import { createSessionManager } from '../../../src/host/session-manager.mjs'
import { SchemaCache } from '../../../src/client/schema/schema-cache.ts'
import { ConnectionService } from '../../../src/host/connection-service.ts'
import { memoryPasswordProtector } from '../../support/memory-password-protector.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
import { connectionInput } from '../../support/connection.mjs'
const tick=()=>new Promise(resolve=>setImmediate(resolve))

test('Oracle session initialization runs once and idle time or healthy recovery adds no SQL', async t=>{
  const statements=[]
  const db={isHealthy:()=>true,execute:async sql=>{statements.push(sql);return {rows:[['SERVICE']]}}}
  const sessions=createSessionManager({dialect:'oracle',createCatalog:async()=>db,destroy:async()=>{},probe:conn=>oracleDialect.probe(conn)})
  t.after(()=>sessions.close())
  await sessions.ensureCatalog()
  assert.equal(statements.length,2)
  assert.equal(statements.filter(sql=>sql.startsWith('ALTER SESSION')).length,1)
  t.mock.timers.enable({apis:['setTimeout','setInterval','Date'],now:1000})
  t.mock.timers.tick(600000)
  await sessions.recoverCatalog()
  assert.equal(statements.length,2)
})

test('editor requests only explicitly referenced table columns, without whole schema prewarming',async()=>{
  let statements=0
  const db={callTimeout:5000,execute:async()=>{statements++;return {rows:[]}}}
  const connection={id:'oracle',generation:'g',dialect:'oracle',live:true}
  const cache=new SchemaCache(async (_connection,input)=>input.kind==='tables'
    ? {items:['A','B','C'].map(name=>({name,kind:'TABLE'})),collectedAt:'',source:'fixture'}
    : read(db,input),{emitCoalesceMs:0})
  try {
    cache.warmSchema(connection,'APP')
    await tick();assert.equal(statements,0)
    cache.prefetchColumns(connection,'APP',['A','B','C'])
    for(let i=0;i<100 && cache.readiness(connection,'APP').columnsReady<3;i++)await tick()
    assert.equal(cache.readiness(connection,'APP').columnsReady,3)
    assert.equal(statements,3)
    assert.ok(cache.columnsSnapshot(connection,'APP','A'))
    assert.equal(cache.detailSnapshot(connection,'APP','A'),undefined)
    await cache.loadTable(connection,'APP','A')
    assert.ok(cache.detailSnapshot(connection,'APP','A').indexes)
    assert.ok(statements>3,'opening details must perform its own complete read')
  }finally{cache.cancelPending()}
})

test('healthy slow Oracle metadata respects the aggregate budget and does not replace the Worker',async t=>{
  const workers=[]
  class Transport extends EventEmitter {
    terminated=false;statements=[]
    postMessage(message){
      if(message.cancel)return
      if(!message.requestId){queueMicrotask(()=>this.emit('message',{ready:true,result:{version:'19c-fixture',database:'APP',databases:[],elapsedMs:1}}));return}
      const db={callTimeout:5000,execute:async sql=>{this.statements.push(sql);await new Promise(resolve=>setTimeout(resolve,1800));return {rows:[]}}}
      void read(db,message.input).then(result=>this.emit('message',{requestId:message.requestId,result}),error=>this.emit('message',{requestId:message.requestId,error:error.message}))
    }
    async terminate(){this.terminated=true;this.emit('exit',0);return 0}
  }
  const service=new ConnectionService(()=>true,temporaryDirectory(t,'oracle-budget-'),undefined,memoryPasswordProtector,undefined,undefined,()=>{const worker=new Transport();workers.push(worker);return worker})
  t.after(()=>service.dispose())
  const connection=await service.open(connectionInput({dialect:'oracle',database:'APP',port:1521}),false)
  t.mock.timers.enable({apis:['setTimeout','Date'],now:1000})
  let finished=false
  const pending=service.request(connection.id,connection.generation,'catalog',{kind:'table',schema:'APP',table:'SLOW',detailScope:'full'}).finally(()=>{finished=true})
  await tick()
  for(let i=0;i<9 && !finished;i++){t.mock.timers.tick(1800);await tick()}
  const result=await pending
  assert.equal(workers[0].terminated,false)
  assert.ok(workers[0].statements.length<9)
  assert.equal(result.typeContext.typeRevisions.status,'unavailable')
  assert.equal(service.list()[0].generation,connection.generation)
  assert.equal(service.list()[0].live,true)
})
