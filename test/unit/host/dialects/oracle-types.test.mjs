import test from 'node:test'
import assert from 'node:assert/strict'
import { ORACLE_TEMPORAL_SESSION_SQL } from '../../../../src/host/data-sources/oracle/temporal.mjs'
import { canonicalizeOracleTemporal, classifyOracleTemporal, normalizeOracleFetchedString, oracleTemporalExpression } from '../../../../src/shared/oracle-temporal.mjs'
import { createDmlPlan } from '../../../../src/host/dml-plan.mjs'
import { buildBrowse } from '../../../../src/host/browse.mjs'
import oracle from 'oracledb'
import { createHash } from 'node:crypto'
import { oracleType, validateOracleType, oracleInterval } from '../../../../src/shared/oracle-types.mjs'
import { ORACLE_TYPE_MATRIX } from '../../../support/oracle-type-matrix.mjs'
import { encodeOracleScalar, bindOracleValue, hydrateOracleBinds, digestOracleObject } from '../../../../src/host/data-sources/oracle/values.mjs'
import { OracleValueResources, oracleValues } from '../../../../src/host/data-sources/oracle/resources.mjs'
import { createDdlPlan } from '../../../../src/host/ddl-plan.mjs'
import { clipResultPreview } from '../../../../src/shared/execution.ts'
import { exportResult } from '../../../../src/shared/workbench.ts'
import { executeSelect } from '../../../../src/host/query.mjs'
import { OracleResourceBudget } from '../../../../src/host/oracle-resource-budget.ts'
import { validateConnection } from '../../../../src/shared/connection-input.ts'
import { createOracleProcess } from '../../../../src/host/oracle-process.ts'
import { workerExchange } from '../../../../src/host/worker-exchange.ts'
import { formatInsert } from '../../../../src/client/grid-copy/format.ts'
import { authorize, extractExplainSql, splitStatements } from '../../../../src/host/data-sources/postgresql/policy.mjs'
import { postgresqlProvider } from '../../../../src/host/data-sources/postgresql/index.mjs'
import { postgresqlDialect } from '../../../../src/host/data-sources/postgresql/driver.mjs'
import { statement, tableStatsStatement } from '../../../../src/host/data-sources/postgresql/catalog-statement.mjs'
import { pgSslConfig, postgresSslMode, validateTarget } from '../../../../src/host/data-sources/postgresql/connection.mjs'
import { postgresText } from '../../../../src/shared/connection-text.ts'

