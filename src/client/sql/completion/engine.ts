import type { Dialect } from '../../../shared/workbench.ts'
import { dialectCapabilities } from '../../../shared/dialect-capabilities.ts'
import { locateStatement, skipRegion, type StatementRange } from '../../../shared/sql-lex.ts'

export { enumerateStatements, isInsideCommentOrLiteral, locateStatement, type StatementRange } from '../../../shared/sql-lex.ts'

const BASE_KEYWORDS = 'SELECT FROM WHERE JOIN LEFT RIGHT INNER OUTER CROSS GROUP ORDER BY HAVING LIMIT OFFSET AND OR NOT IN LIKE BETWEEN IS NULL AS ON DISTINCT UNION INTERSECT EXCEPT MINUS INSERT INTO UPDATE SET DELETE VALUES FETCH FIRST NEXT ROWS ONLY STRAIGHT_JOIN WITH RECURSIVE'.split(' ')
const KEYWORDS = new Set(BASE_KEYWORDS)
const WHERE_KEYWORDS = ['AND', 'OR', 'IN', 'LIKE', 'IS NULL', 'IS NOT NULL', 'BETWEEN', 'NOT']
const TABLE_SLOT_KEYWORDS = new Set(['FROM', 'JOIN', 'INTO', 'UPDATE', 'STRAIGHT_JOIN'])
const JOIN_SLOT_KEYWORDS = new Set(['FROM', 'JOIN', 'STRAIGHT_JOIN'])
const SET_OP_KEYWORDS = new Set(['UNION', 'INTERSECT', 'EXCEPT', 'MINUS'])
const ALIAS_STOP = new Set(['ON', 'WHERE', 'JOIN', 'LEFT', 'RIGHT', 'INNER', 'OUTER', 'CROSS', 'GROUP', 'ORDER', 'HAVING', 'LIMIT', 'OFFSET', 'FETCH', 'SET', 'VALUES', 'UNION', 'SELECT', 'USING', 'FOR', 'NATURAL', 'PARTITION', 'WINDOW', 'PIVOT', 'UNPIVOT', 'START', 'CONNECT', 'LATERAL', 'APPLY', 'MATCH', 'STRAIGHT_JOIN', 'QUALIFY', 'SAMPLE', 'VERSIONS', 'TABLESAMPLE', 'OF', 'SCN', 'INTERSECT', 'EXCEPT', 'MINUS'])
const EXPRESSION_KEYWORDS = ['WHERE', 'ON', 'SET', 'SELECT', 'BY', 'HAVING', 'AND', 'OR', 'NOT', 'LIKE', 'IN', 'BETWEEN', 'DISTINCT', 'IS', 'NULL']

export type TableRef = {
  database?: string
  table: string
  alias?: string
  /** 子查询 / CTE 投影出的列；有值时不再按目录表名取列。 */
  columns?: { name: string; type?: string }[]
  /** `SELECT *` 展开成这些目录表的列。 */
  star?: { database?: string; table: string }[]
}
export type QueryScope = { tables: TableRef[]; aliases: Record<string, string> }
export type CompletionKind = 'table' | 'column' | 'expression' | 'value' | 'keyword'
export type CompletionContext = {
  type: CompletionKind
  qualifier?: string
  schemaQualifier?: string
  allowViews?: boolean
  lastKeyword?: string
}
export type Suggestion = { label: string; insert: string; kind: 'table' | 'column' | 'keyword'; detail?: string; comment?: string; boost: number }
export type CompletionResult = { suggestions: Suggestion[]; pending: string[] }
type CatalogTable = { name: string; kind: 'table' | 'view'; comment?: string }
type CatalogColumn = { name: string; type?: string; comment?: string }
type ProjectionSource = { open: number; close: number; group?: number; explicit?: { name: string }[] }
type ScopedTable = TableRef & { path: number[]; block: number; source?: ProjectionSource }
type CteDef = { name: string; path: number[]; block: number; order: number; open: number; close: number; group?: number; explicit?: { name: string }[]; columns?: { name: string }[]; star?: { database?: string; table: string }[] }
type Token = { type: 'id' | 'kw' | 'dot' | 'punct'; value: string; from: number; to: number }

function unquote(value: string): string {
  if ((value.startsWith('`') && value.endsWith('`')) || (value.startsWith('"') && value.endsWith('"'))) return value.slice(1, -1).replaceAll(value[0] + value[0], value[0])
  return value
}

function sameIdent(left?: string, right?: string): boolean {
  if (!left || !right) return false
  return left.toLowerCase() === right.toLowerCase()
}

function skip(sql: string, start: number, dialect: Dialect = 'mysql'): { index: number; skipped: boolean } {
  const region = skipRegion(sql, start, dialect)
  if (region.kind === 'comment' || region.kind === 'string') return { index: region.index, skipped: true }
  if (region.kind === 'quotedIdent' && !region.closed) return { index: region.index, skipped: true }
  return { index: start, skipped: false }
}

