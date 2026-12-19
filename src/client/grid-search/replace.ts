import type { SearchHit } from './match.ts'

export type ReplaceCell = { row: number; col: number; value: string }

export type ReplacePlan = {
  cells: ReplaceCell[]
  /** 命中片段被替换的总次数（同一格可能出现多次）。 */
  occurrences: number
  /** 命中但不可编辑的单元格数（只读列、已删除行、未完整读取、二进制等）。 */
  skipped: number
}

function findHit(text: string, needle: string, matchCase: boolean): number {
  if (matchCase) return text.indexOf(needle)
  return text.toLowerCase().indexOf(needle.toLowerCase())
}

/** 替换文本中的第一处命中；按字面量匹配，替换串里的 $ 等字符不做特殊解释。 */
export function replaceTextOnce(text: string, needle: string, replacement: string, matchCase = false): { value: string; count: number } {
  if (!needle) return { value: text, count: 0 }
  const at = findHit(text, needle, matchCase)
  if (at < 0) return { value: text, count: 0 }
  return { value: text.slice(0, at) + replacement + text.slice(at + needle.length), count: 1 }
}

/** 替换文本中的全部命中；大小写不敏感时保留未命中部分的原始大小写。 */
export function replaceTextAll(text: string, needle: string, replacement: string, matchCase = false): { value: string; count: number } {
  if (!needle) return { value: text, count: 0 }
  const haystack = matchCase ? text : text.toLowerCase()
  const probe = matchCase ? needle : needle.toLowerCase()
  let from = 0
  let at = haystack.indexOf(probe, from)
  if (at < 0) return { value: text, count: 0 }
  let value = ''
  let count = 0
  while (at >= 0) {
    value += text.slice(from, at) + replacement
    from = at + needle.length
    count++
    at = haystack.indexOf(probe, from)
  }
  value += text.slice(from)
  return { value, count }
}

/**
 * 把查找命中换算成可写回网格的替换计划。
 * - `all=false` 时只替换 `current` 指向的当前命中；`all=true` 时处理 `hits` 中所有可编辑格。
 * - NULL 没有可替换文本，直接跳过；锁定格（只读列、待删除行、二进制、未完整读取等）计入 `skipped`。
 * - 只替换当前命中格内的第一处，重复点击可继续替换同一格里的后续命中；全部替换处理格内全部命中。
 */
export function planGridReplace(input: {
  hits: readonly SearchHit[]
  needle: string
  replacement: string
  matchCase?: boolean
  all: boolean
  current?: SearchHit
  valueAt(hit: SearchHit): string | null
  writable(hit: SearchHit, value: string): boolean
}): ReplacePlan {
  const needle = input.needle.trim()
  if (!needle) return { cells: [], occurrences: 0, skipped: 0 }
  const targets = input.all ? input.hits : input.current ? [input.current] : []
  const cells: ReplaceCell[] = []
  let occurrences = 0
  let skipped = 0
  for (const hit of targets) {
    const value = input.valueAt(hit)
    if (typeof value !== 'string') continue
    if (!input.writable(hit, value)) { skipped++; continue }
    const next = input.all
      ? replaceTextAll(value, needle, input.replacement, input.matchCase)
      : replaceTextOnce(value, needle, input.replacement, input.matchCase)
    if (!next.count) continue
    cells.push({ row: hit.row, col: hit.col, value: next.value })
    occurrences += next.count
  }
  return { cells, occurrences, skipped }
}