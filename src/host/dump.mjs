import { getDataSource } from './data-sources/sql-registry.mjs'
import {
  buildDumpChunk, buildDumpSelect, dumpColumnNames, dumpColumnTypes, resolveDumpDefinition,
} from './data-sources/dump-common.mjs'
import { readMysqlDumpRows } from './data-sources/mysql/dump.mjs'
import { readOceanbaseMysqlDumpRows } from './data-sources/oceanbase-mysql/dump.mjs'
import { readOracleDumpRows } from './data-sources/oracle/dump.mjs'
import { readOceanbaseOracleDumpRows } from './data-sources/oceanbase-oracle/dump.mjs'
import { readPostgresDumpRows } from './data-sources/postgresql/dump.mjs'
import { readSqlServerDumpRows } from './data-sources/sqlserver/dump.mjs'
import { readSqliteDumpRows } from './data-sources/sqlite/dump.mjs'
import { SQL_DUMP_PAGE_ROWS } from '../shared/sql-dump.ts'

const READERS = Object.freeze({
  mysql: readMysqlDumpRows,
  'oceanbase-mysql': readOceanbaseMysqlDumpRows,
  oracle: readOracleDumpRows,
  'oceanbase-oracle': readOceanbaseOracleDumpRows,
  postgresql: readPostgresDumpRows,
  sqlserver: readSqlServerDumpRows,
  sqlite: readSqliteDumpRows,
})

function normalizeOptions(raw) {
  const value = raw && typeof raw === 'object' ? raw : {}
  return {
    structure: value.structure !== false,
    data: value.data !== false,
    multiRow: value.multiRow !== false,
    dropTable: value.dropTable !== false,
    skipLarge: value.skipLarge !== false,
  }
}

/**
 * SQL 转储导出的单次分片（无状态，靠 offset 翻页）：
 * 首块按需附带结构定义，随后每块返回不超过 512 KiB 的 INSERT 片段。
 */
export async function executeSqlDump(input, credentials, signal, pool, withCatalog, readCatalog) {
  const dialect = credentials.dialect
  const reader = READERS[dialect]
  if (!reader || !getDataSource(dialect)) throw new Error('此数据源不支持导出 SQL。')
  const schema = String(input?.schema ?? '').trim()
  const table = String(input?.table ?? '').trim()
  if (!table) throw new Error('缺少表名。')
  const options = normalizeOptions(input?.options)
  const offset = Number.isInteger(input?.offset) && input.offset >= 0 ? input.offset : 0
  const limit = Math.min(Math.max(1, Number(input?.limit) || SQL_DUMP_PAGE_ROWS), SQL_DUMP_PAGE_ROWS)
  if (signal?.aborted) throw Object.assign(new Error('导出已取消。'), { cancelled: true })

  const tableMeta = await withCatalog(conn => readCatalog(conn, dialect, { kind: 'table', schema, table }, signal))
  const columnsRaw = Array.isArray(tableMeta?.columns) ? tableMeta.columns : []
  const columns = dumpColumnNames(columnsRaw)
  if (!columns.length) throw new Error('读取表字段失败，无法导出该表。')
  const columnTypes = dumpColumnTypes(dialect, columnsRaw)
  const primaryKeys = Array.isArray(tableMeta?.primaryKeys) ? tableMeta.primaryKeys.map(String).filter(Boolean) : []
  const includeStructure = input?.includeStructure === true && offset === 0

  let definition, ddlKind
  if (includeStructure && options.structure) {
    const reply = await withCatalog(conn => readCatalog(conn, dialect, { kind: 'table', schema, table, detailScope: 'definition' }, signal)).catch(() => undefined)
    const resolved = resolveDumpDefinition(dialect, schema, table, columnsRaw, primaryKeys, reply?.definition)
    definition = resolved.ddl
    ddlKind = resolved.kind
  }

  const base = { dialect, schema, table, columns, columnTypes, primaryKeys, definition, ddlKind: ddlKind || 'actual', options }
  if (!options.data) {
    const chunk = buildDumpChunk({ ...base, rows: [], offset, hasMore: false, includeStructure })
    return { table, schema, ...chunk, columns, ...(ddlKind && includeStructure ? { ddlKind } : {}) }
  }

  let lease, rows = [], failed = false
  try {
    lease = await pool.acquire(schema || undefined, signal, 'read')
    const statement = buildDumpSelect(dialect, { schema, table, columns, primaryKeys, offset, limit: limit + 1 })
    rows = await reader(lease.connection, statement, signal)
  } catch (error) {
    failed = true
    throw error
  } finally {
    if (lease) {
      try {
        if (failed || signal?.aborted) await lease.discard()
        else await lease.release()
      } catch { /* 会话清理失败不覆盖导出结果 */ }
    }
  }
  const pageRows = rows.slice(0, limit)
  const hasMore = rows.length > limit
  const chunk = buildDumpChunk({ ...base, rows: pageRows, offset, hasMore, includeStructure })
  return { table, schema, ...chunk, columns, ...(ddlKind && includeStructure ? { ddlKind } : {}) }
}