import { SQL_FIELD_MAX_LENGTH } from '../shared/limits.ts'
import type { SqlParseIssue } from '../shared/sql-parse-issue.ts'
import { explainSqlParseFailure } from '../shared/sql-parse-issue.ts'
import { skipRegion } from '../shared/sql-lex.ts'
import { classify, riskOf, unique, type TemplateRisk } from './data-sources/template-common.ts'
import { parseTemplate as parseMysql } from './data-sources/mysql/template-parser.ts'
import { collectOracleTemplateAst } from './data-sources/oracle/template-ast.ts'
import { splitStatements } from './query-policy.mjs'
import type { SqlDataSourceId } from '../shared/data-sources/types.ts'
export type { TemplateRisk } from './data-sources/template-common.ts'

export type DialectKind = SqlDataSourceId

export type TemplateFeatures = {
  operation: string
  tables: string[]
  columns: string[]
  conditionColumns: string[]
  joins: string[]
  aggregates: string[]
  groupBy: string[]
  orderBy: string[]
  risk: TemplateRisk
  parseOk: boolean
}

export type ParsedTemplateFeatures = Omit<TemplateFeatures, 'risk' | 'parseOk'>

/** 解析器交回的失败：只带原话，翻人话由 shared/sql-parse-issue 统一做。 */
export type TemplateParseFailure = { failed: true; message?: string }
export type TemplateParseResult = ParsedTemplateFeatures | TemplateParseFailure

export type NormalizedTemplate = {
  originalSql: string
  normalizedSql: string
  fingerprint: string
  features: TemplateFeatures
  suggestedTitle: string
  suggestedTags: string[]
  suggestedSummary: string
  /** 未能解析的语句片段（截断），用于界面提示；全部解析成功时不存在。 */
  unparsed?: string[]
  /** 未解析时给用户的一句话原因（只有原因，位置由 Host 侧定位后补）。 */
  parseIssue?: SqlParseIssue
}

function clip(sql: string): string {
  return sql.trim().slice(0, SQL_FIELD_MAX_LENGTH)
}

const KEYWORDS = new Set([
  'select', 'from', 'where', 'and', 'or', 'not', 'null', 'is', 'in', 'like', 'between', 'exists', 'as', 'distinct', 'all',
  'join', 'left', 'right', 'inner', 'outer', 'full', 'cross', 'on', 'using', 'group', 'by', 'order', 'having', 'asc', 'desc',
  'limit', 'offset', 'union', 'intersect', 'minus', 'except', 'with', 'case', 'when', 'then', 'else', 'end',
  'insert', 'into', 'values', 'update', 'set', 'delete', 'create', 'alter', 'drop', 'truncate', 'table', 'view', 'index',
  'merge', 'matched', 'returning', 'for', 'fetch', 'first', 'next', 'rows', 'only', 'start', 'connect', 'prior',
  'show', 'explain', 'describe', 'desc', 'use', 'replace', 'dual',
])
const TWO_CHAR_OPERATORS = new Set(['>=', '<=', '<>', '!=', '||', '::', '->', '=>', ':=', '&&', '<<', '>>'])
const NO_SPACE_BEFORE = new Set([',', ')', ';', '.', ']'])
const NO_SPACE_AFTER = new Set(['(', '.', '['])
const UNPARSED_SNIPPET_MAX_LENGTH = 40

function isExecutableComment(sql: string, index: number): boolean {
  return sql.startsWith('/*!', index) || sql.startsWith('/*+', index) || sql.startsWith('/*M!', index)
}

function joinTokens(tokens: string[]): string {
  let out = ''
  let prev = ''
  for (const token of tokens) {
    if (!prev) out = token
    else if (NO_SPACE_BEFORE.has(token) || NO_SPACE_AFTER.has(prev)) out += token
    else out += ` ${token}`
    prev = token
  }
  return out
}

/**
 * 规范化 SQL，用于"相同"判定：同样的语义必须得到同样的字符串，且不合并不同语义。
 * 规则：去普通注释（保留 /*!、/*+、/*M! 可执行注释）；空白折叠为单空格；运算符两侧统一空格；
 * 去结尾分号；关键字大写；Oracle 非引号标识符大写（引号标识符保留原样）；字面量与绑定变量占位；
 * 不去 schema 前缀（不同 schema 可能是不同对象）。
 */
