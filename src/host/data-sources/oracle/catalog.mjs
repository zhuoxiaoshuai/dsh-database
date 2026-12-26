import { connectionFailure } from '../../connection-failure.mjs'
import {oracleType} from '../../../shared/oracle-types.mjs'
import { resolvePrimaryKeys } from '../../../shared/primary-keys.mjs'
import { DRIVER_TIMEOUTS } from '../../request-timeouts.mjs'
import { nativeErrorText } from '../../connect-error.mjs'
import { boundedName, catalogOptions, checkCatalogAbort, normalizeConstraints, normalizeIndexes, numberish } from '../catalog-common.mjs'
import { createConnectionMemo, createMetadataBudget } from '../catalog-runtime.mjs'

const sharedMetadata = createConnectionMemo({ ttlMs: 60_000, maxEntries: 100 })
// ALL_TAB_COLUMNS 在所有版本都不提供 VIRTUAL_COLUMN，该列只存在于 ALL_TAB_COLS。
// 连接级记录探测结果：false 表示该库字典不支持虚拟列标记，后续不再重复探测。
const virtualColumnSupport = createConnectionMemo()
const VIRTUAL_COLUMNS_SQL = 'SELECT column_name,virtual_column FROM all_tab_cols WHERE owner=:1 AND table_name=:2 ORDER BY column_id FETCH FIRST 501 ROWS ONLY'
// 索引字典 SQL 与 catalog-statement.mjs 共用同一常量，避免两处文本漂移。

import {statement, INDEXES_SQL} from './catalog-statement.mjs'
export {statement}

// 字典探测上限 501 行：一次取满，避免高延迟链路上按驱动默认 100 行分多次往返。
const METADATA_FETCH_ROWS = 501
const keySection = (section, normalize) => {
  if (section.status !== 'actual') return section
  const truncated = section.values.length >= 501
  return {
    status: truncated ? 'partial' : 'actual',
    values: normalize(section.values),
    truncated,
    ...(truncated ? { reason: '字典结果达到 501 行探测上限，索引或约束信息不完整。' } : {}),
  }
}

