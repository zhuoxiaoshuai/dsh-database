import type { RedactionAction, RedactionRule } from '../shared/redaction.ts'
// 类型定义已下沉到共享层，这里仅 re-export，保持既有引用可用。
export type { RedactionAction, RedactionRule } from '../shared/redaction.ts'

/** 词法关键字：不当作列名候选；常见列名（type/status/value/name/key 等）不列入。 */
const SQL_KEYWORDS = new Set([
  'SELECT', 'FROM', 'WHERE', 'GROUP', 'BY', 'ORDER', 'HAVING', 'LIMIT', 'OFFSET', 'FETCH', 'FIRST', 'NEXT',
  'ROWS', 'ROW', 'ONLY', 'AS', 'DISTINCT', 'ALL', 'CASE', 'WHEN', 'THEN', 'ELSE', 'END', 'AND', 'OR', 'NOT',
  'NULL', 'IS', 'IN', 'LIKE', 'BETWEEN', 'EXISTS', 'JOIN', 'LEFT', 'RIGHT', 'INNER', 'OUTER', 'FULL', 'CROSS',
  'ON', 'UNION', 'INTERSECT', 'EXCEPT', 'MINUS', 'ASC', 'DESC', 'OVER', 'PARTITION', 'CAST', 'INTERVAL',
  'TRUE', 'FALSE', 'TOP', 'INTO', 'VALUES', 'WITH', 'RECURSIVE', 'FOR', 'OF', 'LATERAL', 'USING', 'NATURAL',
  'WINDOW', 'QUALIFY', 'ESCAPE', 'COLLATE', 'NULLS', 'LAST', 'SYSDATE', 'SYSTIMESTAMP',
])

function isIdentStart(ch: string): boolean {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_'
}

function isIdentPart(ch: string): boolean {
  return isIdentStart(ch) || (ch >= '0' && ch <= '9') || ch === '$' || ch === '#'
}

/**
 * 跳过注释 / 单引号字面量 / 引号标识符；返回越过后的下标，不是这些起始时返回 undefined。
 * 命中引号标识符（双引号、反引号、方括号）时把内容交给 onQuoted。
 */
function skipNonCode(text: string, index: number, onQuoted?: (name: string) => void): number | undefined {
  const ch = text[index]
  if (ch === '-' && text[index + 1] === '-') {
    const end = text.indexOf('\n', index + 2)
    return end === -1 ? text.length : end + 1
  }
  if (ch === '#') {
    const end = text.indexOf('\n', index + 1)
    return end === -1 ? text.length : end + 1
  }
  if (ch === '/' && text[index + 1] === '*') {
    const end = text.indexOf('*/', index + 2)
    return end === -1 ? text.length : end + 2
  }
  if (ch === "'") {
    let i = index + 1
    while (i < text.length) {
      if (text[i] === '\\') { i += 2; continue }
      if (text[i] === "'") {
        if (text[i + 1] === "'") { i += 2; continue }
        return i + 1
      }
      i += 1
    }
    return text.length
  }
  if (ch === '"' || ch === '`') {
    let i = index + 1
    let value = ''
    while (i < text.length) {
      if (text[i] === ch) {
        if (text[i + 1] === ch) { value += ch; i += 2; continue }
        onQuoted?.(value)
        return i + 1
      }
      value += text[i]
      i += 1
    }
    onQuoted?.(value)
    return text.length
  }
  if (ch === '[') {
    const end = text.indexOf(']', index + 1)
    if (end === -1) { onQuoted?.(text.slice(index + 1)); return text.length }
    onQuoted?.(text.slice(index + 1, end))
    return end + 1
  }
  return undefined
}