function tokenize(sql: string, dialect: Dialect = 'mysql'): Token[] {
  const tokens: Token[] = []
  let i = 0
  while (i < sql.length) {
    const skipped = skip(sql, i, dialect)
    if (skipped.skipped) { i = skipped.index; continue }
    if (/\s/.test(sql[i])) { i += 1; continue }
    if (sql[i] === '.') { tokens.push({ type: 'dot', value: '.', from: i, to: i + 1 }); i += 1; continue }
    if (/[(),*=<>!]/.test(sql[i])) { tokens.push({ type: 'punct', value: sql[i], from: i, to: i + 1 }); i += 1; continue }
    const ident = sql.slice(i).match(/^(?:`(?:``|[^`])*`|"(?:""|[^"])*"|[\p{L}_][\p{L}\p{N}_$#]*)/u)
    if (ident) {
      const value = ident[0]
      const raw = unquote(value)
      tokens.push({ type: KEYWORDS.has(raw.toUpperCase()) && !value.startsWith('`') && !value.startsWith('"') ? 'kw' : 'id', value: raw, from: i, to: i + value.length })
      i += value.length
      continue
    }
    i += 1
  }
  return tokens
}

function scopeAt(tokens: Token[], offset: number): { path: number[]; blocks: number[] } {
  const stack = [0]
  const blocks = [0]
  let next = 1
  for (const token of tokens) {
    if (token.from >= offset) break
    if (token.type === 'punct' && token.value === '(') {
      stack.push(next++)
      blocks.push(0)
    } else if (token.type === 'punct' && token.value === ')' && stack.length > 1) {
      stack.pop()
      blocks.pop()
    } else if (token.type === 'kw' && SET_OP_KEYWORDS.has(token.value.toUpperCase())) {
      blocks[blocks.length - 1] += 1
    }
  }
  return { path: stack, blocks }
}

function isPathPrefix(path: number[], cursor: number[]): boolean {
  return path.length <= cursor.length && path.every((item, index) => item === cursor[index])
}

function inScopeAt(table: ScopedTable, cursor: { path: number[]; blocks: number[] }): boolean {
  if (!isPathPrefix(table.path, cursor.path)) return false
  return table.block === cursor.blocks[table.path.length - 1]
}

function toScope(items: ScopedTable[]): QueryScope {
  const tables: TableRef[] = []
  const aliases: Record<string, string> = {}
  for (const item of items) {
    const table: TableRef = { database: item.database, table: item.table, alias: item.alias }
    if (item.columns?.length) table.columns = item.columns
    if (item.star?.length) table.star = item.star
    tables.push(table)
    aliases[item.table.toLowerCase()] = item.table
    if (item.alias) aliases[item.alias.toLowerCase()] = item.table
  }
  return { tables, aliases }
}

function matchingParen(tokens: Token[], open: number): number {
  let depth = 0
  for (let index = open; index < tokens.length; index++) {
    if (tokens[index].type === 'punct' && tokens[index].value === '(') depth += 1
    else if (tokens[index].type === 'punct' && tokens[index].value === ')') {
      depth -= 1
      if (depth === 0) return index
    }
  }
  return tokens.length - 1
}

function columnFromItem(item: Token[]): { name?: string; star?: { database?: string; table: string } } | undefined {
  if (!item.length) return undefined
  let depth = 0
  const top: Token[] = []
  for (const token of item) {
    if (token.type === 'punct' && token.value === '(') { depth += 1; continue }
    if (token.type === 'punct' && token.value === ')') { depth -= 1; continue }
    if (depth === 0) top.push(token)
  }
  const asAt = top.findIndex(token => token.type === 'kw' && token.value.toUpperCase() === 'AS')
  if (asAt >= 0) {
    const alias = top[asAt + 1]
    return alias?.type === 'id' ? { name: alias.value } : undefined
  }
  if (item.some(token => token.type === 'punct' && token.value === '(')) return undefined
  const starAt = top.findIndex(token => token.type === 'punct' && token.value === '*')
  if (starAt >= 0) {
    const ids = top.slice(0, starAt).filter(token => token.type === 'id').map(token => token.value)
    if (!ids.length) return { star: { table: '*' } }
    return { star: { database: ids.length > 1 ? ids[ids.length - 2] : undefined, table: ids[ids.length - 1] } }
  }
  const ids = top.filter(token => token.type === 'id')
  if (!ids.length) return undefined
  return { name: ids[ids.length - 1].value }
}

