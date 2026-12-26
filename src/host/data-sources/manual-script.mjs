import { lexProfileOf, scanRegion, splitStatements } from '../../shared/sql-lex.ts'
import { stripLeadingComments } from '../../shared/sql-text.ts'

function lexicallyClosed(text, dialect) {
  const profile = lexProfileOf(dialect)
  let index = 0
  while (index < text.length) {
    const region = scanRegion(text, index, profile)
    if (region.kind) {
      if (!region.closed) {
        // 行注释到 EOF 天然闭合；块注释、字符串、引号标识符或 dollar-quote 未闭合必须回退。
        if (region.kind === 'comment' && (text.startsWith('--', index) || text.startsWith('#', index))) {
          index = region.index
          continue
        }
        return false
      }
      index = Math.max(region.index, index + 1)
      continue
    }
    index += 1
  }
  return true
}

function wholeScript(source, fallback) {
  return { statements: [source], fallback }
}

/** MySQL / OceanBase MySQL：只拆词法上闭合的普通脚本；复杂结构整段回退，由 multipleStatements 原样执行。 */
export function splitMysqlManualScript(text, dialect = 'mysql') {
  const source = String(text ?? '')
  if (!source.trim()) return { statements: [], fallback: false }
  if (!lexicallyClosed(source, dialect)) return wholeScript(source, true)
  if (/^\s*DELIMITER(?:\s|$)/im.test(source) || /\/\*(?:!|M!)/i.test(source)) return wholeScript(source, true)
  const parts = splitStatements(source, dialect)
  if (!parts.length) return { statements: [source], fallback: false }
  const complex = parts.some(part => {
    const lead = stripLeadingComments(part).trim()
    if (/^DO\b/i.test(lead)) return true
    if (/^BEGIN\b/i.test(lead) && !/^BEGIN(?:\s+WORK)?\s*$/i.test(lead)) return true
    return /\bCREATE\b[\s\S]*?\b(?:PROCEDURE|FUNCTION|TRIGGER|EVENT)\b/i.test(lead)
  })
  return complex ? wholeScript(source, true) : { statements: parts, fallback: false }
}

/** PostgreSQL：dollar-quote / 引号 / 注释由词法跳过；SQL 标准复合体与 COPY STDIN 整段回退。 */
export function splitPostgresManualScript(text) {
  const source = String(text ?? '')
  if (!source.trim()) return { statements: [], fallback: false }
  if (!lexicallyClosed(source, 'postgresql')) return wholeScript(source, true)
  if (/\bBEGIN\s+ATOMIC\b/i.test(source) || /\bCOPY\b[\s\S]*?\bFROM\s+STDIN\b/i.test(source)) return wholeScript(source, true)
  const parts = splitStatements(source, 'postgresql')
  if (!parts.length) return { statements: [source], fallback: false }
  return { statements: parts, fallback: false }
}