/** 提取样本里的标识符候选：去重、跳过字符串字面量、注释、SQL 关键字与紧跟括号的函数名。 */
function collectIdentifiers(text: string): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const push = (name: string) => {
    const token = name.trim()
    if (token === '' || SQL_KEYWORDS.has(token.toUpperCase())) return
    const key = token.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    out.push(token)
  }
  let i = 0
  while (i < text.length) {
    const skipped = skipNonCode(text, i, push)
    if (skipped !== undefined) { i = skipped; continue }
    const ch = text[i]!
    if (isIdentStart(ch)) {
      let j = i + 1
      while (j < text.length && isIdentPart(text[j]!)) j += 1
      const word = text.slice(i, j)
      // 函数名（后面紧跟左括号）不是列名：COUNT(*)、NVL(a, b)、CAST(...)。
      let k = j
      while (k < text.length && /\s/.test(text[k]!)) k += 1
      if (text[k] !== '(') push(word)
      i = j
      continue
    }
    i += 1
  }
  return out
}

/** 去掉注释，仅用于判断选中项是不是裸的 `*` / `t.*`。 */
function stripComments(text: string): string {
  let out = ''
  let i = 0
  while (i < text.length) {
    const ch = text[i]
    if (ch === '-' && text[i + 1] === '-') {
      const end = text.indexOf('\n', i + 2)
      i = end === -1 ? text.length : end + 1
      continue
    }
    if (ch === '#') {
      const end = text.indexOf('\n', i + 1)
      i = end === -1 ? text.length : end + 1
      continue
    }
    if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2)
      i = end === -1 ? text.length : end + 2
      out += ' '
      continue
    }
    out += ch
    i += 1
  }
  return out
}

interface QueryShape {
  listStart: number
  listEnd: number
  hasSubquery: boolean
  hasUnion: boolean
}

/** 定位顶层 SELECT 列表的区间，并记录是否存在子查询 / UNION。 */
function queryShapeOf(sql: string): QueryShape | undefined {
  let depth = 0
  let selectStart: number | undefined
  let selectEnd: number | undefined
  let hasSubquery = false
  let hasUnion = false
  let i = 0
  while (i < sql.length) {
    const skipped = skipNonCode(sql, i)
    if (skipped !== undefined) { i = skipped; continue }
    const ch = sql[i]!
    if (ch === '(') { depth += 1; i += 1; continue }
    if (ch === ')') { if (depth > 0) depth -= 1; i += 1; continue }
    if (isIdentStart(ch)) {
      let j = i + 1
      while (j < sql.length && isIdentPart(sql[j]!)) j += 1
      const word = sql.slice(i, j).toUpperCase()
      if (word === 'UNION') hasUnion = true
      if (word === 'SELECT') {
        if (depth === 0) { if (selectStart === undefined) selectStart = j }
        else hasSubquery = true
      } else if (word === 'FROM' && depth === 0 && selectStart !== undefined && selectEnd === undefined) {
        selectEnd = i
      }
      i = j
      continue
    }
    i += 1
  }
  if (selectStart === undefined) return undefined
  return { listStart: selectStart, listEnd: selectEnd ?? sql.length, hasSubquery, hasUnion }
}

/** 剥离选中列表开头的 DISTINCT / ALL / TOP n（SQL Server）。 */
function trimSelectModifiers(list: string): string {
  let text = list
  for (;;) {
    const plain = /^\s*(?:distinct|all)\b/i.exec(text)
    if (plain) { text = text.slice(plain[0].length); continue }
    const top = /^\s*top\s*(?:\(\s*\d+\s*\)|\d+)/i.exec(text)
    if (top) { text = text.slice(top[0].length); continue }
    return text
  }
}

/** 按顶层逗号切分 SELECT 列表（跳过括号、字符串、注释和引号标识符内部的逗号）。 */
function splitSelectItems(list: string): string[] {
  const items: string[] = []
  let start = 0
  let depth = 0
  let i = 0
  while (i < list.length) {
    const skipped = skipNonCode(list, i)
    if (skipped !== undefined) { i = skipped; continue }
    const ch = list[i]!
    if (ch === '(') depth += 1
    else if (ch === ')') { if (depth > 0) depth -= 1 }
    else if (ch === ',' && depth === 0) { items.push(list.slice(start, i)); start = i + 1 }
    i += 1
  }
  items.push(list.slice(start))
  return items.map(item => item.trim())
}