function selectProjection(tokens: Token[], open: number, close: number): { columns: { name: string }[]; star: { database?: string; table: string }[] } | undefined {
  let depth = 0
  let selectAt = -1
  for (let index = open; index <= close && index < tokens.length; index++) {
    const token = tokens[index]
    if (token.type === 'punct' && token.value === '(') depth += 1
    else if (token.type === 'punct' && token.value === ')') depth -= 1
    else if (depth === 1 && token.type === 'kw' && token.value.toUpperCase() === 'SELECT' && selectAt < 0) selectAt = index
  }
  if (selectAt < 0) return undefined
  const columns: { name: string }[] = []
  const star: { database?: string; table: string }[] = []
  let item: Token[] = []
  depth = 1
  const flush = () => {
    const parsed = columnFromItem(item)
    item = []
    if (parsed?.star) star.push(parsed.star)
    else if (parsed?.name) columns.push({ name: parsed.name })
  }
  for (let index = selectAt + 1; index < close; index++) {
    const token = tokens[index]
    if (token.type === 'punct' && token.value === '(') { depth += 1; item.push(token); continue }
    if (token.type === 'punct' && token.value === ')') { depth -= 1; item.push(token); continue }
    if (depth === 1 && token.type === 'kw' && token.value.toUpperCase() === 'FROM') break
    if (depth === 1 && token.type === 'punct' && token.value === ',') { flush(); continue }
    if (depth === 1 && token.type === 'kw' && token.value.toUpperCase() === 'DISTINCT' && !item.length) continue
    item.push(token)
  }
  flush()
  if (!columns.length && !star.length) return undefined
  return { columns, star }
}

