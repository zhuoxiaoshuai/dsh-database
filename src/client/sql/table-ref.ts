import type { Connection, Dialect } from '../../shared/workbench.ts'
import { identifierChainAt } from '../../shared/sql-table-ref.ts'
import { skipRegion } from '../../shared/sql-lex.ts'
import type { SchemaCache } from '../schema/schema-cache.ts'

export type EditorTableRef = { schema: string; table: string }

const sameName = (a: string, b: string): boolean => a === b || a.toLowerCase() === b.toLowerCase()
const UNQUOTED = /[A-Za-z0-9_$#\u0080-\uFFFF]/

function normalizedQuotedIdentifier(raw: string): string {
  const open = raw[0]
  const close = open === '[' ? ']' : open
  const closed = raw.length > 1 && raw.endsWith(close)
  const inner = raw.slice(1, closed ? -1 : undefined)
  return open === '[' ? inner.replaceAll(']]', ']') : inner.replaceAll(open + open, open)
}

/** 选区必须恰好是一条标识符链（允许库名限定、方言引号与点号两侧空白），混入关键字或运算符就不算表名。 */
function selectionIdentifierParts(text: string, dialect: Dialect): string[] | undefined {
  const parts: string[] = []
  let index = 0
  const skipSpace = () => { while (index < text.length && /\s/.test(text[index])) index += 1 }
  skipSpace()
  if (index >= text.length) return undefined
  while (index < text.length) {
    const region = skipRegion(text, index, dialect)
    if (region.kind === 'quotedIdent') {
      if (!region.closed) return undefined
      parts.push(normalizedQuotedIdentifier(text.slice(index, region.index)))
      index = region.index
    } else if (region.kind !== null) {
      return undefined
    } else {
      const start = index
      while (index < text.length && UNQUOTED.test(text[index])) index += 1
      if (index === start) return undefined
      parts.push(text.slice(start, index))
    }
    skipSpace()
    if (index >= text.length) break
    if (text[index] !== '.') return undefined
    index += 1
    skipSpace()
    if (index >= text.length) return undefined
  }
  return parts
}

/**
 * 把编辑器右键位置解析成当前连接下已加载的真实表（含视图）引用。
 * 未限定库名时只认当前 schema；限定库名时必须在候选 schema 列表或缓存里找得到。
 */
export function resolveEditorTableAt(input: {
  sql: string
  offset: number
  dialect: Dialect
  connection?: Connection
  cache?: SchemaCache
  schema: string
  schemas?: string[]
}): EditorTableRef | undefined {
  const { connection, cache, schema, dialect } = input
  if (!connection || !cache || !schema) return undefined
  const chain = identifierChainAt(input.sql, input.offset, dialect)
  if (!chain) return undefined
  const resolveSchema = (raw?: string): string | undefined => {
    if (!raw) return schema
    if (sameName(raw, schema)) return schema
    const known = (input.schemas || []).find(name => sameName(name, raw))
    if (known) return known
    if (cache.tablesSnapshot(connection, raw)) return raw
    return undefined
  }
  const lookup = (schemaName: string | undefined, tableName: string): EditorTableRef | undefined => {
    if (!schemaName || !tableName) return undefined
    const tables = cache.tablesSnapshot(connection, schemaName)
    const hit = tables?.find(item => sameName(item.name, tableName))
    if (hit) return { schema: schemaName, table: hit.name }
    return undefined
  }
  const order = [chain.index]
  for (let index = chain.parts.length - 1; index >= 0; index -= 1) {
    if (index !== chain.index) order.push(index)
  }
  for (const index of order) {
    const tableName = chain.parts[index]
    if (!tableName) continue
    const schemaName = resolveSchema(index > 0 ? chain.parts[index - 1] : undefined)
    const hit = lookup(schemaName, tableName)
    if (hit) return hit
  }
  return undefined
}

/**
 * 把编辑器选区解析成已加载的真实表 / 视图：选区必须恰好是表名或库名.表名。
 * 选中整段 SQL 语句、列名、字符串、注释或未知表都返回 undefined。
 */
export function resolveEditorTableSelection(
  input: Omit<Parameters<typeof resolveEditorTableAt>[0], 'offset'> & { from: number; to: number },
): EditorTableRef | undefined {
  const from = Math.max(0, Math.min(input.from, input.sql.length))
  const to = Math.max(from, Math.min(input.to, input.sql.length))
  const text = input.sql.slice(from, to)
  if (!text.trim()) return undefined
  const parts = selectionIdentifierParts(text, input.dialect)
  if (!parts) return undefined
  const lead = text.length - text.trimStart().length
  const table = resolveEditorTableAt({ ...input, offset: from + lead })
  if (!table) return undefined
  const normalized = parts.map(part => part.toLowerCase())
  const tableName = table.table.toLowerCase()
  const schemaName = table.schema.toLowerCase()
  return normalized.length === 1
    ? normalized[0] === tableName ? table : undefined
    : normalized.at(-1) === tableName && normalized.at(-2) === schemaName ? table : undefined
}