export async function read(connection, input, signal) {
  checkCatalogAbort(signal)
  const request = statement(input)
  const collectedAt = new Date().toISOString()
  const schema = input.kind === 'schemas' || (input.kind === 'tables' && Array.isArray(input.schemas)) ? '' : boundedName(input.schema)
  const table = ['table','columns','indexes','browse'].includes(input.kind) ? boundedName(input.table) : ''
  const budget=createMetadataBudget({signal})
  const softExpires=budget.optionalDeadline
  let optionalMode=false
  const remaining = () => {
    checkCatalogAbort(signal)
    const ms = budget.remaining(optionalMode)
    budget.check(optionalMode)
    connection.callTimeout = Math.max(1, Math.min(DRIVER_TIMEOUTS.metadata, ms))
    return ms
  }
  const oldTimeout = connection.callTimeout
  connection.callTimeout = DRIVER_TIMEOUTS.metadata
  try {
    const query = async (text, params = []) => {
      remaining()
      const oracle = (await import('oracledb')).default
      let result
      try {result = await connection.execute(text, params, { outFormat: oracle.OUT_FORMAT_OBJECT, maxRows: METADATA_FETCH_ROWS, fetchArraySize: METADATA_FETCH_ROWS, prefetchRows: METADATA_FETCH_ROWS, fetchTypeHandler: meta => [oracle.DB_TYPE_NUMBER, oracle.DB_TYPE_DATE, oracle.DB_TYPE_TIMESTAMP, oracle.DB_TYPE_TIMESTAMP_TZ, oracle.DB_TYPE_TIMESTAMP_LTZ].includes(meta.dbType) ? { type: oracle.STRING } : undefined })}catch(error){if(optionalMode && Date.now()>=softExpires && /DPI-1067|ORA-01013|call timeout/i.test(String(error?.code || error?.message)))throw Object.assign(new Error('可选详情读取预算已用完。'),{code:'METADATA_BUDGET'});throw error}
      checkCatalogAbort(signal)
      return result.rows.map(row => Object.fromEntries(Object.entries(row).map(([key, value]) => [key.toLowerCase(), value])))
    }
    const reusable = async (text, params) => {
      if (!/all_types|all_coll_types|v\$parameter|all_objects WHERE owner IN/i.test(text)) return query(text, params)
      const key = JSON.stringify([text, params])
      const existing = sharedMetadata.read(connection, key, { refresh: input.refresh })
      if (existing) return structuredClone(existing)
      const rows = await query(text, params)
      sharedMetadata.write(connection, key, structuredClone(rows))
      return rows
    }
    const optional = async (text, params) => {
      try { optionalMode=true;remaining();return {status:'actual', values:await reusable(text, params)} }
      catch (error) {
        checkCatalogAbort(signal)
        if (['network','authentication','configuration'].includes(connectionFailure(error))) throw error
        return {status:'unavailable', reason:nativeErrorText(error, '当前账号无权读取，或该版本不支持此项字典信息。'), code:String(error?.code || '')}
      } finally {optionalMode=false}
    }
    if (input.kind === 'schemas') {
      const rows = await query(request.sql, request.params)
      return { items: rows.slice(0, 100), more: rows.length > 100, collectedAt, estimated: true, sql: request.sql, params: request.params, source: 'ALL_OBJECTS · 当前账号可见 Schema 及表/视图数量' }
    }
    if (input.kind === 'tables' && Array.isArray(input.schemas)) {
      let rows
      try {
        rows = await query(request.sql, request.params)
      } catch (error) {
        checkCatalogAbort(signal)
        const code = String(error?.code || '')
        if (code === 'BATCH_UNSUPPORTED' || code === 'ORA-00904') {
          return { batchUnsupported: true, collectedAt, source: 'ALL_OBJECTS · 批量不可用' }
        }
        throw error
      }
      return { items: rows.slice(0, 100), more: rows.length > 100, collectedAt, estimated: true, sql: request.sql, params: request.params, source: 'ALL_OBJECTS · 批量按组查询' }
    }
    if (input.kind === 'tables') {
      const rows = await query(request.sql, request.params)
      return { items: rows.slice(0, 100), more: rows.length > 100, collectedAt, estimated: true, sql: request.sql, params: request.params, source: 'ALL_TABLES / ALL_OBJECTS · 最近统计行数' }
    }
    if (input.kind === 'schema') return { collectedAt, sql: request.sql, params: request.params, source: 'ALL_OBJECTS / DBA_SEGMENTS · 当前账号可见对象', estimated: true, summary: (await query(request.sql, request.params))[0], storage: await optional("SELECT s.tablespace_name,SUM(s.bytes) AS bytes FROM dba_segments s WHERE s.owner=:1 AND EXISTS (SELECT 1 FROM all_objects o WHERE o.owner=s.owner AND o.object_name=s.segment_name) GROUP BY s.tablespace_name", [schema]) }
    if (input.kind === 'indexes') {
      // 索引页签只查索引字典，避免复用列 SQL 产生多余的列查询。
      const indexes = keySection(await optional(request.sql, request.params), normalizeIndexes)
      return { indexes, collectedAt, sql: request.sql, params: request.params, source: 'ALL_INDEXES' }
    }
    if (!['table','columns','browse'].includes(input.kind)) throw new Error('不支持的目录操作。')
    const columns = (await query(request.sql, request.params)).map(column => ({ ...column, precision: numberish(column.precision), scale: numberish(column.scale), length: numberish(column.length), byteLength:numberish(column.bytelength), charUsed:column.charused, characterSet:column.characterset, typeOwner:column.typeowner }))
    // 仅表详情需要虚拟列标记（决定可编辑性）；补全只取名称/类型，不额外打库。
    if (input.kind === 'table' && virtualColumnSupport.read(connection, 'virtual', { refresh: Boolean(input.refresh) }) !== false) {
      const virtual = await optional(VIRTUAL_COLUMNS_SQL, [schema, table])
      if (virtual.status === 'actual') {
        virtualColumnSupport.write(connection, 'virtual', true)
        for (const column of columns) {
          const entry = virtual.values.find(item => item.column_name === column.name)
          if (entry && ['YES','NO'].includes(entry.virtual_column)) column.virtualColumn = entry.virtual_column
        }
      } else if (virtual.code === 'ORA-00904' && /VIRTUAL_COLUMN|HIDDEN_COLUMN/i.test(virtual.reason)) {
        // 能力探测结果：老版本字典无该列，退回不含虚拟列标记的 ALL_TAB_COLUMNS 结果。
        virtualColumnSupport.write(connection, 'virtual', false)
      }
    }
    if (input.kind === 'columns' || input.detailScope === 'columns') return {columns,collectedAt,source:'ALL_TAB_COLUMNS',sql:request.sql,params:request.params,truncated:columns.length>500}
    const scope=input.kind==='browse'?'keys':input.detailScope || 'keys'
    const needsKeys=['full','keys','indexes'].includes(scope)
    const indexes = needsKeys?keySection(await optional(INDEXES_SQL, [schema, table]), normalizeIndexes):{status:'omitted',values:[]}
    const constraints = needsKeys?keySection(await optional('SELECT /*+ NO_PARALLEL */ c.constraint_name,c.constraint_type,c.status,c.r_owner,c.r_constraint_name,c.delete_rule,c.search_condition_vc,k.column_name,k.position,rc.table_name AS r_table_name FROM all_constraints c LEFT JOIN all_cons_columns k ON k.owner=c.owner AND k.constraint_name=c.constraint_name LEFT JOIN all_constraints rc ON rc.owner=c.r_owner AND rc.constraint_name=c.r_constraint_name WHERE c.owner=:1 AND c.table_name=:2 ORDER BY c.constraint_name,k.position FETCH FIRST 501 ROWS ONLY', [schema, table]), normalizeConstraints):{status:'omitted',values:[]}
    if(input.kind==='browse' || ['keys','indexes'].includes(scope))return {columns,indexes,constraints,primaryKeys:resolvePrimaryKeys('oracle',{columns,indexes,constraints}),collectedAt,source:'Oracle fields and keys',detailScope:input.detailScope || scope}
    const storage = ['full','storage'].includes(scope)?await optional("SELECT segment_type,tablespace_name,SUM(bytes) AS bytes FROM dba_segments WHERE owner=:1 AND (segment_name=:2 OR segment_name IN (SELECT index_name FROM all_indexes WHERE table_owner=:3 AND table_name=:4)) GROUP BY segment_type,tablespace_name", [schema, table, schema, table]):{status:'omitted',values:[]}
    if(scope==='storage')return {columns,storage,collectedAt,source:'DBA_SEGMENTS',detailScope:scope}
    let definition = { status: 'unavailable', reason: '当前账号无权读取原始定义，或定义超过 200,000 字符显示上限。' }
    let lob
    try {
      if(!['full','definition'].includes(scope))throw Object.assign(new Error('按需加载'),{code:'DETAIL_NOT_REQUESTED'})
      optionalMode=true;remaining()
      const result = await connection.execute("SELECT DBMS_METADATA.GET_DDL('TABLE',:1,:2) FROM DUAL", [table, schema])
      lob = result.rows[0]?.[0]
      if (lob && lob.length <= 200000) definition = { status: 'actual', values: [{ ddl: await lob.getData(1, Math.max(1, lob.length)) }] }
    } catch (error) { checkCatalogAbort(signal); if (!(Date.now()>=softExpires && /DPI-1067|ORA-01013|call timeout/i.test(String(error?.code || error?.message))) && ['network','authentication','configuration'].includes(connectionFailure(error))) throw error } finally { optionalMode=false;if (lob) await lob.close().catch(() => {}) }
    if(scope==='definition')return {columns,definition,collectedAt,source:'DBMS_METADATA',detailScope:scope}
    const knownTypes=[...new Set(columns.filter(column=>column.typeOwner).map(column=>`${column.typeOwner}.${column.type}`))]
    const typeContext={maxStringSize:'STANDARD',objectTypes:knownTypes,nestedTableTypes:[]}
    const types=await optional("SELECT owner,type_name,typecode FROM all_types WHERE owner=:1 AND typecode IN ('OBJECT','COLLECTION') FETCH FIRST 501 ROWS ONLY",[schema])
    if(types.status==='actual')typeContext.objectTypes=[...new Set([...knownTypes,...types.values.slice(0,500).map(type=>`${type.owner}.${type.type_name}`)])]
    const collections=await optional("SELECT owner,type_name FROM all_coll_types WHERE owner=:1 AND coll_type='TABLE' FETCH FIRST 501 ROWS ONLY",[schema])
    if(collections.status==='actual')typeContext.nestedTableTypes=collections.values.slice(0,500).map(type=>`${type.owner}.${type.type_name}`)
    try {optionalMode=true;remaining();const result=await reusable("SELECT value FROM v$parameter WHERE name='max_string_size'");if(result[0]?.value==='EXTENDED')typeContext.maxStringSize='EXTENDED'}catch(error){checkCatalogAbort(signal);if(['network','authentication','configuration'].includes(connectionFailure(error)))throw error}finally{optionalMode=false}
    const owners=[...new Set([schema,...columns.filter(column=>oracleType(column).kind==='object').map(column=>column.typeOwner).filter(Boolean)])]
    const typeRevisions=await optional(`SELECT owner,object_name,last_ddl_time FROM all_objects WHERE owner IN (${owners.map((_,index)=>':'+(index+1)).join(',')}) AND object_type IN ('TYPE','TYPE BODY') ORDER BY owner,object_name,object_type FETCH FIRST 501 ROWS ONLY`,owners)
    typeContext.typeRevisions=typeRevisions
    if(typeRevisions.status!=='actual'||typeRevisions.values.length>500)for(const column of columns)if(column.typeOwner)column.typeMetadataComplete=false
    const primaryKeys = resolvePrimaryKeys('oracle', { columns, indexes, constraints })
    return { columns, indexes, constraints, storage, definition, primaryKeys, typeContext, collectedAt, sql: request.sql, params: request.params, source: 'ALL_TAB_COLUMNS / ALL_CONSTRAINTS / ALL_INDEXES', truncated: columns.length > 500 }
  } finally {
    connection.callTimeout = oldTimeout
  }
}
