import type { Connection, Dialect } from '../../shared/workbench.ts'
import { identifierChainAt } from '../../shared/sql-table-ref.ts'
import type { SchemaCache } from '../schema/schema-cache.ts'
import { analyzeContext, resolveCompletionScopes, type QueryScope } from './completion/engine.ts'
import type { EditorTableRef } from './table-ref.ts'

export type EditorHoverRow = { label: string; value: string }
export type EditorHoverColumn = { name: string; type: string; key?: string }
export type EditorHoverInfo = {
  kind: 'table' | 'column'
  title: string
  badge?: string
  rows: EditorHoverRow[]
  columns?: EditorHoverColumn[]
  moreColumns?: number
}

export type EditorHoverInput = {
  sql: string
  offset: number
  dialect: Dialect
  connection?: Connection
  cache?: SchemaCache
  schema: string
  schemas?: string[]
}

const MAX_HOVER_COLUMNS = 8

const sameName = (left?: string, right?: string): boolean =>
  !!left && !!right && (left === right || left.toLowerCase() === right.toLowerCase())

function resolveSchemaName(input: EditorHoverInput, raw?: string): string | undefined {
  const { cache, connection, schema, schemas } = input
  if (!cache || !connection || !schema) return undefined
  if (!raw) return schema
  if (sameName(raw, schema)) return schema
  const known = (schemas || []).find(name => sameName(name, raw))
  if (known) return known
  if (cache.tablesSnapshot(connection, raw)) return raw
  return undefined
}

function findTable(input: EditorHoverInput, rawSchema: string | undefined, tableName: string): EditorTableRef | undefined {
  const { cache, connection } = input
  if (!cache || !connection || !tableName) return undefined
  const schema = resolveSchemaName(input, rawSchema)
  if (!schema) return undefined
  const hit = cache.tablesSnapshot(connection, schema)?.find(item => sameName(item.name, tableName))
  if (hit) return { schema, table: hit.name }
  if (cache.detailSnapshot(connection, schema, tableName) || cache.columnsSnapshot(connection, schema, tableName)) {
    return { schema, table: tableName }
  }
  return undefined
}

function cachedColumns(input: EditorHoverInput, table: EditorTableRef): Record<string, unknown>[] {
  const { cache, connection } = input
  if (!cache || !connection) return []
  const detail = cache.detailSnapshot(connection, table.schema, table.table)
  if (detail?.columns?.length) return detail.columns
  return cache.columnsSnapshot(connection, table.schema, table.table)?.columns || []
}

function tableMeta(input: EditorHoverInput, table: EditorTableRef): { kind: string; comment: string } {
  const { cache, connection } = input
  if (!cache || !connection) return { kind: '表', comment: '' }
  const row = cache.tablesSnapshot(connection, table.schema)?.find(item => sameName(item.name, table.table))
  const detail = cache.detailSnapshot(connection, table.schema, table.table)
  const columns = cache.columnsSnapshot(connection, table.schema, table.table)
  const comment = String(
    detail?.tableComment ?? detail?.comment ?? columns?.tableComment ?? columns?.comment ?? row?.comment ?? '',
  ).trim()
  return { kind: row?.kind === 'view' ? '视图' : '表', comment }
}

function normalizeColumn(raw: Record<string, unknown>) {
  const rawNullable = raw.nullable
  const nullable = typeof rawNullable === 'boolean'
    ? rawNullable ? '可空' : '非空'
    : typeof rawNullable === 'string'
      ? (/^(yes|true|1|可空)$/i.test(rawNullable.trim())
          ? '可空'
          : /^(no|false|0|非空)$/i.test(rawNullable.trim()) ? '非空' : rawNullable.trim())
      : ''
  const rawKey = String(raw.key ?? raw.columnKey ?? '').trim()
  const defaultValue = raw.defaultValue === undefined || raw.defaultValue === null ? '' : String(raw.defaultValue).trim()
  return {
    name: String(raw.name ?? '').trim(),
    type: String(raw.type ?? '').trim(),
    comment: String(raw.comment ?? '').trim(),
    key: rawKey ? (rawKey.toUpperCase() === 'PRI' ? '主键' : rawKey) : '',
    nullable,
    extra: String(raw.extra ?? '').trim(),
    defaultValue,
  }
}

function tableHoverInfo(input: EditorHoverInput, table: EditorTableRef): EditorHoverInfo {
  const meta = tableMeta(input, table)
  const rows: EditorHoverRow[] = []
  if (meta.comment) rows.push({ label: '注释', value: meta.comment })
  const all = cachedColumns(input, table)
  const columns = all.slice(0, MAX_HOVER_COLUMNS).map(raw => {
    const column = normalizeColumn(raw)
    return { name: column.name, type: column.type, ...(column.key ? { key: column.key } : {}) }
  })
  return {
    kind: 'table',
    title: `${table.schema}.${table.table}`,
    badge: meta.kind,
    rows,
    ...(columns.length ? { columns } : {}),
    ...(all.length > columns.length ? { moreColumns: all.length - columns.length } : {}),
  }
}

