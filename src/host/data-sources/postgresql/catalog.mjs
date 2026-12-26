import { resolvePrimaryKeys } from '../../../shared/primary-keys.mjs'
import { DRIVER_TIMEOUTS } from '../../request-timeouts.mjs'
import {
  boundedName, catalogOptions, checkCatalogAbort, limitedPageRows, normalizeConstraints, normalizeIndexes,
  pageRows, tableStatsReply,
} from '../catalog-common.mjs'
import { catalogErrorKind, createMetadataBudget } from '../catalog-runtime.mjs'
import { statement, tableStatsStatement } from './catalog-statement.mjs'

export { statement }

/** PostgreSQL 语句超时/取消通道错误（57014 或客户端 query_timeout）属于操作失败，不误判为断连。 */
const isPgStatementTimeout = error => error?.code === '57014' && /statement timeout/i.test(String(error?.message || ''))
  || /Query read timeout/i.test(String(error?.message || ''))
const pgErrorKind = error => catalogErrorKind(error, { isStatementTimeout: isPgStatementTimeout })
const detailReason = error => error?.code === 'METADATA_BUDGET'
  ? '可选详情读取预算已用完。'
  : pgErrorKind(error) === 'permission' ? '当前账号无权读取该项详情。' : '该版本不支持或暂时无法读取该项详情。'

const columnRow = row => ({
  name: String(row.name || ''),
  type: String(row.type || ''),
  nullable: row.nullable === true,
  defaultValue: row.defaultValue ?? null,
  comment: String(row.comment || ''),
  key: row.primaryKey === true ? 'PRI' : '',
  identity: String(row.identity || ''),
  generated: String(row.generated || ''),
})

/** 索引行先归一到 normalizeIndexes 认识的列名，再由公共函数分组去重。 */
const indexRows = rows => rows.map(row => ({
  INDEX_NAME: String(row.name || ''),
  NON_UNIQUE: row.unique ? '0' : '1',
  INDEX_TYPE: row.primary ? 'PRIMARY' : row.unique ? 'UNIQUE' : 'INDEX',
  COLUMN_NAME: String(row.column || ''),
  SEQ_IN_INDEX: Number(row.position || 0),
}))

const constraintRows = rows => rows.map(row => ({
  CONSTRAINT_NAME: String(row.CONSTRAINT_NAME || ''),
  CONSTRAINT_TYPE: String(row.CONSTRAINT_TYPE || ''),
  COLUMN_NAME: String(row.COLUMN_NAME || ''),
  ORDINAL_POSITION: Number(row.ORDINAL_POSITION || 0),
  REFERENCED_TABLE_NAME: row.REFERENCED_TABLE_NAME ?? undefined,
  DELETE_RULE: row.DELETE_RULE ?? undefined,
}))

