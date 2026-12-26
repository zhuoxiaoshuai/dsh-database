import type { Result } from '../shared/workbench.ts'
import { formatPreview } from '../shared/cell-value.ts'
import { gridExistingCellValue, type GridCellIndex } from './grid-cell-access.ts'

export type ResultViewMode = 'table' | 'vertical'

export type VerticalRowEntry = {
  /** 行坐标：草稿行为负下标 -(i+1)，结果行为 0 基下标。 */
  row: number
  draft: boolean
  deleted: boolean
  /** 行轨中的显示顺序（草稿在前），也是头部「当前序号」的 1 基来源。 */
  position: number
}

export type VerticalDraftRow = { id: string; values: Record<string, string | null> }

export function verticalRowExists(row: number | undefined, draftCount: number, rowCount: number): boolean {
  if (row === undefined) return false
  return row < 0 ? -row - 1 < draftCount : row >= 0 && row < rowCount
}

/** 纵向视图行轨：草稿行在前，随后是结果行；待删除行保留在结果行序列中并带标记。 */
export function verticalRowEntries(draftCount: number, rowCount: number, deleted?: ReadonlySet<number>): VerticalRowEntry[] {
  const entries: VerticalRowEntry[] = []
  for (let i = 0; i < draftCount; i += 1) entries.push({ row: -(i + 1), draft: true, deleted: false, position: entries.length })
  for (let row = 0; row < rowCount; row += 1) entries.push({ row, draft: false, deleted: deleted?.has(row) ?? false, position: entries.length })
  return entries
}

/** 当前选中行有效时保留；否则回退到首个可见行（草稿行优先，其次第 1 条结果），无行时不变。 */
export function verticalActiveRow(selectedRow: number | undefined, draftCount: number, rowCount: number): number | undefined {
  if (verticalRowExists(selectedRow, draftCount, rowCount)) return selectedRow
  if (draftCount > 0) return -1
  if (rowCount > 0) return 0
  return undefined
}

export type VerticalCellValue = { raw: string | null; value: string | null; assigned: boolean; dirty: boolean }

/** 已有行字段值：读取未保存改值覆盖后的结果，并标出是否被修改。 */
export function verticalExistingCellValue(
  result: Result,
  index: GridCellIndex,
  changed: Record<string, Record<string, string | null>>,
  row: number,
  col: number,
): VerticalCellValue {
  const raw = result.rows[row]?.[col] ?? null
  const value = gridExistingCellValue(result, index, changed, row, col, raw)
  return { raw, value, assigned: true, dirty: value !== raw }
}

/** 草稿行字段值：未填写过与填了 NULL 必须分开，前者显示「默认值」。 */
export function verticalDraftCellValue(draft: VerticalDraftRow | undefined, column: string): VerticalCellValue {
  const assigned = draft !== undefined && Object.prototype.hasOwnProperty.call(draft.values, column)
  const raw = assigned ? draft!.values[column] ?? null : null
  return { raw, value: raw, assigned, dirty: assigned }
}

const VERTICAL_VALUE_LIMIT = 600

export type VerticalTextTone = 'value' | 'null' | 'empty' | 'unassigned'

/** 纵向视图值展示：NULL / 空串 / 默认值各有语义，长值保留换行并截断到安全长度。 */
export function verticalCellText(cell: Pick<VerticalCellValue, 'value' | 'assigned'>): { text: string; tone: VerticalTextTone } {
  if (!cell.assigned) return { text: '默认值', tone: 'unassigned' }
  if (cell.value === null) return { text: 'NULL', tone: 'null' }
  if (cell.value === '') return { text: '""', tone: 'empty' }
  return { text: formatPreview(cell.value, VERTICAL_VALUE_LIMIT), tone: 'value' }
}