import { boundedName, catalogOptions } from '../catalog-common.mjs'

const SCHEMA_FILTER = "n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema'"

const RELKIND = `CASE c.relkind WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'MATERIALIZED VIEW' WHEN 'f' THEN 'FOREIGN TABLE' WHEN 'p' THEN 'PARTITIONED TABLE' ELSE 'BASE TABLE' END`

// 主键判定：conkey 是 smallint[]，必须写成 attnum = ANY(conkey)。
// 写成 ANY((SELECT conkey …)) 会被 PG 当成逐行比较（每行一个数组），
// 报 operator does not exist: smallint = smallint[]，字段与索引页一起挂。
const COLUMNS_SQL = `SELECT a.attname AS name,
  pg_catalog.format_type(a.atttypid, a.atttypmod) AS type,
  NOT a.attnotnull AS nullable,
  pg_catalog.pg_get_expr(d.adbin, d.adrelid) AS "defaultValue",
  COALESCE(pg_catalog.col_description(a.attrelid, a.attnum), '') AS comment,
  a.attidentity AS identity,
  a.attgenerated AS generated,
  EXISTS (SELECT 1 FROM pg_catalog.pg_constraint p WHERE p.conrelid = c.oid AND p.contype = 'p' AND a.attnum = ANY(p.conkey)) AS "primaryKey"
FROM pg_catalog.pg_attribute a
JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
WHERE n.nspname = $1 AND c.relname = $2 AND a.attnum > 0 AND NOT a.attisdropped
ORDER BY a.attnum`

const INDEXES_SQL = `SELECT i.relname AS name,
  ix.indisunique AS "unique",
  ix.indisprimary AS "primary",
  ix.indpred IS NOT NULL AS partial,
  a.attname AS "column",
  k.ord AS "position",
  pg_catalog.pg_get_indexdef(ix.indexrelid, 0, true) AS definition
FROM pg_catalog.pg_index ix
JOIN pg_catalog.pg_class t ON t.oid = ix.indrelid
JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
JOIN pg_catalog.pg_class i ON i.oid = ix.indexrelid
LEFT JOIN LATERAL unnest(ix.indkey) WITH ORDINALITY AS k(attnum, ord) ON true
LEFT JOIN pg_catalog.pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum
WHERE n.nspname = $1 AND t.relname = $2
ORDER BY i.relname, k.ord`

/** confdeltype → 可读删除规则；与 normalizeConstraints 的 deleteRule 字段同义。 */
const DELETE_RULE = `CASE con.confdeltype WHEN 'c' THEN 'CASCADE' WHEN 'n' THEN 'SET NULL' WHEN 'd' THEN 'SET DEFAULT' WHEN 'r' THEN 'RESTRICT' WHEN 'a' THEN 'NO ACTION' ELSE '' END`

const CONSTRAINTS_SQL = `SELECT con.conname AS "CONSTRAINT_NAME",
  CASE con.contype WHEN 'p' THEN 'PRIMARY KEY' WHEN 'u' THEN 'UNIQUE' WHEN 'f' THEN 'FOREIGN KEY' WHEN 'c' THEN 'CHECK' END AS "CONSTRAINT_TYPE",
  a.attname AS "COLUMN_NAME",
  k.ord AS "ORDINAL_POSITION",
  r.relname AS "REFERENCED_TABLE_NAME",
  ${DELETE_RULE} AS "DELETE_RULE"
FROM pg_catalog.pg_constraint con
JOIN pg_catalog.pg_class t ON t.oid = con.conrelid
JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
LEFT JOIN pg_catalog.pg_class r ON r.oid = con.confrelid
LEFT JOIN LATERAL unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord) ON true
LEFT JOIN pg_catalog.pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum
WHERE n.nspname = $1 AND t.relname = $2 AND con.contype IN ('p', 'u', 'f', 'c')
ORDER BY con.conname, k.ord`

