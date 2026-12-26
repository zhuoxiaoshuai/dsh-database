import { resolvePrimaryKeys } from '../../../shared/primary-keys.mjs'
import { DRIVER_TIMEOUTS } from '../../request-timeouts.mjs'
import {
  boundedName, catalogOptions, checkCatalogAbort, limitedPageRows, normalizeConstraints, normalizeIndexes, pageRows, tableStatsReply,
} from '../catalog-common.mjs'
import { catalogErrorKind, createMetadataBudget } from '../catalog-runtime.mjs'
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

async function query(connection, text, params = [], signal, { budget = createMetadataBudget({ signal }), optional = false } = {}) {
  checkCatalogAbort(signal)
  const timeout = budget.timeout(DRIVER_TIMEOUTS.metadata, optional)
  const result = await requestOf(connection, params, timeout).query(text)
  checkCatalogAbort(signal)
  return result.recordset || []
}

const sqlServerErrorKind = error => catalogErrorKind(error, {
  isFatal: isSqlServerFatal,
  isStatementTimeout: isSqlServerStatementTimeout,
  isPermission: isSqlServerPermission,
})

export async function read(connection, input, signal) {
  checkCatalogAbort(signal)
  const collectedAt = new Date().toISOString()
  const { offset } = catalogOptions(input)
  const search = typeof input.search === 'string' ? input.search.slice(0, 128) : ''
  const budget = createMetadataBudget({ signal, message: '元数据读取预算已用完。' })
  const run = (text, params = [], options = {}) => query(connection, text, params, signal, { budget, ...options })
  const optionalDetail = async work => {
    if (budget.remaining(true) <= 0) return { status: 'unavailable', values: [], reason: '可选详情读取预算已用完。' }
    try { return await work() } catch (error) {
      checkCatalogAbort(signal)
      const kind = sqlServerErrorKind(error)
      if (kind === 'fatal') throw error
      const reason = error?.code === 'METADATA_BUDGET'
        ? '可选详情读取预算已用完。'
        : kind === 'permission' ? '当前账号无权读取该项详情。' : '该版本不支持或暂时无法读取该项详情。'
      return { status: 'unavailable', values: [], reason }
    }
  }
  if (input.kind === 'schemas') {
    const request = statement(input)
    const rows = (await run(request.sql, request.params))
      .map(row => ({ name: String(row.name || '') })).filter(row => row.name)
    return { ...pageRows(rows, offset, search, row => row.name), collectedAt, estimated: true, sql: request.sql, params: request.params, source: 'sys.schemas · 当前账号可见 Schema' }
  }
  if (input.kind === 'tables' && Array.isArray(input.schemas)) {
    const request = statement(input)
    let raw
    try {
      raw = await run(request.sql, request.params)
    } catch (error) {
      checkCatalogAbort(signal)
      const kind = sqlServerErrorKind(error)
      if (kind === 'fatal' || kind === 'permission') throw error
      if (error?.code === 'BATCH_UNSUPPORTED' || [102, 156, 207, 208].includes(Number(error?.number))) {
        return { batchUnsupported: true, collectedAt, source: 'sys.objects · 批量不可用' }
      }
      throw error
    }
    const rows = raw.map(row => ({
      schema: String(row.schema || ''),
      name: String(row.name || ''),
      kind: String(row.kind || ''),
      comment: String(row.comment || ''),
    })).filter(row => row.name && row.schema)
    return { ...limitedPageRows(rows), collectedAt, estimated: true, sql: request.sql, params: request.params, source: 'sys.objects · 批量按组查询' }
  }
  if (input.kind === 'tables') {
    const schema = boundedName(input.schema)
    const request = statement(input)
    const rows = (await run(request.sql, request.params)).map(row => ({
      name: String(row.name || ''),
      kind: String(row.kind || ''),
      comment: String(row.comment || ''),
    })).filter(row => row.name)
    return { ...pageRows(rows, offset, search, row => row.name), collectedAt, estimated: true, sql: request.sql, params: request.params, source: 'sys.objects · 当前账号可见对象' }
  }
  if (input.kind === 'schema') {
    const request = statement(input)
    const rows = await run(request.sql, request.params)
    return { collectedAt, sql: request.sql, params: request.params, source: 'sys.objects · 对象计数', estimated: true, summary: rows[0] || { objects: 0, dataBytes: null, indexBytes: null } }
  }
  const schema = boundedName(input.schema)
  const table = boundedName(input.table)
  if (input.kind === 'indexes') {
    const request = statement(input)
    const values = normalizeIndexes(await run(request.sql, request.params))
    return { indexes: { status: 'actual', values }, collectedAt, sql: request.sql, params: request.params, source: 'sys.indexes' }
  }
  const columns = (await run(statement(input).sql, [schema, table])).map(columnRow)
  const primaryKeys = resolvePrimaryKeys('sqlserver', { columns })
  if (input.kind === 'columns' || input.kind === 'browse') {
    return { columns, indexes: { status: 'omitted', values: [] }, constraints: { status: 'omitted', values: [] }, primaryKeys, collectedAt, source: 'sys.columns', truncated: columns.length > 500 }
  }
  const detailScope = input.detailScope
  const base = { collectedAt, source: 'SQL Server · 表详情', ...(detailScope ? { detailScope } : {}) }
  if (detailScope === 'indexes') {
    const request = statement({ kind: 'indexes', schema, table })
    const indexes = await optionalDetail(async () => ({
      status: 'actual',
      values: normalizeIndexes(await run(request.sql, request.params, { optional: true })),
    }))
    return { ...base, indexes }
  }
  if (detailScope === 'definition') {
    const definition = await optionalDetail(async () => {
      const rows = await run('SELECT OBJECT_DEFINITION(OBJECT_ID(@p1 + \'.\' + @p2)) AS ddl', [schema, table], { optional: true })
      return { status: 'actual', values: rows.map(row => ({ ddl: String(row.ddl || '') })) }
    })
    return { ...base, definition }
  }
  if (detailScope === 'storage') {
    const storage = await optionalDetail(async () => {
      const rows = await run(`SELECT SUM(CASE WHEN ps.index_id IN (0,1) THEN ps.used_page_count ELSE 0 END) * 8192 AS dataBytes,
  SUM(CASE WHEN ps.index_id > 1 THEN ps.used_page_count ELSE 0 END) * 8192 AS indexBytes
FROM sys.dm_db_partition_stats ps WHERE ps.object_id = OBJECT_ID(@p1 + '.' + @p2)`, [schema, table], { optional: true })
      return { status: 'actual', values: rows }
    })
    return { ...base, storage }
  }
  const indexRequest = statement({ kind: 'indexes', schema, table })
  const constraintRequest = statement({ kind: 'constraints', schema, table })
  const indexes = await optionalDetail(async () => ({
    status: 'actual',
    values: normalizeIndexes(await run(indexRequest.sql, indexRequest.params, { optional: true })),
  }))
  const constraints = await optionalDetail(async () => ({
    status: 'actual',
    values: normalizeConstraints(await run(constraintRequest.sql, constraintRequest.params, { optional: true })),
  }))
  return {
    ...base, columns, indexes, constraints,
    primaryKeys: resolvePrimaryKeys('sqlserver', { columns, indexes, constraints }),
    truncated: columns.length > 500,
  }
}

