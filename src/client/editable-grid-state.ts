import type { Result } from '../shared/workbench.ts'
import type { DmlOp } from './execute-dml.ts'

/** 页面负责目标和别名映射；这里只组装草稿，不读取连接或派发写入。 */
export function gridDraftOperations(input: {
  result: Result
  drafts: { id: string; values: Record<string, string | null> }[]
  changed: CellChanges
  rowKey(row: (string | null)[], index: number): string
  sourceValues?(values: Record<string, string | null>): Record<string, string | null>
  sourceObject?(row: (string | null)[]): Record<string, string | null>
}): { operations: DmlOp[]; error?: string } {
  const { result, drafts, changed } = input
  const valuesOf = input.sourceValues || (values => ({ ...values }))
  const originalOf = input.sourceObject || (row => rowObject(result.columns, row))
  const operations: DmlOp[] = drafts.map(draft => ({ kind: 'insert', draftId: draft.id, values: valuesOf(draft.values) }))
  const changedEntries = Object.entries(changed)
  // 行键索引只建一次：逐行 findIndex + rowKey 在成批修改时是 O(行数 × 修改数)。
  const indexByKey = new Map<string, number>()
  if (changedEntries.length) {
    result.rows.forEach((row, i) => {
      const key = input.rowKey(row, i)
      if (!indexByKey.has(key)) indexByKey.set(key, i)
    })
  }
  for (const [key, values] of changedEntries) {
    const index = indexByKey.get(key) ?? -1
    if (index >= 0) operations.push({ kind: 'update', rowKey: key, values: valuesOf(values), original: originalOf(result.rows[index]) })
  }
  const error = operations.some(op => op.kind === 'insert' && !Object.keys(op.values).length)
    ? '新增行没有可提交字段，请填写字段或删除该草稿。' : !operations.length ? '没有待保存的修改。' : undefined
  return { operations, error }
}

export type CellPosition = { row: number; col: number }
export type CellChanges = Record<string, Record<string, string | null>>
export type GridDraftRow = { id: string; values: Record<string, string | null> }
export type GridDraftState = { changed: CellChanges; draftRows: GridDraftRow[]; deletedRows: Record<string, number> }
export type GridDraftHistory = { current: GridDraftState; past: GridDraftState[]; future: GridDraftState[] }
export const GRID_DRAFT_HISTORY_LIMIT = 50

export function emptyGridDraftState(): GridDraftState {
  return { changed: {}, draftRows: [], deletedRows: {} }
}

export function createGridDraftHistory(current: GridDraftState = emptyGridDraftState()): GridDraftHistory {
  return { current, past: [], future: [] }
}

export function sameGridDraftState(left: GridDraftState, right: GridDraftState): boolean {
  if (left === right) return true
  return JSON.stringify(left) === JSON.stringify(right)
}

/** 每一笔用户操作记录一个前后快照；无实际变化不入栈，新操作截断重做栈。 */
export function recordGridDraft(history: GridDraftHistory, next: GridDraftState): GridDraftHistory {
  if (sameGridDraftState(history.current, next)) return history
  return {
    current: next,
    past: [...history.past, history.current].slice(-GRID_DRAFT_HISTORY_LIMIT),
    future: [],
  }
}

/** 不产生撤销步骤的内部同步（保存中逐项落账、清空草稿），只替换当前态。 */
export function replaceGridDraftCurrent(history: GridDraftHistory, next: GridDraftState): GridDraftHistory {
  if (sameGridDraftState(history.current, next)) return history
  return { ...history, current: next }
}

export function undoGridDraft(history: GridDraftHistory): GridDraftHistory {
  if (!history.past.length) return history
  const previous = history.past[history.past.length - 1]
  return {
    current: previous,
    past: history.past.slice(0, -1),
    future: [history.current, ...history.future].slice(0, GRID_DRAFT_HISTORY_LIMIT),
  }
}

