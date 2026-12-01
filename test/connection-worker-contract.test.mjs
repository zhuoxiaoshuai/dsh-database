import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_QUERY_PAGE_SIZE } from '../src/shared/limits.ts'
import {Worker} from 'node:worker_threads'
const loader=new URL('./fixtures/connection-native-loader.mjs',import.meta.url).href
function spawn(t,entry,input,testOnly=false,workerData,connectionId){
  const worker=new Worker(new URL('../src/host/'+entry,import.meta.url),{execArgv:['--import',loader],workerData:{source:input.dialect,...workerData}}),messages=[]
  const wait=predicate=>new Promise((resolve,reject)=>{
    const old=messages.find(predicate);if(old){resolve(old);return}
    const timer=setTimeout(()=>{cleanup();reject(new Error('Worker contract deadline'))},10000)
    const onMessage=message=>{if(predicate(message)){cleanup();resolve(message)}}
    const onError=error=>{cleanup();reject(error)}
    const cleanup=()=>{clearTimeout(timer);worker.off('message',onMessage);worker.off('error',onError)}
    worker.on('message',onMessage);worker.once('error',onError)
  })
  worker.on('message',message=>messages.push(message));t.after(()=>worker.terminate())
  const ready=wait(message=>message.ready!==undefined)
  worker.postMessage({input,testOnly,connectionId})
  return {worker,messages,wait,ready}
}
const inputs={
  mysql:{dialect:'mysql',host:'fixture',port:3306,database:'app',username:'reader',password:'fixture'},
  oracle:{dialect:'oracle',host:'fixture',port:1521,database:'SERVICE',oracleMode:'service',username:'READER',password:'fixture'},
  'oceanbase-oracle':{dialect:'oceanbase-oracle',host:'fixture',port:2881,database:'APP',tenant:'tenant',username:'READER',password:'fixture'},
  redis:{dialect:'redis',host:'fixture',port:6379,database:'0',redisMode:'standalone',username:'',password:''},
  nacos:{dialect:'nacos',host:'fixture',port:8848,protocol:'http',contextPath:'/nacos',database:'',username:'',password:''},
  kafka:{dialect:'kafka',brokers:['fixture:9092'],saslMechanism:'none'},
}
for(const [source,input]of Object.entries(inputs))for(const testOnly of [false,true])test(`published ${source} Worker ${testOnly?'test':'normal'} initializes its actual source before ready`,async t=>{
  const entry=['mysql','oracle','oceanbase-oracle'].includes(source)?'connection-worker.mjs':source+'-worker.mjs'
  const fixture=spawn(t,entry,input,testOnly),ready=await fixture.ready
  assert.equal(ready.ready,true,ready.error)
  assert.equal(typeof ready.result.version,'string')
  if(!testOnly){assert.ok(ready.result.resources.some(resource=>resource.state==='ready'));assert.equal(ready.result.runtimeProtocol,2)}
  if(source==='redis')assert.ok(fixture.messages.some(message=>message.fixtureEvent?.args?.[0]==='PING'))
})
test('published Redis Worker restamps an adopted candidate bucket with the real connection id',async t=>{
  const fixture=spawn(t,'redis-worker.mjs',inputs.redis,false,{},'redis-candidate')
  assert.equal((await fixture.ready).connectionId,'redis-candidate')
  fixture.worker.postMessage({requestId:'adopt',action:'adopt',connectionId:'redis-candidate',targetConnectionId:'redis-real'})
  const adopted=await fixture.wait(message=>message.requestId==='adopt')
  assert.equal(adopted.connectionId,'redis-real')
  fixture.worker.postMessage({requestId:'scan-real',action:'redis-scan',connectionId:'redis-real',input:{database:'0',cursor:'0',pattern:'*'}})
  const scan=await fixture.wait(message=>message.requestId==='scan-real'&&(message.result||message.error))
  assert.equal(scan.error,undefined)
  assert.equal(scan.connectionId,'redis-real')
  fixture.worker.postMessage({requestId:'shutdown-real',action:'shutdown',connectionId:'redis-real'})
  const closed=await fixture.wait(message=>message.requestId==='shutdown-real')
  assert.equal(closed.result.closed,true)
  assert.equal(closed.connectionId,'redis-real')
})
test('published Redis Worker keeps an active DB1 client when DB2 is opened',async t=>{
  const fixture=spawn(t,'redis-worker.mjs',inputs.redis,false,{blockRedisDb1:true});await fixture.ready
  fixture.worker.postMessage({requestId:'db1',action:'redis-scan',input:{database:'1',cursor:'0',pattern:'*'}})
  await fixture.wait(message=>String(message.fixtureEvent?.database)==='1'&&message.fixtureEvent?.args?.[0]==='SCAN')
  fixture.worker.postMessage({requestId:'db2',action:'redis-scan',input:{database:'2',cursor:'0',pattern:'*'}})
  await fixture.wait(message=>message.requestId==='db2'&&message.result)
  assert.equal(fixture.messages.some(message=>message.fixtureEvent?.kind==='close'&&String(message.fixtureEvent.database)==='1'),false)
  fixture.worker.postMessage({fixtureRelease:true})
  assert.ok((await fixture.wait(message=>message.requestId==='db1'&&message.result)).result)
})
test('cancelling a Redis read keeps the shared client alive',async t=>{
  const fixture=spawn(t,'redis-worker.mjs',{...inputs.redis,database:'1'},false,{blockRedisDb1:true});await fixture.ready
  fixture.worker.postMessage({requestId:'home-scan',action:'redis-scan',input:{database:'1',cursor:'0',match:'*'}})
  await fixture.wait(message=>String(message.fixtureEvent?.database)==='1'&&message.fixtureEvent?.args?.[0]==='SCAN')
  fixture.worker.postMessage({requestId:'home-scan',cancel:true})
  await new Promise(resolve=>setTimeout(resolve,50))
  assert.equal(fixture.messages.some(message=>message.fixtureEvent?.kind==='close'&&String(message.fixtureEvent.database)==='1'),false,'cancel must not close the shared Redis client')
  fixture.worker.postMessage({fixtureRelease:true})
  await fixture.wait(message=>message.requestId==='home-scan')
  const scans = () => fixture.messages.filter(message=>String(message.fixtureEvent?.database)==='1'&&message.fixtureEvent?.args?.[0]==='SCAN').length
  const before = scans()
  fixture.worker.postMessage({requestId:'after-scan',action:'redis-scan',input:{database:'1',cursor:'0',match:'*'}})
  await fixture.wait(()=>scans()>before)
  fixture.worker.postMessage({fixtureRelease:true})
  assert.ok((await fixture.wait(message=>message.requestId==='after-scan'&&message.result)).result)
})
test('cancelling a Redis read does not quarantine the shared resource for the next read',async t=>{
  const fixture=spawn(t,'redis-worker.mjs',{...inputs.redis,database:'1'},false,{blockRedisDb1:true});await fixture.ready
  const scans=()=>fixture.messages.filter(message=>String(message.fixtureEvent?.database)==='1'&&message.fixtureEvent?.args?.[0]==='SCAN').length
  fixture.worker.postMessage({requestId:'first',action:'redis-scan',input:{database:'1',cursor:'0',match:'*'}})
  await fixture.wait(()=>scans()===1)
  fixture.worker.postMessage({requestId:'first',cancel:true})
  fixture.worker.postMessage({requestId:'second',action:'redis-scan',input:{database:'1',cursor:'0',match:'*'}})
  await fixture.wait(()=>scans()===2)
  assert.equal(fixture.messages.some(message=>message.requestId==='second'&&message.code==='connection_busy'),false)
  fixture.worker.postMessage({fixtureRelease:true})
  await fixture.wait(message=>message.requestId==='second'&&(message.result||message.error))
})
test('a Redis revive while a read is in flight retires the old client only after the read releases its lease',async t=>{
  const fixture=spawn(t,'redis-worker.mjs',{...inputs.redis,database:'1'},false,{blockRedisDb1:true});await fixture.ready
  const closed=()=>fixture.messages.some(message=>message.fixtureEvent?.kind==='close'&&String(message.fixtureEvent.database)==='1')
  fixture.worker.postMessage({requestId:'reading',action:'redis-scan',input:{database:'1',cursor:'0',match:'*'}})
  await fixture.wait(message=>String(message.fixtureEvent?.database)==='1'&&message.fixtureEvent?.args?.[0]==='SCAN')
  fixture.worker.postMessage({requestId:'revive',action:'revive',input:{resources:['transport']}})
  const revived=await fixture.wait(message=>message.requestId==='revive'&&(message.result||message.error))
  assert.equal(revived.error,undefined)
  assert.equal(closed(),false,'the leased Redis client must stay open during revive')
  assert.equal(fixture.messages.some(message=>message.resource?.id==='transport'&&message.resource?.state==='degraded'),false,'intentional retire must not publish degraded')
  fixture.worker.postMessage({fixtureRelease:true})
  await fixture.wait(message=>message.requestId==='reading'&&(message.result||message.error))
  await fixture.wait(()=>closed())
})
test('a Redis revive repairs both the transport and a requested database client',async t=>{
  const fixture=spawn(t,'redis-worker.mjs',{...inputs.redis,database:'0'},false);await fixture.ready
  const opens=()=>fixture.messages.filter(message=>message.fixtureEvent?.kind==='open'&&String(message.fixtureEvent.database)==='1').length
  fixture.worker.postMessage({requestId:'db1',action:'redis-scan',input:{database:'1',cursor:'0',match:'*'}})
  await fixture.wait(message=>message.requestId==='db1'&&message.result)
  assert.equal(opens(),1)
  fixture.worker.postMessage({requestId:'repair',action:'revive',input:{resources:['transport','db:1']}})
  const repaired=await fixture.wait(message=>message.requestId==='repair'&&(message.result||message.error))
  assert.equal(repaired.error,undefined)
  await fixture.wait(()=>opens()===2)
})
test('published Oracle maintenance factory applies all required session settings once',async t=>{
  const worker=new Worker(new URL('./fixtures/connection-driver-runner.mjs',import.meta.url),{execArgv:['--import',loader]}),statements=[]
  t.after(()=>worker.terminate())
  await new Promise((resolve,reject)=>{worker.on('message',message=>{if(message.fixtureEvent?.sql)statements.push(message.fixtureEvent.sql);if(message.done)resolve()});worker.once('error',reject)})
  assert.equal(statements.length,3)
  for(const setting of ['NLS_DATE_FORMAT','NLS_NUMERIC_CHARACTERS','TIME_ZONE','ERROR_ON_OVERLAP_TIME'])assert.equal(statements.filter(sql=>sql.includes(setting)).length,1)
})