// ---- oracle-temporal.test.mjs ----
{
const dateCol = { name: 'D', type: 'DATE', scale: 0 }
const ts0 = { name: 'T0', type: 'TIMESTAMP(0)', scale: 0 }
const ts3 = { name: 'T3', type: 'TIMESTAMP(3)', scale: 3 }
const ts6 = { name: 'T6', type: 'TIMESTAMP(6)', scale: 6 }
const tstz = { name: 'TZ', type: 'TIMESTAMP(6) WITH TIME ZONE', scale: 6 }
const tsltz = { name: 'LTZ', type: 'TIMESTAMP(3) WITH LOCAL TIME ZONE', scale: 3 }

test('Oracle session SQL pins UTC and NLS formats', () => {
  assert.ok(ORACLE_TEMPORAL_SESSION_SQL.some(sql => /TIME_ZONE = 'UTC'/.test(sql)))
  assert.ok(ORACLE_TEMPORAL_SESSION_SQL.some(sql => /NLS_DATE_FORMAT/.test(sql)))
  assert.ok(ORACLE_TEMPORAL_SESSION_SQL.some(sql => /NLS_TIMESTAMP_FORMAT/.test(sql)))
  assert.ok(ORACLE_TEMPORAL_SESSION_SQL.some(sql => /NLS_TIMESTAMP_TZ_FORMAT/.test(sql)))
})

test('canonical DATE keeps second precision and rejects extra fraction or offset', () => {
  assert.equal(canonicalizeOracleTemporal(dateCol, '2024-01-02 03:04:05'), '2024-01-02 03:04:05')
  assert.equal(canonicalizeOracleTemporal(dateCol, '2024-01-02T03:04:05.000'), '2024-01-02 03:04:05')
  assert.throws(() => canonicalizeOracleTemporal(dateCol, '2024-01-02 03:04:05.1'), /精度/)
  assert.throws(() => canonicalizeOracleTemporal(dateCol, '2024-01-02 03:04:05 +08:00'), /DATE/)
  assert.throws(() => canonicalizeOracleTemporal(dateCol, '2024-02-30 00:00:00'), /无效/)
})

test('canonical TIMESTAMP keeps column scale 0/3/6', () => {
  assert.equal(classifyOracleTemporal(ts0).kind, 'timestamp')
  assert.equal(canonicalizeOracleTemporal(ts0, '2024-01-02 03:04:05'), '2024-01-02 03:04:05')
  assert.equal(canonicalizeOracleTemporal(ts3, '2024-01-02 03:04:05.12'), '2024-01-02 03:04:05.120')
  assert.equal(canonicalizeOracleTemporal(ts3, '2024-01-02 03:04:05.123000000'), '2024-01-02 03:04:05.123')
  assert.equal(canonicalizeOracleTemporal(ts6, '2024-01-02 03:04:05.123456'), '2024-01-02 03:04:05.123456')
  assert.throws(() => canonicalizeOracleTemporal(ts3, '2024-01-02 03:04:05.1234'), /精度/)
})

test('canonical TSTZ keeps offset; TSLTZ only accepts UTC', () => {
  assert.equal(canonicalizeOracleTemporal(tstz, '2024-01-02 03:04:05.123456+08:00'), '2024-01-02 03:04:05.123456 +08:00')
  assert.equal(canonicalizeOracleTemporal(tstz, '2024-01-02 03:04:05.123456 Z'), '2024-01-02 03:04:05.123456 +00:00')
  assert.throws(() => canonicalizeOracleTemporal(tstz, '2024-01-02 03:04:05.123456'), /偏移/)
  assert.equal(canonicalizeOracleTemporal(tsltz, '2024-01-02 03:04:05.12'), '2024-01-02 03:04:05.120')
  assert.equal(canonicalizeOracleTemporal(tsltz, '2024-01-02 03:04:05.120 +00:00'), '2024-01-02 03:04:05.120')
  assert.throws(() => canonicalizeOracleTemporal(tsltz, '2024-01-02 03:04:05.120 +08:00'), /UTC/)
})

test('DML expressions use explicit TO_DATE / TO_TIMESTAMP / TO_TIMESTAMP_TZ', () => {
  assert.equal(oracleTemporalExpression({ kind: 'date', scale: 0 }, ':1'), "TO_DATE(:1, 'YYYY-MM-DD HH24:MI:SS')")
  assert.match(oracleTemporalExpression({ kind: 'timestamp', scale: 3 }, ':2'), /TO_TIMESTAMP\(:2, 'YYYY-MM-DD HH24:MI:SS\.FF3'\)/)
  assert.match(oracleTemporalExpression({ kind: 'tstz', scale: 6 }, ':3'), /TO_TIMESTAMP_TZ\(:3, 'YYYY-MM-DD HH24:MI:SS\.FF6 TZH:TZM'\)/)
  assert.match(oracleTemporalExpression({ kind: 'tsltz', scale: 3 }, ':4'), /TIMESTAMP WITH LOCAL TIME ZONE/)
})

test('fetched NLS strings normalize without depending on trailing FF9 zeros', () => {
  assert.equal(normalizeOracleFetchedString('2024-01-02 03:04:05.123000000'), '2024-01-02 03:04:05.123')
  assert.equal(normalizeOracleFetchedString('2024-01-02 03:04:05.123000000 +08:00'), '2024-01-02 03:04:05.123 +08:00')
  assert.equal(normalizeOracleFetchedString('not a date'), 'not a date')
})

test('browse binds Oracle temporal filters with conversion functions', () => {
  const metadata = { columns: [{ name: 'ID', type: 'NUMBER' }, ts3] }
  const plan = buildBrowse('oracle', { schema: 'HR', table: 'EVENTS', page: 0, filters: [{ column: 'T3', operator: 'eq', value: '2024-01-02 03:04:05.12' }] }, metadata)
  assert.ok(plan.sql.includes('TO_TIMESTAMP(:1'))
  assert.deepEqual(plan.params, ['2024-01-02 03:04:05.120'])
  assert.throws(() => buildBrowse('oracle', { schema: 'HR', table: 'EVENTS', page: 0, filters: [{ column: 'T3', operator: 'eq', value: 'nope' }] }, metadata), /时间值无效/)
})

test('time primary keys and changed temporal columns use canonical binds', () => {
  const metadata = {
    columns: [ts6, { name: 'NOTE', type: 'VARCHAR2(40)' }],
    constraints: { values: [{ constraint_type: 'P', column_name: 'T6', position: 1 }] },
  }
  const plan = createDmlPlan('oracle', 'HR', 'EVENTS', {
    kind: 'update',
    original: { T6: '2024-01-02 03:04:05.123456', NOTE: 'old' },
    values: { NOTE: 'new' },
  }, metadata)
  assert.match(plan.sql, /TO_TIMESTAMP\(:2, 'YYYY-MM-DD HH24:MI:SS\.FF6'\)/)
  assert.equal(plan.params[1], '2024-01-02 03:04:05.123456')
})
}

