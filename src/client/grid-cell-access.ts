import type { Result } from '../shared/workbench.ts'
import { isBinaryPlaceholder } from '../shared/cell-value.ts'
import { rowKey as gridRowKey } from './editable-grid-state.ts'

/** 表格与纵向视图共用的单元格查表结果：一次性扫完结果集，渲染时只做 O(1) 判定。 */
export type GridCellIndex = {
  colIndexOf: Map<string, number>
  rowKeys: (string | undefined)[]
  incomplete: Set<string>
  notWritable: boolean[]
  complexKind: boolean[]
  identityColumn: boolean[]
  binaryIndices: Set<number> | null
}

export function buildGridCellIndex(
  result: Result,
  primaryKeys: readonly string[],
  identity: ReadonlySet<string>,
): GridCellIndex {
  const columns = result.columns
  const colIndexOf = new Map<string, number>()
  columns.forEach((column, index) => { if (!colIndexOf.has(column)) colIndexOf.set(column, index) })
  const rowKeys = result.rows.map((row, index) => gridRowKey(result, primaryKeys, row, index))
  const incomplete = new Set<string>()
  for (const state of result.cellStates ?? []) {
    if (state.status !== 'complete') incomplete.add(`${state.row}:${state.column}`)
  }
  const notWritable = columns.map((_, index) => result.columnMeta?.[index]?.capabilities?.writable === false)
  const complexKind = columns.map((_, index) => ['object', 'lob', 'xml'].includes(result.columnMeta?.[index]?.kind || ''))
  const identityColumn = columns.map(column => identity.has(column))
  const binaryIndices = Array.isArray(result.binaryColumns) ? new Set(result.binaryColumns) : null
  return { colIndexOf, rowKeys, incomplete, notWritable, complexKind, identityColumn, binaryIndices }
}

export function gridCellIsBinary(index: GridCellIndex, colIndex: number, value: string | null): boolean {
  return index.binaryIndices ? index.binaryIndices.has(colIndex) : isBinaryPlaceholder(value)
}

/** 已有行叠加上未保存修改后的值；行键缺失（无主键）时返回原值。 */
export function gridExistingCellValue(
  result: Result,
  index: GridCellIndex,
  changed: Record<string, Record<string, string | null>>,
  row: number,
  col: number,
  raw: string | null,
): string | null {
  const key = index.rowKeys[row]
  if (!key) return raw
  const overlay = changed[key]
  const column = result.columns[col]
  if (overlay && Object.prototype.hasOwnProperty.call(overlay, column)) return overlay[column]
  return raw
}

export type GridCellLockInput = {
  result: Result
  index: GridCellIndex
  deleted?: ReadonlySet<number>
  editable?: ReadonlySet<string>
  insertable?: ReadonlySet<string>
  row: number
  col: number
  value: string | null
}

/** 锁定原因：所有拦截路径都必须能说清“为什么不能改”，供调用方展示可见反馈。 */
export function gridCellLockReason(input: GridCellLockInput): string {
  const { result, index, deleted, editable, insertable, row, col, value } = input
  const column = result.columns[col]
  if (column === undefined) return '该字段不可编辑。'
  const draft = row < 0
  if (!draft && deleted?.has(row)) return '该行已标记删除，保存前可在对比弹窗还原。'
  if (index.notWritable[col]) return '该字段不可编辑。'
  if (!draft && index.incomplete.has(`${row}:${col}`)) return '该单元格内容尚未完整读取，暂不可编辑。'
  if (index.complexKind[col]) return '复杂类型字段请在字段详情中查看。'
  if (index.identityColumn[col]) return '自增列或生成列不可修改。'
  const allowed = draft ? insertable : editable
  if (allowed && !allowed.has(column)) return '该字段不在当前维护能力范围内。'
  if (gridCellIsBinary(index, col, value)) return '二进制字段只支持查看。'
  return ''
}

/** 目标格是否可写入：行级门禁（已有行 !readOnly、草稿行 allowInsert ?? !readOnly）叠加单元格锁定判定。 */
export function gridCellWritable(input: GridCellLockInput & { readOnly?: boolean; allowInsert?: boolean }): boolean {
  const draft = input.row < 0
  const rowAllowed = draft ? (input.allowInsert ?? !input.readOnly) : !input.readOnly
  if (!rowAllowed) return false
  return gridCellLockReason(input) === ''
}