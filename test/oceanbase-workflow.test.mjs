import test from 'node:test'
import assert from 'node:assert/strict'
import { Worker } from 'node:worker_threads'
import { buildObFixtureWorker } from './helpers/ob-jdbc-fixture.mjs'
import { join } from 'node:path'
import { temporaryDirectory, connectionInput } from './helpers.mjs'
import { ConnectionService } from '../src/host/connection-service.ts'
import { ExecutionStore } from '../src/host/execution-store.ts'
import { validateConnection, connectionFingerprint } from '../src/shared/connection-input.ts'
import { clientWorkspaceDescriptor, isSqlDataSourceId, legacyDataSourceId } from '../src/shared/data-sources/registry.ts'
import { authorizeStatement } from '../src/host/query-policy.mjs'

import { writeError, oceanbaseOracleDialect } from '../src/host/data-sources/oceanbase-oracle/driver.mjs'

test('write without an authoritative affected-row receipt remains unknown',async()=>{
  for(const rowsAffected of [undefined,null,-1,'1',NaN]) {
    await assert.rejects(oceanbaseOracleDialect.executeWrite({execute:async()=>({rowsAffected})},'UPDATE T SET N=1'),e=>e.effect==='unknown')
  }
  assert.equal(await oceanbaseOracleDialect.executeWrite({execute:async()=>({rowsAffected:0})},'UPDATE T SET N=1'),0)
})

