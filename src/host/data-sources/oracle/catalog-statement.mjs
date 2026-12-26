import {boundedName,catalogOptions} from '../catalog-common.mjs'
export const INDEXES_SQL = 'SELECT i.index_name,i.uniqueness,i.index_type,c.column_name,c.column_position FROM all_indexes i LEFT JOIN all_ind_columns c ON c.index_owner=i.owner AND c.index_name=i.index_name WHERE i.table_owner=:1 AND i.table_name=:2 ORDER BY i.index_name,c.column_position FETCH FIRST 501 ROWS ONLY'
export function statement(input) {
  const { offset, search } = catalogOptions(input)
  // owner 里混着 PUBLIC（公共同义词的拥有者，上万个）这类非用户主体：它不是可切换的 Schema，
  // ALTER SESSION 一定 ORA-01435。只保留 all_users 里的真实用户，避免选择器给出无效目标。
  // 不在列表阶段对 all_objects 做全量聚合（大数据量实例上单次可达数十秒，远端网络必超时）：
  // 用 all_users 作主表，EXISTS 做“当前账号有可见对象”的索引存在性探测，语义与原先 GROUP BY 一致。
  if (input.kind === 'schemas') return { sql: "SELECT u.username AS name FROM all_users u WHERE COALESCE(INSTR(UPPER(u.username), UPPER(:1)),1)>0 AND EXISTS (SELECT 1 FROM all_objects o WHERE o.owner = u.username) ORDER BY u.username OFFSET " + offset + ' ROWS FETCH NEXT 101 ROWS ONLY', params: [search] }
  if (input.kind === 'tables' && Array.isArray(input.schemas)) {
    const schemas = [...new Set(input.schemas.map(boundedName))]
    if (!schemas.length) throw new Error('请提供至少一个 schema。')
    const ownerPlaceholders = schemas.map((_, index) => `:${index + 1}`).join(',')
    const params = [...schemas]
    let searchParam = ''
    if (search) {
      params.push(search)
      searchParam = `:${params.length}`
    }
    const searchFilter = searchParam ? ` AND COALESCE(INSTR(UPPER(o.object_name),UPPER(${searchParam})),1)>0` : ''
    return {
      sql: `SELECT /*+ NO_PARALLEL */ o.owner AS schema,o.object_name AS name,o.object_type AS kind,c.comments AS "comment",t.num_rows AS "estimatedRows",t.tablespace_name AS tablespace,t.last_analyzed AS "statisticsAt",o.created AS "createdAt",o.last_ddl_time AS "updatedAt" FROM all_objects o LEFT JOIN all_tables t ON t.owner=o.owner AND t.table_name=o.object_name LEFT JOIN all_tab_comments c ON c.owner=o.owner AND c.table_name=o.object_name WHERE o.owner IN (${ownerPlaceholders}) AND o.object_type IN ('TABLE','VIEW')${searchFilter} ORDER BY o.owner,o.object_name OFFSET ${offset} ROWS FETCH NEXT 101 ROWS ONLY`,
      params,
    }
  }
  const schema = boundedName(input.schema)
  if (input.kind === 'tables') return search
    ? { sql: `SELECT /*+ NO_PARALLEL */ o.object_name AS name,o.object_type AS kind,c.comments AS "comment",t.num_rows AS "estimatedRows",t.tablespace_name AS tablespace,t.last_analyzed AS "statisticsAt",o.created AS "createdAt",o.last_ddl_time AS "updatedAt" FROM all_objects o LEFT JOIN all_tables t ON t.owner=o.owner AND t.table_name=o.object_name LEFT JOIN all_tab_comments c ON c.owner=o.owner AND c.table_name=o.object_name WHERE o.owner=:1 AND o.object_type IN ('TABLE','VIEW') AND COALESCE(INSTR(UPPER(o.object_name),UPPER(:2)),1)>0 ORDER BY o.object_name OFFSET ${offset} ROWS FETCH NEXT 101 ROWS ONLY`, params: [schema, search] }
    : { sql: `SELECT /*+ NO_PARALLEL */ o.object_name AS name,o.object_type AS kind,c.comments AS "comment",t.num_rows AS "estimatedRows",t.tablespace_name AS tablespace,t.last_analyzed AS "statisticsAt",o.created AS "createdAt",o.last_ddl_time AS "updatedAt" FROM all_objects o LEFT JOIN all_tables t ON t.owner=o.owner AND t.table_name=o.object_name LEFT JOIN all_tab_comments c ON c.owner=o.owner AND c.table_name=o.object_name WHERE o.owner=:1 AND o.object_type IN ('TABLE','VIEW') ORDER BY o.object_name OFFSET ${offset} ROWS FETCH NEXT 101 ROWS ONLY`, params: [schema] }
  if (input.kind === 'schema') return { sql: "SELECT COUNT(*) AS objects FROM all_objects WHERE owner=:1 AND object_type IN ('TABLE','VIEW')", params: [schema] }
  boundedName(input.table)
  if (input.kind === 'indexes') return { sql: INDEXES_SQL, params: [schema, input.table] }
  if (['table','columns','browse'].includes(input.kind)) return { sql: 'SELECT /*+ NO_PARALLEL */ c.column_name AS name,c.data_type AS type,c.nullable,c.data_default AS "defaultValue",m.comments AS "comment",c.identity_column AS extra,c.data_precision AS precision,c.data_scale AS scale,c.char_length AS length,c.data_length AS "byteLength",c.char_used AS "charUsed",c.character_set_name AS "characterSet",c.data_type_owner AS "typeOwner" FROM all_tab_columns c LEFT JOIN all_col_comments m ON m.owner=c.owner AND m.table_name=c.table_name AND m.column_name=c.column_name WHERE c.owner=:1 AND c.table_name=:2 ORDER BY c.column_id FETCH FIRST 501 ROWS ONLY', params: [schema, input.table] }
  throw new Error('不支持的目录操作。')
}
