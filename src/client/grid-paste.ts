import type { CellPos } from './grid-copy/selection.ts'

export type PastePlanCell = CellPos & { value: string }

export type PastePlan = {
  /** 写入当前结果集已有行（含未保存新增草稿行，草稿行下标为负）的单元格。 */
  edits: PastePlanCell[]
  /** 超出表尾时自动追加的新增草稿行（只含可写列）。 */
  newDrafts: Record<string, string | null>[]
  /** 实际写入的单元格数（含新增草稿行内的写入）。 */
  written: number
  /** 因只读/不可插入而跳过的单元格数。 */
  skipped: number
  /** 超出结果列范围被忽略的单元格数。 */
  ignored: number
}

/**
 * 解析 Excel / 表格复制产生的 TSV：
 * - 制表符分列，CRLF/LF 分行；
 * - 字段以双引号包裹时可包含制表符、换行，"" 表示一个双引号（Excel 标准复制格式）；
 * - 末尾单个换行不产生多余空行。
 */
export function parseTsv(text: string): string[][] {
  if (!text) return []
  const source = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  let atFieldStart = true
  for (let i = 0; i < source.length; i++) {
    const ch = source[i]
    if (quoted) {
      if (ch === '"') {
        if (source[i + 1] === '"') { field += '"'; i++ }
        else quoted = false
      } else field += ch
      continue
    }
    if (ch === '"' && atFieldStart) { quoted = true; atFieldStart = false; continue }
    if (ch === '\t') { row.push(field); field = ''; atFieldStart = true; continue }
    if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; atFieldStart = true; continue }
    field += ch
    atFieldStart = false
  }
  if (field !== '' || row.length > 0) { row.push(field); rows.push(row) }
  return rows
}

/**
 * 计算从锚点格向右向下铺开的粘贴计划。纯函数：不读剪贴板、不改状态。
 * 行序按用户看到的表格顺序：新增草稿行在上、已加载数据行在下；越过后自动补新增草稿行。
 */
export function planPaste(input: {
  matrix: readonly (readonly string[])[]
  anchor: CellPos
  draftCount: number
  dataCount: number
  columns: readonly string[]
  /** 显示顺序（显示位 → 原始列下标），未置顶时为恒等顺序。 */
  order: readonly number[]
  /** 目标格是否可写（由调用方复用与单格编辑相同的锁定判定）。 */
  writable(row: number, col: number, value: string): boolean
}): PastePlan {
  const { matrix, anchor, draftCount, dataCount, columns, order, writable } = input
  const empty: PastePlan = { edits: [], newDrafts: [], written: 0, skipped: 0, ignored: 0 }
  if (!matrix.length) return empty
  const visualOf = (row: number): number | null => {
    if (!Number.isInteger(row)) return null
    if (row < 0) {
      const index = -row - 1
      return index < draftCount ? index : null
    }
    return row < dataCount ? draftCount + row : null
  }
  const anchorVisual = visualOf(anchor.row)
  const startDisplay = order.indexOf(anchor.col)
  if (anchorVisual === null || startDisplay < 0) return empty

  const totalExisting = draftCount + dataCount
  const plan: PastePlan = { edits: [], newDrafts: [], written: 0, skipped: 0, ignored: 0 }
  // 需要额外追加的草稿行按需占位，保证行内先后顺序。
  const extraDrafts: Record<string, string | null>[] = []
  for (let r = 0; r < matrix.length; r++) {
    const visual = anchorVisual + r
    const extraIndex = visual >= totalExisting ? visual - totalExisting : -1
    if (extraIndex >= 0) while (extraDrafts.length <= extraIndex) extraDrafts.push({})
    for (let c = 0; c < matrix[r].length; c++) {
      const displayCol = startDisplay + c
      if (displayCol >= order.length) { plan.ignored++; continue }
      const col = order[displayCol]
      const column = columns[col]
      if (column === undefined) { plan.ignored++; continue }
      const value = matrix[r][c] ?? ''
      if (extraIndex >= 0) {
        // 新草稿行的写入判定用负下标（draft=true）；未写入的列保持未提供，走数据库默认值。
        const probeRow = -(totalExisting + extraIndex + 1)
        if (!writable(probeRow, col, value)) { plan.skipped++; continue }
        extraDrafts[extraIndex][column] = value
        plan.written++
        continue
      }
      const row = visual < draftCount ? -(visual + 1) : visual - draftCount
      if (!writable(row, col, value)) { plan.skipped++; continue }
      plan.edits.push({ row, col, value })
      plan.written++
    }
  }
  plan.newDrafts = extraDrafts
  return plan
}

/** 从最近复制的行（按列名保存）生成新增草稿值，只保留可插入列。 */
export function planCopiedRowPaste(input: {
  rows: readonly (readonly [string, string | null][])[]
  insertable: (column: string) => boolean
}): { drafts: Record<string, string | null>[]; filled: number; skippedColumns: number } {
  const drafts = input.rows.map(entries => {
    const values: Record<string, string | null> = {}
    for (const [column, value] of entries) if (input.insertable(column)) values[column] = value
    return values
  })
  const first = input.rows[0] || []
  const filled = first.filter(([column]) => input.insertable(column)).length
  return { drafts, filled, skippedColumns: Math.max(0, first.length - filled) }
}