export function redoGridDraft(history: GridDraftHistory): GridDraftHistory {
  if (!history.future.length) return history
  const next = history.future[0]
  return {
    current: next,
    past: [...history.past, history.current].slice(-GRID_DRAFT_HISTORY_LIMIT),
    future: history.future.slice(1),
  }
}

/**
 * 保存成功后把已提交的改动原地并回结果集：不重新查询，页面继续显示用户按保存前看到的数据。
 * 自增、默认值等由数据库生成的值仍需显式重查后才会出现。
 */
export function applySavedEdits(input: {
  result: Result
  keys: string[]
  changed: CellChanges
  drafts: { id: string; values: Record<string, string | null> }[]
  deletedKeys: string[]
}): Result {
  const { result } = input
  const deleted = new Set(input.deletedKeys)
  const rows = result.rows
    .map((row, index) => ({ row, key: rowKey(result, input.keys, row, index) }))
    .filter(item => !deleted.has(item.key))
    .map(({ row, key }) => {
      const patch = input.changed[key]
      if (!patch) return row
      return result.columns.map((column, index) => Object.prototype.hasOwnProperty.call(patch, column) ? patch[column] : row[index])
    })
  const inserted = input.drafts.map(draft => result.columns.map(column => draft.values[column] ?? null))
  return { ...result, rows: [...rows, ...inserted] }
}

export function rowObject(columns: string[], row: (string | null)[]): Record<string, string | null> {
  return Object.fromEntries(columns.map((column, index) => [column, row[index] ?? null]))
}

export function rowKey(result: Result, keys: readonly string[], row: (string | null)[], index: number): string {
  // 唯一键可能为 NULL：多行 NULL 不能共用同一个 key，否则编辑/删除会串行；缺键值回退到稳定行号。
  if (keys.length) {
    const values = keys.map(key => row[result.columns.indexOf(key)])
    if (values.every(value => value !== null && value !== undefined)) return JSON.stringify(values)
  }
  return `#${index}`
}

export function commitCellChange(
  result: Result,
  keys: string[],
  changed: CellChanges,
  pos: CellPosition,
  value: string | null,
): CellChanges {
  const original = result.rows[pos.row]?.[pos.col]
  const key = rowKey(result, keys, result.rows[pos.row], pos.row)
  const column = result.columns[pos.col]
  if (value !== original) return { ...changed, [key]: { ...changed[key], [column]: value } }
  const nextRow = { ...changed[key] }
  delete nextRow[column]
  const next = { ...changed }
  if (Object.keys(nextRow).length) next[key] = nextRow
  else delete next[key]
  return next
}

export function selectedCellValue(
  result: Result,
  keys: string[],
  changed: CellChanges,
  pos: CellPosition,
  fallbackWhenNoKeys = true,
): string | null {
  const original = result.rows[pos.row]?.[pos.col] ?? null
  if (!keys.length && !fallbackWhenNoKeys) return original
  const key = rowKey(result, keys, result.rows[pos.row], pos.row)
  const column = result.columns[pos.col]
  return Object.prototype.hasOwnProperty.call(changed[key] || {}, column) ? changed[key][column] : original
}

/**
 * 双击进入编辑时输入框的初值：新增草稿行取草稿值，已有行优先取「未保存的改值」再回落到结果原值。
 * 只取原值会让用户改完再次双击时看到旧值，误以为上一次修改丢了。
 */
export function editingSeedValue(input: {
  result: Result
  keys: string[]
  changed: CellChanges
  drafts: { values: Record<string, string | null> }[]
  pos: CellPosition
}): string {
  const { result, pos } = input
  const column = result.columns[pos.col]
  if (pos.row < 0) {
    const value = input.drafts[-pos.row - 1]?.values[column]
    return value === null || value === undefined ? '' : value
  }
  if (!result.rows[pos.row]) return ''
  const value = selectedCellValue(result, input.keys, input.changed, pos)
  return value === null || value === undefined ? '' : value
}
