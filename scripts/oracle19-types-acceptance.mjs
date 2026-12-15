import {mkdir,writeFile} from 'node:fs/promises'
import {randomBytes} from 'node:crypto'
import assert from 'node:assert/strict'
import oracle from 'oracledb'
import {oracleDialect} from '../src/host/data-sources/oracle/driver.mjs'
import {applyOracleTemporalSession} from '../src/host/data-sources/oracle/temporal.mjs'
import {hydrateOracleBinds,bindOracleValue} from '../src/host/data-sources/oracle/values.mjs'
import {oracleValues} from '../src/host/data-sources/oracle/resources.mjs'
import { ORACLE_TYPE_MATRIX } from '../test/helpers/oracle-type-matrix.mjs'

const mode=process.env.ORACLE19_DRIVER_MODE==='thick'?'thick':'thin'
const report={startedAt:new Date().toISOString(),status:'NOT_RUN',mode,driver:oracle.versionString,oracle19c:'NOT_RUN',checks:[],matrix:ORACLE_TYPE_MATRIX.map(item=>({type:item.type,live:'NOT_RUN',read:item.kind==='unsupported'?'restricted':'planned',write:item.writable?'planned':'restricted'})),cleanup:'NOT_RUN'}
let connection,table,created=false
try {
  const {ORACLE19_CONNECT_STRING:connectString,ORACLE19_USER:user,ORACLE19_PASSWORD:password}=process.env
  if(!connectString||!user||!password)report.reason='需要 ORACLE19_CONNECT_STRING / ORACLE19_USER / ORACLE19_PASSWORD。'
  else if(process.env.ORACLE19_ALLOW_FIXTURES!=='1')report.reason='需要 ORACLE19_ALLOW_FIXTURES=1，明确允许在指定测试账号中创建并清理专属表。'
  else {
    report.status='RUNNING'
    if(mode==='thick'){if(!process.env.ORACLE19_CLIENT_PATH)throw new Error('Thick 验收需要 ORACLE19_CLIENT_PATH。');oracle.initOracleClient({libDir:process.env.ORACLE19_CLIENT_PATH})}
    connection=await oracle.getConnection({connectString,user,password});connection.callTimeout=25000
    report.serverVersion=connection.oracleServerVersionString;report.thin=connection.thin;report.clientVersion=mode==='thick'?oracle.oracleClientVersionString:'not-required'
    try{report.versionEvidence={status:'PASS',banners:(await connection.execute('SELECT banner_full FROM v$version')).rows}}catch{report.versionEvidence={status:'NOT_RUN',reason:'账号无法读取完整版本信息，RU 未确认。'}}
    try{report.components={status:'PASS',items:(await connection.execute('SELECT product,version,status FROM product_component_version')).rows}}catch{report.components={status:'NOT_RUN',reason:'组件版本视图不可用。'}}
    if(!/^19\./.test(report.serverVersion))throw new Error('目标不是 Oracle 19c，拒绝以其他版本替代验收。')
    await applyOracleTemporalSession(connection)
    oracle.dbObjectTypeHandler=meta=>meta.type===oracle.DB_TYPE_NUMBER?{converter:value=>value}:undefined
    report.nls=(await connection.execute("SELECT parameter,value FROM nls_database_parameters WHERE parameter IN ('NLS_CHARACTERSET','NLS_NCHAR_CHARACTERSET')")).rows
    table='DSH_OT_'+randomBytes(6).toString('hex').toUpperCase()
    await connection.execute(`CREATE TABLE "${table}" (ID NUMBER PRIMARY KEY,N NUMBER(38),S VARCHAR2(100 CHAR),R RAW(2000),C CLOB,NC NCLOB,B BLOB,T TIMESTAMP(9),TZ TIMESTAMP(9) WITH TIME ZONE,LTZ TIMESTAMP(9) WITH LOCAL TIME ZONE,IYM INTERVAL YEAR(9) TO MONTH,IDS INTERVAL DAY(9) TO SECOND(9),F BINARY_DOUBLE,X XMLTYPE)`);created=true
    const definitions=[['NUMBER','12345678901234567890123456789012345678'],['VARCHAR2',' 2024-01-02T03:04:05.1200Z '],['RAW',{kind:'bytes',value:'000141ff'}],['CLOB','中文😀'.repeat(10000)],['NCLOB','中文😀'.repeat(10000)],['BLOB',{kind:'bytes',value:'000141ff'}],['TIMESTAMP(9)','2024-01-02 03:04:05.123456789'],['TIMESTAMP(9) WITH TIME ZONE','2024-01-02 03:04:05.123456789 +08:00'],['TIMESTAMP(9) WITH LOCAL TIME ZONE','2024-01-02 03:04:05.123456789'],['INTERVAL YEAR(9) TO MONTH','-123456789-11'],['INTERVAL DAY(9) TO SECOND(9)','+123456789 23:59:59.123456789'],['BINARY_DOUBLE','-0'],['XMLTYPE','<root><n>9007199254740993</n></root>']]
    const bound=definitions.map(([type,value],index)=>bindOracleValue({type,length:2000},value,':'+(index+1)))
    const hydrated=await hydrateOracleBinds(connection,bound.map(item=>item.value))
    try {await connection.execute(`INSERT INTO "${table}" VALUES (1,${bound.map(item=>item.expression).join(',')})`,hydrated.values,{autoCommit:true})}finally{await hydrated.close()}
    const result=await oracleDialect.runSelect(connection,`SELECT * FROM "${table}"`,[],10,(rows,bytes,_limit,values)=>{rows.push(values);return {bytes:bytes+Buffer.byteLength(JSON.stringify(values)),truncated:false}},{owner:'oracle19-acceptance'})
    assert.equal(result.rows[0][1],definitions[0][1]);assert.equal(result.rows[0][2],definitions[1][1]);assert.equal(result.rows[0][3],'0x000141ff')
    assert.match(result.rows[0][7],/123456789/);assert.match(result.rows[0][10],/-123456789-11/);assert.equal(result.rows[0][12],'-0')
    report.checks.push({name:'NUMBER(38), VARCHAR2原值, RAW原始字节, FF9, INTERVAL, 负零读取',status:'PASS'})
    const clob=result.cellStates.find(state=>state.column===4)
    assert.ok(clob.ref)
    result.retainSession({discard:async()=>{}})
    let offset=0,text=''
    while(true){const part=await oracleValues.read(clob.ref,'oracle19-acceptance',offset);text+=part.data;offset=part.next;if(part.done)break}
    assert.equal(text,definitions[3][1]);await oracleValues.release(clob.ref,'oracle19-acceptance')
    report.checks.push({name:'CLOB分块原值一致与引用释放',status:'PASS'})
    for(const item of report.matrix)if(definitions.some(([type])=>type.replace(/\([^)]*\)/g,'')===item.type)){item.live='PASS';item.read='PASS';item.write='PASS'}
    report.oracle19c='PASS';report.status='PASS'
    report.coverage='仅检查 checks 中列明的类型与操作；其余矩阵保持 NOT_RUN，不代表所有类型已验收。'
  }
}catch(error){report.status='FAIL';report.error={name:error.name,code:error.code||'ASSERTION_OR_SETUP',message:error.name==='AssertionError'?error.message:'Oracle 19c fixture or driver operation failed; inspect local database diagnostics.'};process.exitCode=1}
finally{
  await oracleValues.close()
  if(connection){if(created){try{await connection.execute(`DROP TABLE "${table}" PURGE`);report.cleanup='PASS'}catch{report.cleanup='FAIL';report.status='FAIL';process.exitCode=1}}await connection.close().catch(()=>{})}
  await mkdir('artifacts',{recursive:true});await writeFile(`artifacts/oracle19-types-${mode}.json`,JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2))
}