function collectTables(sql: string, dialect: Dialect): { tables: ScopedTable[]; tokens: Token[] } {
  const tokens = tokenize(sql, dialect)
  const tables: ScopedTable[] = []
  const ctes: CteDef[] = []
  const add = (database: string | undefined, table: string, alias: string | undefined, path: number[], block: number, source?: ProjectionSource) => {
    tables.push({ database, table, alias, path: [...path], block, source })
  }
  const readAlias = (index: number) => {
    const next = tokens[index + 1]
    if (next?.type === 'kw' && next.value.toUpperCase() === 'AS' && tokens[index + 2]?.type === 'id') {
      if (tokens[index + 2].value.toUpperCase() === 'OF') return { end: index }
      return { alias: tokens[index + 2].value, end: index + 2 }
    }
    if (next?.type === 'id' && !ALIAS_STOP.has(next.value.toUpperCase())) {
      return { alias: next.value, end: index + 1 }
    }
    return { end: index }
  }
  const readTable = (start: number, path: number[], block: number) => {
    if (tokens[start]?.type !== 'id') return null
    let database: string | undefined
    let table = tokens[start].value
    let index = start
    if (tokens[start + 1]?.type === 'dot' && tokens[start + 2]?.type === 'id') {
      database = table
      table = tokens[start + 2].value
      index = start + 2
    }
    const aliased = readAlias(index)
    add(database, table, aliased.alias, path, block)
    return aliased.end
  }
  const stack = [0]
  const blocks = [0]
  let nextGroup = 1
  const pendingDerived: { path: number[]; block: number; open: number; group?: number }[] = []
  const noteCtes = (from: number, path: number[], block: number) => {
    let index = from + 1
    if (tokens[index]?.type === 'kw' && tokens[index].value.toUpperCase() === 'RECURSIVE') index += 1
    for (;;) {
      if (tokens[index]?.type !== 'id') return
      const name = tokens[index].value
      index += 1
      let explicit: { name: string }[] | undefined
      if (tokens[index]?.type === 'punct' && tokens[index].value === '(') {
        const close = matchingParen(tokens, index)
        const names: { name: string }[] = []
        let depth = 0
        for (let cursor = index; cursor <= close; cursor++) {
          if (tokens[cursor].type === 'punct' && tokens[cursor].value === '(') depth += 1
          else if (tokens[cursor].type === 'punct' && tokens[cursor].value === ')') depth -= 1
          else if (depth === 1 && tokens[cursor].type === 'id') names.push({ name: tokens[cursor].value })
        }
        if (tokens[close + 1]?.type === 'kw' && tokens[close + 1].value.toUpperCase() === 'AS') {
          explicit = names
          index = close + 1
        }
      }
      if (tokens[index]?.type === 'kw' && tokens[index].value.toUpperCase() === 'AS') index += 1
      if (!(tokens[index]?.type === 'punct' && tokens[index].value === '(')) return
      const open = index
      const close = matchingParen(tokens, open)
      ctes.push({ name, path: [...path], block, order: ctes.length, open, close, explicit })
      index = close + 1
      if (!(tokens[index]?.type === 'punct' && tokens[index].value === ',')) return
      index += 1
    }
  }
  const continueList = (start: number, path: number[], block: number): number => {
    let index = start
    let last = start - 1
    for (;;) {
      if (tokens[index]?.type === 'punct' && tokens[index].value === '(') {
        pendingDerived.push({ path, block, open: index })
        return index - 1
      }
      const taken = readTable(index, path, block)
      if (taken == null) return last
      last = taken
      index = taken + 1
      if (!(tokens[index]?.type === 'punct' && tokens[index].value === ',')) return last
      index += 1
    }
  }
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (token.type === 'punct' && token.value === '(') {
      const group = nextGroup
      stack.push(nextGroup++)
      blocks.push(0)
      const opening = pendingDerived.find(item => item.open === i)
      if (opening) opening.group = group
      const cte = ctes.find(item => item.open === i)
      if (cte) cte.group = group
      continue
    }
    if (token.type === 'punct' && token.value === ')') {
      if (stack.length > 1) {
        stack.pop()
        blocks.pop()
      }
      const waiting = pendingDerived.at(-1)
      if (waiting && waiting.path.length === stack.length && waiting.path.every((item, index) => item === stack[index]) && waiting.block === blocks[blocks.length - 1]) {
        pendingDerived.pop()
        const aliased = readAlias(i)
        if (aliased.alias) add(undefined, aliased.alias, aliased.alias, stack, blocks[blocks.length - 1], { open: waiting.open, close: i, group: waiting.group })
        i = aliased.end
        if (tokens[i + 1]?.type === 'punct' && tokens[i + 1].value === ',') i = continueList(i + 2, waiting.path, waiting.block)
      }
      continue
    }
    if (token.type === 'kw' && token.value.toUpperCase() === 'WITH') {
      noteCtes(i, [...stack], blocks[blocks.length - 1])
      continue
    }
    if (token.type === 'kw' && SET_OP_KEYWORDS.has(token.value.toUpperCase())) {
      blocks[blocks.length - 1] += 1
      continue
    }
    if (token.type !== 'kw' || !TABLE_SLOT_KEYWORDS.has(token.value.toUpperCase())) continue
    const keyword = token.value.toUpperCase()
    if (keyword === 'INTO' && tokens[i + 1]?.type === 'kw' && tokens[i + 1].value.toUpperCase() === 'FROM') continue
    if (keyword === 'UPDATE' && tokens[i - 1]?.value.toUpperCase() === 'FOR') continue
    const path = [...stack]
    const block = blocks[blocks.length - 1]
    if (JOIN_SLOT_KEYWORDS.has(keyword) && tokens[i + 1]?.type === 'punct' && tokens[i + 1].value === '(') {
      pendingDerived.push({ path, block, open: i + 1 })
      continue
    }
    i = Math.max(i, continueList(i + 1, path, block))
  }
  const childrenOf = (path: number[], group?: number) => {
    if (group == null) return []
    const expected = [...path, group]
    return tables.filter(item => item.path.length === expected.length && expected.every((part, index) => item.path[index] === part))
  }
  const bestCte = (item: ScopedTable) => ctes
    .filter(def => sameIdent(def.name, item.table) && isPathPrefix(def.path, item.path))
    .sort((left, right) => right.path.length - left.path.length || right.order - left.order)[0]
  const fill = (target: { path: number[]; columns?: { name: string }[]; star?: { database?: string; table: string }[] }, group: number | undefined, open: number, close: number, explicit?: { name: string }[]) => {
    if (explicit?.length) {
      target.columns = explicit
      return
    }
    const parsed = selectProjection(tokens, open, close)
    if (!parsed) return
    const columns = [...parsed.columns]
    const star: { database?: string; table: string }[] = []
    const absorb = (inner: ScopedTable) => {
      const projected = inner.columns?.length || inner.star?.length ? inner : bestCte(inner)
      if (projected?.columns?.length) columns.push(...projected.columns)
      if (projected?.star?.length) star.push(...projected.star)
      if (!projected?.columns?.length && !projected?.star?.length && !inner.source) star.push({ database: inner.database, table: inner.table })
    }
    for (const entry of parsed.star) {
      if (entry.table === '*') {
        for (const inner of childrenOf(target.path, group)) absorb(inner)
        continue
      }
      const inner = childrenOf(target.path, group).find(candidate => sameIdent(candidate.table, entry.table) || sameIdent(candidate.alias, entry.table))
      if (inner && (inner.columns?.length || inner.star?.length || inner.source || bestCte(inner))) absorb(inner)
      else star.push(entry)
    }
    if (columns.length) target.columns = columns
    if (star.length) target.star = star
  }
  for (const item of tables.filter(item => item.source).sort((left, right) => right.path.length - left.path.length)) {
    fill(item, item.source?.group, item.source!.open, item.source!.close, item.source!.explicit)
  }
  const orderedCtes = [...ctes].sort((left, right) => right.path.length - left.path.length || left.order - right.order)
  for (const cte of orderedCtes) {
    fill(cte, cte.group, cte.open, cte.close, cte.explicit)
    for (const item of tables) {
      if (item.source || item.columns?.length || item.star?.length) continue
      if (sameIdent(item.table, cte.name) && isPathPrefix(cte.path, item.path)) {
        if (cte.columns?.length) item.columns = cte.columns
        if (cte.star?.length) item.star = cte.star
      }
    }
  }
  return { tables, tokens }
}

/** offset 缺省时返回语句里出现过的全部表（预热缓存）；传入光标则按括号嵌套与 UNION 段过滤。 */
export function resolveScope(sql: string, dialect: Dialect = 'mysql', offset?: number): QueryScope {
  const collected = collectTables(sql, dialect)
  if (offset == null) return toScope(collected.tables)
  const cursor = scopeAt(collected.tokens, offset)
  return toScope(collected.tables.filter(item => inScopeAt(item, cursor)))
}

