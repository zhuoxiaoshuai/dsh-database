import {boundedName,catalogOptions} from '../catalog-common.mjs'
const quote = value => `"${value.replaceAll('"','""')}"`
export function previewStatement(input) {
  const owner = boundedName(input.schema), name = boundedName(input.table)
  return { sql: `DESC ${owner ? `${quote(owner)}.` : ''}${quote(name)}`, params: [] }
}
export function statement(input, { tableComments = true, userScope = false } = {}) {
  const {offset,search}=catalogOptions(input)
  // 与 Oracle 一致：PUBLIC 之类非用户 owner 不可切换，只保留 all_users 里的真实用户 Schema
  // （PUBLIC 是角色不是用户，ALTER SESSION 一定会 ORA-01435）。
  // all_objects 只做“当前账号有可见对象”的存在性探测，不对全库对象做 GROUP BY 全量聚合，
  // 避免大实例或高延迟链路被元数据预算判超时。
  if(input.kind==='schemas')return {sql:`SELECT u.username AS name FROM all_users u WHERE COALESCE(INSTR(UPPER(u.username), UPPER(:1)),1)>0 AND EXISTS (SELECT 1 FROM all_objects o WHERE o.owner = u.username) ORDER BY u.username OFFSET ${offset} ROWS FETCH NEXT 101 ROWS ONLY`,params:[search]}
  if(input.kind==='tables'&&Array.isArray(input.schemas)){
    const schemas=[...new Set(input.schemas.map(boundedName))]
    if(!schemas.length)throw new Error('请提供至少一个 schema。')
    const comment=tableComments?',c.comments AS "comment"':''
    const join=tableComments?' LEFT JOIN all_tab_comments c ON c.owner=o.owner AND c.table_name=o.object_name AND c.table_type=o.object_type':''
    const owners=schemas.map((_,index)=>':'+(index+1)).join(',')
    const params=[...schemas]
    let needle=''
    if(search){params.push(search);needle=':'+params.length}
    const searchFilter=needle?` AND COALESCE(INSTR(UPPER(o.object_name),UPPER(${needle})),1)>0`:''
    return {sql:`SELECT o.owner AS schema,o.object_name AS name,o.object_type AS kind${comment} FROM all_objects o${join} WHERE o.owner IN (${owners}) AND o.object_type IN ('TABLE','VIEW')${searchFilter} ORDER BY o.owner,o.object_name OFFSET ${offset} ROWS FETCH NEXT 101 ROWS ONLY`,params}
  }
  const schema=boundedName(input.schema)
  if(input.kind==='schema')return {sql:"SELECT COUNT(*) AS objects FROM all_objects WHERE owner=:1 AND object_type IN ('TABLE','VIEW')",params:[schema]}
  if(input.kind==='tables'){
    const comment = tableComments ? ',c.comments AS "comment"' : ''
    const join = tableComments ? ' LEFT JOIN all_tab_comments c ON c.owner=o.owner AND c.table_name=o.object_name AND c.table_type=o.object_type' : ''
    return {sql:`SELECT o.object_name AS name,o.object_type AS kind${comment} FROM all_objects o${join} WHERE o.owner=:1 AND o.object_type IN ('TABLE','VIEW') AND COALESCE(INSTR(UPPER(o.object_name),UPPER(:2)),1)>0 ORDER BY o.object_name OFFSET ${offset} ROWS FETCH NEXT 101 ROWS ONLY`,params:[schema,search]}
  }
  const table=boundedName(input.table)
  if(input.kind==='table'&&input.detailScope==='preview')return previewStatement(input)
  if(['table','columns','browse'].includes(input.kind)){
    if(userScope)return {sql:`SELECT c.column_name AS name,c.data_type AS type,c.nullable,c.data_default AS "defaultValue",m.comments AS "comment",c.virtual_column,c.hidden_column,c.data_precision AS precision,c.data_scale AS scale,c.char_length AS length FROM user_tab_cols c LEFT JOIN user_col_comments m ON m.table_name=c.table_name AND m.column_name=c.column_name WHERE c.table_name=:1 AND c.hidden_column='NO' ORDER BY c.column_id FETCH FIRST 501 ROWS ONLY`,params:[table]}
    return {sql:`SELECT c.column_name AS name,c.data_type AS type,c.nullable,c.data_default AS "defaultValue",m.comments AS "comment",'unverified' AS extra,c.data_precision AS precision,c.data_scale AS scale,c.char_length AS length FROM all_tab_columns c LEFT JOIN all_col_comments m ON m.owner=c.owner AND m.table_name=c.table_name AND m.column_name=c.column_name WHERE c.owner=:1 AND c.table_name=:2 ORDER BY c.column_id FETCH FIRST 501 ROWS ONLY`,params:[schema,table]}
  }
  if(input.kind==='indexes')return indexesStatement(input,{userScope})
  throw new Error('不支持此目录操作。')
}
export function generatedStatement({ schema, table }) {
  return { sql: 'SELECT column_name,virtual_column,hidden_column FROM all_tab_cols WHERE owner=:1 AND table_name=:2 FETCH FIRST 501 ROWS ONLY', params: [boundedName(schema), boundedName(table)] }
}
export function indexesStatement({ schema, table }, { userScope = false } = {}) {
  const owner = boundedName(schema), name = boundedName(table)
  if (userScope) return { sql: 'SELECT i.index_name,i.uniqueness,i.index_type,c.column_name,c.column_position FROM user_indexes i LEFT JOIN user_ind_columns c ON c.index_name=i.index_name AND c.table_name=i.table_name WHERE i.table_name=:1 ORDER BY i.index_name,c.column_position FETCH FIRST 501 ROWS ONLY', params: [name] }
  return { sql: 'SELECT i.index_name,i.uniqueness,i.index_type,c.column_name,c.column_position FROM all_indexes i LEFT JOIN all_ind_columns c ON c.index_owner=i.owner AND c.index_name=i.index_name WHERE i.table_owner=:1 AND i.table_name=:2 ORDER BY i.index_name,c.column_position FETCH FIRST 501 ROWS ONLY', params: [owner, name] }
}
export function constraintsStatement({ schema, table }, { userScope = false } = {}) {
  const owner = boundedName(schema), name = boundedName(table)
  if (userScope) return { sql: 'SELECT c.constraint_name,c.constraint_type,c.status,c.r_owner,c.r_constraint_name,c.delete_rule,k.column_name,k.position FROM user_constraints c LEFT JOIN user_cons_columns k ON k.constraint_name=c.constraint_name AND k.table_name=c.table_name WHERE c.table_name=:1 ORDER BY c.constraint_name,k.position FETCH FIRST 501 ROWS ONLY', params: [name] }
  return { sql: 'SELECT c.constraint_name,c.constraint_type,c.status,c.r_owner,c.r_constraint_name,c.delete_rule,k.column_name,k.position FROM all_constraints c LEFT JOIN all_cons_columns k ON k.owner=c.owner AND k.constraint_name=c.constraint_name WHERE c.owner=:1 AND c.table_name=:2 ORDER BY c.constraint_name,k.position FETCH FIRST 501 ROWS ONLY', params: [owner, name] }
}
