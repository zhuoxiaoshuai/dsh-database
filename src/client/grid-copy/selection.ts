export type CellPos = { row: number; col: number }
export type GridSelection =
  /** `columns` 可选：列置顶后「视觉相邻 ≠ 原始下标相邻」，跨置顶边界框选时必须带上显式列集。 */
  | { kind: 'range'; r1: number; c1: number; r2: number; c2: number; columns?: number[] }
  | { kind: 'columns'; columns: number[] }

export function cellSelection(pos: CellPos): GridSelection {
  return { kind: 'range', r1: pos.row, c1: pos.col, r2: pos.row, c2: pos.col }
}

/**
 * 列选区：有 `order`（列置顶后的显示顺序）时按显示位取区间，列集保持显示顺序；
 * 没有则沿用原始下标区间，行数/顺序与未支持置顶前完全一致。
 */
export function selectColumn(current: GridSelection | undefined, col: number, anchor: number | null, extend: boolean, toggle: boolean, order?: readonly number[]): GridSelection {
  const at = (value: number) => order ? order.indexOf(value) : value
  if (extend && anchor !== null && order) {
    const from = at(anchor), to = at(col)
    if (from >= 0 && to >= 0) {
      const low = Math.min(from, to), high = Math.max(from, to)
      return { kind: 'columns', columns: order.slice(low, high + 1) }
    }
  }
  if (extend && anchor !== null) {
    const low = Math.min(anchor, col), high = Math.max(anchor, col)
    return { kind: 'columns', columns: Array.from({ length: high - low + 1 }, (_, i) => low + i) }
  }
  const columns = toggle && current?.kind === 'columns' ? current.columns : []
  // 未置顶时仍按下标升序（与改动前逐字一致的复制顺序）；置顶后按显示顺序排列。
  const next = columns.includes(col) ? columns.filter(value => value !== col) : [...columns, col]
  return { kind: 'columns', columns: order ? [...next].sort((a, b) => at(a) - at(b)) : [...next].sort((a, b) => a - b) }
}

/** Draft rows render as -1, -2, … above loaded data rows. */
function visualRow(row: number, draftCount: number, dataCount: number): number | null {
  if (!Number.isInteger(row)) return null
  if (row < 0) {
    const index = -row - 1
    return index < draftCount ? index : null
  }
  return row < dataCount ? draftCount + row : null
}

export function selectionContains(selection: GridSelection | undefined, pos: CellPos, draftCount: number, dataCount: number): boolean {
  if (!selection) return false
  const here = visualRow(pos.row, draftCount, dataCount)
  if (here === null) return false
  if (selection.kind === 'columns') return selection.columns.includes(pos.col)
  const start = visualRow(selection.r1, draftCount, dataCount), end = visualRow(selection.r2, draftCount, dataCount)
  const columnHit = selection.columns
    ? selection.columns.includes(pos.col)
    : pos.col >= Math.min(selection.c1, selection.c2) && pos.col <= Math.max(selection.c1, selection.c2)
  return start !== null && end !== null && here >= Math.min(start, end) && here <= Math.max(start, end) && columnHit
}

export function selectionRows(selection: GridSelection, draftCount: number, dataCount: number): number[] {
  let low = 0, high = draftCount + dataCount - 1
  if (selection.kind === 'columns' && !selection.columns.length) return []
  if (selection.kind === 'range') {
    const start = visualRow(selection.r1, draftCount, dataCount), end = visualRow(selection.r2, draftCount, dataCount)
    if (start === null || end === null) return []
    low = Math.min(start, end); high = Math.max(start, end)
  }
  return Array.from({ length: Math.max(0, high - low + 1) }, (_, i) => {
    const index = low + i
    return index < draftCount ? -(index + 1) : index - draftCount
  })
}

/**
 * 选区列集：列选区与纯下标区间一律按**下标升序**（复制契约：不连续列按表顺序输出），
 * 只有显式列集（列置顶后跨列框选）原样返回——它已经是显示顺序。
 */
export function selectionColumns(selection: GridSelection, columnCount: number): number[] {
  if (selection.kind === 'columns') return Array.from({ length: columnCount }, (_, i) => i).filter(col => selection.columns.includes(col))
  if (selection.columns) return selection.columns.slice()
  return Array.from({ length: columnCount }, (_, i) => i).filter(col => col >= Math.min(selection.c1, selection.c2) && col <= Math.max(selection.c1, selection.c2))
}

function sameColumns(a: readonly number[], b: readonly number[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

/** 框选拖拽每帧都要比较前后选区：全等时返回 true，调用方据此跳过提交与新对象分配。 */
export function sameSelection(a: GridSelection | null | undefined, b: GridSelection | null | undefined): boolean {
  if (a === b) return true
  if (!a || !b) return false
  if (a.kind === 'columns' && b.kind === 'columns') return sameColumns(a.columns, b.columns)
  if (a.kind === 'columns' || b.kind === 'columns') return false
  if (a.r1 !== b.r1 || a.c1 !== b.c1 || a.r2 !== b.r2 || a.c2 !== b.c2) return false
  if (a.columns === undefined || b.columns === undefined) return a.columns === b.columns
  return sameColumns(a.columns, b.columns)
}