/** 一次分词同时给出整句作用域（预热）和光标作用域（生成候选）。 */
export function resolveCompletionScopes(sql: string, dialect: Dialect = 'mysql', offset = 0): { all: QueryScope; at: QueryScope } {
  const collected = collectTables(sql, dialect)
  const cursor = scopeAt(collected.tokens, offset)
  return {
    all: toScope(collected.tables),
    at: toScope(collected.tables.filter(item => inScopeAt(item, cursor))),
  }
}

type SegmentKind = 'select' | 'with' | 'insert' | 'update' | 'delete' | 'set' | 'other'
const STATEMENT_STARTERS = new Set(['SELECT', 'WITH', 'INSERT', 'REPLACE', 'UPDATE', 'DELETE'])
const SET_OPERATOR_TAIL = new Set(['UNION', 'INTERSECT', 'EXCEPT', 'MINUS', 'ALL', 'DISTINCT'])

function segmentKindOf(keyword: string): SegmentKind {
  const value = keyword.toUpperCase()
  if (value === 'SELECT') return 'select'
  if (value === 'WITH') return 'with'
  if (value === 'INSERT' || value === 'REPLACE') return 'insert'
  if (value === 'UPDATE') return 'update'
  if (value === 'DELETE') return 'delete'
  if (value === 'SET') return 'set'
  return 'other'
}

/** 顶层关键字能否开启新语句：当前语句已完整，且不在集合操作 / FOR UPDATE / ON DUPLICATE KEY 的续接位置。 */
function startsNewStatement(keyword: string, complete: boolean, prev?: Token): boolean {
  if (!STATEMENT_STARTERS.has(keyword) || !complete) return false
  const previous = prev?.value.toUpperCase() || ''
  if (keyword === 'SELECT') return !SET_OPERATOR_TAIL.has(previous)
  if (keyword === 'UPDATE') return previous !== 'FOR' && previous !== 'KEY'
  return true
}

/** 把分号段再按顶层语句起始关键字切分；括号内与字符串/注释不参与（tokenize 已跳过后者）。 */
function splitSubStatements(sql: string, dialect: Dialect): { start: number; end: number }[] {
  const cuts: number[] = []
  let depth = 0
  let kind: SegmentKind = 'other'
  let complete = false
  let prev: Token | undefined
  let started = false
  for (const token of tokenize(sql, dialect)) {
    if (token.type === 'punct' && token.value === '(') { depth += 1; continue }
    if (token.type === 'punct' && token.value === ')') { depth = Math.max(0, depth - 1); continue }
    if (depth > 0) continue
    if (!started) {
      started = true
      if (token.type === 'kw') {
        kind = segmentKindOf(token.value)
        complete = kind === 'set'
      }
      prev = token
      continue
    }
    if (token.type === 'kw') {
      const keyword = token.value.toUpperCase()
      if (startsNewStatement(keyword, complete, prev)) {
        cuts.push(token.from)
        kind = segmentKindOf(keyword)
        complete = kind === 'set'
        prev = token
        continue
      }
      if (keyword === 'FROM' && (kind === 'select' || kind === 'with' || kind === 'delete' || kind === 'insert')) complete = true
      else if (keyword === 'SET' && kind === 'update') complete = true
      else if (keyword === 'VALUES' && kind === 'insert') complete = true
    }
    prev = token
  }
  const segments: { start: number; end: number }[] = []
  let start = 0
  for (const cut of cuts) {
    segments.push({ start, end: cut })
    start = cut
  }
  segments.push({ start, end: sql.length })
  return segments
}

/**
 * 补全专用的语句定位：先按分号切段，再在段内按顶层语句起始关键字收缩到光标所在语句。
 * 只影响补全作用域，不改 Host 的 `splitStatements` 执行切分。
 */
export function locateCompletionStatement(sql: string, offset: number, dialect: Dialect = 'mysql'): StatementRange {
  const range = locateStatement(sql, offset, dialect)
  // 单语句（含 INSERT...SELECT 这类双关键字但不会切分的语句）无需再 tokenize，避免补全高频路径重复解析。
  if ((range.sql.match(/\b(?:SELECT|INSERT|UPDATE|DELETE|WITH|REPLACE|SET)\b/gi)?.length || 0) < 2) return range
  const local = Math.max(0, Math.min(offset, sql.length)) - range.start
  const segments = splitSubStatements(range.sql, dialect)
  if (segments.length < 2) return range
  const hit = segments.find(item => local >= item.start && local < item.end) || segments[segments.length - 1]
  return { start: range.start + hit.start, end: range.start + hit.end, sql: range.sql.slice(hit.start, hit.end) }
}

function lastKeyword(before: Token[]): Token | undefined {
  return [...before].reverse().find(token => token.type === 'kw')
}

function parenDepthAfter(tokens: Token[], from: number): number {
  let depth = 0
  for (const token of tokens) {
    if (token.from < from) continue
    if (token.type === 'punct' && token.value === '(') depth += 1
    if (token.type === 'punct' && token.value === ')') depth -= 1
  }
  return depth
}

