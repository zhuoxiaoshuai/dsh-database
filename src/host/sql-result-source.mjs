import { analyzeQueryMaintenance } from './maintenance-capability.mjs'

/**
 * 从驱动程序给出的列级来源推出「单表投影」。
 *
 * MySQL 协议在字段元数据里直接带 schema / orgTable / orgName（见 mysql/driver.mjs 的 columnOrigins），
 * 表达式列的原表为空。所以「每列都非空且指向同一张表」本身就等价于「单表且无计算列」，
 * 这是权威来源，不需要再用 SQL 文本复核。文本复核（analyzeQueryMaintenance）会被子查询、
 * JOIN、派生表、MySQL 版本注释等合法写法整条拦掉，反而误伤最常见的查询。
 */
export function singleTableFromOrigins(columnCount, origins) {
  if (!Array.isArray(origins) || !origins.length || origins.length !== columnCount) return undefined
  const target = origins[0]
  if (!target?.schema || !target.table) return undefined
  return origins.every(origin => origin && origin.schema === target.schema && origin.table === target.table)
    ? { schema: target.schema, table: target.table }
    : undefined
}

export async function annotateSqlResult(result, dialect, schema, sql) {
  if (!result) return
  if (result.batch?.length) {
    for (const item of result.batch) {
      // A native script can change the active schema or produce multiple results.
      // Only use a statement actually associated with this result.
      await annotateSqlResult(item, dialect, undefined, item.sql)
    }
    result.sqlSource = result.batch.at(-1).sqlSource
    return
  }
  if (!result.columns?.length || !sql || sql.length > 65536) return
  if (dialect === 'mysql') {
    // 元数据能确认就用元数据：解析对 MySQL 补不出列来源，只会把合法查询判成「来源不明确」。
    if (result.sqlSource) result.sqlSource.singleTable = singleTableFromOrigins(result.columns.length, result.sqlSource.columns)
    return
  }
  const shape = await analyzeQueryMaintenance(dialect, sql, result.columns, { resultOrigin: true })
  if (!shape.table) return
  const owner = shape.schema || schema
  if (!owner) return
  const columns = shape.columns.map(column => column.sourceColumn ? {
    schema: owner, table: shape.table, column: column.sourceColumn,
  } : null)
  result.sqlSource = {
    dialect, columns,
    ...(!shape.hasExpression && columns.every(Boolean) ? { singleTable: { schema: owner, table: shape.table } } : {}),
  }
}