// ---- oracle-types.test.mjs ----
{
test('Oracle conversion preserves ordinary text, bytes, object decimals and special floats',()=>{
  const text=' 2024-01-02T03:04:05.1200Z '
  assert.equal(encodeOracleScalar(text,{type:'VARCHAR2'}),text)
  assert.equal(encodeOracleScalar(Buffer.from('ABC'),{type:'RAW'}),'0x414243')
  assert.equal(encodeOracleScalar({N:'12345678901234567890123456789012345678'}, {type:'OBJECT',objectType:true}),'{"N":"12345678901234567890123456789012345678"}')
  assert.equal(encodeOracleScalar(-0,{type:'BINARY_DOUBLE'}),'-0')
  assert.equal(encodeOracleScalar(NaN,{type:'BINARY_DOUBLE'}),'NaN')
  assert.equal(encodeOracleScalar(Infinity,{type:'BINARY_DOUBLE'}),'Infinity')
})
test('Oracle 19c type grammar checks real parameter ranges and injection',()=>{
  for(const type of ['NUMBER(38,-84)','NUMBER(*,127)','CHAR(12 CHAR)','VARCHAR2(4000 BYTE)','RAW(2000)','TIMESTAMP(9) WITH LOCAL TIME ZONE','INTERVAL DAY(9) TO SECOND(9)','INTERVAL YEAR(9) TO MONTH']) assert.equal(validateOracleType(type),type)
  assert.equal(validateOracleType('decimal(38,-2)'),'NUMBER(38,-2)')
  for(const type of ['NUMBER(39)','NUMBER(1,-85)','TIMESTAMP(10)','INTERVAL DAY(10) TO SECOND','RAW(2001)','VARCHAR2(32767)','VARCHAR2(10); DROP TABLE X','JSON','BOOLEAN','VECTOR'])assert.throws(()=>validateOracleType(type))
  assert.equal(validateOracleType('VARCHAR2(32767)',{maxStringSize:'EXTENDED'}),'VARCHAR2(32767)')
})
test('matrix includes restricted Oracle types and permits only type-specific operators',()=>{
  assert.ok(ORACLE_TYPE_MATRIX.some(t=>t.type==='SYS.ANYDATA'&&!t.writable))
  assert.equal(oracleType({type:'BLOB'}).sortable,false)
  assert.equal(oracleType({type:'RAW'}).filters.includes('contains'),false)
  const metadata={columns:[{name:'ID',type:'NUMBER'},{name:'L',type:'CLOB'}]}
  assert.throws(()=>buildBrowse('oracle',{schema:'HR',table:'T',sort:{column:'L',direction:'ASC'}},metadata),/排序/)
  assert.throws(()=>buildBrowse('oracle',{schema:'HR',table:'T',filters:[{column:'L',operator:'contains',value:'x'}]},metadata),/筛选/)
})
test('NUMBER strings stay exact and typed binary / floating binds hydrate only at the driver',async()=>{
  const n='12345678901234567890123456789012345678'
  assert.deepEqual(bindOracleValue({type:'NUMBER'},n,':1'),{value:n,expression:'TO_NUMBER(:1)'})
  assert.throws(()=>bindOracleValue({type:'NUMBER'},'NaN',':1'))
  assert.throws(()=>bindOracleValue({type:'NUMBER'},'1e126',':1'))
  assert.throws(()=>bindOracleValue({type:'NUMBER'},'1e-131',':1'))
  assert.throws(()=>bindOracleValue({type:'NUMBER'},'123456789012345678901234567890123456789',':1'))
  const b=bindOracleValue({type:'RAW',length:3},{kind:'bytes',value:'0x00ff41'},':1')
  const f=bindOracleValue({type:'BINARY_DOUBLE'},'-0',':2')
  const hydrated=await hydrateOracleBinds({},[b.value,f.value])
  assert.deepEqual(hydrated.values[0],{type:oracle.DB_TYPE_RAW,val:Buffer.from([0,255,65])})
  assert.ok(Object.is(hydrated.values[1].val,-0))
})
test('interval values preserve nanoseconds and enforce leading and fractional precision',()=>{
  assert.equal(oracleInterval({type:'INTERVAL YEAR(9) TO MONTH'},'-123456789-11'),'-123456789-11')
  assert.equal(oracleInterval({type:'INTERVAL DAY(9) TO SECOND(9)'},'+123 23:59:59.123456789'),'+123 23:59:59.123456789')
  assert.equal(encodeOracleScalar(new oracle.IntervalYM({years:-3,months:-4}),{type:'INTERVAL YEAR TO MONTH'}),'-3-04')
  assert.equal(encodeOracleScalar(new oracle.IntervalDS({days:1,hours:2,minutes:3,seconds:4,fseconds:123456789}),{type:'INTERVAL DAY TO SECOND'}),'+1 02:03:04.123456789')
  assert.throws(()=>oracleInterval({type:'INTERVAL DAY(2) TO SECOND(3)'},'1 24:00:00'))
  assert.throws(()=>oracleInterval({type:'INTERVAL YEAR TO MONTH'},'123-01'))
})
test('BC and region time-zone bindings do not pass through JS Date',()=>{
  assert.match(bindOracleValue({type:'DATE'},'0001-01-01 00:00:00 BC',':1').expression,/SS BC/)
  assert.equal(bindOracleValue({type:'DATE'},'0099-01-01 00:00:00',':1').value,'0099-01-01 00:00:00')
  const region=bindOracleValue({type:'TIMESTAMP(9) WITH TIME ZONE'},'2024-11-03 01:30:00.123456789 America/New_York EDT',':1')
  assert.match(region.expression,/TZR TZD/);assert.match(region.value,/America\/New_York EDT$/)
  assert.throws(()=>bindOracleValue({type:'TIMESTAMP'},'2024-01-01 00:00:00 America/New_York',':1'))
})
class FakeLob {
  constructor(text,binary=false){this.text=binary?Buffer.from(text):text;this.length=this.text.length;this.closed=false}
  async getData(offset,count){assert.ok(!this.closed);return Buffer.isBuffer(this.text)?this.text.subarray(offset-1,offset-1+count):this.text.slice(offset-1,offset-1+count)}
  async close(){this.closed=true}
}
test('LOB references preserve the original lease, owner, chunks, digest and release',async()=>{
  const resources=new OracleValueResources({preview:16,chunk:32});let released=0
  try {
    const lob=new FakeLob('中文😀'.repeat(30)),group=resources.group('owner')
    const encoded=await resources.encode(lob,{type:'CLOB'},group)
    assert.equal(encoded.state.status,'partial');assert.ok(encoded.state.ref)
    resources.retain(group,{discard:async()=>{released++}})
    await assert.rejects(resources.read(encoded.state.ref,'other'),/不属于/)
    let offset=0,text='';while(true){const part=await resources.read(encoded.state.ref,'owner',offset);assert.ok(Buffer.byteLength(part.data)<=32);text+=part.data;offset=part.next;if(part.done)break}
    assert.equal(text,'中文😀'.repeat(30))
    assert.equal((await resources.digest(encoded.state.ref,'owner')).sha256,createHash('sha256').update(text).digest('hex'))
    await resources.release(encoded.state.ref,'owner');assert.equal(released,1);assert.equal(lob.closed,true)
    await assert.rejects(resources.read(encoded.state.ref,'owner'),/过期/)
  } finally {await resources.close()}
})
test('LOB capacity retains preview and empty LOB stays distinct from NULL',async()=>{
  const r=new OracleValueResources({groups:0,preview:4})
  try {const value=await r.encode(new FakeLob('abcdef'),{type:'CLOB'},r.group('o'));assert.equal(value.state.status,'unavailable');assert.ok(!value.state.ref);assert.equal((await r.encode(new FakeLob(''),{type:'CLOB'},r.group('o'))).value,'');assert.equal((await r.encode(null,{type:'CLOB'},r.group('o'))).value,null)}finally{await r.close()}
})
test('uploads reject forged owners, order, mutation and quotas and bind immutable hashes',async()=>{
  const r=new OracleValueResources({file:8,uploads:8,chunk:32})
  try {
    const [begun,other]=await Promise.all([r.beginUpload('o',3),r.beginUpload('o',1)])
    assert.equal(begun.storageRoot,other.storageRoot);await r.removeUpload(other.id,'o')
    await assert.rejects(r.appendUpload(begun.id,'x',0,'YWJj'),/不属于/)
    await assert.rejects(r.appendUpload(begun.id,'o',1,'YWJj'),/顺序/)
    await r.appendUpload(begun.id,'o',0,'YWJj')
    const receipt=await r.finishUpload(begun.id,'o')
    assert.equal(receipt.sha256,createHash('sha256').update('abc').digest('hex'))
    assert.ok((await r.uploadFile(begun.id,receipt.sha256,'o')).path)
    await assert.rejects(r.uploadFile(begun.id,'0'.repeat(64),'o'),/摘要/)
    await assert.rejects(r.beginUpload('o',6),/上限/)
    await r.removeUpload(begun.id,'o');await r.beginUpload('o',8)
  }finally{await r.close()}
})
test('complex updates carry separate old-value checks and extended DDL is structured',()=>{
  const metadata={columns:[{name:'ID',type:'NUMBER',key:'PRI'},{name:'C',type:'CLOB'}]}
  const plan=createDmlPlan('oracle','HR','T',{kind:'update',values:{C:'next'},original:{ID:'1',C:'old'}},metadata)
  assert.match(plan.valueChecks[0].sql,/FOR UPDATE$/)
  assert.equal(plan.valueChecks[0].digest,createHash('sha256').update('old').digest('hex'))
  assert.throws(()=>createDmlPlan('oracle','HR','T',{kind:'update',values:{C:'next'},original:{ID:'1'}},metadata),/旧值/)
  const ddl=createDdlPlan('oracle','HR','T',[{kind:'createTable',columns:[{name:'N',type:'NUMBER(38,-2)'},{name:'I',type:'INTERVAL DAY(9) TO SECOND(9)'}]}],{columns:[]})
  assert.match(ddl.steps[0].sql,/NUMBER\(38,-2\)/)
})
test('history and JSON export expose completeness without persisting live references',()=>{
  const result={columns:['L'],rows:[['preview']],truncated:false,elapsedMs:1,valueProtocol:1,columnMeta:[{name:'L',type:'CLOB',kind:'lob'}],cellStates:[{row:0,column:0,status:'partial',ref:'secret',group:'secret-group',length:1000}]}
  const preview=clipResultPreview(result)
  assert.equal(preview.cellStates[0].status,'unavailable');assert.ok(!preview.cellStates[0].ref)
  assert.ok(!exportResult(result,'json').includes('secret'));assert.match(exportResult(result,'json'),/partial/)
})

test('query pool lease remains owned by LOB values until release; internal RAW filter binds are typed',async()=>{
  let released=0,discarded=0,cursorClosed=0,batches=0
  const lob=new FakeLob('x'.repeat(10000))
  const db={execute:async(_sql,params)=>{assert.ok(Buffer.isBuffer(params[0].val));return {metaData:[{name:'C',dbType:oracle.DB_TYPE_CLOB,dbTypeName:'CLOB'}],resultSet:{getRows:async()=>batches++?[]:[[lob]],close:async()=>{cursorClosed++}}}}}
  const pool={acquire:async()=>({connection:db,release:async()=>{released++},discard:async()=>{discarded++}})}
  const input={sql:'SELECT C FROM T WHERE R=:1',schema:'HR',connectionId:'query-owner',params:[{oracleType:'RAW',value:'00ff',encoding:'hex'}]}
  await assert.rejects(executeSelect(input,{dialect:'oracle'},undefined,{authorized:{kind:'select',sql:input.sql},pool}),/参数/)
  const result=await executeSelect(input,{dialect:'oracle'},undefined,{authorized:{kind:'select',sql:input.sql},pool,typedParams:true})
  assert.equal(released,0);assert.equal(discarded,0);assert.equal(cursorClosed,1)
  assert.equal((await oracleValues.read(result.cellStates[0].ref,'query-owner')).data.length,10000)
  await oracleValues.release(result.cellStates[0].ref,'query-owner');assert.equal(discarded,1)
})

test('object nested LOBs stream complete content, hash without live IDs, and release once',async()=>{
  const r=new OracleValueResources({preview:16,chunk:64})
  try{
    const lob=new FakeLob('nested-value-'.repeat(100));lob.type=oracle.DB_TYPE_CLOB
    const object={N:'123456789012345678901234567890.12345678',C:lob}
    const group=r.group('owner'),encoded=await r.encode(object,{type:'OBJECT',objectType:true},group)
    assert.ok(encoded.state.ref);assert.ok(encoded.state.nested[0].ref)
    assert.ok(!encoded.value.includes(encoded.state.ref))
    assert.equal((await r.digest(encoded.state.ref,'owner')).sha256,(await digestOracleObject(object)).sha256)
    let offset=0,json='';while(true){const part=await r.read(encoded.state.ref,'owner',offset);assert.ok(Buffer.byteLength(part.data)<=64);json+=part.data;offset=part.next;if(part.done)break}
    assert.equal(JSON.parse(json).C.$lob,'nested-value-'.repeat(100));assert.equal(JSON.parse(json).N,object.N)
    await r.release(encoded.state.ref,'owner');assert.equal(lob.closed,true)
    const result={columns:['O'],rows:[[encoded.value]],columnMeta:[{name:'O',type:'OBJECT',kind:'object'}],cellStates:[{row:0,column:0,...encoded.state}],valueProtocol:1,truncated:false,elapsedMs:1}
    assert.ok(!JSON.stringify(clipResultPreview(result)).includes(encoded.state.nested[0].ref))
    assert.ok(!exportResult(result,'json').includes(encoded.state.nested[0].ref))
  }finally{await r.close()}
})

test('object constructor uses server decimal conversion, rejects unknown attributes and JSON numbers',async()=>{
  const Type=function(){};Type.prototype={schema:'HR',name:'MONEY_OBJ',fqn:'HR.MONEY_OBJ',attributes:{N:{typeName:'NUMBER'}}}
  let sql,params
  const db={getDbObjectClass:async()=>Type,execute:async(s,p)=>{sql=s;params=p;return {rows:[[{}]]}}}
  const binding=bindOracleValue({type:'MONEY_OBJ',typeOwner:'HR'},{kind:'object',value:{N:'12345678901234567890.123456789'}},':1')
  await hydrateOracleBinds(db,[binding.value]);assert.match(sql,/(?:TO_NUMBER)\(:1\)/);assert.equal(params[0],'12345678901234567890.123456789')
  await assert.rejects(hydrateOracleBinds(db,[{...binding.value,value:{N:0.1}}]),/精确字符串/)
  await assert.rejects(hydrateOracleBinds(db,[{...binding.value,value:{FORGED:'x'}}]),/未声明/)
})

test('host resource budget reserves pending query slots and upload bytes across workers',()=>{
  const budget=new OracleResourceBudget(),workers=[{},{},{},{},{}],leases=workers.map((w,i)=>budget.begin(w,'query-'+i,'query',{}))
  assert.equal(leases[3].retention,true);assert.equal(leases[4].retention,false)
  leases[0].finish({cellStates:[{nested:[{group:'g',ref:'nested-ref'}]}]});leases[0].close()
  leases.slice(1).forEach(lease=>lease.close())
  const upload=[]
  for(let i=0;i<4;i++)upload.push(budget.begin(workers[i],'up-'+i,'oracle-value',{operation:'upload-begin',size:256*1024*1024}))
  assert.throws(()=>budget.begin(workers[4],'overflow','oracle-value',{operation:'upload-begin',size:1}),/1 GiB/)
  upload.forEach(item=>item.close());workers.forEach(worker=>budget.drop(worker))
})

test('Oracle connection mode is explicit and client mode participates in identity',()=>{
  const input={name:'test',dialect:'oracle',host:'localhost',port:1521,database:'ORCL',username:'u',password:'p',oracleMode:'service',environment:'sit'}
  assert.equal(validateConnection(input).oracleDriverMode,'thin')
  assert.throws(()=>validateConnection({...input,oracleDriverMode:'thick'}),/绝对目录/)
  assert.equal(validateConnection({...input,oracleDriverMode:'thick',oracleClientPath:'C:\\oracle\\instantclient_19'}).oracleDriverMode,'thick')
})

test('Thick IPC transport preserves bytes and uses the ordinary request settlement contract',async()=>{
  const worker=createOracleProcess(new URL('../../../fixtures/oracle-process.mjs',import.meta.url))
  try{
    const value=await workerExchange(worker,'thick-test',5000,undefined,finish=>({message:reply=>finish(undefined,reply.result),exit:()=>finish(new Error('unexpected exit')),timeout:()=>finish(new Error('timeout')),send:()=>worker.postMessage({requestId:'thick-test',payload:{bytes:Buffer.from([0,255,65]),text:'中文'}})}))
    assert.deepEqual(value,{bytes:Buffer.from([0,255,65]),text:'中文'})
  }finally{await worker.terminate()}
})

test('BFILE exposes reference identity without reading the external file during query',async()=>{
  const resources=new OracleValueResources()
  try{
    let reads=0
    const file=new FakeLob(Buffer.from('file-data'),true);file.type=oracle.DB_TYPE_BFILE;file.getDirFileName=()=>({dirName:'MEDIA',fileName:'sample.bin'})
    const read=file.getData.bind(file);file.getData=async(...args)=>{reads++;return read(...args)}
    const encoded=await resources.encode(file,{type:'BFILE'},resources.group('owner'))
    assert.equal(reads,0);assert.deepEqual(JSON.parse(encoded.value),file.getDirFileName())
    assert.equal(Buffer.from((await resources.read(encoded.state.ref,'owner')).data,'base64').toString(),'file-data')
    assert.equal(reads,1)
    const binding=bindOracleValue({type:'BFILE'},{kind:'bfile',directory:'MEDIA',filename:'new.bin'},':1')
    assert.equal((binding.expression.match(/:1/g)||[]).length,1)
    assert.throws(()=>bindOracleValue({type:'BFILE'},{kind:'bfile',directory:'MEDIA',filename:'../bad'},':1'))
  }finally{await resources.close()}
})

test('numeric precision rejects silent rounding and preserves national character bind types',async()=>{
  assert.throws(()=>bindOracleValue({type:'NUMBER(5,2)'},'1.234',':1'),/舍入/)
  assert.throws(()=>bindOracleValue({type:'NUMBER(5,2)'},'1234.56',':1'),/精度/)
  assert.equal(bindOracleValue({type:'NUMBER(5,-2)'},'12300',':1').value,'12300')
  assert.throws(()=>bindOracleValue({type:'NUMBER(5,-2)'},'12301',':1'),/舍入/)
  const n=bindOracleValue({type:'NVARCHAR2',length:10},'中文',':1')
  assert.equal((await hydrateOracleBinds({},[n.value])).values[0].type,oracle.DB_TYPE_NVARCHAR)
})

test('reconnect reset preserves automatic expiry for subsequent retained sessions',async()=>{
  const r=new OracleValueResources({preview:4,idle:10,sweepMs:10});r.start();let released=0
  try{
    let group=r.group('owner');await r.encode(new FakeLob('old'.repeat(100)),{type:'CLOB'},group);r.retain(group,{discard:async()=>{released++}})
    await r.reset();assert.equal(released,1)
    group=r.group('owner');const lob=new FakeLob('new'.repeat(100));await r.encode(lob,{type:'CLOB'},group);r.retain(group,{discard:async()=>{released++}})
    await new Promise(resolve=>setTimeout(resolve,60));assert.equal(released,2);assert.equal(lob.closed,true)
  }finally{await r.close()}
})

test('Oracle SQL clipboard uses source-native temporal, interval, byte and LOB literals',()=>{
  const sql=formatInsert('oracle','T',['R','D','I','C'],[['0x00ff','2024-01-02 03:04:05','-3-02',"a'b"]],['RAW','DATE','INTERVAL YEAR TO MONTH','CLOB'],'HR')
  assert.match(sql,/HEXTORAW\('00ff'\)/);assert.match(sql,/TO_DATE/);assert.match(sql,/TO_YMINTERVAL\('-3-02'\)/);assert.match(sql,/TO_CLOB\('a''b'\)/)
  assert.throws(()=>formatInsert('oracle','T',['O'],[['{"N":"1"}']],['HR.OBJ'],'HR'),/复杂类型/)
})
}