export function canonicalSqlExperience(sql: string, dialect: DialectKind): string {
  const tokens: string[] = []
  const push = (token: string) => { if (token) tokens.push(token) }
  let index = 0
  while (index < sql.length) {
    const char = sql[index]
    // MyBatis #{...} 绑定：必须先于 MySQL 的 # 注释识别，否则不同参数会被当成注释后误判相同。
    if (char === '#' && sql[index + 1] === '{') {
      const end = sql.indexOf('}', index + 2)
      push(':v')
      index = end === -1 ? sql.length : end + 1
      continue
    }
    const region = skipRegion(sql, index, dialect)
    if (region.kind === 'comment') {
      if (isExecutableComment(sql, index)) push(sql.slice(index, region.index).replace(/\s+/g, ' ').trim())
      index = Math.max(region.index, index + 1)
      continue
    }
    if (region.kind === 'string') { push(':s'); index = region.index; continue }
    if (region.kind === 'quotedIdent') { push(sql.slice(index, region.index)); index = region.index; continue }
    if (/\s/.test(char)) { index += 1; continue }
    if (/[\p{L}_$]/u.test(char)) {
      let end = index + 1
      while (end < sql.length && /[\p{L}\p{N}_$]/u.test(sql[end])) end += 1
      const word = sql.slice(index, end)
      const lower = word.toLowerCase()
      push(KEYWORDS.has(lower) ? word.toUpperCase() : (dialect === 'mysql' || dialect === 'sqlite' ? word : word.toUpperCase()))
      index = end
      continue
    }
    if (char === '0' && /[xX]/.test(sql[index + 1] || '')) {
      let end = index + 2
      while (end < sql.length && /[0-9a-fA-F]/.test(sql[end])) end += 1
      push(':x')
      index = end
      continue
    }
    if (/\d/.test(char) || (char === '.' && /\d/.test(sql[index + 1] || ''))) {
      let end = index + 1
      while (end < sql.length && /[\d.]/.test(sql[end])) end += 1
      push(':n')
      index = end
      continue
    }
    if (char === ':' && sql[index + 1] === ':') { push('::'); index += 2; continue }
    if (char === ':' && /[\p{L}\p{N}_$]/u.test(sql[index + 1] || '')) {
      let end = index + 1
      while (end < sql.length && /[\p{L}\p{N}_$]/u.test(sql[end])) end += 1
      push(':v')
      index = end
      continue
    }
    const pair = sql.slice(index, index + 2)
    if (TWO_CHAR_OPERATORS.has(pair)) { push(pair); index += 2; continue }
    push(char)
    index += 1
  }
  // 结尾分号不影响语义；语句之间的分号保留。
  while (tokens.at(-1) === ';') tokens.pop()
  return joinTokens(tokens)
}

function unparsedSnippet(sql: string): string {
  const text = sql.replace(/\s+/g, ' ').trim()
  return text.length > UNPARSED_SNIPPET_MAX_LENGTH ? `${text.slice(0, UNPARSED_SNIPPET_MAX_LENGTH)}…` : text
}

function fingerprintOf(features: TemplateFeatures, normalizedSql: string): string {
  // 未解析时只能按规范化原文比较；保留标识符大小写，避免把不同表/列当成同一条。
  if (!features.parseOk) return `raw|${normalizedSql}`
  return [
    features.operation,
    `t:${features.tables.join(',')}`,
    `c:${features.columns.join(',')}`,
    `w:${features.conditionColumns.join(',')}`,
    `j:${features.joins.join(',')}`,
    `g:${features.groupBy.join(',')}`,
    `o:${features.orderBy.join(',')}`,
    `a:${features.aggregates.join(',')}`,
  ].join('|')
}

const templateParsers: Record<DialectKind, (sql: string) => Promise<TemplateParseResult>> = {
  mysql: parseMysql,
  'oceanbase-mysql': parseMysql,
  oracle: collectOracleTemplateAst,
  'oceanbase-oracle': collectOracleTemplateAst,
  // SQLite 兼容 MySQL 语法子集，模板特征只用于检索与归类，不参与授权。
  sqlite: parseMysql,
  // SQL Server 的 SELECT/JOIN/WHERE 特征与 MySQL 解析器兼容；方言特有语法解析失败时按未分析呈现。
  sqlserver: parseMysql,
  // PostgreSQL 同样只借通用 SELECT/JOIN/WHERE 特征做检索归类，不参与授权。
  postgresql: parseMysql,
}

