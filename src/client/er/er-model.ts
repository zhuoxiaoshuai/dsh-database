import type { Connection, WorkspaceBridge } from '../../shared/workbench.ts'

/**
 * 目录行类型：各引擎返回的字段大小写不统一（Table_name / TABLE_NAME / table_name），
 * 一律通过 readRowField 按不区分大小写读取，这里不约束具体键。
 */
export type TableDetail = Record<string, unknown>

export type ErCardinality = '1:1' | 'N:1'

export interface ErNodeColumn {
  name: string
  pk: boolean
}

export interface ErTableNode {
  name: string
  columns: ErNodeColumn[]
  /** 主键列（已按列顺序去重）。 */
  keyColumns: string[]
}

export interface ErEdge {
  fromTable: string
  fromCol: string
  toTable: string
  toCol: string
  card: ErCardinality
  /** 由列名推断而非数据库显式外键。 */
  inferred?: true
}

export interface ErModel {
  tables: ErTableNode[]
  edges: ErEdge[]
  /** 输入表数超过上限时给出总数。 */
  tooMany?: number
  /** 关系数超过上限时给出总数。 */
  edgesTruncated?: number
}

export interface ErModelOptions {
  maxTables?: number
  maxColumnsPerTable?: number
  maxEdges?: number
}

const DEFAULT_MAX_TABLES = 120
const DEFAULT_MAX_COLUMNS_PER_TABLE = 40
const DEFAULT_MAX_EDGES = 300
/** 名称推断只认 <entity>_id / _no / _key / _code / _uuid 这类常见外键命名。 */
const INFERENCE_SUFFIX = /^(.+)_(id|no|key|code|uuid)$/i

export const ER_UNSUPPORTED_MESSAGE = '当前引擎暂不支持 ER 图'

const ER_DIALECTS: readonly string[] = ['mysql', 'oracle']

