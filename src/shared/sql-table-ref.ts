import type { Dialect } from './workbench.ts'
import { skipRegion } from './sql-lex.ts'

type SqlRegion = { start: number; end: number; kind: 'comment' | 'string' | 'quotedIdent' }
type Segment = { value: string; start: number; end: number }

/**
 * 右键位置的标识符链：`demo` → ['demo']；`app.demo` → ['app', 'demo']；
 * `demo.id` → ['demo', 'id']。parts 已去掉各方言的标识符引号（反引号 / 双引号 / 方括号）。
 */
export type SqlIdentifierChain = {
  parts: string[]
  /** 光标所在段在 parts 中的下标；调用方优先用它作为表名候选。 */
  index: number
}

const UNQUOTED = /[A-Za-z0-9_$#\u0080-\uFFFF]/
const isUnquoted = (char: string | undefined): boolean => !!char && UNQUOTED.test(char)
const isSpace = (char: string | undefined): boolean => !!char && /\s/.test(char)

function scanRegions(sql: string, dialect: Dialect): SqlRegion[] {
  const regions: SqlRegion[] = []
  let index = 0
  while (index < sql.length) {
    const region = skipRegion(sql, index, dialect)
    if (region.kind) {
      regions.push({ start: index, end: region.index, kind: region.kind })
      index = Math.max(region.index, index + 1)
    } else {
      index += 1
    }
  }
  return regions
}

function segmentOf(sql: string, region: SqlRegion): Segment {
  const open = sql[region.start]
  const close = open === '[' ? ']' : open
  const closed = region.end > region.start + 1 && sql[region.end - 1] === close
  const innerEnd = closed ? region.end - 1 : region.end
  let value = sql.slice(region.start + 1, Math.max(region.start + 1, innerEnd))
  value = open === '[' ? value.replaceAll(']]', ']') : value.replaceAll(open + open, open)
  return { value, start: region.start, end: region.end }
}

/**
 * 解析偏移量所在的标识符链。点落在注释、字符串字面量里返回 undefined；
 * 落在标识符中间、引号内或紧挨词的边界（点击在字符左右半格）都按该标识符处理。
 */
export function identifierChainAt(sql: string, offset: number, dialect: Dialect): SqlIdentifierChain | undefined {
  const pos = Math.max(0, Math.min(Math.floor(offset), sql.length))
  const regions = scanRegions(sql, dialect)
  if (regions.some(region => region.kind !== 'quotedIdent' && pos > region.start && pos < region.end)) return undefined
  const quoted = regions.find(region => region.kind === 'quotedIdent' && pos >= region.start && pos <= region.end)
  let cursor: Segment | undefined
  if (quoted) {
    cursor = segmentOf(sql, quoted)
  } else {
    const anchor = isUnquoted(sql[pos]) ? pos : (isUnquoted(sql[pos - 1]) ? pos - 1 : -1)
    if (anchor < 0) return undefined
    let start = anchor
    let end = anchor + 1
    while (start > 0 && isUnquoted(sql[start - 1])) start -= 1
    while (end < sql.length && isUnquoted(sql[end])) end += 1
    cursor = { value: sql.slice(start, end), start, end }
  }
  const readEndingAt = (endExclusive: number): Segment | undefined => {
    const region = regions.find(item => item.kind === 'quotedIdent' && item.end === endExclusive)
    if (region) return segmentOf(sql, region)
    if (!isUnquoted(sql[endExclusive - 1])) return undefined
    let start = endExclusive - 1
    while (start > 0 && isUnquoted(sql[start - 1])) start -= 1
    return { value: sql.slice(start, endExclusive), start, end: endExclusive }
  }
  const readStartingAt = (start: number): Segment | undefined => {
    const region = regions.find(item => item.kind === 'quotedIdent' && item.start === start)
    if (region) return segmentOf(sql, region)
    if (!isUnquoted(sql[start])) return undefined
    let end = start + 1
    while (end < sql.length && isUnquoted(sql[end])) end += 1
    return { value: sql.slice(start, end), start, end }
  }
  const segments: Segment[] = [cursor]
  let cursorIndex = 0
  let chainStart = cursor.start
  for (let guard = 0; guard < 4; guard += 1) {
    let dot = chainStart - 1
    while (dot >= 0 && isSpace(sql[dot])) dot -= 1
    if (dot < 0 || sql[dot] !== '.') break
    let tail = dot - 1
    while (tail >= 0 && isSpace(sql[tail])) tail -= 1
    if (tail < 0) break
    const segment = readEndingAt(tail + 1)
    if (!segment) break
    segments.unshift(segment)
    cursorIndex += 1
    chainStart = segment.start
  }
  let chainEnd = cursor.end
  for (let guard = 0; guard < 4; guard += 1) {
    let dot = chainEnd
    while (dot < sql.length && isSpace(sql[dot])) dot += 1
    if (dot >= sql.length || sql[dot] !== '.') break
    let head = dot + 1
    while (head < sql.length && isSpace(sql[head])) head += 1
    if (head >= sql.length) break
    const segment = readStartingAt(head)
    if (!segment) break
    segments.push(segment)
    chainEnd = segment.end
  }
  return { parts: segments.map(segment => segment.value), index: cursorIndex }
}