for(const [source,input]of Object.entries(inputs))test(`published ${source} Worker confirms cooperative physical shutdown`,async t=>{
  const entry=['mysql','oracle','oceanbase-oracle'].includes(source)?'connection-worker.mjs':source+'-worker.mjs'
  const fixture=spawn(t,entry,input,false);await fixture.ready
  fixture.worker.postMessage({requestId:'shutdown',action:'shutdown'})
  const closed=await fixture.wait(message=>message.requestId==='shutdown')
  assert.equal(closed.result.closed,true)
})

for (const source of ['mysql','oracle','oceanbase-oracle']) test(`published ${source} browse uses the same physical execution session for two pages`, async t => {
  const fixture = spawn(t,'connection-worker.mjs',inputs[source])
  assert.equal((await fixture.ready).ready,true)
  const driver = source === 'oceanbase-oracle' ? 'jdbc' : source
  const schema = source === 'mysql' ? 'app' : source === 'oracle' ? 'READER' : 'APP'
  const opens = () => fixture.messages.filter(message=>message.fixtureEvent?.kind==='open'&&message.fixtureEvent?.driver===driver).length
  assert.equal(opens(),1)
  for (const page of [0,1]) {
    const requestId = 'page-' + page
    fixture.worker.postMessage({requestId,action:'browse',input:{schema,table:'DEMO',page,filterSql:'VALUE > 0',sort:{column:'VALUE',direction:'ASC'}}})
    const reply = await fixture.wait(message=>message.requestId===requestId&&(message.result||message.error))
    assert.equal(reply.error,undefined)
    assert.deepEqual(reply.result.rows,[['9007199254740993']])
    assert.match(reply.result.generatedSql, new RegExp('OFFSET ' + page * DEFAULT_QUERY_PAGE_SIZE))
    assert.equal(opens(),2)
    assert.ok(reply.result.timings.acquireMs>=0)
  }
})

