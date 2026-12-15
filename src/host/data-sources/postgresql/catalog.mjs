import { resolvePrimaryKeys } from '../../../shared/primary-keys.mjs'
import {
  boundedName, catalogOptions, checkCatalogAbort, normalizeConstraints, normalizeIndexes,
  pageRows, tableStatsReply,
} from '../catalog-common.mjs'
import { statement, tableStatsStatement } from './catalog-statement.mjs'

export { statement }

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
  const query = async (request) => {
    checkCatalogAbort(signal)
    const result = await connection.query(request.params?.length
      ? { text: request.sql, values: request.params }
      : { text: request.sql })
    checkCatalogAbort(signal)
    return result.rows || []
  }

  if (input.kind === 'schemas') {
    const request = statement(input)
    const rows = (await query(request)).map(row => ({ name: String(row.name || '') })).filter(row => row.name)
    return { ...pageRows(rows, offset, search, row => row.name), collectedAt, estimated: true, sql: request.sql, params: request.params, source: 'pg_namespace · 当前账号可见 Schema' }
  }

  if (input.kind === 'tables') {
    const request = statement(input)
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
      return { ...base, indexes: { status: 'actual', values: normalizeIndexes(indexRows(await query(statement({ kind: 'indexes', schema, table })))) } }
    }
    if (scope === 'definition') {
      const rows = await query(statement({ kind: 'definition', schema, table }))
      const definition = rows[0]?.definition
      return { ...base, definition: definition ? { status: 'actual', values: [{ ddl: String(definition) }] } : { status: 'unavailable', reason: '该对象没有可读取的定义（普通表不提供 DDL 文本）。' } }
    }
    if (scope === 'storage') {
      const rows = await query(statement({ kind: 'storage', schema, table }))
      return { ...base, storage: { status: 'actual', values: rows.map(row => ({ DATA_LENGTH: Number(row.tableBytes || 0), INDEX_LENGTH: Number(row.indexBytes || 0), TOTAL_LENGTH: Number(row.totalBytes || 0), TABLE_ROWS: Number(row.estimatedRows || 0) })) } }
    }
    // keys / constraints 共用同一份索引 + 约束读取，ER 图需要一次取齐。
    const columns = (await query(statement({ kind: 'columns', schema, table }))).map(columnRow)
    const indexes = { status: 'actual', values: normalizeIndexes(indexRows(await query(statement({ kind: 'indexes', schema, table })))) }
    const constraints = { status: 'actual', values: normalizeConstraints(constraintRows(await query(statement({ kind: 'constraints', schema, table })))) }
    return { ...base, columns, indexes, constraints, primaryKeys: resolvePrimaryKeys('postgresql', { columns, indexes, constraints }) }
  }

  const columnRequest = statement({ kind: 'columns', schema, table })
  const columns = (await query(columnRequest)).map(columnRow)
  const indexRequest = statement({ kind: 'indexes', schema, table })
  const indexes = { status: 'actual', values: normalizeIndexes(indexRows(await query(indexRequest))) }
  const constraintRequest = statement({ kind: 'constraints', schema, table })
  const constraints = { status: 'actual', values: normalizeConstraints(constraintRows(await query(constraintRequest))) }
  return {
    columns, indexes, constraints,
    primaryKeys: resolvePrimaryKeys('postgresql', { columns, indexes, constraints }),
    collectedAt, sql: columnRequest.sql, params: columnRequest.params, source: 'pg_attribute · pg_index · pg_constraint',
    truncated: columns.length > 500,
  }
}

export async function tableStats(connection, input, signal) {
  checkCatalogAbort(signal)
  const request = tableStatsStatement(input)
  const result = await connection.query({ text: request.sql, values: request.params })
  checkCatalogAbort(signal)
  return tableStatsReply(result.rows || [], 'pg_class · 估算行数与物理大小')
}
