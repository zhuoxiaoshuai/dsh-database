import { boundedName, catalogOptions } from '../catalog-common.mjs'

/** 列类型展示：长度/精度/标度按 SQL Server 的声明规则拼接。 */
const COLUMN_TYPE = `ty.name + CASE
  WHEN ty.name IN ('varchar','char','varbinary','binary') THEN '(' + CASE WHEN c.max_length = -1 THEN 'max' ELSE CAST(c.max_length AS varchar(10)) END + ')'
  WHEN ty.name IN ('nvarchar','nchar') THEN '(' + CASE WHEN c.max_length = -1 THEN 'max' ELSE CAST(c.max_length / 2 AS varchar(10)) END + ')'
  WHEN ty.name IN ('decimal','numeric') THEN '(' + CAST(c.precision AS varchar(10)) + ',' + CAST(c.scale AS varchar(10)) + ')'
  WHEN ty.name IN ('datetime2','time','datetimeoffset') THEN '(' + CAST(c.scale AS varchar(10)) + ')'
  ELSE ''
END`

const COLUMNS_SQL = `SELECT c.name AS name, ${COLUMN_TYPE} AS type,
  CAST(CASE WHEN c.is_nullable = 1 THEN 1 ELSE 0 END AS bit) AS nullable,
  dc.definition AS defaultValue,
  CAST(ep.value AS nvarchar(4000)) AS comment,
  -- IDENTITY 是 T-SQL 保留字：别名必须加方括号，否则整条字段/索引语句语法错误（Incorrect syntax near the keyword 'identity'）。
  CASE WHEN ic.object_id IS NULL THEN 0 ELSE 1 END AS [identity],
  c.is_computed AS generated
FROM sys.columns c
JOIN sys.types ty ON ty.user_type_id = c.user_type_id
LEFT JOIN sys.default_constraints dc ON dc.parent_object_id = c.object_id AND dc.parent_column_id = c.column_id
LEFT JOIN sys.identity_columns ic ON ic.object_id = c.object_id AND ic.column_id = c.column_id
LEFT JOIN sys.extended_properties ep ON ep.class = 1 AND ep.major_id = c.object_id AND ep.minor_id = c.column_id AND ep.name = 'MS_Description'
WHERE c.object_id = OBJECT_ID(@p1 + '.' + @p2)
ORDER BY c.column_id`

const INDEXES_SQL = `SELECT i.name AS INDEX_NAME,
  CASE WHEN i.is_unique = 1 THEN '0' ELSE '1' END AS Non_unique,
  i.type_desc AS Index_type,
  CASE WHEN i.has_filter = 1 THEN 1 ELSE 0 END AS partial,
  c.name AS Column_name,
  ic.key_ordinal AS Seq_in_index
FROM sys.indexes i
JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id
JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
WHERE i.object_id = OBJECT_ID(@p1 + '.' + @p2) AND i.name IS NOT NULL AND ic.is_included_column = 0
ORDER BY i.name, ic.key_ordinal`

const CONSTRAINTS_SQL = `SELECT kc.name AS CONSTRAINT_NAME,
  CASE kc.type WHEN 'PK' THEN 'PRIMARY KEY' ELSE 'UNIQUE' END AS CONSTRAINT_TYPE,
  c.name AS COLUMN_NAME,
  ic.key_ordinal AS ORDINAL_POSITION,
  CAST(NULL AS nvarchar(128)) AS REFERENCED_TABLE_NAME,
  CAST(NULL AS nvarchar(128)) AS REFERENCED_COLUMN_NAME,
  CAST(NULL AS nvarchar(60)) AS DELETE_RULE,
  CAST(NULL AS nvarchar(4000)) AS SEARCH_CONDITION_VC
FROM sys.key_constraints kc
JOIN sys.index_columns ic ON ic.object_id = kc.parent_object_id AND ic.index_id = kc.unique_index_id
JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
WHERE kc.parent_object_id = OBJECT_ID(@p1 + '.' + @p2)
UNION ALL
SELECT fk.name, 'FOREIGN KEY', pc.name, fkc.constraint_column_id,
  OBJECT_NAME(fkc.referenced_object_id), rc.name, fk.delete_referential_action_desc, NULL
FROM sys.foreign_keys fk
JOIN sys.foreign_key_columns fkc ON fkc.constraint_object_id = fk.object_id
JOIN sys.columns pc ON pc.object_id = fkc.parent_object_id AND pc.column_id = fkc.parent_column_id
JOIN sys.columns rc ON rc.object_id = fkc.referenced_object_id AND rc.column_id = fkc.referenced_column_id
WHERE fk.parent_object_id = OBJECT_ID(@p1 + '.' + @p2)
UNION ALL
SELECT cc.name, 'CHECK', NULL, 0, NULL, NULL, NULL, cc.definition
FROM sys.check_constraints cc
WHERE cc.parent_object_id = OBJECT_ID(@p1 + '.' + @p2)
ORDER BY CONSTRAINT_NAME, ORDINAL_POSITION`

