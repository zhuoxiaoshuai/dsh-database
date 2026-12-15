import { catalogOptions, boundedName, pageRows, tableStatsReply } from '../catalog-common.mjs'
import { resolvePrimaryKeys } from '../../../shared/primary-keys.mjs'
import { readSqliteCatalog } from './driver.mjs'
import { statement } from './catalog-statement.mjs'

export { statement }

/** 目录读取：把驱动结果整理成公共目录结构（分页、primaryKeys、索引段）。 */
export async function read(connection, input, signal) {
  const { offset } = catalogOptions(input)
  const search = typeof input.search === 'string' ? input.search.slice(0, 128) : ''
  const collectedAt = new Date().toISOString()
  const request = statement(input)
  if (input?.kind === 'schemas') {
    const result = readSqliteCatalog(connection, { kind: 'schemas' }, signal)
    return { ...pageRows(result.items, offset, search, row => String(row.name || '')), collectedAt, estimated: true, sql: request.sql, params: request.params, source: result.source }
  }
  if (input?.kind === 'tables') {
    const result = readSqliteCatalog(connection, { kind: 'tables' }, signal)
    return { ...pageRows(result.items, offset, search, row => String(row.name || '')), collectedAt, estimated: false, sql: request.sql, params: request.params, source: result.source }
  }
  if (input?.kind === 'schema') {
    const result = readSqliteCatalog(connection, { kind: 'tables' }, signal)
    return { collectedAt, estimated: false, sql: request.sql, params: request.params, source: result.source, summary: { objects: result.items.length, dataBytes: null, indexBytes: null } }
  }
  if (input?.kind === 'table') {
    const table = boundedName(input.table)
    const columns = readSqliteCatalog(connection, { kind: 'columns', table }, signal).columns
    const indexes = readSqliteCatalog(connection, { kind: 'indexes', table }, signal).indexes
    return {
      columns, indexes, constraints: { status: 'omitted', values: [] },
      primaryKeys: resolvePrimaryKeys('sqlite', { columns }),
      collectedAt, sql: request.sql, params: request.params, source: 'PRAGMA table_info · PRAGMA index_list', truncated: columns.length > 500,
    }
  }
  if (input?.kind === 'columns') {
    const table = boundedName(input.table)
    const columns = readSqliteCatalog(connection, { kind: 'columns', table }, signal).columns
    return { columns, indexes: { status: 'omitted', values: [] }, constraints: { status: 'omitted', values: [] }, primaryKeys: resolvePrimaryKeys('sqlite', { columns }), collectedAt, sql: request.sql, params: request.params, source: 'PRAGMA table_info', truncated: columns.length > 500 }
  }
  if (input?.kind === 'indexes') {
    const table = boundedName(input.table)
    return { indexes: readSqliteCatalog(connection, { kind: 'indexes', table }, signal).indexes, collectedAt, sql: request.sql, params: request.params, source: 'PRAGMA index_list' }
  }
  throw new Error('SQLite 目录读取仅支持 schemas/tables/schema/table/columns/indexes。')
}

/** 表统计：SQLite 没有统计视图可复用，如实返回「未统计」而不是编造 0。 */
export async function tableStats(_connection, input) {
  const requested = (Array.isArray(input?.tables) ? input.tables : []).map(boundedName).filter(Boolean)
  if (!requested.length) throw new Error('缺少统计表名。')
  return tableStatsReply(requested.map(name => ({ name })), 'SQLite · 未提供表统计')
}