const STAR_ITEM = /^(?:(?:"[^"]*"|`[^`]*`|\[[^\]]*\]|[A-Za-z_][A-Za-z0-9_$#]*)\s*\.\s*)?\*$/

/** 收集所有括号内 SELECT（派生表 / CTE / WHERE 子查询）选中项的标识符。 */
function nestedSelectTokens(sql: string): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const pushAll = (values: readonly string[]) => {
    for (const value of values) {
      const key = value.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      out.push(value)
    }
  }
  const visit = (text: string) => {
    let i = 0
    while (i < text.length) {
      const skipped = skipNonCode(text, i)
      if (skipped !== undefined) { i = skipped; continue }
      if (text[i] === '(') {
        let depth = 1
        let j = i + 1
        while (j < text.length && depth > 0) {
          const innerSkip = skipNonCode(text, j)
          if (innerSkip !== undefined) { j = innerSkip; continue }
          if (text[j] === '(') depth += 1
          else if (text[j] === ')') depth -= 1
          j += 1
        }
        const inner = text.slice(i + 1, depth === 0 ? j - 1 : text.length)
        const innerShape = queryShapeOf(inner)
        if (innerShape !== undefined) {
          for (const item of splitSelectItems(trimSelectModifiers(inner.slice(innerShape.listStart, innerShape.listEnd)))) {
            pushAll(collectIdentifiers(item))
          }
        }
        visit(inner)
        i = j
        continue
      }
      i += 1
    }
  }
  visit(sql)
  return out
}

/**
 * 结果列 → 源列候选 token 的映射；无法可靠映射时返回 undefined（调用方按全列 omit 处理）。
 *
 * 不追求完整 SQL 解析：只认顶层 SELECT 列表，足以覆盖 COUNT(*)、别名、多表 JOIN、子查询；
 * 子查询/CTE 的选中项标识符并进相关列候选，防止派生表别名藏住源列；
 * 拿不准的结构（UNION、星号与显式列混用、列数不一致）继续 fail-closed。
 */
export function selectListSources(sql: string, columnCount: number): readonly (readonly string[])[] | undefined {
  const shape = queryShapeOf(sql)
  if (shape === undefined || shape.hasUnion || columnCount <= 0) return undefined
  const items = splitSelectItems(trimSelectModifiers(sql.slice(shape.listStart, shape.listEnd)))
  if (items.length === 0) return undefined
  const stars = items.filter(item => STAR_ITEM.test(stripComments(item).trim())).length
  // 全为 * / t.* 时结果列名就是源列名：返回空候选，由调用方按结果列名判定。
  if (stars === items.length) return Array.from({ length: columnCount }, () => [])
  if (stars > 0 || items.length !== columnCount) return undefined
  const nested = shape.hasSubquery ? nestedSelectTokens(sql) : []
  return items.map(item => {
    const tokens = collectIdentifiers(item)
    for (const token of nested) {
      if (!tokens.some(existing => existing.toLowerCase() === token.toLowerCase())) tokens.push(token)
    }
    return tokens
  })
}

export function maskCell(value: string | null): { masked: true; type: string; length?: number; empty?: boolean } {
  if (value === null) return { masked: true, type: 'null' }
  return { masked: true, type: 'string', length: value.length, empty: value.length === 0 }
}

const SENSITIVE_COLUMN = /(?:^|[^a-z0-9])(?:password|passwd|pwd|token|secret|api[ _-]?key|credential|authorization|cookie|session[ _-]?key|private[ _-]?key)(?:$|[^a-z0-9])/i
const SENSITIVE_VALUE = [
  /\bBearer\s+[A-Za-z0-9._~+\/-]+=*/i,
  /\b(?:password|passwd|pwd|token|secret|api[_-]?key|access[_-]?key|credential|authorization|session[_-]?id)\s*[:=]\s*\S+/i,
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]+@/i,
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/,
]