const input=(extra={})=>connectionInput({dialect:'oceanbase-oracle',host:'localhost',port:2881,tenant:'test',database:'APP',username:'APP',...extra})
async function fixture(t) {
  const dir=temporaryDirectory(t,'ob-workflow-'),workerFile=join(dir,'worker.mjs')
  await buildObFixtureWorker(workerFile)
  const executions=new ExecutionStore(dir)
  const service=new ConnectionService(()=>true,dir,undefined,undefined,executions,undefined,()=>new Worker(workerFile))
  t.after(async()=>{await service.dispose();await executions.dispose()})
  const c=await service.open(input(),false)
  const request=(action,body,signal)=>service.request(c.id,c.generation,action,body,signal)
  return {service,c,request,executions,dir}
}
test('OB identity/config roundtrip is distinct and executable fields cannot enter saved settings',()=>{
  const original=validateConnection({...input(),javaPath:'evil.exe',DSH_DATABASE_JAVA:'evil.exe'})
  assert.equal(original.tenant,'test');assert.equal(original.javaPath,undefined);assert.equal(original.DSH_DATABASE_JAVA,undefined)
  assert.notEqual(connectionFingerprint(original),connectionFingerprint({...original,tenant:'other'}))
  assert.equal(isSqlDataSourceId('oceanbase-oracle'),true)
  assert.equal(legacyDataSourceId('oceanbase-oracle'),'oceanbase-oracle')
  assert.equal(clientWorkspaceDescriptor('oceanbase-oracle').supportsStructureMaintenance,false)
  assert.throws(()=>validateConnection({...input(),tenant:'bad#cluster'}),/租户/)
  assert.throws(()=>validateConnection({...input(),username:'APP@test'}),/分别/)
})
test('OB authorization rejects DDL, PL, MERGE, unsupported EXPLAIN and mixed batches before dispatch',async()=>{
  for(const text of ['CREATE TABLE X(ID INT)','DROP TABLE X','TRUNCATE TABLE X','BEGIN NULL; END;','MERGE INTO X USING Y ON (X.ID=Y.ID) WHEN MATCHED THEN UPDATE SET X.N=Y.N','EXPLAIN UPDATE X SET N=1','SELECT 1 FROM DUAL; DROP TABLE X']) {
    await assert.rejects(authorizeStatement('oceanbase-oracle',text,'APP'),/仅支持/)
  }
  assert.equal((await authorizeStatement('oceanbase-oracle','EXPLAIN SELECT * FROM OB_FIXTURE','APP')).kind,'explain')
  assert.equal((await authorizeStatement('oceanbase-oracle','UPDATE OB_FIXTURE SET NAME=\'x\' WHERE ID=1','APP')).kind,'write')
})
test('write error classification is conservative about cancellation and commit ambiguity',()=>{
  assert.equal(writeError(Object.assign(new Error(),{code:'OB_JDBC',sqlState:'23000',vendorCode:1})).effect,'none')
  for(const state of ['08006','57014','HY000'])assert.equal(writeError(Object.assign(new Error(),{code:'OB_JDBC',sqlState:state})).effect,'unknown')
})
test('real Host/Worker/Java workflow browses, queries, explains and performs controlled grid writes',async t=>{
  const f=await fixture(t)
  assert.equal(f.c.dialect,'oceanbase-oracle')
  const schemas=await f.request('catalog',{kind:'schemas'});assert.equal(schemas.items[0].name,'APP')
  const metadata=await f.request('catalog',{kind:'table',schema:'APP',table:'OB_FIXTURE'})
  assert.deepEqual(metadata.primaryKeys,['ID'])
  assert.equal(metadata.columns[0].extra,'')
  const result=await f.service.executeText({ owner: 'owner', connectionId: f.c.id, generation: f.c.generation, text: 'SELECT * FROM OB_FIXTURE', initiator: 'user', context: {schema:'APP'} })
  assert.equal(result.rows[0][1],'中文')
  const plan=await f.request('manual-query',{sql:'EXPLAIN SELECT * FROM OB_FIXTURE',schema:'APP'});assert.equal(plan.rows[0][0],'TABLE SCAN')
  const cap=await f.request('maintenance',{kind:'capability',schema:'APP',table:'OB_FIXTURE',source:'table'})
  assert.equal(cap.canEnable,true)
  await f.request('maintenance',{kind:'enable',enabled:true,capabilityId:cap.id})
  const preview=await f.request('maintenance',{kind:'preview',schema:'APP',table:'OB_FIXTURE',operation:{kind:'update',values:{NAME:'changed'},original:{ID:'9007199254740993123',NAME:'中文'}}})
  assert.ok(preview.id);assert.ok(preview.sql.includes('?'))
  const written=await f.request('maintenance',{kind:'execute',id:preview.id,confirmed:true})
  assert.equal(written.status,'success');assert.equal(written.affectedRows,1)
  await assert.rejects(f.request('maintenance',{kind:'ddl-preview',schema:'APP',table:'OB_FIXTURE',operations:[{kind:'dropTable'}]}),/结构维护/)
  // host 不再拆分多语句：批次由客户端 sql-batch 负责（见 test/sql-batch.test.mjs），这里逐条执行。
  await f.request('manual-query',{schema:'APP',sql:"UPDATE OB_FIXTURE SET NAME='x' WHERE ID=1"})
  const second=await f.request('manual-query',{schema:'APP',sql:"UPDATE OB_FIXTURE SET NAME='y' WHERE ID=1"})
  assert.equal(second.affectedRows,1)
})
test('ordinary write, forbidden batches and concurrent read cancellation follow real worker boundaries',async t=>{
  const f=await fixture(t)
  // 人工 SQL 直通：插件不再按语句类型拦截混合批次，交给数据库自己判断。这里只断言没有插件级拒绝。
  const mixed=await f.service.executeText({ owner: 'owner', connectionId: f.c.id, generation: f.c.generation, text: 'SELECT 1 FROM DUAL; DROP TABLE X', initiator: 'user', context: {schema:'APP'} }).then(value=>({value}),error=>({error}))
  if(mixed.error)assert.doesNotMatch(String(mixed.error.message??mixed.error),/仅支持/)
  const abort=new AbortController()
  const blocked=f.request('manual-query',{sql:'SELECT FIXTURE_BLOCK FROM DUAL',schema:'APP'},abort.signal).catch(e=>e)
  await new Promise(r=>setTimeout(r,200))
  const other=await f.request('manual-query',{sql:'SELECT * FROM OB_FIXTURE',schema:'APP'})
  assert.equal(other.rows.length,1);abort.abort()
  assert.ok(await blocked instanceof Error)
  const after=await f.request('manual-query',{sql:'SELECT * FROM OB_FIXTURE',schema:'APP'});assert.equal(after.rows.length,1)
})
test('AI ownership, source-specific history and knowledge survive real OB execution',async t=>{
  const f=await fixture(t)
  let doc=f.service.getExecutionDocument(f.c.id,f.c.generation)
  if(doc.controller!=='ai')doc=f.service.controlExecutionDocument(f.c.id,'ai','test',f.c.generation,doc.revision)
  const run=()=>f.service.runSharedQuery({connectionId:f.c.id,generation:f.c.generation,schema:'APP',sql:'SELECT * FROM OB_FIXTURE',revision:doc.revision,initiator:'ai',callId:'ob-ai-1'})
  await run()
  assert.equal(f.executions.list('owner').filter(r=>r.callId==='ob-ai-1').length,1)
  const record=f.executions.list('owner').find(r=>r.callId==='ob-ai-1')
  assert.equal(record.dialect,'oceanbase-oracle');assert.equal(record.identity.sourceId,'oceanbase-oracle')
  doc=f.service.getExecutionDocument(f.c.id,f.c.generation)
  f.service.controlExecutionDocument(f.c.id,'user','test',f.c.generation,doc.revision)
  await assert.rejects(run(),/接管|变化/)
  const saved=await f.service.templates.publishFromSql({sql:'SELECT * FROM OB_FIXTURE',dialect:'oceanbase-oracle',connectionId:f.c.id,title:'OB query'})
  assert.equal(f.service.templates.get(saved.id).dialect,'oceanbase-oracle')
  await f.service.templates.whenIdle()
  await f.service.dispose();await f.executions.dispose()
  const restored=new ExecutionStore(f.dir);t.after(()=>restored.dispose())
  assert.equal(restored.list('owner').find(r=>r.callId==='ob-ai-1').dialect,'oceanbase-oracle')
})
test('grid commit receipt loss remains unknown and approval cannot be replayed',async t=>{
  const f=await fixture(t)
  const request=body=>f.request('maintenance',body)
  const cap=await request({kind:'capability',schema:'APP',table:'OB_FIXTURE',source:'table'})
  await request({kind:'enable',enabled:true,capabilityId:cap.id})
  const preview=await request({kind:'preview',schema:'APP',table:'OB_FIXTURE',operation:{kind:'update',values:{NAME:'COMMIT_LOST'},original:{ID:'9007199254740993123',NAME:'中文'}}})
  const outcome=await request({kind:'execute',id:preview.id,confirmed:true})
  assert.equal(outcome.status,'unknown')
  await assert.rejects(request({kind:'execute',id:preview.id,confirmed:true}),/审批|失效/)
})
// 原有「OB 部分批次」测试验证：第一句成功后第二句失败/未知、第三句不派发。
// host 不再拆分多语句（批次归客户端 sql-batch），该语义已由 test/sql-batch.test.mjs 的
// 'not-run' 用例覆盖，这里不再重复一条只对旧契约成立的断言。