test('a blocked catalog owner does not block browse and cancelling its waiter leaves the owner alone', async t => {
  const fixture = spawn(t,'connection-worker.mjs',inputs.mysql,false,{blockCatalog:true})
  assert.equal((await fixture.ready).ready,true)
  const request = (requestId,action,input) => fixture.worker.postMessage({requestId,action,input})
  const catalogReads = () => fixture.messages.filter(message=>message.fixtureEvent?.sql==='SHOW DATABASES').length
  request('catalog-owner','catalog',{kind:'schemas'})
  await fixture.wait(()=>catalogReads()===1)
  request('catalog-waiter','catalog',{kind:'schemas'})
  fixture.worker.postMessage({requestId:'catalog-waiter',cancel:true})
  const waiting = await fixture.wait(message=>message.requestId==='catalog-waiter'&&message.error)
  assert.equal(waiting.cancelled,true)
  assert.equal(catalogReads(),1)
  assert.equal(fixture.messages.some(message=>message.fixtureEvent?.kind==='close'),false)
  request('browse','browse',{schema:'app',table:'DEMO',filterSql:''})
  const browse = await fixture.wait(message=>message.requestId==='browse'&&message.result)
  assert.deepEqual(browse.result.rows,[['9007199254740993']])
  fixture.worker.postMessage({requestId:'catalog-owner',cancel:true})
  fixture.worker.postMessage({fixtureCatalogRelease:true})
  const owner = await fixture.wait(message=>message.requestId==='catalog-owner'&&message.error)
  assert.equal(owner.cancelled,true)
  assert.ok(fixture.messages.some(message=>message.resource?.id==='catalog'&&message.resource.state==='retired'))
  assert.ok(!fixture.messages.some(message=>message.resource?.id==='catalog'&&message.resource.state==='degraded'))
})