function finishDraft(originalSql: string, dialect: DialectKind, parsed: TemplateFeatures | undefined, attempted: boolean, unparsed: string[] = []): NormalizedTemplate {
  if (!originalSql) throw new Error('请输入要保存的 SQL。')
  const operation = parsed?.operation || classify(originalSql)
  const features = parsed || {
    operation,
    tables: [],
    columns: [],
    conditionColumns: [],
    joins: [],
    aggregates: [],
    groupBy: [],
    orderBy: [],
    risk: riskOf(operation),
    parseOk: false,
  }
  const normalizedSql = canonicalSqlExperience(originalSql, dialect)
  const fingerprint = fingerprintOf(features, normalizedSql)
  const tables = features.tables.length ? features.tables.join(', ') : (attempted ? '未解析对象' : '')
  const suggestedTitle = `${features.operation === 'unknown' ? 'SQL' : features.operation.toUpperCase()}${tables ? ` ${tables}` : ''}`.slice(0, 80)
  const suggestedTags = unique([dialect, features.operation, ...features.tables, features.risk]).slice(0, 12)
  const suggestedSummary = features.parseOk
    ? `${features.operation.toUpperCase()}，涉及 ${features.tables.join(', ') || '未列出表'}；条件字段 ${features.conditionColumns.join(', ') || '无'}。`
    : ''
  return {
    originalSql, normalizedSql, fingerprint, features, suggestedTitle, suggestedTags, suggestedSummary,
    ...(unparsed.length ? { unparsed: unparsed.map(unparsedSnippet) } : {}),
  }
}

/** Sync draft used to persist immediately; AST parse can fill features later. */
export function draftSqlExperience(sql: string, dialect: DialectKind): NormalizedTemplate {
  return finishDraft(clip(sql), dialect, undefined, false)
}

function combineParsed(parts: ParsedTemplateFeatures[]): TemplateFeatures {
  if (parts.length === 1) return { ...parts[0], risk: riskOf(parts[0].operation), parseOk: true }
  const operations = unique(parts.map(part => part.operation))
  const operation = operations.length === 1 ? parts[0].operation : 'batch'
  const risks = parts.map(part => riskOf(part.operation))
  const risk: TemplateRisk = risks.includes('ddl') ? 'ddl' : risks.includes('dml') ? 'dml' : risks.includes('unknown') ? 'unknown' : 'readonly'
  return {
    operation,
    tables: unique(parts.flatMap(part => part.tables)),
    columns: unique(parts.flatMap(part => part.columns)),
    conditionColumns: unique(parts.flatMap(part => part.conditionColumns)),
    joins: unique(parts.flatMap(part => part.joins)),
    aggregates: unique(parts.flatMap(part => part.aggregates)),
    groupBy: unique(parts.flatMap(part => part.groupBy)),
    orderBy: unique(parts.flatMap(part => part.orderBy)),
    risk: operations.length === 1 ? riskOf(operation) : risk,
    parseOk: true,
  }
}

export async function normalizeSqlExperience(sql: string, dialect: DialectKind): Promise<NormalizedTemplate> {
  const originalSql = clip(sql)
  if (!originalSql) throw new Error('请输入要保存的 SQL。')
  const parts = splitStatements(originalSql, dialect)
  const statements = parts.length ? parts : [originalSql]
  const parsedParts: ParsedTemplateFeatures[] = []
  const unparsed: string[] = []
  let failure: { message?: string; sql: string } | undefined
  for (const part of statements) {
    const raw = await templateParsers[dialect](part)
    if (raw && !('failed' in raw)) parsedParts.push(raw)
    else {
      unparsed.push(part)
      failure ||= { message: raw && 'failed' in raw ? raw.message : undefined, sql: part }
    }
  }
  // 单条失败只把该条标记为未解析；其余语句的特征仍然保留，相同文本仍可精确合并。
  const parsed = parsedParts.length ? { ...combineParsed(parsedParts), parseOk: unparsed.length === 0 } : undefined
  const draft = finishDraft(originalSql, dialect, parsed, true, unparsed)
  // 只给「哪里不对」，位置由 Host 按语句起点定位，避免两处各算一套行号。
  if (!draft.features.parseOk) draft.parseIssue = { reason: explainSqlParseFailure(failure?.message, failure?.sql || originalSql, dialect) }
  return draft
}
