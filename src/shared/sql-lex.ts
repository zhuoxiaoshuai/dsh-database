import type { Dialect } from './workbench.ts'
import { dialectCapabilities } from './dialect-capabilities.ts'
import { stripLeadingComments } from './sql-text.ts'

type SqlRegionKind = 'comment' | 'string' | 'quotedIdent'

function skipQQuote(sql: string, start: number): { index: number; skipped: boolean } {
  const q = sql[start]
  if ((q !== 'q' && q !== 'Q') || sql[start + 1] !== "'") return { index: start, skipped: false }
  const opener = sql[start + 2]
  if (!opener) return { index: sql.length, skipped: true }
  const closer = opener === '[' ? ']' : opener === '{' ? '}' : opener === '(' ? ')' : opener === '<' ? '>' : opener
  let i = start + 3
  while (i < sql.length) {
    if (sql[i] === closer && sql[i + 1] === "'") return { index: i + 2, skipped: true }
    i += 1
  }
  return { index: sql.length, skipped: true }
}

/**
 * 识别 PostgreSQL dollar-quote 定界符：`$$` 或 `$tag$`（tag 不以数字开头）。
 * 返回定界符本身；`$1` 这类位置绑定返回 null，不能被当成函数体。
 */
function dollarDelimiter(sql: string, start: number): string | null {
  let i = start + 1
  while (i < sql.length) {
    const char = sql[i]
    if (char === '$') return sql.slice(start, i + 1)
    if (!/[A-Za-z0-9_]/.test(char)) return null
    if (i === start + 1 && /[0-9]/.test(char)) return null
    i += 1
  }
  return null
}

/** 词法扫描只需要这几个开关；独立出来是为了让方括号/dollar-quote 能被直接单测。 */
export type LexProfile = {
  doubleDashNeedsSpace: boolean
  supportsHashComment: boolean
  supportsQQuote: boolean
  supportsDollarQuote?: boolean
  identifierQuote: string
  /** 字符串内反斜杠转义（MySQL 系）。 */
  backslashEscapes: boolean
}

export function lexProfileOf(dialect: Dialect): LexProfile {
  const source = dialectCapabilities(dialect)
  return {
    doubleDashNeedsSpace: source.doubleDashNeedsSpace,
    supportsHashComment: source.supportsHashComment,
    supportsQQuote: source.supportsQQuote,
    supportsDollarQuote: source.supportsDollarQuote === true,
    identifierQuote: source.identifierQuote,
    // SQLite 复用 mysql 格式化器，但其字符串不使用反斜杠转义；只有 MySQL 系需要开启。
    backslashEscapes: dialect === 'mysql' || dialect === 'oceanbase-mysql',
  }
}

export function skipRegion(sql: string, start: number, dialect: Dialect = 'mysql'): { index: number; kind: SqlRegionKind | null; closed: boolean } {
  return scanRegion(sql, start, lexProfileOf(dialect))
}

