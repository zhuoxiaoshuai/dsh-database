import { rowKey } from '../editable-grid-state.ts'
import type { Result } from '../../shared/workbench.ts'

export type SearchHit = { row: number; col: number }

/** 查找范围：查找数据=匹配单元格值（默认）；查找字段=只匹配列名（main-v2 #L921-931）。 */
export type SearchScope = 'data' | 'field'

export function searchCells(input: {
  result: Pick<Result, 'columns' | 'rows'>
  draftRows: { values: Record<string, string | null> }[]
  changed: Record<string, Record<string, string | null>>
  primaryKeys: string[]
  query: string
  scope?: SearchScope
  matchCase?: boolean
}): SearchHit[] {
  const needle = input.query.trim()
  // 查找字段命中的是列，不是单元格，由 searchColumns 单独给出。
  if (!needle || input.scope === 'field') return []
  const matchCase = input.matchCase === true
  const probe = matchCase ? needle : needle.toLowerCase()
  const hits: SearchHit[] = []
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
