import { resolvePrimaryKeys } from '../../../shared/primary-keys.mjs'
import { DRIVER_TIMEOUTS } from '../../request-timeouts.mjs'
import {
  boundedName, catalogOptions, checkCatalogAbort, normalizeConstraints, normalizeIndexes, pageRows, tableStatsReply,
} from '../catalog-common.mjs'
import { statement, tableStatsStatement } from './catalog-statement.mjs'

export { statement }

const columnRow = row => ({
  name: String(row?.name ?? ''),
  type: String(row?.type ?? ''),
  nullable: row?.nullable === true || Number(row?.nullable) === 1,
  defaultValue: row?.defaultValue ?? null,
  comment: String(row?.comment ?? ''),
  identity: row?.identity === true || Number(row?.identity) === 1,
  generated: row?.generated === true || Number(row?.generated) === 1,
})

function requestOf(connection, params = [], timeout = DRIVER_TIMEOUTS.metadata) {
  const request = connection.request()
  params.forEach((value, index) => request.input(`p${index + 1}`, value))
  request.timeout = timeout
  return request
}

async function query(connection, text, params = [], signal) {
  checkCatalogAbort(signal)
  const result = await requestOf(connection, params).query(text)
  checkCatalogAbort(signal)
  return result.recordset || []
}

export async function read(connection, input, signal) {
  checkCatalogAbort(signal)
  const collectedAt = new Date().toISOString()
  const { offset } = catalogOptions(input)
  const search = typeof input.search === 'string' ? input.search.slice(0, 128) : ''
  if (input.kind === 'schemas') {
    const request = statement(input)
    const rows = (await query(connection, request.sql, request.params, signal))
      .map(row => ({ name: String(row.name || '') })).filter(row => row.name)
    return { ...pageRows(rows, offset, search, row => row.name), collectedAt, estimated: true, sql: request.sql, params: request.params, source: 'sys.schemas · 当前账号可见 Schema' }
  }
  if (input.kind === 'tables') {
    const schema = boundedName(input.schema)
    const request = statement(input)
    const rows = (await query(connection, request.sql, request.params, signal)).map(row => ({
      name: String(row.name || ''),
      kind: String(row.kind || ''),
      comment: String(row.comment || ''),
    })).filter(row => row.name)
    return { ...pageRows(rows, offset, search, row => row.name), collectedAt, estimated: true, sql: request.sql, params: request.params, source: 'sys.objects · 当前账号可见对象' }
  }
  if (input.kind === 'schema') {
    const request = statement(input)
    const rows = await query(connection, request.sql, request.params, signal)
    return { collectedAt, sql: request.sql, params: request.params, source: 'sys.objects · 对象计数', estimated: true, summary: rows[0] || { objects: 0, dataBytes: null, indexBytes: null } }
  }
  const schema = boundedName(input.schema)
  const table = boundedName(input.table)
  if (input.kind === 'indexes') {
    const request = statement(input)
    const values = normalizeIndexes(await query(connection, request.sql, request.params, signal))
    return { indexes: { status: 'actual', values }, collectedAt, sql: request.sql, params: request.params, source: 'sys.indexes' }
  }
  const columns = (await query(connection, statement(input).sql, [schema, table], signal)).map(columnRow)
  const primaryKeys = resolvePrimaryKeys('sqlserver', { columns })
  if (input.kind === 'columns' || input.kind === 'browse') {
    return { columns, indexes: { status: 'omitted', values: [] }, constraints: { status: 'omitted', values: [] }, primaryKeys, collectedAt, source: 'sys.columns', truncated: columns.length > 500 }
  }
  const detailScope = input.detailScope
  const base = { collectedAt, source: 'SQL Server · 表详情', ...(detailScope ? { detailScope } : {}) }
  if (detailScope === 'indexes') {
    const request = statement({ kind: 'indexes', schema, table })
    return { ...base, indexes: { status: 'actual', values: normalizeIndexes(await query(connection, request.sql, request.params, signal)) } }
  }
  if (detailScope === 'definition') {
    const rows = await query(connection, 'SELECT OBJECT_DEFINITION(OBJECT_ID(@p1 + \'.\' + @p2)) AS ddl', [schema, table], signal)
    return { ...base, definition: { status: 'actual', values: rows.map(row => ({ ddl: String(row.ddl || '') })) } }
  }
  if (detailScope === 'storage') {
    const rows = await query(connection, `SELECT SUM(CASE WHEN ps.index_id IN (0,1) THEN ps.used_page_count ELSE 0 END) * 8192 AS dataBytes,
  SUM(CASE WHEN ps.index_id > 1 THEN ps.used_page_count ELSE 0 END) * 8192 AS indexBytes
FROM sys.dm_db_partition_stats ps WHERE ps.object_id = OBJECT_ID(@p1 + '.' + @p2)`, [schema, table], signal)
    return { ...base, storage: { status: 'actual', values: rows } }
  }
  const indexRequest = statement({ kind: 'indexes', schema, table })
  const constraintRequest = statement({ kind: 'constraints', schema, table })
  const indexes = { status: 'actual', values: normalizeIndexes(await query(connection, indexRequest.sql, indexRequest.params, signal)) }
  const constraints = { status: 'actual', values: normalizeConstraints(await query(connection, constraintRequest.sql, constraintRequest.params, signal)) }
  return {
    ...base, columns, indexes, constraints,
    primaryKeys: resolvePrimaryKeys('sqlserver', { columns, indexes, constraints }),
    truncated: columns.length > 500,
  }
}

export async function tableStats(connection, input, signal) {
  checkCatalogAbort(signal)
  const request = tableStatsStatement(input)
  try {
    const rows = await query(connection, request.sql, request.params, signal)
    return tableStatsReply(rows, 'sys.dm_db_partition_stats · 当前库')
  } catch (error) {
    if (error?.cancelled || error?.name === 'AbortError') throw error
    // 权限不足或 DMV 不可用时保持未知，不伪造 0。
    return { items: [], collectedAt: new Date().toISOString(), source: '统计不可用 · sys.dm_db_partition_stats 不可读' }
  }
}