// ---- postgres-policy.test.mjs ----
{
test('should keep a dollar-quoted function body inside one statement when splitting', () => {
  const sql = 'CREATE FUNCTION f() RETURNS int AS $$ BEGIN; RETURN 1; END $$ LANGUAGE plpgsql;'
  const parts = splitStatements(sql, 'postgresql')
  assert.equal(parts.length, 1)
  assert.match(parts[0], /RETURN 1/)
  assert.equal(splitStatements('SELECT $$a;b$$; SELECT 2', 'postgresql').length, 2)
})

test('should collect base tables and skip CTE names when authorizing a select', async () => {
  const policy = await authorize('WITH recent AS (SELECT 1 AS id) SELECT o.id FROM app.orders o JOIN public.items i ON i.id = o.id', 'app')
  assert.equal(policy.kind, 'select')
  assert.ok(policy.tables.includes('orders'))
  assert.ok(policy.tables.includes('items'))
  assert.ok(!policy.tables.includes('recent'))
})

test('should carry write targets for update statements', async () => {
  const policy = await authorize('UPDATE app.orders SET note = $1 WHERE id = $2', 'app')
  assert.equal(policy.kind, 'write')
  assert.deepEqual(policy.targets, [{ schema: 'app', name: 'orders' }])
})

test('should not prove forbidden statements safe', async () => {
  const forbidden = [
    "COPY app.orders TO '/tmp/x'",
    "SELECT pg_read_file('/etc/passwd')",
    'CREATE EXTENSION hstore',
    'SET ROLE postgres',
    'DISCARD ALL',
  ]
  for (const sql of forbidden) {
    const policy = await authorize(sql, 'app')
    assert.equal(policy.kind, 'write', sql)
    assert.deepEqual(policy.tables, [], sql)
  }
})

test('should treat select into a table as a write', async () => {
  for (const sql of ['SELECT * INTO t2 FROM app.orders', 'SELECT id INTO TEMP t2 FROM app.orders']) {
    const policy = await authorize(sql, 'app')
    assert.equal(policy.kind, 'write', sql)
    assert.deepEqual(policy.tables, [], sql)
  }
})

test('should reject data-modifying CTEs instead of proving them read-only', async () => {
  const statements = [
    'WITH x AS (INSERT INTO app.orders (id) VALUES (1) RETURNING id) SELECT * FROM x',
    'WITH x AS (UPDATE app.orders SET note = $1 RETURNING id) SELECT * FROM x',
    'WITH x AS (DELETE FROM app.orders RETURNING id) SELECT * FROM x',
  ]
  for (const sql of statements) {
    const policy = await authorize(sql, 'app')
    assert.equal(policy.kind, 'write', sql)
    assert.deepEqual(policy.tables, [], sql)
  }
})

test('should collect base tables inside a read-only CTE body', async () => {
  const policy = await authorize('WITH recent AS (SELECT id FROM app.orders) SELECT id FROM recent', 'app')
  assert.equal(policy.kind, 'select')
  assert.ok(policy.tables.includes('orders'), JSON.stringify(policy.tables))
  assert.ok(!policy.tables.includes('recent'))
})

test('should collect base tables inside a FROM subquery', async () => {
  const policy = await authorize('SELECT x.id FROM (SELECT id FROM app.orders) x', 'app')
  assert.equal(policy.kind, 'select')
  assert.ok(policy.tables.includes('orders'), JSON.stringify(policy.tables))
})

test('should keep select into inside literals read-only', async () => {
  const policy = await authorize("SELECT note FROM app.orders WHERE note = 'into t2'", 'app')
  assert.equal(policy.kind, 'select')
  assert.ok(policy.tables.includes('orders'))
})

test('should ignore the forbidden keywords when they only appear in literals or comments', async () => {
  const policy = await authorize("SELECT note FROM app.orders WHERE note = 'COPY pg_read_file' -- DISCARD ALL", 'app')
  assert.equal(policy.kind, 'select')
  assert.ok(policy.tables.includes('orders'))
})

test('should extract the inner statement from EXPLAIN forms', () => {
  assert.equal(extractExplainSql('EXPLAIN ANALYZE SELECT 1'), 'SELECT 1')
  assert.equal(extractExplainSql('EXPLAIN (FORMAT JSON, ANALYZE) SELECT 1'), 'SELECT 1')
  assert.equal(extractExplainSql('EXPLAIN VERBOSE SELECT 1'), 'SELECT 1')
  assert.equal(extractExplainSql('SELECT 1'), '')
})
}

