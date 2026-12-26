import {boundedName,catalogOptions} from '../catalog-common.mjs'
import {mysqlQuote} from './sql-shared.mjs'
export const ident=value=>mysqlQuote(boundedName(value))
/**
 * 主路径是 SHOW 系列；只有能力探测确认 SHOW 不可用时才回退 information_schema（由调用方传 showTables:false）。
 * forceShow 保留给“已判定 SHOW 可用但需要强制绕过字典”的场景。
 */
const useShow = input => input.forceShow === true || input.showTables !== false
/** SHOW ... LIKE 的模式字面量：先转义反斜杠，再把单引号写成 ''（MySQL 两种模式都安全）。 */
export const likeLiteral = value => `'${String(value).replace(/\\/g, '\\\\').replace(/'/g, "''")}'`
export function statement(input) {
  const { offset, search } = catalogOptions(input)
  if (input.kind === 'schemas') return { sql: 'SHOW DATABASES', params: [] }
  if (input.kind === 'tables' && Array.isArray(input.schemas)) {
    const schemas = [...new Set(input.schemas.map(boundedName))]
    if (!schemas.length) throw new Error('请提供至少一个 schema。')
    const placeholders = schemas.map(() => '?').join(',')
    const filter = search ? ' AND LOCATE(LOWER(?), LOWER(TABLE_NAME)) > 0' : ''
    return {
      sql: `SELECT TABLE_SCHEMA AS schema,TABLE_NAME AS name,TABLE_TYPE AS kind,TABLE_COMMENT AS comment FROM information_schema.TABLES WHERE TABLE_SCHEMA IN (${placeholders})${filter} ORDER BY TABLE_SCHEMA,TABLE_NAME LIMIT 101 OFFSET ${offset}`,
      params: search ? [...schemas, search] : schemas,
    }
  }
  const schema = boundedName(input.schema)
  // 首屏只取名字/类型/注释；统计列走独立的 table-stats 后台通道，不阻塞表名可用时间。
  if (input.kind === 'tables') {
    // SHOW FULL TABLES 在所有 MySQL 系方言上都是一条轻量语句；
    // 探测失败（方言不支持）时只回退“表名+类型”这一项到 information_schema。
    if (useShow(input)) return { sql: `SHOW FULL TABLES FROM ${ident(schema)}`, params: [] }
    return {
      sql: 'SELECT TABLE_NAME AS name,TABLE_TYPE AS kind,TABLE_COMMENT AS comment FROM information_schema.TABLES WHERE TABLE_SCHEMA=? ORDER BY TABLE_NAME',
      params: [schema],
    }
  }
  // 库汇总依赖统计列：SHOW 路径用表名数量代替体积，字典回退路径才取体积。
  if (input.kind === 'schema') {
    if (useShow(input)) return { sql: `SHOW FULL TABLES FROM ${ident(schema)}`, params: [] }
    return { sql: 'SELECT COUNT(*) AS objects,SUM(DATA_LENGTH) AS dataBytes,SUM(INDEX_LENGTH) AS indexBytes FROM information_schema.TABLES WHERE TABLE_SCHEMA=?', params: [schema] }
  }
  const table = boundedName(input.table)
  if (input.kind === 'indexes') return { sql: `SHOW INDEX FROM ${ident(schema)}.${ident(table)}`, params: [] }
  if (['table','columns','browse'].includes(input.kind)) return { sql: `SHOW FULL COLUMNS FROM ${ident(schema)}.${ident(table)}`, params: [] }
  throw new Error('不支持的目录操作。')
}

/** 后台统计/字典回退专用语句：表名只作为参数传入，不拼接 SQL。 */
export function tableStatsStatement(input) {
  const schema = boundedName(input.schema)
  const tables = Array.isArray(input.tables) ? input.tables.map(boundedName).filter(Boolean) : []
  if (!tables.length) throw new Error('缺少统计表名。')
  const placeholders = tables.map(() => '?').join(',')
  return {
    sql: `SELECT TABLE_NAME AS name,DATA_LENGTH AS dataBytes,INDEX_LENGTH AS indexBytes,AUTO_INCREMENT AS autoIncrement,CREATE_TIME AS createdAt,UPDATE_TIME AS updatedAt,ENGINE AS engine,TABLE_ROWS AS estimatedRows,TABLE_COMMENT AS comment,TABLE_COLLATION AS collation FROM information_schema.TABLES WHERE TABLE_SCHEMA=? AND TABLE_NAME IN (${placeholders})`,
    params: [schema, ...tables],
  }
}
