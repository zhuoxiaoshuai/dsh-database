/**
 * 共享文本模糊匹配：SQL 补全与对象列表搜索共用一套打分规则。
 * 纯函数，不依赖浏览器或 Node API；客户端、Host 和 Worker 均可直接引用。
 *
 * 单词命中优先级：完全相等 > 前缀 > 边界包含 > 普通包含 > 顺序跳字（子序列，词长 >= 2）。
 */

const WORD_BOUNDARY = /[._\s]/

/** 匹配强度等级：排序只按等级分层，不用分数阈值猜测匹配类型。 */
export const MATCH_TIER = Object.freeze({
  NONE: 0,
  COMMENT: 1,
  SUBSEQUENCE: 2,
  CONTAINS: 3,
  BOUNDARY: 4,
  PREFIX: 5,
  EXACT: 6,
  NEUTRAL: 7,
})

/**
 * Unicode 安全的逐字符小写映射，同时记录小写单元到原文本 UTF-16 区间的映射。
 * @param {string} text
 * @returns {{text: string, starts: number[], ends: number[]}}
 */
export function lowerText(text) {
  let lowered = ''
  const starts = []
  const ends = []
  for (let index = 0; index < text.length;) {
    const char = String.fromCodePoint(text.codePointAt(index))
    const next = char.toLowerCase()
    for (let i = 0; i < next.length; i++) { starts.push(index); ends.push(index + char.length) }
    lowered += next
    index += char.length
  }
  return { text: lowered, starts, ends }
}

/** 只生成小写文本，不分配高亮区间数组（列表过滤热路径用）。 */
function lowerString(text) {
  let lowered = ''
  for (let index = 0; index < text.length;) {
    const char = String.fromCodePoint(text.codePointAt(index))
    lowered += char.toLowerCase()
    index += char.length
  }
  return lowered
}

/** @param {number[]} ranges */
function mergeRanges(ranges) {
  const merged = []
  for (let index = 0; index < ranges.length; index += 2) {
    const start = ranges[index], end = ranges[index + 1]
    if (merged.length && start <= merged[merged.length - 1]) merged[merged.length - 1] = Math.max(merged[merged.length - 1], end)
    else merged.push(start, end)
  }
  return merged
}

/**
 * 对已小写的文本打分。rangeOf 为空时不计算命中区间。
 * @param {string} query 已小写的单词
 * @param {string} lower 已小写的目标文本
 * @param {((from: number, to: number) => number[]) | null} rangeOf
 * @returns {{score: number, ranges: number[], tier: number}}
 */
function scoreLower(query, lower, rangeOf) {
  if (lower === query) return { score: 20000, ranges: rangeOf ? rangeOf(0, lower.length) : [], tier: MATCH_TIER.EXACT }
  if (lower.startsWith(query)) return { score: 15000 - Math.min(lower.length - query.length, 500), ranges: rangeOf ? rangeOf(0, query.length) : [], tier: MATCH_TIER.PREFIX }
  const idx = lower.indexOf(query)
  if (idx >= 0) {
    const boundary = WORD_BOUNDARY.test(lower[idx - 1])
    return { score: (boundary ? 12000 : 8000) - idx - Math.min(lower.length - query.length, 500), ranges: rangeOf ? rangeOf(idx, idx + query.length) : [], tier: boundary ? MATCH_TIER.BOUNDARY : MATCH_TIER.CONTAINS }
  }
  if (query.length < 2) return { score: 0, ranges: [], tier: MATCH_TIER.NONE }
  let from = 0, score = 3000, consecutive = 0
  const ranges = rangeOf ? [] : null
  for (const ch of query) {
    const found = lower.indexOf(ch, from)
    if (found === -1) return { score: 0, ranges: [], tier: MATCH_TIER.NONE }
    if (found === from) consecutive += 1
    else consecutive = 0
    if (found === 0 || WORD_BOUNDARY.test(lower[found - 1])) score += 80
    score += consecutive * 12
    score -= found - from
    if (ranges) ranges.push(...rangeOf(found, found + ch.length))
    from = found + ch.length
  }
  return { score: Math.max(1, score - Math.min(lower.length - query.length, 400)), ranges: ranges ? mergeRanges(ranges) : [], tier: MATCH_TIER.SUBSEQUENCE }
}

/**
 * 补全用：query 已小写，text 为 lowerText 结果，返回分数与显示 label 上的命中区间（扁平 [start, end, ...]）。
 * @param {string} query
 * @param {{text: string, starts: number[], ends: number[]}} text
 * @returns {{score: number, ranges: number[], tier: number}}
 */
export function scoreTextMatch(query, text) {
  const rangeOf = (from, to) => {
    const start = text.starts[from], end = text.ends[Math.min(to, text.ends.length) - 1]
    return start === undefined || end === undefined ? [] : [start, end]
  }
  return scoreLower(query, text.text, rangeOf)
}

/**
 * 查询拆词：trim 后按任意空白（含全角空格）拆分，所有词需同时命中。
 * @param {string} query
 * @returns {string[]}
 */
export function searchTerms(query) {
  const text = String(query ?? '').trim()
  return text ? text.split(/\s+/).filter(Boolean) : []
}

/**
 * 单字段模糊匹配：返回分数与命中区间；空词或空文本不命中。
 * @param {string} term
 * @param {string} text
 * @returns {{score: number, ranges: number[], tier: number}}
 */
export function scoreSearchTerm(term, text) {
  const query = String(term ?? '').trim().toLocaleLowerCase()
  if (!query) return { score: 0, ranges: [], tier: MATCH_TIER.NONE }
  return scoreTextMatch(query, lowerText(String(text ?? '')))
}

/**
 * 多字段模糊匹配：所有查询词都必须在至少一个字段命中（AND），同一词取加权最高分字段。
 * fields 支持字符串或 {text, weight}；空/全空白查询视为匹配且得分 0。
 * @param {string} query
 * @param {Array<string | {text?: string, weight?: number}>} fields
 * @returns {{matched: boolean, score: number}}
 */
export function matchSearchFields(query, fields) {
  const terms = searchTerms(query).map(term => term.toLocaleLowerCase())
  if (!terms.length) return { matched: true, score: 0 }
  const sources = []
  for (const field of fields || []) {
    const text = typeof field === 'string' ? field : field?.text
    if (typeof text !== 'string' || !text) continue
    const weight = typeof field === 'object' && field && Number.isFinite(field.weight) && field.weight > 0 ? field.weight : 1
    sources.push({ lower: lowerString(text), weight })
  }
  if (!sources.length) return { matched: false, score: 0 }
  let total = 0
  for (const term of terms) {
    let best = 0
    for (const source of sources) {
      const score = scoreLower(term, source.lower, null).score * source.weight
      if (score > best) best = score
    }
    if (best <= 0) return { matched: false, score: 0 }
    total += best
  }
  return { matched: true, score: total }
}