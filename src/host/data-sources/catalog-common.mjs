import { SQL_CATALOG_MAX_OFFSET } from '../shared/limits.mjs'
export const numberish = value => value == null || value === '' ? value : Number(value)

const statNumber = value => value == null || value === '' ? null : Number.isFinite(Number(value)) ? Number(value) : null
const statText = value => value == null ? null : String(value)
/** 各方言统计列大小写/别名不同，统一在此归一，避免共享层感知方言差异。 */
export function normalizeTableStatsRow(row) {
  const pick = name => row[name] ?? row[name.toLowerCase()] ?? row[name.toUpperCase()]
  return {
    name: String(pick('name') ?? ''),
    engine: statText(pick('engine')),
    tablespace: statText(pick('tablespace')),
    dataBytes: statNumber(pick('dataBytes')),
    indexBytes: statNumber(pick('indexBytes')),
    autoIncrement: statNumber(pick('autoIncrement')),
    createdAt: statText(pick('createdAt')),
    updatedAt: statText(pick('updatedAt')),
    estimatedRows: statNumber(pick('estimatedRows')),
    comment: statText(pick('comment')),
    collation: statText(pick('collation')),
  }
}
export function tableStatsReply(rows, source) {
  return { items: (Array.isArray(rows) ? rows : []).map(normalizeTableStatsRow).filter(row => row.name), collectedAt: new Date().toISOString(), source }
}

export function boundedName(value) {
  if (typeof value !== 'string' || !value || value.length > 128 || value.includes('\0')) throw new Error('对象名称无效。')
  return value
}

export function catalogOptions(input) {
  const offset = Number(input.offset ?? 0)
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > SQL_CATALOG_MAX_OFFSET) throw new Error('目录分页位置无效。')
  return { offset, search: typeof input.search === 'string' ? input.search.slice(0, 64) : '' }
}

/** 数据库已按 LIMIT/OFFSET 取回最多 101 行时，切出本页并判断是否还有下一页。 */
export function limitedPageRows(rows) {
  return { items: rows.slice(0, 100), more: rows.length > 100 }
}

export function pageRows(rows, offset, search, nameOf) {
  const needle = String(search || '').toLowerCase()
  const filtered = needle ? rows.filter(row => nameOf(row).toLowerCase().includes(needle)) : rows
  const window = filtered.slice(offset, offset + 101)
  return { items: window.slice(0, 100), more: window.length > 100 }
}

export function checkCatalogAbort(signal) {
  if (signal?.aborted) throw Object.assign(new Error('读取已取消。'), { cancelled: true })
}

export function visibleCatalogSql(statement) {
  if (!statement?.sql) return
  return statement.params?.length ? `${statement.sql}\n-- params: ${JSON.stringify(statement.params)}` : statement.sql
}

export function normalizeIndexes(rows) {
  const grouped = new Map()
  for (const row of rows || []) {
    const name = String(row.Key_name ?? row.INDEX_NAME ?? row.index_name ?? '')
    if (!name) continue
    const partial = row.partial ?? row.PARTIAL ?? row.is_partial ?? row.has_filter ?? row.HAS_FILTER
    const prefix = row.Sub_part ?? row.SUB_PART ?? row.sub_part
    const expression = row.Expression ?? row.expression
    const item = grouped.get(name) || {
      name,
      unique: String(row.Non_unique ?? row.NON_UNIQUE ?? row.non_unique ?? '') === '0'
        || /UNIQUE/i.test(String(row.uniqueness ?? '')),
      type: String(row.Index_type ?? row.INDEX_TYPE ?? row.index_type ?? 'INDEX'),
      columns: [],
    }
    // 过滤索引、前缀唯一索引和表达式索引都不能保证整列唯一：标 partial，定位器直接跳过。
    if (partial === true || partial === 1 || partial === '1' || partial === 'true'
      || (prefix != null && prefix !== '') || (expression != null && expression !== '')) item.partial = true
    const column = String(row.Column_name ?? row.COLUMN_NAME ?? row.column_name ?? '')
    if (!column) item.partial = true
    item.columns.push({
      name: column,
      position: Number(row.Seq_in_index ?? row.SEQ_IN_INDEX ?? row.seq_in_index ?? row.column_position ?? 0),
    })
    grouped.set(name, item)
  }
  return [...grouped.values()].map(item => ({
    ...item,
    type: item.name === 'PRIMARY' ? 'PRIMARY' : item.unique ? 'UNIQUE' : item.type,
    columns: item.columns.sort((a, b) => a.position - b.position).map(column => column.name).filter(Boolean),
  }))
}

const constraintType = value => ({
  P: 'primary', 'PRIMARY KEY': 'primary', U: 'unique', UNIQUE: 'unique',
  'UNIQUE KEY': 'unique', R: 'foreign', 'FOREIGN KEY': 'foreign', C: 'check', CHECK: 'check',
}[String(value || '').replaceAll('_', ' ').toUpperCase()])

export function normalizeConstraints(rows) {
  const grouped = new Map()
  for (const row of rows || []) {
    const name = String(row.CONSTRAINT_NAME ?? row.constraint_name ?? '')
    const type = constraintType(row.CONSTRAINT_TYPE ?? row.constraint_type)
    if (!name || !type) continue
    const item = grouped.get(name) || {
      name, type, columns: [], status: String(row.STATUS ?? row.status ?? ''),
      referencedOwner: row.R_OWNER ?? row.r_owner,
      referencedConstraint: row.R_CONSTRAINT_NAME ?? row.r_constraint_name,
      deleteRule: row.DELETE_RULE ?? row.delete_rule,
      expression: row.SEARCH_CONDITION_VC ?? row.search_condition_vc,
    }
    // 被引用表名/列只在存在时补充，避免给主键/唯一约束平白多出 undefined 键。
    // MySQL information_schema 与 Oracle all_constraints 的别名不同，统一在此归一。
    const referencedTable = row.REFERENCED_TABLE_NAME ?? row.referenced_table_name ?? row.R_TABLE_NAME ?? row.r_table_name
    const referencedColumn = row.REFERENCED_COLUMN_NAME ?? row.referenced_column_name
    if (referencedTable != null) item.referencedTable = referencedTable
    if (referencedColumn != null) item.referencedColumn = referencedColumn
    const column = String(row.COLUMN_NAME ?? row.column_name ?? '')
    if (column) item.columns.push({ name: column, position: Number(row.ORDINAL_POSITION ?? row.ordinal_position ?? row.POSITION ?? row.position ?? 0) })
    grouped.set(name, item)
  }
  return [...grouped.values()].map(item => ({
    ...item,
    columns: item.columns.sort((a, b) => a.position - b.position).map(column => column.name),
  }))
}
