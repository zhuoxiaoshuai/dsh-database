import type { Dialect } from './workbench.ts'
import { clientWorkspaceDescriptor } from './data-sources/registry.ts'

/** 旧草稿把解析失败写进简介。它不是 SQL 说明，成功解析后要覆盖掉。 */
export const UNPARSED_TEMPLATE_SUMMARY = '未能完整解析语句结构，仅按原文保存，不会自动合并到已有模板。'

// 去除前导注释（-- 行注释 / # MySQL 行注释 / /* 块注释 */），用于语句类型预判。
// 未闭合的块注释会原样返回，由 host 侧解析器报语法错误。
export function isExplainSql(text: string): boolean {
  return /^explain\b/i.test(stripLeadingComments(text))
}

/** 包装为方言 EXPLAIN；已是 EXPLAIN 则原样返回（去掉末尾分号）。 */
export function wrapExplainSql(dialect: Dialect, sql: string): string {
  const source = clientWorkspaceDescriptor(dialect)
  if (source.family !== 'sql') throw new Error('此数据源不支持 SQL EXPLAIN。')
  const trimmed = sql.trim().replace(/;\s*$/, '')
  if (isExplainSql(trimmed)) return trimmed
  return `${source.explainPrefix} ${trimmed}`
}

/** 去掉最外层 EXPLAIN 前缀，用于判断内层语句类型。 */
export function unwrapExplainSql(sql: string): string {
  let rest = stripLeadingComments(sql.trim().replace(/;\s*$/, ''))
  const plan = rest.match(/^explain\s+plan\s+for\s+([\s\S]+)$/i)
  if (plan) return plan[1].trim()
  const plain = rest.match(/^explain\s+(?:format\s*=\s*\w+\s+)?([\s\S]+)$/i)
  if (plain) return plain[1].trim()
  return rest
}

export function stripLeadingComments(text: string): string {
  let rest = text
  for (;;) {
    const next = rest.replace(/^(?:\s+|--[^\n]*|#[^\n]*|\/\*[\s\S]*?\*\/)/, '')
    if (next === rest) return next
    rest = next
  }
}

/** 有内容则换行追加，否则直接返回新文本的 trim；两端空白独立处理。 */
export function appendSqlText(existing: string, next: string): string {
  const trimmed = next.trim()
  return existing.trim() ? `${existing.replace(/\s+$/, '')}\n${trimmed}` : trimmed
}

export function classifyManualSql(sql: string): import('./sql-batch.ts').SqlStatementKind {
  const probe = stripLeadingComments(sql)
  if (/^explain\b/i.test(probe)) return 'explain'
  if (/^show\b/i.test(probe)) return 'show'
  if (/^(with\b[\s\S]*\bselect\b|select\b)/i.test(probe)) return 'select'
  if (/^insert\b/i.test(probe)) return 'insert'
  if (/^update\b/i.test(probe)) return 'update'
  if (/^delete\b/i.test(probe)) return 'delete'
  return 'other'
}