const TABLE_KINDS = new Set(['indexes', 'constraints', 'table', 'columns', 'browse', 'storage', 'definition'])

export function statement(input) {
  const { offset, search } = catalogOptions(input)
  if (input.kind === 'schemas') {
    return { sql: `SELECT n.nspname AS name FROM pg_catalog.pg_namespace n WHERE ${SCHEMA_FILTER} ORDER BY n.nspname`, params: [] }
  }
  if (input.kind === 'tables' && Array.isArray(input.schemas)) {
    const schemas = [...new Set(input.schemas.map(boundedName))]
    if (!schemas.length) throw new Error('请提供至少一个 schema。')
    const filter = search ? ' AND pg_catalog.strpos(pg_catalog.lower(c.relname), pg_catalog.lower($2)) > 0' : ''
    return {
      sql: `SELECT n.nspname AS schema, c.relname AS name, ${RELKIND} AS kind, COALESCE(pg_catalog.obj_description(c.oid, 'pg_class'), '') AS comment FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = ANY($1::text[]) AND c.relkind IN ('r', 'p', 'f', 'v', 'm')${filter} ORDER BY n.nspname, c.relname LIMIT 101 OFFSET ${offset}`,
      params: search ? [schemas, search] : [schemas],
    }
  }
  const schema = boundedName(input.schema)
  if (input.kind === 'tables') {
    return {
      sql: `SELECT c.relname AS name, ${RELKIND} AS kind, COALESCE(pg_catalog.obj_description(c.oid, 'pg_class'), '') AS comment FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relkind IN ('r', 'p', 'f', 'v', 'm') ORDER BY c.relname`,
      params: [schema],
    }
  }
  if (input.kind === 'schema') {
    return { sql: `SELECT count(*) AS objects FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relkind IN ('r', 'p', 'f')`, params: [schema] }
  }
  // 先确认操作类型，再要求表名：不支持的 kind 不应报成「对象名称无效」。
  if (!TABLE_KINDS.has(input.kind)) throw new Error('不支持的目录操作。')
  const table = boundedName(input.table)
  if (input.kind === 'indexes') return { sql: INDEXES_SQL, params: [schema, table] }
  if (input.kind === 'constraints') return { sql: CONSTRAINTS_SQL, params: [schema, table] }
  if (['table', 'columns', 'browse'].includes(input.kind)) return { sql: COLUMNS_SQL, params: [schema, table] }
  if (input.kind === 'storage') {
    return {
      sql: `SELECT pg_catalog.pg_total_relation_size(c.oid) AS "totalBytes", pg_catalog.pg_relation_size(c.oid) AS "tableBytes", pg_catalog.pg_indexes_size(c.oid) AS "indexBytes", c.reltuples::bigint AS "estimatedRows" FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relname = $2`,
      params: [schema, table],
    }
  }
  if (input.kind === 'definition') {
    return {
      sql: `SELECT c.relkind AS kind, CASE WHEN c.relkind IN ('v', 'm') THEN pg_catalog.pg_get_viewdef(c.oid, true) ELSE NULL END AS definition FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relname = $2`,
      params: [schema, table],
    }
  }
  throw new Error('不支持的目录操作。')
}

/** 后台统计：估算行数与物理大小；视图没有物理大小，返回 0 而不是 null，避免与「未知」混淆。 */
export function tableStatsStatement(input) {
  const schema = boundedName(input.schema)
  const tables = Array.isArray(input.tables) ? input.tables.map(boundedName).filter(Boolean) : []
  if (!tables.length) throw new Error('缺少统计表名。')
  return {
    sql: `SELECT c.relname AS name, pg_catalog.pg_total_relation_size(c.oid) AS "dataBytes", pg_catalog.pg_indexes_size(c.oid) AS "indexBytes", c.reltuples::bigint AS "estimatedRows", COALESCE(pg_catalog.obj_description(c.oid, 'pg_class'), '') AS comment FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relname = ANY($2::text[])`,
    params: [schema, tables],
  }
}