export async function read(connection, input, signal) {
  checkCatalogAbort(signal)
  const collectedAt = new Date().toISOString()
  const { offset } = catalogOptions(input)
  const search = typeof input.search === 'string' ? input.search.slice(0, 128) : ''
  const budget = createMetadataBudget({ signal, message: '元数据读取预算已用完。' })
  const query = async (request, { optional = false } = {}) => {
    checkCatalogAbort(signal)
    const timeout = budget.timeout(DRIVER_TIMEOUTS.metadata, optional)
    const result = await connection.query({
      text: request.sql,
      ...(request.params?.length ? { values: request.params } : {}),
      query_timeout: timeout,
    })
    checkCatalogAbort(signal)
    return result.rows || []
  }
  const optionalDetail = async work => {
    if (budget.remaining(true) <= 0) return { status: 'unavailable', values: [], reason: '可选详情读取预算已用完。' }
    try { return await work() } catch (error) {
      checkCatalogAbort(signal)
      if (pgErrorKind(error) === 'fatal') throw error
      return { status: 'unavailable', values: [], reason: detailReason(error) }
    }
  }

  if (input.kind === 'schemas') {
    const request = statement(input)
    const rows = (await query(request)).map(row => ({ name: String(row.name || '') })).filter(row => row.name)
    return { ...pageRows(rows, offset, search, row => row.name), collectedAt, estimated: true, sql: request.sql, params: request.params, source: 'pg_namespace · 当前账号可见 Schema' }
  }

  if (input.kind === 'tables') {
    const request = statement(input)
    if (Array.isArray(input.schemas)) {
      let raw
      try {
        raw = await query(request)
      } catch (error) {
        checkCatalogAbort(signal)
        const kind = pgErrorKind(error)
        if (kind === 'fatal' || kind === 'permission' || error?.code === '42501') throw error
        if (error?.code === 'BATCH_UNSUPPORTED' || ['42601', '0A000', '42P01'].includes(String(error?.code || ''))) {
          return { batchUnsupported: true, collectedAt, source: 'pg_catalog · 批量不可用' }
        }
        throw error
      }
      const rows = raw.map(row => ({
        schema: String(row.schema || row.nspname || ''),
        name: String(row.name || ''),
        kind: String(row.kind || ''),
        comment: String(row.comment || ''),
      })).filter(row => row.name && row.schema)
      return { ...limitedPageRows(rows), collectedAt, estimated: true, sql: request.sql, params: request.params, source: 'pg_catalog · 批量按组查询' }
    }
    const rows = (await query(request)).map(row => ({
      name: String(row.name || ''),
      kind: String(row.kind || ''),
      comment: String(row.comment || ''),
    })).filter(row => row.name)
    return { ...pageRows(rows, offset, search, row => row.name), collectedAt, estimated: true, sql: request.sql, params: request.params, source: 'pg_class · 表与视图' }
  }

  if (input.kind === 'schema') {
    const request = statement(input)
    const rows = await query(request)
    return {
      collectedAt, sql: request.sql, params: request.params, estimated: true,
      source: 'pg_class · 对象计数',
      summary: { objects: Number(rows[0]?.objects || 0), dataBytes: null, indexBytes: null },
    }
  }

  if (input.kind === 'indexes') {
    const request = statement(input)
    const values = normalizeIndexes(indexRows(await query(request)))
    return { indexes: { status: 'actual', values }, collectedAt, sql: request.sql, params: request.params, source: 'pg_index · pg_get_indexdef' }
  }

  if (input.kind === 'columns' || input.kind === 'browse') {
    const request = statement(input)
    const columns = (await query(request)).map(columnRow)
    return {
      columns,
      indexes: { status: 'omitted', values: [] },
      constraints: { status: 'omitted', values: [] },
      primaryKeys: resolvePrimaryKeys('postgresql', { columns }),
      collectedAt, sql: request.sql, params: request.params, source: 'pg_attribute · pg_attrdef',
      truncated: columns.length > 500,
    }
  }

  if (input.kind !== 'table') throw new Error('不支持的目录操作。')

  const schema = boundedName(input.schema)
  const table = boundedName(input.table)
  const scope = typeof input.detailScope === 'string' ? input.detailScope : ''
  if (['keys', 'indexes', 'definition', 'storage', 'constraints'].includes(scope)) {
    const base = { collectedAt, source: 'PostgreSQL · 按需详情', detailScope: scope }
    if (scope === 'indexes') {
      const indexes = await optionalDetail(async () => ({
        status: 'actual',
        values: normalizeIndexes(indexRows(await query(statement({ kind: 'indexes', schema, table }), { optional: true }))),
      }))
      return { ...base, indexes }
    }
    if (scope === 'definition') {
      const definition = await optionalDetail(async () => {
        const rows = await query(statement({ kind: 'definition', schema, table }), { optional: true })
        const ddl = rows[0]?.definition
        return ddl ? { status: 'actual', values: [{ ddl: String(ddl) }] } : { status: 'unavailable', values: [], reason: '该对象没有可读取的定义（普通表不提供 DDL 文本）。' }
      })
      return { ...base, definition }
    }
    if (scope === 'storage') {
      const storage = await optionalDetail(async () => {
        const rows = await query(statement({ kind: 'storage', schema, table }), { optional: true })
        return { status: 'actual', values: rows.map(row => ({ DATA_LENGTH: Number(row.tableBytes || 0), INDEX_LENGTH: Number(row.indexBytes || 0), TOTAL_LENGTH: Number(row.totalBytes || 0), TABLE_ROWS: Number(row.estimatedRows || 0) })) }
      })
      return { ...base, storage }
    }
    // keys / constraints 共用同一份索引 + 约束读取，ER 图需要一次取齐。
    const columnsSection = await optionalDetail(async () => ({ status: 'actual', values: (await query(statement({ kind: 'columns', schema, table }), { optional: true })).map(columnRow) }))
    const indexesSection = await optionalDetail(async () => ({ status: 'actual', values: normalizeIndexes(indexRows(await query(statement({ kind: 'indexes', schema, table }), { optional: true }))) }))
    const constraintsSection = await optionalDetail(async () => ({ status: 'actual', values: normalizeConstraints(constraintRows(await query(statement({ kind: 'constraints', schema, table }), { optional: true }))) }))
    const columns = columnsSection.status === 'actual' ? columnsSection.values : []
    return { ...base, columns, ...(columnsSection.status === 'actual' ? {} : { columnsUnavailable: columnsSection }), indexes: indexesSection, constraints: constraintsSection, primaryKeys: resolvePrimaryKeys('postgresql', { columns, indexes: indexesSection, constraints: constraintsSection }) }
  }

  const columnRequest = statement({ kind: 'columns', schema, table })
  const columns = (await query(columnRequest)).map(columnRow)
  const indexRequest = statement({ kind: 'indexes', schema, table })
  const indexesSection = await optionalDetail(async () => ({ status: 'actual', values: normalizeIndexes(indexRows(await query(indexRequest, { optional: true }))) }))
  const constraintRequest = statement({ kind: 'constraints', schema, table })
  const constraintsSection = await optionalDetail(async () => ({ status: 'actual', values: normalizeConstraints(constraintRows(await query(constraintRequest, { optional: true }))) }))
  return {
    columns, indexes: indexesSection, constraints: constraintsSection,
    primaryKeys: resolvePrimaryKeys('postgresql', { columns, indexes: indexesSection, constraints: constraintsSection }),
    collectedAt, sql: columnRequest.sql, params: columnRequest.params, source: 'pg_attribute · pg_index · pg_constraint',
    truncated: columns.length > 500,
  }
}

export async function tableStats(connection, input, signal) {
  checkCatalogAbort(signal)
  const request = tableStatsStatement(input)
  const budget = createMetadataBudget({ signal, message: '元数据读取预算已用完。' })
  try {
    const result = await connection.query({ text: request.sql, values: request.params, query_timeout: budget.timeout(DRIVER_TIMEOUTS.metadata) })
    checkCatalogAbort(signal)
    return tableStatsReply(result.rows || [], 'pg_class · 估算行数与物理大小')
  } catch (error) {
    checkCatalogAbort(signal)
    if (pgErrorKind(error) === 'fatal') throw error
    return tableStatsReply([], pgErrorKind(error) === 'permission' ? '统计不可用 · 权限不足' : '统计不可用 · 表统计读取失败')
  }
}
