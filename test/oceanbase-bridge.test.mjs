import { test as rawTest } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve, delimiter } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Worker } from 'node:worker_threads'
import { copyFile } from 'node:fs/promises'
import { temporaryDirectory } from './helpers.mjs'
import { JdbcSession } from '../src/host/data-sources/oceanbase-oracle/driver.mjs'
import { JdbcBridge, javaExecutable, jdbcBindings } from '../src/host/data-sources/oceanbase-oracle/bridge.mjs'

const jar=resolve('lib/data-sources/oceanbase-oracle/oceanbase-bridge.jar')
// 桥接产物只在装了 JDK + Maven（或已跑过 build:ob-jdbc）的机器上存在；缺了就跳过而不是让整条套件红。
const skipReason=existsSync(jar)?false:'缺少 OceanBase JDBC 桥接产物：先运行 npm run build:ob-jdbc（需要 JDK + Maven）'
const test=(name,options,fn)=>typeof options==='function'
  ?rawTest(name,{skip:skipReason},options)
  :rawTest(name,{...options,skip:skipReason},fn)
const classpath=[resolve('jdbc/target/test-classes'),jar,resolve('lib/data-sources/oceanbase-oracle/oceanbase-client-2.4.11.jar')].join(delimiter)
async function fixture(t) {
  const bridge=new JdbcBridge({jar,classpath,main:'local.dsh.FixtureMain'})
  t.after(()=>bridge.close())
  const hello=await bridge.ready();assert.equal(hello.driver,'2.4.11')
  const db=await bridge.request('open',{url:'jdbc:oceanbase://localhost:2881/',user:'APP@test',password:'secret'})
  return {bridge,session:db.session,request:(op,params={})=>bridge.request(op,{...params,session:db.session})}
}
test('OB Java resolver is host-only and numeric binds respect every SQL region',()=>{
  assert.equal(javaExecutable({DSH_DATABASE_JAVA:resolve('java.exe'),JAVA_HOME:'ignored'}),resolve('java.exe'))
  assert.throws(()=>javaExecutable({DSH_DATABASE_JAVA:'java -evil'}),/绝对路径/)
  assert.match(javaExecutable({JAVA_HOME:resolve('jdk')}),/bin[\\/]java/)
  assert.equal(javaExecutable({}),'java')
  assert.deepEqual(jdbcBindings(`SELECT ':1',q'[a:2]',"A:3",:2,:1,:2 -- :8\n/* :9 */ FROM DUAL`,['x','y']),{
    sql:`SELECT ':1',q'[a:2]',"A:3",?,?,? -- :8\n/* :9 */ FROM DUAL`,params:['y','x','y']})
  assert.throws(()=>jdbcBindings('SELECT :3 FROM DUAL',['x']),/缺失/)
})
test('real JDBC driver loads without database access and bridge exits on stdin EOF',async()=>{
  const b=new JdbcBridge({jar});await b.ready();const pid=b.pid;await b.close()
  assert.throws(()=>process.kill(pid,0))
})
test('real Java process preserves numeric/date/raw/null values and bounds cursor pages',async t=>{
  const f=await fixture(t)
  const r=await f.request('execute',{sql:'SELECT FIXTURE_TYPES FROM DUAL'})
  assert.deepEqual(r.binaryColumns,[2])
  const page=await f.request('fetch',{count:50})
  assert.deepEqual(page.rows[0],['90071992547409931234567890123456789012','2026-10-26 12:34:56.123456789','AAH/','',null])
  await f.request('finish')
  await f.request('execute',{sql:'SELECT FIXTURE_ROWS FROM DUAL'})
  let rows=[]
  for(;;){const p=await f.request('fetch',{count:5000});assert.ok(p.rows.length<=50);rows.push(...p.rows);if(p.done)break}
  assert.equal(rows.length,130)
})
test('bound parameters, independent sessions, transaction rollback and commit receipts',async t=>{
  const f=await fixture(t)
  const second=await f.bridge.request('open',{url:'jdbc:oceanbase://localhost:2881/',user:'APP@test',password:'secret'})
  const req=(op,params={})=>f.bridge.request(op,{session:second.session,...params})
  await f.request('execute',{sql:'SELECT FIXTURE_BINDS FROM DUAL',params:[null,"中文' ; DROP TABLE X",'9007199254740993']})
  assert.deepEqual((await f.request('fetch')).rows[0],[null,"中文' ; DROP TABLE X",'9007199254740993'])
  await f.request('finish');await f.request('autoCommit',{value:false})
  await f.request('execute',{sql:'UPDATE OB_FIXTURE SET NAME=?',params:['pending']})
  await req('execute',{sql:'SELECT * FROM OB_FIXTURE'});assert.equal((await req('fetch')).rows[0][1],'中文')
  await f.request('rollback');await f.request('execute',{sql:'SELECT * FROM OB_FIXTURE'});assert.equal((await f.request('fetch')).rows[0][1],'中文')
  await f.request('finish');await f.request('execute',{sql:'UPDATE OB_FIXTURE SET NAME=?',params:['committed']})
  assert.equal((await f.request('commit')).committed,true)
  await f.request('execute',{sql:'SELECT * FROM OB_FIXTURE'});assert.equal((await f.request('fetch')).rows[0][1],'committed')
})
test('cancel is processed while a JDBC statement is blocked; other sessions survive',async t=>{
  const f=await fixture(t)
  const second=await f.bridge.request('open',{url:'jdbc:oceanbase://localhost:2881/',user:'APP@test',password:''})
  const blocked=f.request('execute',{sql:'SELECT FIXTURE_BLOCK FROM DUAL'}).catch(e=>e)
  await new Promise(r=>setTimeout(r,150))
  await f.request('cancel')
  const error=await blocked;assert.equal(error.sqlState,'57014')
  assert.ok((await f.bridge.request('execute',{session:second.session,sql:'SELECT 1 FROM DUAL'})).columns)
})
test('JDBC timeout cancels only its session and late replies do not poison another session',async t=>{
  const f=await fixture(t)
  const other=await f.bridge.request('open',{url:'jdbc:oceanbase://localhost:2881/',user:'APP@test',password:''})
  await assert.rejects(f.bridge.request('execute',{session:f.session,sql:'SELECT FIXTURE_BLOCK FROM DUAL'},40),e=>e.code==='OB_BRIDGE_TIMEOUT')
  await new Promise(resolve=>setTimeout(resolve,150))
  assert.equal(f.bridge.closed,false)
  // The owning pool also releases its wrapper after the bridge has already contained the timeout.
  await new JdbcSession(f.bridge,f.session,'fixture').close()
  assert.equal(f.bridge.closed,false)
  const result=await f.bridge.request('execute',{session:other.session,sql:'SELECT 1 FROM DUAL'})
  assert.ok(result.columns)
  assert.equal(f.bridge.closed,false)
})
test('database rejection, unsupported LOB and result overflow never expose vendor secrets',async t=>{
  const f=await fixture(t)
  await assert.rejects(f.request('execute',{sql:'SELECT FIXTURE_REJECT FROM DUAL'}),e=>e.vendorCode===1&&!e.message.includes('sensitive'))
  await assert.rejects(f.request('execute',{sql:'SELECT FIXTURE_LOB FROM DUAL'}))
  await f.request('execute',{sql:'SELECT FIXTURE_LARGE FROM DUAL'})
  await assert.rejects(f.request('fetch'))
})
test('bridge death rejects every in-flight request and missing Java fails only OB startup',async t=>{
  const f=await fixture(t)
  const blocked=f.request('execute',{sql:'SELECT FIXTURE_BLOCK FROM DUAL'}).catch(e=>e)
  await new Promise(r=>setTimeout(r,100));process.kill(f.bridge.pid)
  assert.equal((await blocked).code,'OB_BRIDGE_CLOSED')
  const missing=new JdbcBridge({jar,executable:resolve('artifacts/no-java.exe')})
  await assert.rejects(missing.ready(),/Java/)
})
function waitForExit(child,{timeoutMs=5000,label='Java process'}={}){
  if(child.exitCode!==null||child.signalCode!==null)return Promise.resolve({code:child.exitCode,signal:child.signalCode})
  return new Promise((resolve,reject)=>{
    const cleanup=()=>{clearTimeout(timer);child.off('exit',onExit);child.off('error',onError)}
    const onExit=(code,signal)=>{cleanup();resolve({code,signal})}
    const onError=error=>{cleanup();reject(error)}
    const timer=setTimeout(()=>{cleanup();reject(new Error(`${label} pid=${child.pid} did not exit within ${timeoutMs}ms (exitCode=${child.exitCode}, signalCode=${child.signalCode}, killed=${child.killed})`))},timeoutMs)
    child.once('exit',onExit);child.once('error',onError)
  })
}
async function stopChild(child){
  if(child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL')
  await waitForExit(child,{timeoutMs:5000,label:'Forced child termination'})
}
async function malformedProtocol(t,launch=spawn){
  const child=launch(javaExecutable(),['-cp',[jar,resolve('lib/data-sources/oceanbase-oracle/oceanbase-client-2.4.11.jar')].join(delimiter),'local.dsh.ObBridge'],{stdio:['pipe','pipe','pipe'],windowsHide:true})
  t.after(()=>stopChild(child))
  child.stdin.on('error',()=>{});child.stderr.resume();child.stdout.resume()
  child.stdin.end('{"v":2,"id":"x","op":"hello"}\n')
  await waitForExit(child)
  assert.throws(()=>process.kill(child.pid,0))
}
test('malformed protocol terminates Java without a lingering process',{timeout:15000},async t=>{
  await malformedProtocol(t)
})
test('malformed protocol wait is bounded and cleans up a non-exiting child',{timeout:15000},async t=>{
  let child
  await assert.rejects(malformedProtocol(t,()=>child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:['pipe','pipe','pipe'],windowsHide:true})),/did not exit within/)
  const pid=child.pid
  t.after(()=>assert.throws(()=>process.kill(pid,0),'non-exiting child must be terminated by the registered cleanup'))
})
test('Java launch works in a path containing spaces/Chinese and after abrupt Worker termination',async t=>{
  const directory=temporaryDirectory(t,'OB 中文 path ')
  const copied=resolve(directory,'oceanbase-bridge.jar')
  await copyFile(jar,copied)
  await copyFile(resolve('lib/data-sources/oceanbase-oracle/oceanbase-client-2.4.11.jar'),resolve(directory,'oceanbase-client-2.4.11.jar'))
  const worker=new Worker(`const {parentPort}=require('node:worker_threads');import(${JSON.stringify(pathToFileURL(resolve('src/host/data-sources/oceanbase-oracle/bridge.mjs')).href)}).then(async({JdbcBridge})=>{const b=new JdbcBridge({jar:${JSON.stringify(copied)}});await b.ready();parentPort.postMessage(b.pid)})`,{eval:true})
  t.after(()=>worker.terminate())
  const pid=await new Promise((resolve,reject)=>{worker.once('message',resolve);worker.once('error',reject)})
  await worker.terminate()
  const until=Date.now()+5000
  for(;;){try{process.kill(pid,0)}catch{return}assert.ok(Date.now()<until,'orphan Java process');await new Promise(r=>setTimeout(r,50))}
})