function sensitiveColumn(column: string): boolean {
  return SENSITIVE_COLUMN.test(column.replace(/([a-z0-9])([A-Z])/g, '$1 $2'))
}

function sensitiveValue(value: string | null): boolean {
  return value !== null && SENSITIVE_VALUE.some(pattern => pattern.test(value))
}

/** schema/table 标识符大小写不敏感；空值（含纯空白）视为未提供，不参与该级过滤。 */
function nameKey(value: string | undefined): string {
  return value === undefined ? '' : value.trim().toLowerCase()
}

/** 规则匹配的确定性优先级：schema+table+column > table+column > column。 */
function rulePriority(rule: RedactionRule): number {
  if (!nameKey(rule.table)) return 1
  return nameKey(rule.schema) ? 3 : 2
}

/** 同优先级按规则原顺序取第一条：只有更高优先级才替换已选中的规则。 */
function matchRule(rules: RedactionRule[], column: string, input: { schema?: string; tables: string[]; connectionId?: string }): RedactionRule | undefined {
  let matched: RedactionRule | undefined
  let matchedPriority = 0
  for (const rule of rules) {
    if (rule.column.toLowerCase() !== column.toLowerCase()) continue
    // connectionId 是连接标识，保持严格相等；schema/table 是数据库标识符，按大小写不敏感比较。
    if (rule.connectionId && rule.connectionId !== input.connectionId) continue
    const schema = nameKey(rule.schema)
    if (schema && schema !== nameKey(input.schema)) continue
    const table = nameKey(rule.table)
    if (table && !input.tables.some(name => nameKey(name) === table)) continue
    const priority = rulePriority(rule)
    if (priority > matchedPriority) {
      matched = rule
      matchedPriority = priority
    }
  }
  return matched
}

export function redactQueryResult(input: {
  sql: string
  tables: string[]
  schema?: string
  connectionId?: string
  columns: string[]
  binaryColumns?: number[]
  rows: (string | null)[][]
  truncated: boolean
  elapsedMs: number
  executionId: string
  rules?: RedactionRule[]
}): Record<string, unknown> {
  const sources = selectListSources(input.sql, input.columns.length)
  const rules = input.rules || []
  const ruleInput = { schema: input.schema, tables: input.tables, connectionId: input.connectionId }
  const actions = input.columns.map((column, index) => {
    // 映射不了（UNION、混合星号、列数不一致等）：保持全列 omit 的 fail-closed 口径。
    if (sources === undefined) return 'omit' as RedactionAction
    const tokens = sources[index] ?? []
    // Built-in credential protection is a floor: an explicit allow rule cannot bypass it.
    if (sensitiveColumn(column) || tokens.some(token => sensitiveColumn(token)) || input.rows.some(row => sensitiveValue(row[index]))) {
      return 'mask' as RedactionAction
    }
    // 结果列名本身 + 该列可能来自的源列名都参与规则匹配，多命中取最强动作 omit > mask > allow。
    let action: RedactionAction = 'allow'
    for (const name of new Set<string>([column, ...tokens])) {
      const match = matchRule(rules, name, ruleInput)
      if (match === undefined) continue
      if (match.action === 'omit') return 'omit' as RedactionAction
      if (match.action === 'mask') action = 'mask'
    }
    return action
  })
  const cells = input.rows.map(row => row.map((value, i) => {
    const action = actions[i]
    if (action === 'allow') return value
    if (action === 'mask') return maskCell(value)
    return undefined
  }))
  const hasValues = actions.some(action => action !== 'omit')
  return {
    ok: true,
    executionId: input.executionId,
    columns: input.columns,
    ...(input.binaryColumns ? { binaryColumns: input.binaryColumns } : {}),
    rowCount: input.rows.length,
    truncated: input.truncated,
    elapsedMs: input.elapsedMs,
    redaction: actions,
    ...(hasValues ? { rows: cells } : {}),
  }
}
