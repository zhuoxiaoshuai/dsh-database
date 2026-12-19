import test from 'node:test'
import assert from 'node:assert/strict'
import oracle from 'oracledb'
import {createHash} from 'node:crypto'
import { oracleType, validateOracleType, oracleInterval } from '../../../../src/shared/oracle-types.mjs'
import { ORACLE_TYPE_MATRIX } from '../../../support/oracle-type-matrix.mjs'
import {encodeOracleScalar,bindOracleValue,hydrateOracleBinds,digestOracleObject} from '../../../../src/host/data-sources/oracle/values.mjs'
import {OracleValueResources} from '../../../../src/host/data-sources/oracle/resources.mjs'
import {createDmlPlan} from '../../../../src/host/dml-plan.mjs'
import {createDdlPlan} from '../../../../src/host/ddl-plan.mjs'
import {buildBrowse} from '../../../../src/host/browse.mjs'
import {clipResultPreview} from '../../../../src/shared/execution.ts'
import {exportResult} from '../../../../src/shared/workbench.ts'
import {executeSelect} from '../../../../src/host/query.mjs'
import {oracleValues} from '../../../../src/host/data-sources/oracle/resources.mjs'
import {OracleResourceBudget} from '../../../../src/host/oracle-resource-budget.ts'
import {validateConnection} from '../../../../src/shared/connection-input.ts'
import {createOracleProcess} from '../../../../src/host/oracle-process.ts'
import {workerExchange} from '../../../../src/host/worker-exchange.ts'
import {formatInsert} from '../../../../src/client/grid-copy/format.ts'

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