test('opening timeout leaves healthy Java sessions usable',async t=>{
 const f=await fixture(t);
 await assert.rejects(f.bridge.request('open',{url:'jdbc:oceanbase://localhost:2881/',user:'SLOW@test',password:''},30));
 assert.equal(f.bridge.closed,false);
 assert.ok((await f.request('execute',{sql:'SELECT 1 FROM DUAL'})).columns);
})
test('metadata failures do not exhaust Java session quota',async t=>{
 const f=await fixture(t);
 for(let i=0;i<10;i++)await assert.rejects(f.bridge.request('open',{url:'jdbc:oceanbase://localhost:2881/',user:'METAFAIL@test',password:''}));
 assert.ok((await f.bridge.request('open',{url:'jdbc:oceanbase://localhost:2881/',user:'APP@test',password:''})).session);
})

test('opening cancellation reaches Java before a session id exists',async t=>{
 const f=await fixture(t),controller=new AbortController();
 const opening=f.bridge.request('open',{url:'jdbc:oceanbase://localhost:2881/',user:'SLOW@test',password:''},5000,{signal:controller.signal});
 setTimeout(()=>controller.abort(),30);
 await assert.rejects(opening,e=>e.cancelled);
 assert.equal(f.bridge.closed,false);
 assert.ok((await f.request('execute',{sql:'SELECT 1 FROM DUAL'})).columns);
})

