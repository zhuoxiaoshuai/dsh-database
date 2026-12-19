import { selectionColumns, selectionRows, type CellPos, type GridSelection } from './grid-copy/selection.ts'

export type BulkTarget = CellPos & { writable: boolean }

/**
 * 枚举当前选区的全部格（只含当前结果集已载入行与新增草稿行）。
 * 行按用户可见顺序（草稿行在上、数据行在下），列按显示顺序（未置顶时原始顺序）。
 */
export function selectionTargets(input: {
  selection: GridSelection | undefined
  selected: CellPos | undefined
  draftCount: number
  dataCount: number
  columnCount: number
  order: readonly number[]
}): CellPos[] {
  const { selection, selected, draftCount, dataCount, columnCount, order } = input
  if (!columnCount) return []
  const current: GridSelection | undefined = selection ?? (selected ? { kind: 'range', r1: selected.row, c1: selected.col, r2: selected.row, c2: selected.col } : undefined)
  if (!current) return []
  const rows = selectionRows(current, draftCount, dataCount)
  const columns = selectionColumns(current, columnCount)
  // 显示顺序：置顶列在前、其余列按原始顺序；复制契约仍由 selectionColumns 保持，填表顺序只影响操作遍历。
  const display = order.length === columnCount ? [...columns].sort((a, b) => order.indexOf(a) - order.indexOf(b)) : columns
  const cells: CellPos[] = []
  for (const row of rows) for (const col of display) cells.push({ row, col })
  return cells
}

/** 只保留可写格，并给出只读跳过数。 */
export function partitionBulkTargets<T extends CellPos>(targets: readonly T[], isWritable: (pos: T) => boolean): { writable: T[]; skipped: number } {
  const writable: T[] = []
  let skipped = 0
  for (const target of targets) {
    if (isWritable(target)) writable.push(target)
    else skipped++
  }
  return { writable, skipped }
}