function columnHoverInfo(table: EditorTableRef, raw: Record<string, unknown>): EditorHoverInfo {
  const column = normalizeColumn(raw)
  const rows: EditorHoverRow[] = []
  if (column.type) rows.push({ label: '类型', value: column.type })
  rows.push({ label: '所属', value: `${table.schema}.${table.table}` })
  if (column.comment) rows.push({ label: '注释', value: column.comment })
  const attrs = [column.key, column.nullable, column.extra, column.defaultValue ? `默认 ${column.defaultValue}` : ''].filter(Boolean)
  if (attrs.length) rows.push({ label: '属性', value: attrs.join(' · ') })
  return { kind: 'column', title: column.name || String(raw.name ?? ''), badge: `${table.schema}.${table.table}`, rows }
}

function uniqueScopeTable(input: EditorHoverInput, matches: readonly { database?: string; table: string }[]): EditorTableRef | undefined {
  const seen = new Map<string, EditorTableRef>()
  for (const ref of matches) {
    const key = `${(ref.database || input.schema).toLowerCase()}\0${ref.table.toLowerCase()}`
    if (seen.has(key)) continue
    const table = findTable(input, ref.database, ref.table)
    if (table) seen.set(key, table)
  }
  return seen.size === 1 ? [...seen.values()][0] : undefined
}

function qualifierTable(input: EditorHoverInput, scope: QueryScope, qualifier: readonly string[]): EditorTableRef | undefined {
  if (!qualifier.length) return undefined
  if (qualifier.length === 1) {
    const name = qualifier[0]
    const aliasMatches = scope.tables.filter(ref => ref.alias && sameName(ref.alias, name))
    if (aliasMatches.length) return uniqueScopeTable(input, aliasMatches)
    return uniqueScopeTable(input, scope.tables.filter(ref => sameName(ref.table, name)))
  }
  return findTable(input, qualifier.at(-2), qualifier.at(-1) || '')
}

function resolveColumn(input: EditorHoverInput, scope: QueryScope, parts: readonly string[]): EditorHoverInfo | undefined {
  const columnName = parts.at(-1)
  if (!columnName) return undefined
  const qualifier = parts.slice(0, -1)
  const tables: EditorTableRef[] = []
  if (qualifier.length) {
    const table = qualifierTable(input, scope, qualifier)
    if (table) tables.push(table)
  } else {
    const seen = new Set<string>()
    for (const ref of scope.tables) {
      const key = `${(ref.database || input.schema).toLowerCase()}\0${ref.table.toLowerCase()}`
      if (seen.has(key)) continue
      seen.add(key)
      const table = findTable(input, ref.database, ref.table)
      if (table) tables.push(table)
    }
  }
  const matches: { table: EditorTableRef; raw: Record<string, unknown> }[] = []
  for (const table of tables) {
    const raw = cachedColumns(input, table).find(column => sameName(String(column.name ?? ''), columnName))
    if (raw) matches.push({ table, raw })
  }
  return matches.length === 1 ? columnHoverInfo(matches[0].table, matches[0].raw) : undefined
}

function resolveTable(input: EditorHoverInput, parts: readonly string[]): EditorHoverInfo | undefined {
  if (parts.length === 1) {
    const table = findTable(input, undefined, parts[0])
    if (table) return tableHoverInfo(input, table)
  }
  if (parts.length === 2) {
    const table = findTable(input, parts[0], parts[1])
    if (table) return tableHoverInfo(input, table)
  }
  return undefined
}

/** 悬停位置的只读元数据解析；只在缓存已加载且解析唯一时返回内容。 */
export function resolveEditorHover(input: EditorHoverInput): EditorHoverInfo | undefined {
  if (!input.connection || !input.cache || !input.schema) return undefined
  const chain = identifierChainAt(input.sql, input.offset, input.dialect)
  if (!chain?.parts.length) return undefined
  const scope = resolveCompletionScopes(input.sql, input.dialect, input.offset).at
  const parts = chain.parts

  // 在限定名的前缀部分悬停时优先展示对应表；在点号后的最后一节则按列处理。
  if (chain.index < parts.length - 1) {
    const table = qualifierTable(input, scope, parts.slice(0, chain.index + 1))
    if (table) return tableHoverInfo(input, table)
  }

  const preferTable = analyzeContext(input.sql, input.offset, input.dialect).type === 'table'
  if (preferTable) {
    const table = resolveTable(input, parts)
    if (table) return table
  }
  const column = resolveColumn(input, scope, parts)
  if (column) return column
  if (!preferTable) {
    const table = resolveTable(input, parts)
    if (table) return table
  }
  return undefined
}