const openFixture = (bridge, user = 'APP@test') => bridge.request('open', { url: 'jdbc:oceanbase://localhost:2881/', user, password: '' })

test('seven APP sessions reserve the eighth slot against concurrent SLOW opens', async t => {
  const f = await fixture(t)
  const opened = [f.session]
  for (let i = 0; i < 6; i += 1) opened.push((await openFixture(f.bridge)).session)
  assert.equal(opened.length, 7)

  // Both calls pass a sessions.size() check in the old implementation; only one may finish.
  const burst = await Promise.allSettled([openFixture(f.bridge, 'SLOW@test'), openFixture(f.bridge, 'SLOW@test')])
  assert.equal(burst.filter(result => result.status === 'fulfilled').length, 1, 'pending opens must reserve quota atomically')
  assert.equal(burst.filter(result => result.status === 'rejected').length, 1)
  assert.match(burst.find(result => result.status === 'rejected').reason.message, /quota/i)
  opened.push(burst.find(result => result.status === 'fulfilled').value.session)

  await assert.rejects(openFixture(f.bridge), /quota/i)
  for (const session of opened) await f.bridge.request('close', { session })
})

test('failed LOGIN opens release their pending quota reservations', async t => {
  const f = await fixture(t)
  const opened = [f.session]
  for (let i = 0; i < 6; i += 1) opened.push((await openFixture(f.bridge)).session)

  for (let i = 0; i < 10; i += 1) await assert.rejects(openFixture(f.bridge, 'LOGIN@test'), error => error.vendorCode === 900 && !error.message.includes('secret'))
  const recovered = await openFixture(f.bridge)
  opened.push(recovered.session)
  assert.ok(recovered.session, 'a full quota of failed opens must not poison later opens')
  for (const session of opened) await f.bridge.request('close', { session })
})

