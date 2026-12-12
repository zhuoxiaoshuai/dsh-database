// AI 目录工具只在这里生成「读了什么」的展示 SQL；执行始终走 Provider.catalog.read。
import { sqliteQuote } from './sql-shared.mjs'

export function statement(input) {
  const table = typeof input?.table === 'string' && input.table ? sqliteQuote(input.table) : ''
  if (input?.kind === 'schemas') return { sql: 'PRAGMA database_list', params: [] }
  if (input?.kind === 'tables') return { sql: "SELECT name, type FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name", params: [] }
  if (input?.kind === 'columns') return { sql: `PRAGMA table_info(${table})`, params: [] }
  if (input?.kind === 'indexes') return { sql: `PRAGMA index_list(${table})`, params: [] }
  return { sql: 'PRAGMA database_list', params: [] }
}
