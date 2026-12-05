import {boundedName,catalogOptions} from '../catalog-common.mjs'
export function statement(input, { tableComments = true } = {}) {
  const {offset,search}=catalogOptions(input)
  // 与 Oracle 一致：PUBLIC 之类非用户 owner 不可切换，只保留 all_users 里的真实用户 Schema
  // （PUBLIC 是角色不是用户，ALTER SESSION 一定会 ORA-01435）。
  // all_objects 只做“当前账号有可见对象”的存在性探测，不对全库对象做 GROUP BY 全量聚合，
  // 避免大实例或高延迟链路被元数据预算判超时。
  if(input.kind==='schemas')return {sql:`SELECT u.username AS name FROM all_users u WHERE COALESCE(INSTR(UPPER(u.username), UPPER(:1)),1)>0 AND EXISTS (SELECT 1 FROM all_objects o WHERE o.owner = u.username) ORDER BY u.username OFFSET ${offset} ROWS FETCH NEXT 101 ROWS ONLY`,params:[search]}
  const schema=boundedName(input.schema)
  if(input.kind==='schema')return {sql:"SELECT COUNT(*) AS objects FROM all_objects WHERE owner=:1 AND object_type IN ('TABLE','VIEW')",params:[schema]}
  if(input.kind==='tables'){
    const comment = tableComments ? ',c.comments AS "comment"' : ''
    const join = tableComments ? ' LEFT JOIN all_tab_comments c ON c.owner=o.owner AND c.table_name=o.object_name AND c.table_type=o.object_type' : ''
    return {sql:`SELECT o.object_name AS name,o.object_type AS kind${comment} FROM all_objects o${join} WHERE o.owner=:1 AND o.object_type IN ('TABLE','VIEW') AND COALESCE(INSTR(UPPER(o.object_name),UPPER(:2)),1)>0 ORDER BY o.object_name OFFSET ${offset} ROWS FETCH NEXT 101 ROWS ONLY`,params:[schema,search]}
  }
  const table=boundedName(input.table)
  if(['table','columns','browse'].includes(input.kind))return {sql:`SELECT c.column_name AS name,c.data_type AS type,c.nullable,c.data_default AS "defaultValue",m.comments AS "comment",'unverified' AS extra,c.data_precision AS precision,c.data_scale AS scale,c.char_length AS length FROM all_tab_columns c LEFT JOIN all_col_comments m ON m.owner=c.owner AND m.table_name=c.table_name AND m.column_name=c.column_name WHERE c.owner=:1 AND c.table_name=:2 ORDER BY c.column_id FETCH FIRST 501 ROWS ONLY`,params:[schema,table]}
  throw new Error('不支持此目录操作。')
}