// ---- postgres-sql-hooks.test.mjs ----
{
const sql = postgresqlProvider.driver.sql

test('should commit manual scripts through a COMMIT statement', async () => {
  // pg 的 Client 没有 commit()，收尾提交必须发 COMMIT；否则 host 收尾会抛 TypeError 把成功结果写成「未知」。
  const calls = []
  const connection = { query: async text => { calls.push(text); return { rows: [] } } }
  await postgresqlDialect.commit(connection)
  assert.deepEqual(calls, ['COMMIT'])
})

test('should expose PostgreSQL dialect identity and hooks when the provider is loaded', () => {
  assert.equal(sql.id, 'postgresql')
  assert.equal(sql.identifierCase, 'lower')
  assert.equal(sql.quote('a"b'), '"a""b"')
  assert.equal(sql.bindPlaceholder(3), '$3')
  assert.equal(sql.limitClause(500, 0), 'LIMIT 500 OFFSET 0')
  assert.equal(sql.maxIdentifierBytes, 63)
  assert.equal(sql.inlineColumnComment, false)
  assert.equal(sql.supportsColumnComment, true)
  assert.equal(sql.identityClause, ' GENERATED BY DEFAULT AS IDENTITY')
  assert.equal(sql.createTableSuffix, '')
})

test('should keep unchanged column attributes when only the type changes', () => {
  const columnDefinition = 'ignored-by-postgresql'
  assert.equal(
    sql.alterColumn('"app"."orders"', columnDefinition, { name: 'note', type: 'TEXT', nullable: false, default: "a'b" }),
    `ALTER TABLE "app"."orders" ALTER COLUMN "note" TYPE TEXT, ALTER COLUMN "note" SET NOT NULL, ALTER COLUMN "note" SET DEFAULT 'a''b'`,
  )
  assert.equal(
    sql.alterColumn('"app"."orders"', columnDefinition, { name: 'note', type: 'TEXT', nullable: true, default: null }),
    'ALTER TABLE "app"."orders" ALTER COLUMN "note" TYPE TEXT, ALTER COLUMN "note" DROP NOT NULL, ALTER COLUMN "note" DROP DEFAULT',
  )
  // 没有显式给出 nullable/default 时只发 TYPE，避免把「改类型」放大成整列重写。
  assert.equal(
    sql.alterColumn('"app"."orders"', columnDefinition, { name: 'note', type: 'VARCHAR(60)' }),
    'ALTER TABLE "app"."orders" ALTER COLUMN "note" TYPE VARCHAR(60)',
  )
})

test('should reject an alter-column call without the structured column', () => {
  assert.throws(() => sql.alterColumn('"app"."orders"', 'x'), /改列需要目标字段定义/)
})

test('should emit PostgreSQL DDL statements for comment, index, constraint and analyze', () => {
  assert.equal(sql.commentColumn('"app"."orders"', '"note"', "'备注'"), `COMMENT ON COLUMN "app"."orders"."note" IS '备注'`)
  assert.equal(sql.commentTable('"app"."orders"', "'订单'"), `COMMENT ON TABLE "app"."orders" IS '订单'`)
  assert.equal(sql.renameTable('"app"."orders"', '"orders_v2"'), 'ALTER TABLE "app"."orders" RENAME TO "orders_v2"')
  assert.equal(sql.indexName('idx_note'), 'idx_note')
  assert.equal(sql.dropIndex('"app"."orders"', '"idx_note"', '"app"."idx_note"'), 'DROP INDEX "app"."idx_note"')
  assert.equal(sql.dropConstraint('"app"."orders"', '"orders_pkey"'), 'ALTER TABLE "app"."orders" DROP CONSTRAINT "orders_pkey"')
  assert.equal(sql.analyzeTable('"app"."orders"'), 'ANALYZE "app"."orders"')
  assert.equal(sql.columnDefinition('"note" TEXT'), 'COLUMN "note" TEXT')
})

test('should accept declared PostgreSQL types and reject unknown ones', () => {
  for (const type of ['TEXT', 'VARCHAR(255)', 'NUMERIC(12,2)', 'TIMESTAMP WITH TIME ZONE', 'TIMESTAMPTZ', 'JSONB', 'UUID', 'BYTEA', 'BIGSERIAL']) {
    assert.ok(sql.columnTypePattern.test(type), type)
  }
  for (const type of ['MONEY', 'VARCHAR(999999)', 'TEXT[]']) {
    assert.ok(!sql.columnTypePattern.test(type), type)
  }
})

test('should mark bytea as read-only and everything else writable', () => {
  assert.deepEqual(sql.columnCapabilities({ type: 'bytea' }), { writable: false, sortable: false, reason: '二进制字段只支持查看。' })
  assert.deepEqual(sql.columnCapabilities({ type: 'text' }), { writable: true, sortable: true })
})

test('should map sslmode to libpq semantics and require a CA for verify modes', () => {
  assert.equal(postgresSslMode('require'), 'require')
  assert.equal(postgresSslMode(' VERIFY-CA '), 'verify-ca')
  assert.equal(postgresSslMode('junk'), 'disable')
  assert.equal(postgresSslMode(undefined), 'disable')
  assert.equal(pgSslConfig({ sslmode: 'disable' }), false)
  assert.deepEqual(pgSslConfig({ sslmode: 'require' }), { rejectUnauthorized: false })
  assert.deepEqual(pgSslConfig({ sslmode: 'verify-ca' }, 'CA'), { ca: 'CA', rejectUnauthorized: true })
  assert.deepEqual(pgSslConfig({ sslmode: 'verify-full', host: 'db.example' }, 'CA'), { ca: 'CA', rejectUnauthorized: true, servername: 'db.example' })
  assert.throws(() => pgSslConfig({ sslmode: 'verify-full', host: 'db.example' }, ''), /CA/)
})

test('should refuse a connection without a database', () => {
  assert.throws(() => validateTarget(''), /必须指定数据库/)
  assert.throws(() => validateTarget('x'.repeat(129)), /数据库名无效/)
  assert.doesNotThrow(() => validateTarget('app'))
})

test('should build catalog statements with bound parameters when kinds are supported', () => {
  const schemas = statement({ kind: 'schemas' })
  assert.match(schemas.sql, /pg_namespace/)
  assert.deepEqual(schemas.params, [])

  const tables = statement({ kind: 'tables', schema: 'app' })
  assert.match(tables.sql, /pg_class/)
  assert.deepEqual(tables.params, ['app'])

  const columns = statement({ kind: 'columns', schema: 'app', table: 'orders' })
  assert.match(columns.sql, /pg_attribute/)
  assert.deepEqual(columns.params, ['app', 'orders'])
  // conkey 是 smallint[]：写成 ANY((SELECT conkey …)) 会被当成逐行比较，PG 报 smallint = smallint[]。
  assert.doesNotMatch(columns.sql, /ANY\s*\(\s*\(\s*SELECT/i, '数组比较不能写成 ANY((SELECT …))')
  assert.match(columns.sql, /a\.attnum = ANY\(p\.conkey\)/)

  const indexes = statement({ kind: 'indexes', schema: 'app', table: 'orders' })
  assert.match(indexes.sql, /pg_index/)

  const constraints = statement({ kind: 'constraints', schema: 'app', table: 'orders' })
  assert.match(constraints.sql, /pg_constraint/)

  const storage = statement({ kind: 'storage', schema: 'app', table: 'orders' })
  assert.match(storage.sql, /pg_total_relation_size/)

  assert.throws(() => statement({ kind: 'nope', schema: 'app' }), /不支持的目录操作/)
  assert.throws(() => statement({ kind: 'tables', schema: '' }), /对象名称无效/)
})

test('should bind the table list as a single array parameter for table stats', () => {
  const request = tableStatsStatement({ schema: 'app', tables: ['a', 'b'] })
  assert.deepEqual(request.params, ['app', ['a', 'b']])
  assert.throws(() => tableStatsStatement({ schema: 'app', tables: [] }), /缺少统计表名/)
})

test('should declare maintenance capabilities that match the implemented hooks', () => {
  assert.equal(postgresqlProvider.capabilities.showIndex, false)
  assert.equal(postgresqlProvider.capabilities.showStatement, false)
  assert.equal(postgresqlProvider.capabilities.dataMaintenance, true)
  assert.equal(postgresqlProvider.capabilities.structureMaintenance, true)
  assert.equal(postgresqlProvider.recovery.discardOnCancel, true)
})

test('should parse a PostgreSQL URI or psql command into connection fields', () => {
  const parsed = postgresText.parse('postgresql://app:s3cret@db.internal:6543/appdb')
  assert.equal(parsed.dialect, 'postgresql')
  assert.equal(parsed.fields.host, 'db.internal')
  assert.equal(parsed.fields.port, 6543)
  assert.equal(parsed.fields.username, 'app')
  assert.equal(parsed.fields.password, 's3cret')
  assert.equal(parsed.fields.database, 'appdb')

  assert.equal(postgresText.parse('postgres://app@db.internal/appdb').fields.port, 5432)

  const cli = postgresText.parse('psql -h db.internal -p 5432 -U app -d appdb')
  assert.equal(cli.fields.host, 'db.internal')
  assert.equal(cli.fields.username, 'app')
  assert.equal(cli.fields.database, 'appdb')
  assert.deepEqual(cli.missing, ['密码'])

  // sslmode 在白名单内映射到字段；白名单外的查询参数仍明确拒绝。
  assert.equal(postgresText.parse('postgresql://app@db.internal/appdb?sslmode=require').fields.sslmode, 'require')
  assert.throws(() => postgresText.parse('postgresql://app@db.internal/appdb?sslrootcert=x'), /不支持的连接参数/)
  assert.throws(() => postgresText.parse('mysql -h db.internal'), /不匹配/)
})
}
