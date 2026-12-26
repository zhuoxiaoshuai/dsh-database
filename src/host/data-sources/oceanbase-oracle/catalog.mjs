import {sourceContext,currentSourceContext} from '../../source-runtime.mjs'
import {connectionFailure} from '../../connection-failure.mjs'
import {DRIVER_TIMEOUTS} from '../../request-timeouts.mjs'
import { checkCatalogAbort, normalizeIndexes, normalizeConstraints, numberish } from '../catalog-common.mjs'
import { createConnectionMemo, createMetadataBudget } from '../catalog-runtime.mjs'
import { resolvePrimaryKeys } from '../../../shared/primary-keys.mjs'
import { statement, previewStatement, generatedStatement, indexesStatement, constraintsStatement } from './catalog-statement.mjs'
export { statement }

const SESSION_LOST=new Set(['OB_BRIDGE_TIMEOUT','OB_SESSION_CLOSED'])
const BUDGET_TIMEOUT=new Set(['OB_BRIDGE_TIMEOUT','OB_SESSION_CLOSED','ETIMEDOUT'])
const missingDictionary=error=>[904,942,1031].includes(error?.vendorCode)||/ORA-00942|ORA-00904|ORA-01031/.test(String(error?.message))
/** 生成列探测按连接/表缓存；连接对象替换后自然失效。 */
const probeCache=createConnectionMemo({maxEntries:200})

export async function read(db,input,signal) {
  const previousTimeout=db.callTimeout
  db.callTimeout=DRIVER_TIMEOUTS.metadata
  try { return await readCatalog(db,input,signal) }
  finally { db.callTimeout=previousTimeout }
}

