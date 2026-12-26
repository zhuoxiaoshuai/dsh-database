import { checkCatalogAbort, catalogOptions, boundedName, pageRows, tableStatsReply } from '../catalog-common.mjs'
import { createMetadataBudget } from '../catalog-runtime.mjs'
import { resolvePrimaryKeys } from '../../../shared/primary-keys.mjs'
import { readSqliteCatalog } from './driver.mjs'
import { statement } from './catalog-statement.mjs'

export { statement }

/** 目录读取：把驱动结果整理成公共目录结构（分页、primaryKeys、索引段）。 */
export async function read(connection, input, signal) {
  checkCatalogAbort(signal)
  const budget = createMetadataBudget({ signal })
  const guard = () => { checkCatalogAbort(signal); budget.check() }
  guard()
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
    const rows = Array.isArray(input.schemas)
      ? result.items.map(item => {
          const record = item !== null && typeof item === 'object' ? item : {}
          const name = typeof record.name === 'string' ? record.name : ''
          const kind = typeof record.kind === 'string' ? record.kind : typeof record.type === 'string' ? record.type : 'table'
          return { ...record, schema: 'main', name, kind }
        }).filter(row => row.name)
      : result.items
    return { ...pageRows(rows, offset, search, row => String(row.name || '')), collectedAt, estimated: false, sql: request.sql, params: request.params, source: Array.isArray(input.schemas) ? 'sqlite_master · 当前文件 main（批量）' : result.source }
  }
  if (input?.kind === 'schema') {
    const result = readSqliteCatalog(connection, { kind: 'tables' }, signal)
    return { collectedAt, estimated: false, sql: request.sql, params: request.params, source: result.source, summary: { objects: result.items.length, dataBytes: null, indexBytes: null } }
  }
  if (input?.kind === 'table') {
    const table = boundedName(input.table)
    const scope = typeof input.detailScope === 'string' ? input.detailScope : ''
    if (scope === 'definition') {
      const row = connection.prepare("SELECT sql FROM sqlite_master WHERE name = ? AND type IN ('table','view')").get(table)
      const ddl = row?.sql ? String(row.sql) : ''
      const definition = ddl
        ? { status: 'actual', values: [{ ddl }] }
        : { status: 'unavailable', reason: '该对象没有可读取的建表语句。' }
      return {
        definition, collectedAt, detailScope: 'definition',
        sql: "SELECT sql FROM sqlite_master WHERE name = ? AND type IN ('table','view')", params: [table], source: 'sqlite_master · 建表语句',
      }
    }
    if (scope === 'storage') {
      return {
        storage: { status: 'unavailable', reason: 'SQLite 不提供按表存储占用统计。' },
        collectedAt, detailScope: 'storage', sql: request.sql, params: request.params, source: 'SQLite · 无表存储统计',
      }
    }
    guard()
    const columns = readSqliteCatalog(connection, { kind: 'columns', table }, signal).columns
    guard()
    const indexes = readSqliteCatalog(connection, { kind: 'indexes', table }, signal).indexes
    if (scope === 'indexes') {
      return { indexes, collectedAt, detailScope: 'indexes', sql: request.sql, params: request.params, source: 'PRAGMA index_list' }
    }
    if (scope === 'keys') {
      return {
        columns, indexes, constraints: { status: 'omitted', values: [] },
        primaryKeys: resolvePrimaryKeys('sqlite', { columns, indexes }),
        collectedAt, detailScope: 'keys', sql: request.sql, params: request.params, source: 'PRAGMA table_info · PRAGMA index_list',
      }
    }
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
export async function tableStats(_connection, input, signal) {
  checkCatalogAbort(signal)
  createMetadataBudget({ signal }).check()
  const requested = (Array.isArray(input?.tables) ? input.tables : []).map(boundedName).filter(Boolean)
  if (!requested.length) throw new Error('缺少统计表名。')
  return tableStatsReply(requested.map(name => ({ name })), 'SQLite · 未提供表统计')
}
