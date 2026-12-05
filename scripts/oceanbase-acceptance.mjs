import assert from 'node:assert/strict'
import { mkdir, writeFile, mkdtemp } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { ConnectionService } from '../src/host/connection-service.ts'
import { oceanbaseOracleDialect as driver, shutdownBridge } from '../lib/data-sources/oceanbase-oracle/driver.mjs'

const report={scope:'OceanBase Oracle direct connection',status:'NOT_RUN',at:new Date().toISOString(),checks:[],driver:'2.4.11',java:process.env.DSH_DATABASE_JAVA?'configured':'JAVA_HOME/PATH'}
await mkdir('artifacts/oceanbase',{recursive:true})
const output=resolve('artifacts/oceanbase/live-acceptance.json')
const required=['DSH_OB_HOST','DSH_OB_PORT','DSH_OB_TENANT','DSH_OB_USER','DSH_OB_PASSWORD']
const live=process.env.DSH_OB_LIVE==='1'
const missing=required.filter(key=>!process.env[key])
if(!live||missing.length) {
  report.reason=!live
    ? 'DSH_OB_LIVE 未设为 1：实连验收未执行'
    : 'No explicitly supplied OB test instance: '+missing.join(', ')
  await writeFile(output,JSON.stringify(report,null,2));console.log(JSON.stringify(report))
  // NOT_RUN 不是通过：没跑就退出非 0，不能让 CI/脚本把「未执行」当绿。
  console.error(`NOT_RUN: OceanBase 实连验收未执行（${report.reason}）。设置 DSH_OB_LIVE=1 并提供 DSH_OB_HOST/PORT/TENANT/USER/PASSWORD 后重跑。`)
  process.exit(1)
}
const credentials={name:'OB acceptance',dialect:'oceanbase-oracle',host:process.env.DSH_OB_HOST,port:Number(process.env.DSH_OB_PORT),tenant:process.env.DSH_OB_TENANT,cluster:process.env.DSH_OB_CLUSTER||'',database:process.env.DSH_OB_SCHEMA||'',username:process.env.DSH_OB_USER,password:process.env.DSH_OB_PASSWORD,environment:'sit',oracleMode:'service'}
const directory=await mkdtemp(join(resolve('artifacts/oceanbase'),'run-'))
const service=new ConnectionService(()=>true,directory,new URL('../lib/connection-worker.mjs',import.meta.url))
let admin,created=false
const table='DSH_OB_'+crypto.randomUUID().replaceAll('-','').slice(0,16).toUpperCase()
let target
if(process.env.DSH_OB_TEST_WRITES==='1'&&!credentials.database)throw new Error('写入验收须显式提供非生产测试 Schema。')
try {
  const connection=await service.open(credentials,false)
  report.serverVersion=connection.version
  credentials.database=connection.database
  target=driver.sql.quote(connection.database)+'.'+driver.sql.quote(table)
  const query=(sql,signal)=>service.request('acceptance',connection.id,connection.generation,'manual-query',{schema:credentials.database,sql},signal)
  const result=await query("SELECT CAST(90071992547409931234567890123456789012 AS NUMBER(38,0)),TO_TIMESTAMP('2026-10-26 12:34:56.123456789','YYYY-MM-DD HH24:MI:SS.FF9'),HEXTORAW('0001FF'),CAST(NULL AS VARCHAR2(1)) FROM DUAL")
  assert.equal(result.rows[0][0],'90071992547409931234567890123456789012')
  assert.match(result.rows[0][1],/123456789/);assert.equal(result.rows[0][3],null)
  report.checks.push({name:'precision/time/raw/null query',status:'PASS'})
  await query('EXPLAIN SELECT 1 FROM DUAL');report.checks.push({name:'explain',status:'PASS'})
  await service.catalog('acceptance',connection.id,connection.generation,{kind:'schemas'})
  report.checks.push({name:'visible schemas',status:'PASS'})
  if(process.env.DSH_OB_TEST_WRITES!=='1') {
    report.checks.push({name:'writes/rollback/grid/locking',status:'NOT_RUN',reason:'Set DSH_OB_TEST_WRITES=1 only for a non-production test schema.'})
  } else {
    // Only this process's uniquely named table is created/dropped. Product DDL remains disabled.
    admin=await driver.openCatalog(credentials)
    await admin.execute(`CREATE TABLE ${target} (ID NUMBER(38) PRIMARY KEY, NAME VARCHAR2(200))`);created=true
    await query(`INSERT INTO ${target} (ID,NAME) VALUES (1,'初始值')`)
    const metadata=await service.catalog('acceptance',connection.id,connection.generation,{kind:'table',schema:credentials.database,table})
    assert.deepEqual(metadata.primaryKeys,['ID'])
    const request=body=>service.request('acceptance',connection.id,connection.generation,'maintenance',body)
    const cap=await request({kind:'capability',schema:credentials.database,table,source:'table'})
    assert.equal(cap.canEnable,true)
    await request({kind:'enable',enabled:true,capabilityId:cap.id})
    const preview=await request({kind:'preview',schema:credentials.database,table,operation:{kind:'update',values:{NAME:'修改后'},original:{ID:'1',NAME:'初始值'}}})
    const receipt=await request({kind:'execute',id:preview.id,confirmed:true});assert.equal(receipt.status,'success')
    const row=await query(`SELECT NAME FROM ${target} WHERE ID=1`);assert.equal(row.rows[0][0],'修改后')
    const conflict=await request({kind:'preview',schema:credentials.database,table,operation:{kind:'update',values:{NAME:'不得提交'},original:{ID:'1',NAME:'初始值'}}})
    await assert.rejects(request({kind:'execute',id:conflict.id,confirmed:true}),/预期|实际影响/)
    assert.equal((await query(`SELECT NAME FROM ${target} WHERE ID=1`)).rows[0][0],'修改后')
    report.checks.push({name:'insert/grid commit/concurrent old-value conflict rollback',status:'PASS'})
    await assert.rejects(request({kind:'ddl-preview',schema:credentials.database,table,operations:[{kind:'dropTable'}]}),/结构维护/)
    report.checks.push({name:'product DDL rejected',status:'PASS'})
  }
  // Real network fault injection requires an external proxy/test harness; never fabricate its result.
  report.checks.push({name:'network loss/commit receipt loss/lock cancellation/target BP compatibility',status:'NOT_RUN',reason:'Requires the dedicated failure-injection acceptance run.'})
  report.status='PARTIAL'
} catch(error) {
  report.status='FAIL';report.error={name:error.name,code:error.code||'acceptance_failed'};process.exitCode=1
} finally {
  if(created&&admin)try{await admin.execute(`DROP TABLE ${target}`)}catch{report.cleanup='FAILED';process.exitCode=1}
  await driver.destroy(admin);await shutdownBridge();await service.dispose()
  await writeFile(output,JSON.stringify(report,null,2));console.log(JSON.stringify(report))
}