export async function tableStats(connection, input, signal) {
  checkCatalogAbort(signal)
  const request = tableStatsStatement(input)
  const budget = createMetadataBudget({ signal, message: '元数据读取预算已用完。' })
  try {
    const rows = await query(connection, request.sql, request.params, signal, { budget })
    return tableStatsReply(rows, 'sys.dm_db_partition_stats · 当前库')
  } catch (error) {
    checkCatalogAbort(signal)
    const kind = sqlServerErrorKind(error)
    if (kind === 'fatal') throw error
    // 权限不足、DMV 不可用或语句超时保持未知，不伪造 0。
    return tableStatsReply([], kind === 'permission' ? '统计不可用 · 权限不足' : '统计不可用 · sys.dm_db_partition_stats 不可读')
  }
}

const sqlServerErrorText = error => `${error?.code || ''} ${error?.name || ''} ${error?.message || ''}`
const isSqlServerStatementTimeout = error => error?.code === 'ETIMEOUT' || error?.name === 'TimeoutError' || /^Timeout:/i.test(String(error?.message || ''))
const isSqlServerFatal = error => error?.code === 'ELOGIN' || /ECONN|ESOCKET|ConnectionError|connection is closed|socket hang up|Login failed|authentication/i.test(sqlServerErrorText(error))
const isSqlServerPermission = error => Number(error?.number) === 229 || /permission|denied|权限|无权/i.test(sqlServerErrorText(error))
