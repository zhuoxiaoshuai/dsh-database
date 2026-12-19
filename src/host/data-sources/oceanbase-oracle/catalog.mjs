import {sourceContext,currentSourceContext,METADATA_BUDGET_MS,OPTIONAL_METADATA_BUDGET_MS} from '../../source-runtime.mjs'
import {connectionFailure} from '../../connection-failure.mjs'
import { checkCatalogAbort, normalizeIndexes, normalizeConstraints, numberish } from '../catalog-common.mjs'
import { resolvePrimaryKeys } from '../../../shared/primary-keys.mjs'
import { statement } from './catalog-statement.mjs'
export { statement }

export async function read(db,input,signal) {
  checkCatalogAbort(signal)
  const context=sourceContext(signal) || currentSourceContext(),deadline=Math.min(context?.deadline ?? Infinity,Date.now()+METADATA_BUDGET_MS),soft=Math.min(deadline,context?.optionalDeadline ?? Infinity,Date.now()+OPTIONAL_METADATA_BUDGET_MS)
  let optionalMode=false
  const request=statement({...input,kind:input.kind==='indexes'?'table':input.kind}),collectedAt=new Date().toISOString()
  const query=async(text,params=[])=>{
    checkCatalogAbort(signal)
    const remaining=(optionalMode?soft:deadline)-Date.now();if(remaining<=0)throw Object.assign(new Error('目录读取预算已用完。'),{code:optionalMode?'METADATA_BUDGET':'ETIMEDOUT'})
    const r=await db.execute(text,params,{deadline:optionalMode?soft:deadline,signal})
    checkCatalogAbort(signal)
    return r.rows.map(row=>Object.fromEntries(r.metaData.map((m,i)=>[m.name.toLowerCase(),row[i]])))
  }
  const optional=async(text,params)=>{try{optionalMode=true;const values=await query(text,params);return values.length>=501?{status:'unavailable',reason:'字典结果达到上限，无法确认完整结构。'}:{status:'actual',values}}catch(e){checkCatalogAbort(signal);if(db.closed||db.client.closed||['network','authentication','configuration'].includes(connectionFailure(e)))throw e;return {status:'unavailable',reason:e.code==='METADATA_BUDGET'?'可选详情读取预算已用完。':'当前账号无权读取，或此 OB 版本不支持该字典。'}}finally{optionalMode=false}}
  const base={collectedAt,sql:request.sql,params:request.params,source:'OceanBase Oracle · 当前账号可见字典',estimated:true}
  if(input.kind==='schemas'||input.kind==='tables'){
    let rows
    try { rows=await query(request.sql,request.params) }
    catch(error) {
      const missingDictionary = [904, 942, 1031].includes(error.vendorCode) || /ORA-00942|ORA-00904|ORA-01031/.test(String(error.message))
      if (input.kind !== 'tables' || !missingDictionary) throw error
      const fallback = statement(input, { tableComments: false })
      rows = await query(fallback.sql, fallback.params)
      return { ...base, ...fallback, items: rows.slice(0, 100), more: rows.length > 100 }
    }
    return {...base,items:rows.slice(0,100),more:rows.length>100}
  }
  if(input.kind==='schema')return {...base,summary:(await query(request.sql,request.params))[0]}
  const {schema,table}=input
  if(input.kind==='table'&&['storage','definition','types'].includes(input.detailScope))return {...base,[input.detailScope]:{status:'unavailable',reason:'此数据源尚未提供此类详情。'},detailScope:input.detailScope}
  const columns=(await query(request.sql,request.params)).map(c=>({...c,precision:numberish(c.precision),scale:numberish(c.scale),length:numberish(c.length)}))
  if(input.kind==='columns')return {...base,columns,truncated:columns.length>500}
  const generated=await optional('SELECT column_name,virtual_column,hidden_column FROM all_tab_cols WHERE owner=:1 AND table_name=:2 FETCH FIRST 501 ROWS ONLY',[schema,table])
  if(generated.status==='actual')for(const column of columns){const entry=generated.values.find(c=>c.column_name===column.name);if(entry && ['YES','NO'].includes(entry.virtual_column) && ['YES','NO'].includes(entry.hidden_column))column.extra=entry.virtual_column==='YES'||entry.hidden_column==='YES'?'generated':''}
  const indexes=await optional('SELECT i.index_name,i.uniqueness,i.index_type,c.column_name,c.column_position FROM all_indexes i LEFT JOIN all_ind_columns c ON c.index_owner=i.owner AND c.index_name=i.index_name WHERE i.table_owner=:1 AND i.table_name=:2 ORDER BY i.index_name,c.column_position FETCH FIRST 501 ROWS ONLY',[schema,table])
  if(indexes.status==='actual')indexes.values=normalizeIndexes(indexes.values)
  if(input.kind==='indexes'||input.detailScope==='indexes')return {...base,indexes,detailScope:'indexes'}
  const constraints=await optional('SELECT c.constraint_name,c.constraint_type,c.status,c.r_owner,c.r_constraint_name,c.delete_rule,k.column_name,k.position FROM all_constraints c LEFT JOIN all_cons_columns k ON k.owner=c.owner AND k.constraint_name=c.constraint_name WHERE c.owner=:1 AND c.table_name=:2 ORDER BY c.constraint_name,k.position FETCH FIRST 501 ROWS ONLY',[schema,table])
  if(constraints.status==='actual')constraints.values=normalizeConstraints(constraints.values)
  return {...base,columns,indexes,constraints,primaryKeys:resolvePrimaryKeys('oceanbase-oracle',{columns,indexes,constraints}),truncated:columns.length>500}
}
