import type { Dialect } from './workbench.ts'
import { clientWorkspaceDescriptor } from './data-sources/registry.ts'
import { skipRegion } from './sql-lex.ts'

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

const READ_ONLY_HEAD = /^\s*(?:\(\s*)?(select|show|describe|desc|explain|help|values|table|pragma)\b/i
// select 家族里真正会写盘/加锁的形态：INTO OUTFILE/DUMPFILE、FOR UPDATE/SHARE。
// SQLite 的 PRAGMA 读也是只读；带赋值或会写统计/页的形态按写入处理。
const READ_ONLY_ESCAPES = /\binto\s+(?:out|dump)file\b|\bfor\s+(?:update|share)\b|\bpragma\s+[\w."`[\]]+\s*=|\bpragma\s+(?:optimize|incremental_vacuum|wal_checkpoint)\b/i
// PostgreSQL / SQL Server 的 SELECT ... INTO <表> 会建表并写入数据；MySQL 的 INTO @var 是赋值，不在此列。
const SELECT_INTO_TABLE = /\binto\s+(?:temp(?:orary)?\s+)?(?![@'"])[\w"`[]/i

/**
 * 只读锁专用的前导注释剥离：`/*!` / `/*M!` 是会被数据库执行的版本注释，
 * 不能像普通注释那样丢掉，否则「版本注释里藏 UPDATE + 后面跟 SELECT」会被误判为只读。
 */
function leadingSqlText(sql: string): string {
  let rest = sql.trim()
  while (rest) {
    if (rest.startsWith('--') || rest.startsWith('#')) {
      const eol = rest.search(/\r?\n/)
      if (eol < 0) return ''
      rest = rest.slice(eol).trim()
      continue
    }
    if (rest.startsWith('/*') && !rest.startsWith('/*!') && !rest.startsWith('/*M!')) {
      const end = rest.indexOf('*/')
      if (end < 0) return rest
      rest = rest.slice(end + 2).trim()
      continue
    }
    break
  }
  return rest
}

/** 剥离 EXPLAIN 前缀：不含则返回 undefined；保留内部语句（可能为空串）。 */
function stripExplainPrefix(sql: string): string | undefined {
  if (!/^explain\b/i.test(sql)) return undefined
  let rest = sql.replace(/^explain\b/i, '').trimStart()
  // Oracle：EXPLAIN PLAN FOR ...
  rest = rest.replace(/^plan\s+for\b/i, '').trimStart()
  if (rest.startsWith('(')) {
    // PostgreSQL：EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ...
    let depth = 0, index = 0
    for (; index < rest.length; index += 1) {
      if (rest[index] === '(') depth += 1
      else if (rest[index] === ')') {
        depth -= 1
        if (depth === 0) { index += 1; break }
      }
    }
    if (depth !== 0) return ''
    return rest.slice(index).trimStart()
  }
  // EXPLAIN [ANALYZE|VERBOSE]... [FORMAT=JSON] <statement>
  for (;;) {
    const option = rest.match(/^(?:analyze|analyse|verbose)\b\s*/i) || rest.match(/^format\s*=?\s*[^\s,)]+\s*/i)
    if (!option) break
    rest = rest.slice(option[0].length)
  }
  return rest.trimStart()
}

/** 顶层分号后仍有非空白/非注释内容即为多语句；字符串、引用标识符与注释由方言扫描跳过。 */
function hasAdditionalStatement(sql: string, dialect: Dialect): boolean {
  let sawSemicolon = false
  for (let index = 0; index < sql.length; index += 1) {
    // `/*!` / `/*M!` 版本注释会被数据库执行，按写入处理。
    if (sql.startsWith('/*!', index) || sql.startsWith('/*M!', index)) return true
    const region = skipRegion(sql, index, dialect)
    if (region.kind !== null) { index = Math.max(region.index, index + 1) - 1; continue }
    if (sql[index] === ';') { sawSemicolon = true; continue }
    if (sawSemicolon && !/\s/.test(sql[index])) return true
  }
  return false
}

function statementWrites(text: string, dialect: Dialect, depth: number): boolean {
  const head = leadingSqlText(text)
  if (!head) return true
  const inner = stripExplainPrefix(head)
  if (inner !== undefined) {
    // EXPLAIN 本身不写，但 ANALYZE 会真实执行内部语句；递归判断内层。
    if (depth >= 3) return true
    return statementWrites(inner, dialect, depth + 1)
  }
  if (!READ_ONLY_HEAD.test(head)) return true
  if (READ_ONLY_ESCAPES.test(head)) return true
  if ((dialect === 'postgresql' || dialect === 'sqlserver') && SELECT_INTO_TABLE.test(head)) return true
  return hasAdditionalStatement(text, dialect)
}

/** 只读锁判定：只有明确的单条只读语句才算读，其余（含多语句/ANALYZE）一律按写入处理。 */
export function sqlTextWrites(text: string, dialect: Dialect = 'mysql'): boolean {
  return statementWrites(String(text ?? ''), dialect, 0)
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