export function statement(input) {
  const { offset, search } = catalogOptions(input)
  if (input.kind === 'schemas') {
    return {
      sql: "SELECT s.name AS name FROM sys.schemas s WHERE s.name NOT IN ('sys','INFORMATION_SCHEMA','guest') ORDER BY s.name",
      params: [],
    }
  }
  if (input.kind === 'tables' && Array.isArray(input.schemas)) {
    const schemas = [...new Set(input.schemas.map(boundedName))]
    if (!schemas.length) throw new Error('请提供至少一个 schema。')
    const start = search ? 2 : 1
    const placeholders = schemas.map((_, index) => `@p${start + index}`).join(',')
    const filter = search ? ' AND CHARINDEX(LOWER(@p1), LOWER(o.name)) > 0' : ''
    return {
      sql: `SELECT s.name AS schema, o.name AS name, CASE WHEN o.type = 'V' THEN 'VIEW' ELSE 'TABLE' END AS kind,
  CAST(ep.value AS nvarchar(4000)) AS comment
FROM sys.objects o
JOIN sys.schemas s ON s.schema_id = o.schema_id
LEFT JOIN sys.extended_properties ep ON ep.class = 1 AND ep.major_id = o.object_id AND ep.minor_id = 0 AND ep.name = 'MS_Description'
WHERE s.name IN (${placeholders}) AND o.type IN ('U','V') AND o.is_ms_shipped = 0${filter}
ORDER BY s.name, o.name OFFSET ${offset} ROWS FETCH NEXT 101 ROWS ONLY`,
      params: search ? [search, ...schemas] : schemas,
    }
  }
  const schema = boundedName(input.schema)
  if (input.kind === 'tables') {
    return {
      sql: `SELECT o.name AS name, CASE WHEN o.type = 'V' THEN 'VIEW' ELSE 'TABLE' END AS kind,
  CAST(ep.value AS nvarchar(4000)) AS comment
FROM sys.objects o
JOIN sys.schemas s ON s.schema_id = o.schema_id
LEFT JOIN sys.extended_properties ep ON ep.class = 1 AND ep.major_id = o.object_id AND ep.minor_id = 0 AND ep.name = 'MS_Description'
WHERE s.name = @p1 AND o.type IN ('U','V') AND o.is_ms_shipped = 0
ORDER BY o.name`,
      params: [schema],
    }
  }
  if (input.kind === 'schema') {
    return {
      sql: `SELECT COUNT(*) AS objects, CAST(NULL AS bigint) AS dataBytes, CAST(NULL AS bigint) AS indexBytes
FROM sys.objects o JOIN sys.schemas s ON s.schema_id = o.schema_id
WHERE s.name = @p1 AND o.type IN ('U','V') AND o.is_ms_shipped = 0`,
      params: [schema],
    }
  }
  const table = boundedName(input.table)
  if (input.kind === 'indexes') return { sql: INDEXES_SQL, params: [schema, table] }
  if (input.kind === 'constraints') return { sql: CONSTRAINTS_SQL, params: [schema, table] }
  if (['table', 'columns', 'browse'].includes(input.kind)) return { sql: COLUMNS_SQL, params: [schema, table] }
  throw new Error('不支持的目录操作。')
}

/** 表统计：只读指定表；权限不足时由 catalog.tableStats 转成 omitted。 */
export function tableStatsStatement(input) {
  const schema = boundedName(input.schema)
  const tables = Array.isArray(input.tables) ? input.tables.map(boundedName).filter(Boolean) : []
  if (!tables.length) throw new Error('缺少统计表名。')
  const placeholders = tables.map((_, index) => `@p${index + 2}`).join(',')
  return {
    sql: `SELECT o.name AS name,
  SUM(CASE WHEN ps.index_id IN (0,1) THEN ps.row_count ELSE 0 END) AS estimatedRows,
  SUM(CASE WHEN ps.index_id IN (0,1) THEN ps.used_page_count ELSE 0 END) * 8192 AS dataBytes,
  SUM(CASE WHEN ps.index_id > 1 THEN ps.used_page_count ELSE 0 END) * 8192 AS indexBytes
FROM sys.objects o
JOIN sys.schemas s ON s.schema_id = o.schema_id
LEFT JOIN sys.dm_db_partition_stats ps ON ps.object_id = o.object_id
WHERE s.name = @p1 AND o.name IN (${placeholders}) AND o.type = 'U'
GROUP BY o.name
ORDER BY o.name`,
    params: [schema, ...tables],
  }
}
