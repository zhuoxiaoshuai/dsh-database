/** 变更对比单元格的差异摘要：只保留改动片段与少量上下文，完整内容在「详情」里看。 */
export type ReviewDiffSummary = {
  /** 改动点之前的上下文（同一段公共前缀）。 */
  prefix: string
  /** 改动点之后的上下文（同一段公共后缀）。 */
  suffix: string
  removed: string
  added: string
  prefixOmitted: boolean
  suffixOmitted: boolean
  /** 改动片段被截断时为 true。 */
  clipped: boolean
}

const CONTEXT_CHARS = 10
const SNIPPET_CHARS = 44
const LONG_VALUE_CHARS = 48

export function cellReviewText(value: string | null | undefined): string {
  if (value === undefined) return '默认值'
  if (value === null) return 'NULL'
  if (value === '') return '""'
  return value
}

/** 文本较长或跨行时才收成差异摘要；短值仍完整展示原文与新值。 */
export function needsReviewDiffDetail(before: string | null | undefined, after: string | null | undefined): boolean {
  const left = cellReviewText(before)
  const right = cellReviewText(after)
  return left.length > LONG_VALUE_CHARS || right.length > LONG_VALUE_CHARS || left.includes('\n') || right.includes('\n')
}

function normalize(text: string): string {
  return text.replace(/\r\n?/g, '\n')
}

function flat(text: string): string {
  return text.replace(/\n/g, '↵').replace(/\t/g, '⇥')
}

function clip(text: string): { text: string; clipped: boolean } {
  if (text.length <= SNIPPET_CHARS) return { text, clipped: false }
  return { text: `${text.slice(0, SNIPPET_CHARS - 1)}…`, clipped: true }
}

/**
 * 去掉公共前后缀，只留下改动片段；片段过长时截断，详情按钮负责展示完整差异。
 * 纯函数、按字符比较，不依赖行结构；单行 JSON / 多行文本都适用。
 */
export function summarizeReviewDiff(
  before: string | null | undefined,
  after: string | null | undefined,
): ReviewDiffSummary {
  const left = normalize(cellReviewText(before))
  const right = normalize(cellReviewText(after))
  let prefixLength = 0
  const maxPrefix = Math.min(left.length, right.length)
  while (prefixLength < maxPrefix && left.charCodeAt(prefixLength) === right.charCodeAt(prefixLength)) prefixLength++

  let suffixLength = 0
  const maxSuffix = Math.min(left.length - prefixLength, right.length - prefixLength)
  while (suffixLength < maxSuffix && left.charCodeAt(left.length - 1 - suffixLength) === right.charCodeAt(right.length - 1 - suffixLength)) suffixLength++

  const contextStart = Math.max(0, prefixLength - CONTEXT_CHARS)
  const suffixStart = left.length - suffixLength
  const suffixEnd = Math.min(left.length, suffixStart + CONTEXT_CHARS)
  const removed = clip(flat(left.slice(prefixLength, suffixStart)))
  const added = clip(flat(right.slice(prefixLength, right.length - suffixLength)))
  return {
    prefix: flat(left.slice(contextStart, prefixLength)),
    suffix: flat(left.slice(suffixStart, suffixEnd)),
    removed: removed.text,
    added: added.text,
    prefixOmitted: contextStart > 0,
    suffixOmitted: suffixEnd < left.length,
    clipped: removed.clipped || added.clipped,
  }
}