export function supportsErDiagram(dialect: string): boolean {
  return ER_DIALECTS.includes(dialect)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 大小写不敏感读取行字段：先精确匹配，再按小写键回退。
 * SHOW FULL COLUMNS 返回首字母大写键，information_schema 走全大写键，两边都要兼容。
 */
export function readRowField(row: Record<string, unknown>, ...names: string[]): unknown {
  for (const name of names) {
    if (Object.hasOwn(row, name)) return row[name]
  }
  const wanted = new Set(names.map(name => name.toLowerCase()))
  for (const key of Object.keys(row)) {
    if (!wanted.has(key.toLowerCase())) continue
    const value = row[key]
    if (value !== undefined) return value
  }
  return undefined
}

function text(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

/** 数组或目录分段（{status, values}）统一取行；不可用分段按空处理。 */
function sectionRows(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.filter(isRecord)
  if (!isRecord(value)) return []
  const status = text(readRowField(value, 'status')).toLowerCase()
  if (status === 'unavailable' || status === 'omitted') return []
  const values = readRowField(value, 'values')
  return Array.isArray(values) ? values.filter(isRecord) : []
}

function textList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value
    .map(item => typeof item === 'string' ? item.trim() : isRecord(item) ? text(readRowField(item, 'name', 'column_name', 'columnName')) : '')
    .filter(Boolean)
}

function columnPkFlag(row: Record<string, unknown>): boolean {
  const explicit = readRowField(row, 'pk', 'primary')
  if (explicit === true || String(explicit).toLowerCase() === 'true') return true
  const key = text(readRowField(row, 'key', 'columnKey', 'column_key')).toUpperCase()
  return key === 'PRI' || key === 'PRIMARY'
}

function constraintKind(value: unknown): string {
  const raw = text(value).replaceAll('_', ' ').toUpperCase()
  if (raw === 'P' || raw === 'PRIMARY' || raw === 'PRIMARY KEY') return 'primary'
  if (raw === 'U' || raw === 'UNIQUE' || raw === 'UNIQUE KEY' || raw === 'UNIQUE INDEX') return 'unique'
  if (raw === 'R' || raw === 'FOREIGN' || raw === 'FOREIGN KEY') return 'foreign'
  if (raw === 'C' || raw === 'CHECK') return 'check'
  return raw.toLowerCase()
}

/** 表名复数归一：categories → category，addresses → address，orders → order。 */
export function singularizeTableName(name: string): string {
  const value = name.trim().toLowerCase()
  if (value.length <= 1) return value
  if (value.endsWith('ies') && value.length > 3) return `${value.slice(0, -3)}y`
  if (/(ses|xes|zes|ches|shes)$/.test(value)) return value.slice(0, -2)
  if (value.endsWith('s')) return value.slice(0, -1)
  return value
}

interface ParsedIndex {
  unique: boolean
  columns: string[]
  primary: boolean
}

interface ParsedConstraint {
  type: string
  columns: string[]
  referencedTable: string
  referencedColumn: string
}

interface ParsedTable {
  name: string
  columns: ErNodeColumn[]
  keyColumns: string[]
  indexes: ParsedIndex[]
  constraints: ParsedConstraint[]
}

function parseIndexes(rows: Record<string, unknown>[]): ParsedIndex[] {
  return rows.map(row => {
    const name = text(readRowField(row, 'name', 'index_name', 'indexName'))
    const type = text(readRowField(row, 'type', 'index_type', 'indexType')).toLowerCase()
    const uniqueValue = readRowField(row, 'unique')
    const nonUniqueValue = readRowField(row, 'non_unique', 'nonUnique')
    const unique = uniqueValue === true || uniqueValue === 1
      || (typeof uniqueValue === 'string' && ['true', '1', 'yes'].includes(uniqueValue.toLowerCase()))
      || String(nonUniqueValue ?? '') === '0'
    return {
      unique,
      columns: textList(readRowField(row, 'columns')),
      primary: name.toUpperCase() === 'PRIMARY' || type.startsWith('primary'),
    }
  })
}

function parseConstraints(rows: Record<string, unknown>[]): ParsedConstraint[] {
  const parsed: ParsedConstraint[] = []
  for (const row of rows) {
    const type = constraintKind(readRowField(row, 'type', 'constraint_type', 'constraintType'))
    if (!type) continue
    parsed.push({
      type,
      columns: textList(readRowField(row, 'columns')),
      referencedTable: text(readRowField(row, 'referencedTable', 'referenced_table', 'referenced_table_name', 'r_table_name')),
      referencedColumn: text(readRowField(row, 'referencedColumn', 'referenced_column', 'referenced_column_name')),
    })
  }
  return parsed
}

/** 主键优先用宿主给的 primaryKeys，其次列级 PRI 标记，再回落主键索引/约束。 */
function resolveKeyColumns(
  columns: ErNodeColumn[], indexes: ParsedIndex[], constraints: ParsedConstraint[], declared: unknown,
): string[] {
  const canonical = new Map(columns.map(column => [column.name.toLowerCase(), column.name]))
  const pick = (names: string[]): string[] => {
    const keys: string[] = []
    const seen = new Set<string>()
    for (const name of names) {
      const key = name.toLowerCase()
      const actual = canonical.get(key)
      if (!actual || seen.has(key)) continue
      seen.add(key)
      keys.push(actual)
    }
    return keys
  }
  const declaredList = Array.isArray(declared)
    ? declared.filter((item): item is string => typeof item === 'string')
    : []
  if (declaredList.length) {
    const keys = pick(declaredList)
    if (keys.length) return keys
  }
  const flagged = pick(columns.filter(column => column.pk).map(column => column.name))
  if (flagged.length) return flagged
  const fromIndex = pick(indexes.filter(index => index.primary).flatMap(index => index.columns))
  if (fromIndex.length) return fromIndex
  return pick(constraints.filter(item => item.type === 'primary').flatMap(item => item.columns))
}

function parseTable(raw: TableDetail, maxColumns: number): ParsedTable | undefined {
  const name = text(readRowField(raw, 'name', 'table_name', 'Table_name'))
  if (!name) return undefined
  const rawColumns = readRowField(raw, 'columns')
  const columnRows = Array.isArray(rawColumns) ? rawColumns.filter(isRecord) : []
  const columns: ErNodeColumn[] = []
  for (const row of columnRows) {
    if (columns.length >= maxColumns) break
    const columnName = text(readRowField(row, 'name', 'column_name', 'columnName', 'field'))
    if (!columnName) continue
    columns.push({ name: columnName, pk: columnPkFlag(row) })
  }
  const indexes = parseIndexes(sectionRows(readRowField(raw, 'indexes')))
  const constraints = parseConstraints(sectionRows(readRowField(raw, 'constraints')))
  const keyColumns = resolveKeyColumns(columns, indexes, constraints, readRowField(raw, 'primaryKeys', 'primary_keys'))
  const keySet = new Set(keyColumns)
  return {
    name,
    columns: columns.map(column => ({ name: column.name, pk: keySet.has(column.name) })),
    keyColumns,
    indexes,
    constraints,
  }
}

function canonicalColumn(table: ParsedTable, name: string): string {
  const lowered = name.toLowerCase()
  return table.columns.find(column => column.name.toLowerCase() === lowered)?.name ?? name
}

function sameName(left: string, right: string): boolean {
  return left.toLowerCase() === right.toLowerCase()
}

/** 单列唯一：单列主键、单列唯一索引或单列 unique 约束。 */
function isUniqueColumn(table: ParsedTable, column: string): boolean {
  if (table.keyColumns.length === 1 && sameName(table.keyColumns[0], column)) return true
  return table.indexes.some(index => index.unique && index.columns.length === 1 && sameName(index.columns[0], column))
    || table.constraints.some(item => item.type === 'unique' && item.columns.length === 1 && sameName(item.columns[0], column))
}

function edgeKey(edge: ErEdge): string {
  return [edge.fromTable, edge.fromCol, edge.toTable, edge.toCol].map(value => value.toLowerCase()).join('\0')
}

/**
 * 目录表详情 → 只读 ER 模型。
 * 显式外键优先；没有外键时按列名保守推断（候选表唯一且目标为单列主键才生成 inferred 边）。
 */
export function buildErModel(tables: readonly TableDetail[], options: ErModelOptions = {}): ErModel {
  const maxTables = options.maxTables ?? DEFAULT_MAX_TABLES
  const maxColumns = options.maxColumnsPerTable ?? DEFAULT_MAX_COLUMNS_PER_TABLE
  const maxEdges = options.maxEdges ?? DEFAULT_MAX_EDGES
  const parsed: ParsedTable[] = []
  for (const raw of tables.slice(0, maxTables)) {
    const table = parseTable(raw, maxColumns)
    if (table) parsed.push(table)
  }
  const byLower = new Map<string, ParsedTable>()
  for (const table of parsed) {
    if (!byLower.has(table.name.toLowerCase())) byLower.set(table.name.toLowerCase(), table)
  }
  const edges: ErEdge[] = []
  const seen = new Set<string>()
  const explicitSources = new Set<string>()
  const push = (edge: ErEdge): void => {
    const key = edgeKey(edge)
    if (seen.has(key)) return
    seen.add(key)
    edges.push(edge)
  }

  // 显式外键：目标列优先 referencedColumn，否则回落到目标表单列主键。
  for (const table of parsed) {
    for (const constraint of table.constraints) {
      if (constraint.type !== 'foreign' || !constraint.referencedTable) continue
      const sourceColumn = constraint.columns[0]
      if (!sourceColumn) continue
      const fromCol = canonicalColumn(table, sourceColumn)
      // 列上有显式外键时不再做命名推断，即使目标表不在本次采集范围内。
      explicitSources.add(`${table.name.toLowerCase()}\0${fromCol.toLowerCase()}`)
      const target = byLower.get(constraint.referencedTable.toLowerCase())
      if (!target) continue
      const toCol = constraint.referencedColumn
        ? canonicalColumn(target, constraint.referencedColumn)
        : target.keyColumns.length === 1 ? target.keyColumns[0] : ''
      if (!toCol) continue
      push({
        fromTable: table.name, fromCol, toTable: target.name, toCol,
        card: isUniqueColumn(table, fromCol) ? '1:1' : 'N:1',
      })
    }
  }

  // 命名推断：只在没有显式外键、候选表唯一、目标表为单列主键时生成。
  for (const table of parsed) {
    for (const column of table.columns) {
      if (explicitSources.has(`${table.name.toLowerCase()}\0${column.name.toLowerCase()}`)) continue
      const match = INFERENCE_SUFFIX.exec(column.name)
      if (!match) continue
      const entity = match[1].trim().toLowerCase()
      if (!entity) continue
      const candidates = parsed.filter(candidate => candidate !== table && singularizeTableName(candidate.name) === entity)
      if (candidates.length !== 1) continue
      const target = candidates[0]
      if (target.keyColumns.length !== 1) continue
      push({
        fromTable: table.name, fromCol: column.name, toTable: target.name, toCol: target.keyColumns[0],
        card: isUniqueColumn(table, column.name) ? '1:1' : 'N:1',
        inferred: true,
      })
    }
  }

  return {
    tables: parsed.map(table => ({ name: table.name, columns: table.columns, keyColumns: table.keyColumns })),
    edges: edges.slice(0, maxEdges),
    ...(tables.length > maxTables ? { tooMany: tables.length } : {}),
    ...(edges.length > maxEdges ? { edgesTruncated: edges.length } : {}),
  }
}

export interface ErProgress {
  done: number
  total: number
  table?: string
}

export interface ErCollectOptions {
  bridge: Pick<WorkspaceBridge, 'catalog'>
  connection: Connection
  schema: string
  signal?: AbortSignal
  onProgress?(progress: ErProgress): void
}

export interface ErCollectResult {
  tables: TableDetail[]
  failedTables: string[]
  /** 引擎不支持时给出提示；其余字段为空。 */
  unsupported?: string
}

const ER_TABLE_LIST_LIMIT = 120
const ER_DETAIL_CONCURRENCY = 4
/** 防止目录分页不推进 offset 时死循环。 */
const ER_MAX_LIST_PAGES = 20

function isViewItem(item: Record<string, unknown>): boolean {
  return /view/i.test(text(readRowField(item, 'kind', 'table_type', 'tableType')))
}

/**
 * 拉取当前 schema 的表与键信息：先取表清单（最多 120 张、过滤视图），
 * 再以并发 4 逐表读取 detailScope:'keys'。单表失败只记录，不整体失败。
 */
export async function collectErData(options: ErCollectOptions): Promise<ErCollectResult> {
  const { bridge, connection, schema, signal, onProgress } = options
  if (!supportsErDiagram(connection.dialect)) {
    return { tables: [], failedTables: [], unsupported: ER_UNSUPPORTED_MESSAGE }
  }
  const catalog = bridge.catalog
  if (!catalog) throw new Error('当前环境不支持目录读取。')

  const names: string[] = []
  const listed = new Set<string>()
  let offset = 0
  for (let page = 0; page < ER_MAX_LIST_PAGES && names.length < ER_TABLE_LIST_LIMIT; page++) {
    signal?.throwIfAborted()
    const result = await catalog(connection, { kind: 'tables', schema, offset }, signal)
    const items = Array.isArray(result.items) ? result.items : []
    if (!items.length) break
    for (const item of items) {
      if (isViewItem(item)) continue
      const name = text(readRowField(item, 'name', 'table_name', 'Table_name'))
      if (!name || listed.has(name.toLowerCase())) continue
      listed.add(name.toLowerCase())
      names.push(name)
      if (names.length >= ER_TABLE_LIST_LIMIT) break
    }
    if (result.more !== true) break
    offset += items.length
  }

  const selected = names.slice(0, ER_TABLE_LIST_LIMIT)
  const total = selected.length
  const tables = new Array<TableDetail | undefined>(total)
  const failedTables: string[] = []
  let done = 0
  let cursor = 0
  const worker = async (): Promise<void> => {
    while (true) {
      signal?.throwIfAborted()
      const index = cursor++
      if (index >= selected.length) return
      const table = selected[index]
      try {
        const detail = await catalog(connection, { kind: 'table', schema, table, detailScope: 'keys' }, signal)
        tables[index] = { ...detail, name: table }
      } catch (error) {
        if (signal?.aborted) throw error
        failedTables.push(table)
      }
      done += 1
      onProgress?.({ done, total, table })
    }
  }
  await Promise.all(Array.from({ length: Math.min(ER_DETAIL_CONCURRENCY, selected.length) }, () => worker()))

  return { tables: tables.filter((table): table is TableDetail => !!table), failedTables }
}
