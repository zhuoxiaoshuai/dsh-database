import type { Connection, Dialect } from '../../shared/workbench.ts'
import { identifierChainAt } from '../../shared/sql-table-ref.ts'
import type { SchemaCache } from '../schema/schema-cache.ts'

export type EditorTableRef = { schema: string; table: string }

const sameName = (a: string, b: string): boolean => a === b || a.toLowerCase() === b.toLowerCase()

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