async function readCatalog(db,input,signal) {
  checkCatalogAbort(signal)
  const context=sourceContext(signal) || currentSourceContext()
  const budget=createMetadataBudget({signal,context,message:'目录读取预算已用完。',optionalMessage:'可选详情读取预算已用完。'})
  const deadline=budget.deadline,soft=budget.optionalDeadline
  let optionalMode=false,optionalStopped=false
  const owner=String(input.schema||'').toUpperCase()
  const sessionUser=String(db.sessionUser||'').split('@')[0].toUpperCase()
  const userScope=Boolean(sessionUser&&owner===sessionUser&&['table','columns','browse','indexes'].includes(input.kind))
  const request=statement(input,{userScope}),collectedAt=new Date().toISOString()
  const query=async(text,params=[],queryDeadline)=>{
    checkCatalogAbort(signal)
    budget.check(optionalMode)
    let r
    try { r=await db.execute(text,params,{deadline:queryDeadline ?? (optionalMode?soft:deadline),signal}) }
    catch(e){
      checkCatalogAbort(signal)
      if(SESSION_LOST.has(e?.code))db.retired=true
      if(BUDGET_TIMEOUT.has(e?.code)){
        if(optionalMode){
          optionalStopped=true
          throw Object.assign(new Error('可选详情读取预算已用完。'),{code:'METADATA_BUDGET'})
        }
        if(e?.code==='ETIMEDOUT'&&Date.now()>=deadline)throw Object.assign(new Error('目录读取预算已用完。'),{code:'METADATA_BUDGET'})
      }
      throw e
    }
    checkCatalogAbort(signal)
    return r.rows.map(row=>Object.fromEntries(r.metaData.map((m,i)=>[m.name.toLowerCase(),row[i]])))
  }
  const optional=async(text,params,fallback)=>{
    if(optionalStopped||db.retired)return {status:'unavailable',reason:'可选详情读取预算已用完。'}
    try{optionalMode=true;const values=await query(text,params);return values.length>=501?{status:'unavailable',reason:'字典结果达到上限，无法确认完整结构。'}:{status:'actual',values}}
    catch(e){
      checkCatalogAbort(signal)
      if(db.closed||db.client.closed||['network','authentication','configuration'].includes(connectionFailure(e)))throw e
      if(fallback&&!optionalStopped&&missingDictionary(e))return await optional(fallback.sql,fallback.params)
      return {status:'unavailable',reason:e.code==='METADATA_BUDGET'?'可选详情读取预算已用完。':'当前账号无权读取，或此 OB 版本不支持该字典。'}
    }finally{optionalMode=false}
  }
  const definition=async()=>{
    if(optionalStopped||db.retired)return {status:'unavailable',reason:'可选详情读取预算已用完。'}
    try{
      optionalMode=true
      const values=await query("SELECT DBMS_METADATA.GET_DDL('TABLE',:1,:2) FROM DUAL",[table,schema])
      const row=values[0]
      const ddl=row?Object.values(row).find(value=>typeof value==='string'):undefined
      if(typeof ddl!=='string'||!ddl.trim())return {status:'unavailable',reason:'当前账号无权读取建表语句，或该表没有可用的定义。'}
      if(ddl.length>200000)return {status:'unavailable',reason:'建表语句超过 200,000 字符显示上限。'}
      return {status:'actual',values:[{ddl}]}
    }catch(e){
      checkCatalogAbort(signal)
      if(e?.code==='METADATA_BUDGET'||optionalStopped)return {status:'unavailable',reason:'可选详情读取预算已用完。'}
      if(db.closed||db.client.closed||['network','authentication','configuration'].includes(connectionFailure(e)))throw e
      return {status:'unavailable',reason:'当前账号无权读取建表语句，或此 OB 版本不支持 DBMS_METADATA.GET_DDL。'}
    }finally{optionalMode=false}
  }
  // DESC 骨架：只取字段名/类型/可空/主键标记，5 秒内拿不到就放弃，让完整字典读取走独立请求。
  const describe=async()=>{
    const previewDeadline=Math.min(deadline,Date.now()+DRIVER_TIMEOUTS.connectProbe)
    const rows=await query(request.sql,request.params,previewDeadline)
    const columns=rows.slice(0,501).map(row=>{
      const name=String(row.field??row.name??'').trim()
      if(!name)return undefined
      const raw=String(row['null']??row.nullable??'').trim().toUpperCase()
      const nullable=raw==='NO'?'N':raw==='YES'?'Y':raw
      const key=String(row.key??'').trim()
      const defaultValue=row['default']??row.defaultvalue
      return {name,type:String(row.type??''),nullable,key,defaultValue:defaultValue===undefined?null:defaultValue,extra:''}
    }).filter(Boolean)
    return {columns,primaryKeys:columns.filter(column=>/^(?:PRI|PRIMARY)$/i.test(column.key)).map(column=>column.name),truncated:rows.length>500}
  }
  const base={collectedAt,sql:request.sql,params:request.params,source:'OceanBase Oracle · 当前账号可见字典',estimated:true}
  if(input.kind==='tables'&&Array.isArray(input.schemas)){
    let rows
    try { rows=await query(request.sql,request.params) }
    catch(error){
      checkCatalogAbort(signal)
      if(error?.code==='BATCH_UNSUPPORTED')return {...base,batchUnsupported:true}
      if(missingDictionary(error)){
        if(/ORA-01031|permission|denied|无权/i.test(String(error?.message||'')))throw error
        const fallback=statement(input,{tableComments:false})
        rows=await query(fallback.sql,fallback.params)
        return {...base,...fallback,items:rows.slice(0,100),more:rows.length>100,source:'OceanBase Oracle · 批量查询（无注释回退）'}
      }
      throw error
    }
    return {...base,items:rows.slice(0,100),more:rows.length>100,source:'ALL_OBJECTS · 批量按组查询'}
  }
  if(input.kind==='schemas'||input.kind==='tables'){
    let rows
    try { rows=await query(request.sql,request.params) }
    catch(error) {
      if (input.kind !== 'tables' || !missingDictionary(error)) throw error
      const fallback = statement(input, { tableComments: false })
      rows = await query(fallback.sql, fallback.params)
      return { ...base, ...fallback, items: rows.slice(0, 100), more: rows.length > 100 }
    }
    return {...base,items:rows.slice(0,100),more:rows.length>100}
  }
  if(input.kind==='schema')return {...base,summary:(await query(request.sql,request.params))[0]}
  const {schema,table}=input
  if(input.kind==='table'&&input.detailScope==='preview'){
    const preview=await describe()
    return {...base,...preview,source:'OceanBase Oracle · DESC 快速骨架',detailScope:'preview',preview:true}
  }
  if(input.kind==='table'&&['storage','types'].includes(input.detailScope))return {...base,[input.detailScope]:{status:'unavailable',reason:'此数据源尚未提供此类详情。'},detailScope:input.detailScope}
  if(input.kind==='table'&&input.detailScope==='definition'){
    const ddl=await definition()
    return {...base,sql:"SELECT DBMS_METADATA.GET_DDL('TABLE',:1,:2) FROM DUAL",params:[table,schema],definition:ddl,detailScope:'definition'}
  }
  if(input.kind==='indexes'){
    const indexes=await optional(request.sql,request.params,userScope?indexesStatement(input,{userScope:false}):undefined)
    if(indexes.status==='actual')indexes.values=normalizeIndexes(indexes.values)
    return {...base,indexes,detailScope:'indexes'}
  }
  let columnRows, inlineExtra=userScope
  try{columnRows=await query(request.sql,request.params)}
  catch(error){
    if(!userScope||!missingDictionary(error))throw error
    const fallback=statement(input,{userScope:false})
    columnRows=await query(fallback.sql,fallback.params)
    inlineExtra=false
  }
  const columns=columnRows.map(c=>{
    const {virtual_column,hidden_column,...rest}=c
    const extra=inlineExtra?(virtual_column==='YES'||hidden_column==='YES'?'generated':''):c.extra
    return {...rest,extra,precision:numberish(c.precision),scale:numberish(c.scale),length:numberish(c.length)}
  })
  if(input.kind==='columns')return {...base,columns,truncated:columns.length>500}
  if(!inlineExtra){
    const generatedKey=`generated:${schema}\u0000${table}`
    let generated=probeCache.read(db,generatedKey,{refresh:Boolean(input.refresh)})
    if(!generated){
      const probe=generatedStatement(input)
      generated=await optional(probe.sql,probe.params)
      if(!/预算已用完/.test(String(generated.reason||'')))probeCache.write(db,generatedKey,generated)
    }
    if(generated.status==='actual')for(const column of columns){const entry=generated.values.find(c=>c.column_name===column.name);if(entry && ['YES','NO'].includes(entry.virtual_column) && ['YES','NO'].includes(entry.hidden_column))column.extra=entry.virtual_column==='YES'||entry.hidden_column==='YES'?'generated':''}
  }
  const indexRequest=indexesStatement(input,{userScope})
  const indexes=await optional(indexRequest.sql,indexRequest.params,userScope?indexesStatement(input,{userScope:false}):undefined)
  if(indexes.status==='actual')indexes.values=normalizeIndexes(indexes.values)
  if(input.kind==='indexes'||input.detailScope==='indexes')return {...base,indexes,detailScope:'indexes'}
  const constraintRequest=constraintsStatement(input,{userScope})
  const constraints=await optional(constraintRequest.sql,constraintRequest.params,userScope?constraintsStatement(input,{userScope:false}):undefined)
  if(constraints.status==='actual')constraints.values=normalizeConstraints(constraints.values)
  const result={...base,columns,indexes,constraints,primaryKeys:resolvePrimaryKeys('oceanbase-oracle',{columns,indexes,constraints}),truncated:columns.length>500,...(input.kind==='table'?{detailScope:input.detailScope||'keys'}:{})}
  if(input.kind==='table'&&input.detailScope==='full')result.definition=await definition()
  return result
}