test('cancelling a pending SLOW open releases its quota before reopening', async t => {
  const f = await fixture(t)
  const opened = [f.session]
  for (let i = 0; i < 6; i += 1) opened.push((await openFixture(f.bridge)).session)
  const controller = new AbortController()
  const opening = f.bridge.request('open', { url: 'jdbc:oceanbase://localhost:2881/', user: 'SLOW@test', password: '' }, 5000, { signal: controller.signal })
  // Let Java register the open and enter the slow connect before cancellation.
  await new Promise(resolve => setTimeout(resolve, 60))
  controller.abort()
  await assert.rejects(opening, error => error.cancelled)

  const recovered = await openFixture(f.bridge)
  opened.push(recovered.session)
  for (const session of opened) await f.bridge.request('close', { session })
})

test('session close is idempotent and never releases another session quota', async t => {
  const f = await fixture(t)
  const opened = [f.session]
  for (let i = 0; i < 7; i += 1) opened.push((await openFixture(f.bridge)).session)
  const closed = opened[0]
  assert.deepEqual(await f.bridge.request('close', { session: closed }), { closed: true })
  assert.deepEqual(await f.bridge.request('close', { session: closed }), { closed: true })
  const replacement = await openFixture(f.bridge)
  assert.ok(replacement.session)
  await assert.rejects(openFixture(f.bridge), /quota/i, 'double close must not free an extra slot')
  await f.bridge.request('close', { session: replacement.session })
  for (const session of opened.slice(1)) await f.bridge.request('close', { session })

  const reopened = []
  for (let i = 0; i < 8; i += 1) reopened.push((await openFixture(f.bridge)).session)
  await assert.rejects(openFixture(f.bridge), /quota/i)
  for (const session of reopened) await f.bridge.request('close', { session })
})