export function analyzeContext(sql: string, offset: number, dialect: Dialect = 'mysql'): CompletionContext {
  const before = tokenize(sql.slice(0, offset), dialect)
  const last = before.at(-1)
  const lastKw = lastKeyword(before)
  const keyword = lastKw?.value.toUpperCase() || ''
  const forUpdate = keyword === 'UPDATE' && before.filter(token => token.to <= (lastKw?.from || 0)).at(-1)?.value.toUpperCase() === 'FOR'
  const inTableSlot = TABLE_SLOT_KEYWORDS.has(keyword) && !forUpdate
  const allowViews = JOIN_SLOT_KEYWORDS.has(keyword)
  const dotted = last?.type === 'dot'
    ? before.at(-2)
    : last?.type === 'id' && before.at(-2)?.type === 'dot'
      ? before.at(-3)
      : undefined
  if (dotted && (dotted.type === 'id' || dotted.type === 'kw')) {
    if (inTableSlot) {
      const stillTyping = last?.type === 'dot' || (last?.type === 'id' && last.to === offset)
      if (stillTyping) return { type: 'table', qualifier: dotted.value, schemaQualifier: dotted.value, allowViews, lastKeyword: keyword }
    } else {
      const schemaToken = last?.type === 'dot' ? before.at(-4) : before.at(-5)
      const schemaDot = last?.type === 'dot' ? before.at(-3) : before.at(-4)
      return {
        type: 'column',
        qualifier: dotted.value,
        schemaQualifier: schemaDot?.type === 'dot' && schemaToken && (schemaToken.type === 'id' || schemaToken.type === 'kw') ? schemaToken.value : undefined,
        lastKeyword: keyword,
      }
    }
  }
  if (inTableSlot) {
    const after = before.filter(token => token.from >= (lastKw?.to || 0))
    const ids = after.filter(token => token.type === 'id' || token.type === 'dot')
    if (!ids.length || (ids.length === 1 && ids[0].type === 'id' && ids[0].to === offset)) return { type: 'table', allowViews, lastKeyword: keyword }
  }
  if (keyword === 'INTO' && lastKw && parenDepthAfter(before, lastKw.to) > 0) return { type: 'column', lastKeyword: keyword }
  if (keyword === 'VALUES' || keyword === 'LIKE' || keyword === 'BETWEEN' || keyword === 'IN' || /(?:[=<>!]+|\bLIKE|\bVALUES\s*\(|\bBETWEEN|\bIN\s*\()\s*[\p{L}\p{N}_$#`"]*$/iu.test(sql.slice(0, offset))) return { type: 'value', lastKeyword: keyword }
  if (keyword === 'SET') return { type: 'column', lastKeyword: keyword }
  if (EXPRESSION_KEYWORDS.includes(keyword)) return { type: 'expression', lastKeyword: keyword }
  return { type: 'keyword', lastKeyword: keyword || undefined }
}

/** 未输入标识符时不弹补全；FROM/JOIN 表位、点号后（库.表 / 别名.列）或显式 Ctrl+Space 除外。 */
export function shouldOfferCompletions(query: string, explicit: boolean, context: CompletionContext): boolean {
  if (explicit) return true
  if (query.replace(/^[`"]+|[`"]+$/g, '')) return true
  if (context.type === 'value' || (context.type === 'column' && context.lastKeyword === 'SET')) return true
  if (context.type === 'table') return true
  if (context.type === 'column' && context.lastKeyword === 'INTO') return true
  return !!context.qualifier && context.type === 'column'
}

type LowerText = { text: string; starts: number[]; ends: number[] }
type TextMatch = { score: number; ranges: number[] }

function lowerText(text: string): LowerText {
  let lowered = ''
  const starts: number[] = [], ends: number[] = []
  for (let index = 0; index < text.length;) {
    const char = String.fromCodePoint(text.codePointAt(index)!)
    const next = char.toLowerCase()
    for (let i = 0; i < next.length; i++) { starts.push(index); ends.push(index + char.length) }
    lowered += next
    index += char.length
  }
  return { text: lowered, starts, ends }
}

function mergeRanges(ranges: number[]): number[] {
  const merged: number[] = []
  for (let index = 0; index < ranges.length; index += 2) {
    const start = ranges[index], end = ranges[index + 1]
    if (merged.length && start <= merged[merged.length - 1]) merged[merged.length - 1] = Math.max(merged[merged.length - 1], end)
    else merged.push(start, end)
  }
  return merged
}

function scoreTextMatch(query: string, text: LowerText): TextMatch {
  const rangeOf = (from: number, to: number) => {
    const start = text.starts[from], end = text.ends[Math.min(to, text.ends.length) - 1]
    return start === undefined || end === undefined ? [] : [start, end]
  }
  const lower = text.text
  if (lower === query) return { score: 20000, ranges: rangeOf(0, lower.length) }
  if (lower.startsWith(query)) return { score: 15000 - Math.min(lower.length - query.length, 500), ranges: rangeOf(0, query.length) }
  const idx = lower.indexOf(query)
  if (idx >= 0) {
    const boundary = /[._\s]/.test(lower[idx - 1])
    return { score: (boundary ? 12000 : 8000) - idx - Math.min(lower.length - query.length, 500), ranges: rangeOf(idx, idx + query.length) }
  }
  if (query.length < 2) return { score: 0, ranges: [] }
  let from = 0, score = 3000, consecutive = 0
  const ranges: number[] = []
  for (const ch of query) {
    const found = lower.indexOf(ch, from)
    if (found === -1) return { score: 0, ranges: [] }
    if (found === from) consecutive += 1
    else consecutive = 0
    if (found === 0 || /[._\s]/.test(lower[found - 1])) score += 80
    score += consecutive * 12
    score -= found - from
    ranges.push(...rangeOf(found, found + ch.length))
    from = found + ch.length
  }
  return { score: Math.max(1, score - Math.min(lower.length - query.length, 400)), ranges: mergeRanges(ranges) }
}

/** 单次匹配同时给出排序分和显示 label 上的命中区间（扁平 [start, end, ...]）。 */
export function matchSuggestion(query: string, item: Suggestion): TextMatch {
  const q = query.replace(/^[`"]+|[`"]+$/g, '').toLocaleLowerCase()
  if (!q) return { score: 1, ranges: [] }
  if (item.kind === 'keyword' && q.length < 2) {
    const parts = item.label.toLocaleLowerCase().split(/[\s.]+/).filter(Boolean)
    if (!parts.some(part => part.startsWith(q))) return { score: 0, ranges: [] }
  }
  const labelLower = lowerText(item.label)
  const label = scoreTextMatch(q, labelLower)
  let best = label.score, ranges = label.ranges
  for (const part of item.label.matchAll(/[^\s.]+/gu)) {
    const matched = scoreTextMatch(q, lowerText(part[0]))
    if (matched.score > best) {
      const base = part.index ?? 0
      best = matched.score
      ranges = matched.ranges.map(value => value + base)
    }
  }
  const insertLower = lowerText(item.insert)
  const insert = scoreTextMatch(q, insertLower)
  if (insert.score > best) { best = insert.score; ranges = item.insert === item.label ? insert.ranges : [] }
  const columnName = item.insert.includes('.') ? item.insert.slice(item.insert.lastIndexOf('.') + 1) : item.label
  if (columnName !== item.label) {
    const column = scoreTextMatch(q, lowerText(columnName))
    if (column.score > best) { best = column.score; ranges = [] }
  }
  if (item.comment) {
    const comment = scoreTextMatch(q, lowerText(item.comment))
    const score = Math.min(2000, comment.score)
    if (score > best) { best = score; ranges = [] }
  }
  return { score: best, ranges: best > 0 ? ranges : [] }
}

function finish(suggestions: Suggestion[], pending: string[]): CompletionResult {
  return { suggestions, pending: [...new Set(pending)] }
}

function columnSuggestion(column: CatalogColumn, insert: string, detail: string | undefined, boost: number): Suggestion {
  // 列表只显示列名本身：多表查询原先会把标签直接写成「别名.列名」，候选一长就被省略号截断，
  // 同一屏里根本分不清选哪一个。前缀仍用于插入，来源表写在 detail 里（「别名 · 类型」）。
  return { label: column.name, insert, kind: 'column', detail: [detail, column.comment].filter(Boolean).join(' · ') || undefined, comment: column.comment, boost }
}

function suggestTables(tables: CatalogTable[], allowViews: boolean): Suggestion[] {
  return tables
    .filter(item => allowViews || item.kind === 'table')
    .map(item => ({ label: item.name, insert: item.name, kind: 'table' as const, comment: item.comment, detail: item.comment, boost: 80 }))
}

function suggestQualifiedColumns(input: {
  context: CompletionContext
  scope: QueryScope
  schema: string
  tables: CatalogTable[]
  columnsOf(table: string, database?: string): CatalogColumn[] | undefined
  resolveTable(name: string): string
  pending: string[]
  projected(ref: TableRef): CatalogColumn[] | undefined
}): CompletionResult {
  const { context, scope, schema, tables, columnsOf, resolveTable, pending, projected } = input
  const qualifier = context.qualifier || ''
  const empty = () => finish([], pending)
  const scoped = scope.aliases[qualifier.toLowerCase()]
  if (!scoped) return empty()
  const table = resolveTable(scoped)
  const ref = scope.tables.find(item => sameIdent(item.table, table) || sameIdent(item.alias, qualifier))
  if (context.schemaQualifier && !sameIdent(context.schemaQualifier, ref?.database || schema)) return empty()
  const fromProjection = ref ? projected(ref) : undefined
  if (fromProjection) return finish(fromProjection.map(column => columnSuggestion(column, column.name, column.type, 120)), pending)
  const database = ref?.database && !sameIdent(ref.database, schema) ? ref.database : undefined
  const columns = columnsOf(table, database)
  if (!columns) {
    if (!database && tables.some(item => sameIdent(item.name, table))) pending.push(table)
    return empty()
  }
  return finish(columns.map(column => columnSuggestion(column, column.name, column.type, 120)), pending)
}

/** 新候选写成函数，从下面对应分支调用。不要新开 completion source，不要复制打分。 */
export function buildCompletion(input: {
  context: CompletionContext
  scope: QueryScope
  schema: string
  dialect?: Dialect
  tables: CatalogTable[]
  columnsOf(table: string, database?: string): CatalogColumn[] | undefined
}): CompletionResult {
  const { context, scope, schema, tables, columnsOf } = input
  const dialect = input.dialect || 'mysql'
  const pending: string[] = []
  const inCurrentSchema = (name?: string) => !name || sameIdent(name, schema)
  const resolveTable = (name: string) => tables.find(item => item.name.toLowerCase() === name.toLowerCase())?.name || name
  const knownTable = (name: string) => tables.some(item => sameIdent(item.name, name))
  const projected = (ref: TableRef): CatalogColumn[] | undefined => {
    if (!ref.columns?.length && !ref.star?.length) return undefined
    const columns: CatalogColumn[] = [...(ref.columns || [])]
    for (const entry of ref.star || []) {
      const found = columnsOf(entry.table, entry.database)
      if (!found) {
        if ((!entry.database || sameIdent(entry.database, schema)) && knownTable(entry.table)) pending.push(entry.table)
        continue
      }
      columns.push(...found)
    }
    return columns
  }
  if (context.type === 'table') {
    if (!inCurrentSchema(context.schemaQualifier || context.qualifier)) return finish([], pending)
    return finish(suggestTables(tables, !!context.allowViews), pending)
  }
  if (context.type === 'keyword' && !context.qualifier) {
    return finish([...suggestTables(tables, false), ...keywordSuggestions(40, dialect)], pending)
  }
  const insertList = context.type === 'column' && context.lastKeyword === 'INTO' && !context.qualifier
  const columnsFor = (ref: TableRef) => {
    const fromProjection = projected(ref)
    let columns = fromProjection
    if (!columns) {
      const foreign = ref.database && !sameIdent(ref.database, schema) ? ref.database : undefined
      const resolved = resolveTable(ref.table)
      columns = columnsOf(resolved, foreign) || []
      if (!columns.length) {
        if (!foreign && knownTable(resolved)) pending.push(resolved)
        return []
      }
    }
    const prefix = insertList ? '' : ref.alias || (scope.tables.length > 1 ? ref.table : '')
    return columns.map(column => columnSuggestion(
      column,
      context.qualifier ? column.name : prefix ? `${prefix}.${column.name}` : column.name,
      prefix ? `${prefix} · ${column.type || ''}`.trim() : column.type,
      100,
    ))
  }
  if (context.qualifier) {
    return suggestQualifiedColumns({ context, scope, schema, tables, columnsOf, resolveTable, pending, projected })
  }
  if (context.type === 'expression' || context.type === 'column' || context.type === 'value') {
    const scoped = scope.tables.length ? scope.tables.flatMap(ref => columnsFor(ref)) : []
    const keywords = context.type === 'value' ? ['NULL', ...(context.lastKeyword === 'VALUES' || context.lastKeyword === 'SET' ? ['DEFAULT'] : [])].map(label => ({ label, insert: label, kind: 'keyword' as const, boost: 40 })) : context.type === 'expression' ? expressionKeywords(context.lastKeyword, dialect) : []
    return finish([...scoped, ...keywords], pending)
  }
  return finish(keywordSuggestions(30, dialect), pending)
}


function keywordSuggestions(boost: number, dialect: Dialect): Suggestion[] {
  const extra = dialectCapabilities(dialect).paginationKeywords
  return ['SELECT', 'FROM', 'WHERE', 'JOIN', 'LEFT JOIN', 'INNER JOIN', 'GROUP BY', 'ORDER BY', 'HAVING', 'INSERT', 'INTO', 'UPDATE', 'SET', 'DELETE', 'UNION', 'ON', 'VALUES', 'DISTINCT', ...extra, 'AND', 'OR', 'IN', 'LIKE', 'IS NULL', 'IS NOT NULL', 'BETWEEN']
    .map(label => ({ label, insert: opensTableSlot(label) ? `${label} ` : label, kind: 'keyword' as const, boost }))
}

function expressionKeywords(lastKeyword: string | undefined, dialect: Dialect): Suggestion[] {
  if (lastKeyword === 'SELECT' || lastKeyword === 'DISTINCT') {
    return keywordSuggestions(45, dialect).filter(item => item.label === 'FROM' || item.label === 'DISTINCT')
  }
  if (lastKeyword === 'SET' || lastKeyword === 'BY') return []
  return keywordSuggestions(20, dialect).filter(item => WHERE_KEYWORDS.includes(item.label) || item.label === 'AND' || item.label === 'OR')
}

export function opensTableSlot(label: string): boolean {
  const last = label.trim().split(/\s+/).pop()?.toUpperCase()
  return !!last && TABLE_SLOT_KEYWORDS.has(last)
}