export function scanRegion(sql: string, start: number, source: LexProfile): { index: number; kind: SqlRegionKind | null; closed: boolean } {
  let i = start
  if (sql.startsWith('--', i)) {
    if (!source.doubleDashNeedsSpace || i + 2 >= sql.length || /\s/.test(sql[i + 2])) {
      const end = sql.indexOf('\n', i)
      return { index: end === -1 ? sql.length : end + 1, kind: 'comment', closed: end !== -1 }
    }
  }
  if (source.supportsHashComment && sql[i] === '#') {
    const end = sql.indexOf('\n', i)
    return { index: end === -1 ? sql.length : end + 1, kind: 'comment', closed: end !== -1 }
  }
  if (sql.startsWith('/*', i)) {
    const end = sql.indexOf('*/', i + 2)
    return { index: end === -1 ? sql.length : end + 2, kind: 'comment', closed: end !== -1 }
  }
  if (source.supportsQQuote) {
    const quoted = skipQQuote(sql, i)
    if (quoted.skipped) return { index: quoted.index, kind: 'string', closed: quoted.index < sql.length }
  }
  if (source.supportsDollarQuote && sql[i] === '$') {
    const delimiter = dollarDelimiter(sql, i)
    if (delimiter) {
      const end = sql.indexOf(delimiter, i + delimiter.length)
      return end === -1
        ? { index: sql.length, kind: 'string', closed: false }
        : { index: end + delimiter.length, kind: 'string', closed: true }
    }
  }
  if (source.identifierQuote === '[]' && sql[i] === '[') {
    let cursor = i + 1
    while (cursor < sql.length) {
      if (sql[cursor] !== ']') { cursor += 1; continue }
      if (sql[cursor + 1] === ']') { cursor += 2; continue }
      return { index: cursor + 1, kind: 'quotedIdent', closed: true }
    }
    return { index: sql.length, kind: 'quotedIdent', closed: false }
  }
  const quote = sql[i]
  if (quote === "'" || quote === '"' || quote === '`') {
    const identQuote = source.identifierQuote
    const kind: SqlRegionKind = quote === "'" || quote !== identQuote ? 'string' : 'quotedIdent'
    i += 1
    while (i < sql.length) {
      if (source.backslashEscapes && kind === 'string' && sql[i] === '\\' && quote !== '`') { i += 2; continue }
      if (sql[i] === quote) {
        if (sql[i + 1] === quote) { i += 2; continue }
        return { index: i + 1, kind, closed: true }
      }
      i += 1
    }
    return { index: sql.length, kind, closed: false }
  }
  return { index: start, kind: null, closed: true }
}

function skip(sql: string, start: number, dialect: Dialect = 'mysql'): { index: number; skipped: boolean } {
  const region = skipRegion(sql, start, dialect)
  return { index: region.index, skipped: region.kind !== null }
}

export function isInsideCommentOrLiteral(sql: string, offset: number, dialect: Dialect = 'mysql'): boolean {
  const point = Math.max(0, Math.min(offset, sql.length))
  let i = 0
  while (i < sql.length) {
    const region = skipRegion(sql, i, dialect)
    if (region.kind === null) { i += 1; continue }
    if (region.kind !== 'quotedIdent' && point > i && (point < region.index || !region.closed)) return true
    i = Math.max(region.index, i + 1)
  }
  return false
}

export type StatementRange = { start: number; end: number; sql: string }

export function enumerateStatements(sql: string, dialect: Dialect = 'mysql'): StatementRange[] {
  const ranges: StatementRange[] = []
  let start = 0, i = 0
  while (i < sql.length) {
    const skipped = skip(sql, i, dialect)
    if (skipped.skipped) { i = skipped.index; continue }
    if (sql[i] === ';') {
      ranges.push({ start, end: i, sql: sql.slice(start, i) })
      start = i + 1
    }
    i += 1
  }
  ranges.push({ start, end: sql.length, sql: sql.slice(start) })
  return ranges
}

export function locateStatement(sql: string, offset: number, dialect: Dialect = 'mysql'): StatementRange {
  const ranges = enumerateStatements(sql, dialect)
  const point = Math.max(0, Math.min(offset, sql.length))
  return ranges.find(range => point >= range.start && point <= range.end) || ranges.at(-1) || { start: 0, end: sql.length, sql }
}

function leadKind(sql: string): string {
  return stripLeadingComments(sql).trim()
}

/**
 * Split a script into the statements the Host policy authorizes.
 *
 * Reuses `enumerateStatements`'s dialect-aware region scan (`--` only opens a
 * comment where the dialect requires it, `#` is dialect-specific, backslash
 * escapes apply inside quoted regions, Oracle q-quotes), so authorization and
 * execution see the same boundaries as dialect parsing. Comment-only segments
 * are dropped and leading comments stay attached.
 */
export function splitStatements(sql: string, dialect: Dialect = 'mysql'): string[] {
  const parts: string[] = []
  for (const range of enumerateStatements(String(sql || ''), dialect)) {
    const part = range.sql.trim().replace(/;\s*$/, '')
    if (part && leadKind(part)) parts.push(part)
  }
  return parts
}
