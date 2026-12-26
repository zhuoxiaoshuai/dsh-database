import { rowKey } from '../editable-grid-state.ts'
import type { Result } from '../../shared/workbench.ts'

export type SearchHit = { row: number; col: number }

/** 查找范围：查找数据=匹配单元格值（默认）；查找字段=只匹配列名（main-v2 #L921-931）。 */
export type SearchScope = 'data' | 'field'

/**
 * 查找的小写文本索引：按行对齐（草稿行与非草稿行分开），只用于大小写不敏感查找。
 * 值本身已经是小写（数字、id、全小写文本）时复用原串引用，避免逐格复制字符串。
 */
export type SearchIndex = {
  columns: readonly string[]
  rows: (string | null)[][]
  drafts: (string | null)[][]
}

function lowerCell(value: string | null): string | null {
  if (value === null) return null
  const lowered = value.toLowerCase()
  return lowered === value ? value : lowered
}

/**
 * 只在查找条打开且查询非空、大小写不敏感时由调用方惰性构建：查询清空/关闭查找条即随 useMemo 释放，
 * 不常驻在结果上，避免多页签/多窗口同时打开多个大结果时放大内存。
 */
export function buildSearchIndex(input: {
  result: Pick<Result, 'columns' | 'rows'>
  draftRows: { values: Record<string, string | null> }[]
  changed: Record<string, Record<string, string | null>>
  primaryKeys: string[]
}): SearchIndex {
  const columns = input.result.columns
  const rows = input.result.rows.map((row, index) => {
    const key = rowKey(input.result as Result, input.primaryKeys, row, index)
    const overlay = input.changed[key]
    return columns.map((column, col) => lowerCell(overlay && Object.prototype.hasOwnProperty.call(overlay, column) ? overlay[column] : row[col] ?? null))
  })
  const drafts = input.draftRows.map(draft => columns.map(column => lowerCell(draft.values[column] ?? null)))
  return { columns, rows, drafts }
}

export function searchCells(input: {
  result: Pick<Result, 'columns' | 'rows'>
  draftRows: { values: Record<string, string | null> }[]
  changed: Record<string, Record<string, string | null>>
  primaryKeys: string[]
  query: string
  scope?: SearchScope
  matchCase?: boolean
  /** 可选的小写文本索引（buildSearchIndex 的产物）；仅大小写不敏感时使用，不传则沿用逐格 lower。 */
  index?: SearchIndex
}): SearchHit[] {
  const needle = input.query.trim()
  // 查找字段命中的是列，不是单元格，由 searchColumns 单独给出。
  if (!needle || input.scope === 'field') return []
  const matchCase = input.matchCase === true
  const probe = matchCase ? needle : needle.toLowerCase()
  const hits: SearchHit[] = []
  if (!matchCase && input.index && input.index.columns.length === input.result.columns.length) {
    const hit = (text: string | null) => text === null ? probe === 'null' : text.includes(probe)
    input.index.drafts.forEach((row, i) => {
      const rowIndex = -(i + 1)
      row.forEach((text, col) => { if (hit(text)) hits.push({ row: rowIndex, col }) })
    })
    input.index.rows.forEach((row, rowIndex) => {
      row.forEach((text, col) => { if (hit(text)) hits.push({ row: rowIndex, col }) })
    })
    return hits
  }
  const columns = input.result.columns
  const visit = (row: number, valueAt: (column: string, col: number) => string | null) => {
    columns.forEach((column, col) => {
      if (matches(valueAt(column, col), probe, matchCase)) hits.push({ row, col })
    })
  }
  input.draftRows.forEach((draft, index) => {
    visit(-(index + 1), column => draft.values[column] ?? null)
  })
  input.result.rows.forEach((row, index) => {
    const key = rowKey(input.result as Result, input.primaryKeys, row, index)
    const overlay = input.changed[key]
    visit(index, (column, col) => overlay && Object.prototype.hasOwnProperty.call(overlay, column) ? overlay[column] : row[col] ?? null)
  })
  return hits
}

/** 查找字段：只匹配列名，返回命中的列下标。 */
export function searchColumns(columns: readonly string[], query: string, matchCase = false): number[] {
  const needle = query.trim()
  if (!needle) return []
  const probe = matchCase ? needle : needle.toLowerCase()
  const hits: number[] = []
  columns.forEach((column, index) => {
    if ((matchCase ? column : column.toLowerCase()).includes(probe)) hits.push(index)
  })
  return hits
}

function matches(value: string | null, needle: string, matchCase: boolean): boolean {
  if (value === null) return needle === 'null'
  return (matchCase ? value : value.toLowerCase()).includes(needle)
}
