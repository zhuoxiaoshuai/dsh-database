import type { Dialect } from './workbench.ts'
import { skipRegion } from './sql-lex.ts'
import { stripLeadingComments } from './sql-text.ts'

/**
 * 解析失败时给用户看的一句话诊断（用户 2026-11-23 裁决：只列客户能看懂的原因，
 * 不把解析器的 expected 列表/栈原样抛出来）。
 *
 * 位置（第几条语句、第几行）由 Host 侧的 locateUnparsed 补，这里只负责「哪里不对」。
 */
export type SqlParseIssue = {
  /** 人话原因，例如「有未闭合的括号」。 */
  reason: string
  /** 出错语句序号（1 起）与语句起始行列；定位不到时省略。 */
  statement?: number
  line?: number
  column?: number
}

/** PL/SQL 块、存储过程、CALL：模板分析只覆盖单条 SQL 语句。 */
const NON_SINGLE_STATEMENT = /^(begin\b|declare\b|call\b|create\s+(or\s+replace\s+)?(procedure|function|trigger|package|type)\b)/i

/** 未闭合的引号/块注释：跳过分区后仍不闭合才算，行注释到文末不算错。 */
function unclosedRegion(sql: string, dialect: Dialect): string | undefined {
  let index = 0
  while (index < sql.length) {
    const region = skipRegion(sql, index, dialect)
    if (!region.kind) { index += 1; continue }
    // 行注释没有换行时 skipRegion 也报 closed:false，但它本身就是合法的结尾。
    const block = region.kind === 'comment' && sql.startsWith('/*', index)
    if (!region.closed && block) return '块注释 /* */ 没有闭合'
    if (!region.closed && region.kind !== 'comment') return '有未闭合的引号'
    index = Math.max(region.index, index + 1)
  }
  return undefined
}

/** 括号净差：>0 少右括号，<0 多右括号。 */
function parenGap(sql: string, dialect: Dialect): number {
  let depth = 0
  let index = 0
  while (index < sql.length) {
    const region = skipRegion(sql, index, dialect)
    if (region.kind) { index = Math.max(region.index, index + 1); continue }
    if (sql[index] === '(') depth += 1
    else if (sql[index] === ')') depth -= 1
    index += 1
  }
  return depth
}

/**
 * 把解析失败翻成一条能照着改的线索：
 * 先看语句形态（PL/SQL 块）和字面量/括号是否成对——这些用户一看就知道怎么修；
 * 再退到解析器原话里的两种确定情况；都没有就给一句不误导的兜底。
 */
export function explainSqlParseFailure(message: string | undefined, sql: string, dialect: Dialect = 'mysql'): string {
  const text = String(sql || '')
  const head = stripLeadingComments(text).trim()
  if (!head) return '这里没有可解析的 SQL'
  if (NON_SINGLE_STATEMENT.test(head)) return '这是 PL/SQL 块或存储过程，模板只分析单条 SELECT、INSERT、UPDATE、DELETE'
  const unclosed = unclosedRegion(text, dialect)
  if (unclosed) return unclosed
  const gap = parenGap(text, dialect)
  if (gap > 0) return '有未闭合的括号'
  if (gap < 0) return '多了一个右括号'
  if (message) {
    if (/end of input/i.test(message)) return '语句不完整，末尾少了内容'
    // MySQL（node-sql-parser）：... but "*" found.
    const found = message.match(/but\s+"([^"]{1,24})"\s+found/i)?.[1]
    if (found) return `「${found}」附近的写法解析不了`
    // Oracle（ANTLR）：mismatched input 'FROM' expecting {...} / extraneous input 'WHERE' ...
    const mismatch = message.match(/(?:mismatched|extraneous)\s+input\s+'([^']{1,40})'/i)?.[1]
    if (mismatch && /^<eof>$/i.test(mismatch)) return '语句不完整，末尾少了内容'
    if (mismatch) return `「${mismatch}」附近的写法解析不了`
    if (/no viable alternative/i.test(message)) return '语句前半段的写法解析不了'
  }
  return '这段 SQL 用到了模板分析不支持的写法'
}

/** 界面文案：`第 2 条语句（第 12 行起）有未闭合的括号`；没有位置时只给原因。 */
export function formatSqlParseIssue(issue: SqlParseIssue): string {
  const where = issue.statement
    ? `第 ${issue.statement} 条语句${issue.line ? `（第 ${issue.line} 行起）` : ''}`
    : issue.line ? `第 ${issue.line} 行` : ''
  return where ? `${where}${issue.reason}` : issue.reason
}
