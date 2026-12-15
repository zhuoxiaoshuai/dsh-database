import type { Dialect } from './workbench.ts'
import { skipRegion } from './sql-lex.ts'
import { prepareSqlFormat } from './sql-format.ts'
import { format } from 'sql-formatter'
import { dialectCapabilities } from './dialect-capabilities.ts'

function executableComment(text: string): boolean { return /^\/\*(?:!|\+|M!)/.test(text) }

function protectedRegions(sql: string, dialect: Dialect): string {
  const regions: [string, string][] = []
  for (let i = 0; i < sql.length;) {
    const region = skipRegion(sql, i, dialect)
    if (region.kind === 'comment' && sql.startsWith('/*', i) && !region.closed) throw new Error('SQL 块注释未闭合。')
    if (!region.kind) { i++; continue }
    const text = sql.slice(i, region.index)
    if (region.kind !== 'comment' || executableComment(text)) regions.push([region.kind, text])
    i = Math.max(i + 1, region.index)
  }
  return JSON.stringify(regions)
}

/** Drop ordinary comments; preserve literals, identifiers and executable comments verbatim. */
export function stripSqlComments(sql: string, dialect: Dialect): string {
  let out = ''
  for (let i = 0; i < sql.length;) {
    const region = skipRegion(sql, i, dialect)
    if (region.kind === 'comment' && !executableComment(sql.slice(i))) {
      out += sql.slice(i, region.index).includes('\n') ? '\n' : ' '
      i = Math.max(region.index, i + 1)
      continue
    }
    if (region.kind !== null) {
      out += sql.slice(i, region.index)
      i = Math.max(region.index, i + 1)
      continue
    }
    out += sql[i]
    i += 1
  }
  return out.trim()
}

export function sqlExecutableCore(sql: string, dialect: Dialect): string {
  return format(stripSqlComments(sql, dialect), {
    language: dialectCapabilities(dialect).formatterLanguage,
    keywordCase: 'upper', identifierCase: 'preserve', functionCase: 'preserve', dataTypeCase: 'preserve',
  }).trim()
}

/** Only ordinary comments and formatting may differ; uncertain syntax fails closed. */
export function sameSqlExperience(original: string, next: string, dialect: Dialect): boolean {
  if (!original.trim() || !next.trim()) return false
  try {
    if (protectedRegions(original, dialect) !== protectedRegions(next, dialect)) return false
    const left = stripSqlComments(original, dialect), right = stripSqlComments(next, dialect)
    if (left === right) return true
    return sqlExecutableCore(left, dialect) === sqlExecutableCore(right, dialect)
  }
  catch { return false }
}

export function formatSqlExperience(sql: string, dialect: Dialect): string {
  try {
    const formatted = prepareSqlFormat(sql, dialect).text
    return sameSqlExperience(sql, formatted, dialect) ? formatted : sql
  } catch {
    return sql
  }
}
