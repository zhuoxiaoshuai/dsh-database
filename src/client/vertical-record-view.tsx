import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Result } from '../shared/workbench.ts'
import { isLongCell } from '../shared/cell-value.ts'
import { ResultRowDeleteContext } from './result-head-context.ts'
import { assistNativeInputKeyDown } from './workspace/parts/controls/native-input-assist.ts'
import { formatType, type ColumnInfoField } from './column-info.ts'
import { buildGridCellIndex, gridCellLockReason, gridCellWritable } from './grid-cell-access.ts'
import {
  verticalActiveRow,
  verticalCellText,
  verticalDraftCellValue,
  verticalExistingCellValue,
  verticalRowEntries,
  verticalRowExists,
  type VerticalDraftRow,
} from './vertical-record-model.ts'
import type { CellPos } from './grid-copy/selection.ts'

export type VerticalRecordViewProps = {
  result: Result
  columnFields?: readonly (ColumnInfoField | null | undefined)[]
  columnComments?: readonly (string | undefined)[]
  readOnly?: boolean
  allowInsert?: boolean
  primaryKeys: string[]
  changed: Record<string, Record<string, string | null>>
  draftRows: readonly VerticalDraftRow[]
  deletedRows?: readonly number[]
  selected?: CellPos
  editing?: CellPos
  autoIncrement?: string[]
  editableColumns?: string[]
  insertableColumns?: string[]
  columnOrder?: readonly number[]
  matches?: readonly CellPos[]
  currentMatch?: CellPos
  headerMatchColumns?: readonly number[]
  currentColumn?: number
  onSelect(pos: CellPos): void
  onEditStart(pos: CellPos): void
  onEditBlocked?(pos: CellPos, reason?: string): void
  onEditCommit(pos: CellPos, value: string | null): void
  onEditCancel(): void
  onEditDirty?(dirty: boolean): void
  onDraftChange?(id: string, column: string, value: string | null): void
  onDetailEdit?(pos: CellPos): void
  onRowsDelete?(rows: number[]): void
  canDeleteRows?: boolean
  emptyRetry?(): void
}

/** 纵向字段输入框：挂载首帧即带原值并聚焦，Enter/失焦提交、Esc 取消，与表格单格编辑保持同一语义。 */
function VerticalCellEditor({ initial, label, onCommit, onCancel, onDirty }: {
  initial: string
  label: string
  onCommit(value: string): void
  onCancel(): void
  onDirty(dirty: boolean): void
}) {
  const [draft, setDraft] = useState(initial)
  const inputRef = useRef<HTMLInputElement>(null)
  const finished = useRef(false)
  const changeDraft = (next: string) => {
    setDraft(next)
    onDirty(next !== initial)
  }
  useLayoutEffect(() => {
    const input = inputRef.current
    if (!input) return
    input.focus({ preventScroll: true })
    input.setSelectionRange(initial.length, initial.length)
  }, [])
  const finish = (commit: boolean) => {
    if (finished.current) return
    finished.current = true
    onDirty(false)
    if (commit) onCommit(draft)
    else onCancel()
  }
  return <input
    ref={inputRef}
    className="db-vr-editor"
    aria-label={`编辑 ${label}`}
    value={draft}
    onChange={event => changeDraft(event.target.value)}
    onKeyDown={event => {
      if (assistNativeInputKeyDown(event, draft, changeDraft)) return
      event.stopPropagation()
      if (event.key === 'Enter') { event.preventDefault(); finish(draft !== initial) }
      else if (event.key === 'Escape') { event.preventDefault(); finish(false) }
    }}
    onBlur={() => finish(draft !== initial)}
  />
}

export function VerticalRecordView({
  result, columnFields, columnComments, readOnly, allowInsert, primaryKeys, changed, draftRows, deletedRows,
  selected, editing, autoIncrement, editableColumns, insertableColumns, columnOrder, matches, currentMatch,
  headerMatchColumns, currentColumn, onSelect, onEditStart, onEditBlocked, onEditCommit, onEditCancel,
  onEditDirty, onDraftChange, onDetailEdit, onRowsDelete, canDeleteRows, emptyRetry,
}: VerticalRecordViewProps) {
  const identity = useMemo(() => new Set(autoIncrement || []), [autoIncrement])
  const editable = useMemo(() => editableColumns ? new Set(editableColumns) : undefined, [editableColumns])
  const insertable = useMemo(() => insertableColumns ? new Set(insertableColumns) : editable, [insertableColumns, editable])
  const deletedSet = useMemo(() => new Set(deletedRows ?? []), [deletedRows])
  const index = useMemo(() => buildGridCellIndex(result, primaryKeys, identity), [result, primaryKeys, identity])
  const order = useMemo(
    () => columnOrder && columnOrder.length === result.columns.length ? columnOrder : result.columns.map((_, i) => i),
    [columnOrder, result.columns],
  )
  const entries = useMemo(
    () => verticalRowEntries(draftRows.length, result.rows.length, deletedSet),
    [draftRows.length, result.rows.length, deletedSet],
  )
  const activeRow = verticalActiveRow(selected?.row, draftRows.length, result.rows.length)
  const activeEntry = activeRow === undefined ? undefined : entries.find(entry => entry.row === activeRow)
  const selectedCol = selected && selected.row === activeRow ? selected.col : undefined
  const railRef = useRef<HTMLDivElement>(null)

  // 进入纵向视图或行数变化后，若没有有效选中行，回落到首个可见行（草稿行优先，其次第 1 条结果）。
  useEffect(() => {
    if (verticalRowExists(selected?.row, draftRows.length, result.rows.length)) return
    const next = verticalActiveRow(undefined, draftRows.length, result.rows.length)
    if (next === undefined) return
    const col = selected && selected.col >= 0 && selected.col < result.columns.length ? selected.col : 0
    onSelect({ row: next, col })
  }, [selected?.row, selected?.col, draftRows.length, result.rows.length, result.columns.length])

  // 底栏删除按钮经 ResultRowDeleteContext 触发：纵向视图用当前选中行注册同一入口，避免表格壳卸载后按钮失效。
  const rowDeleteApi = useContext(ResultRowDeleteContext)
  const deleteHandler = useRef<() => void>(() => {})
  deleteHandler.current = () => {
    if (editing || activeRow === undefined || !onRowsDelete || !canDeleteRows) return
    onRowsDelete([activeRow])
  }
  useEffect(() => rowDeleteApi?.register(() => deleteHandler.current()), [rowDeleteApi])
  useEffect(() => {
    rowDeleteApi?.report({ count: activeRow === undefined ? 0 : 1, enabled: !!onRowsDelete && !!canDeleteRows && activeRow !== undefined })
  }, [rowDeleteApi, onRowsDelete, canDeleteRows, activeRow])

  // 查找跨行命中或键盘切行后，把当前行滚进行轨可视区。
  useEffect(() => {
    if (activeRow === undefined) return
    railRef.current?.querySelector<HTMLElement>('.db-vr-rail-item.is-active')?.scrollIntoView({ block: 'nearest' })
  }, [activeRow, entries.length])

  const selectRow = (row: number) => {
    if (row === activeRow) return
    const col = selected && selected.col >= 0 && selected.col < result.columns.length ? selected.col : 0
    onSelect({ row, col })
  }

  const beginEdit = (pos: CellPos, cellValue: string | null) => {
    const column = result.columns[pos.col]
    if (column === undefined) return
    const isDraft = pos.row < 0
    if (!gridCellWritable({ result, index, deleted: deletedSet, editable, insertable, row: pos.row, col: pos.col, value: cellValue, readOnly, allowInsert })) {
      const allowed = isDraft ? (allowInsert ?? !readOnly) : !readOnly
      onEditBlocked?.(pos, allowed ? gridCellLockReason({ result, index, deleted: deletedSet, editable, insertable, row: pos.row, col: pos.col, value: cellValue }) : undefined)
      return
    }
    onSelect(pos)
    if (isLongCell(cellValue)) { onDetailEdit?.(pos); return }
    onEditStart(pos)
  }

  const firstCol = order.find(col => col >= 0 && col < result.columns.length) ?? 0
  const matchSet = useMemo(() => new Set((matches ?? []).map(pos => `${pos.row}:${pos.col}`)), [matches])
  const currentMatchKey = currentMatch ? `${currentMatch.row}:${currentMatch.col}` : ''
  const fieldMatchSet = useMemo(() => new Set(headerMatchColumns ?? []), [headerMatchColumns])

  const railText = (row: number, draft: boolean) => {
    if (firstCol >= result.columns.length) return verticalCellText({ value: null, assigned: true })
    const column = result.columns[firstCol]
    const cell = draft
      ? verticalDraftCellValue(draftRows[-row - 1], column)
      : verticalExistingCellValue(result, index, changed, row, firstCol)
    return verticalCellText(cell)
  }

  return <div className="db-vr" data-view="vertical" onKeyDown={event => {
    const target = event.target as HTMLElement | null
    if (target?.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]')) return
    if (editing || activeRow === undefined) return
    if (event.key === 'Delete' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
      if (!onRowsDelete || !canDeleteRows) return
      event.preventDefault(); event.stopPropagation()
      onRowsDelete([activeRow])
      return
    }
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
    const entryIndex = entries.findIndex(entry => entry.row === activeRow)
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      const next = entries[entryIndex + (event.key === 'ArrowUp' ? -1 : 1)]
      if (!next) return
      event.preventDefault(); event.stopPropagation()
      selectRow(next.row)
      return
    }
    if (event.key === 'Home' || event.key === 'End' || event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      const first = entries[event.key === 'Home' ? 0 : entries.length - 1]
      if (event.key === 'Home' || event.key === 'End') {
        if (!first) return
        event.preventDefault(); event.stopPropagation()
        selectRow(first.row)
        return
      }
      const colIndex = order.indexOf(selectedCol ?? order[0] ?? 0)
      const nextCol = order[Math.max(0, Math.min(order.length - 1, colIndex + (event.key === 'ArrowLeft' ? -1 : 1)))]
      if (nextCol === undefined) return
      event.preventDefault(); event.stopPropagation()
      onSelect({ row: activeRow, col: nextCol })
    }
  }}>
    <div className="db-vr-head">
      <span className="db-vr-head-row">行</span>
      <span className="db-vr-head-meta">{activeEntry ? `${activeEntry.position + 1} / ${entries.length}` : `0 / ${entries.length}`}</span>
    </div>
    {entries.length === 0
      ? <div className="db-grid-empty db-vr-empty">
        <p className="db-info-note">没有返回行。</p>
        {emptyRetry && <button type="button" className="db-grid-empty-retry" title="重新执行当前语句" onClick={emptyRetry}>重新执行</button>}
      </div>
      : <div className="db-vr-main">
        <div className="db-vr-rail" role="listbox" aria-label="结果行" ref={railRef}>
          {entries.map(entry => {
            const shown = railText(entry.row, entry.draft)
            const active = entry.row === activeRow
            return <button
              key={entry.row}
              type="button"
              role="option"
              aria-selected={active}
              aria-label={entry.draft ? `选中新增草稿行` : `选中第 ${entry.row + 1} 行`}
              className={['db-vr-rail-item', active ? 'is-active' : '', entry.draft ? 'is-draft' : '', entry.deleted ? 'is-deleted' : ''].filter(Boolean).join(' ')}
              onClick={() => selectRow(entry.row)}
            >
              <span className={`db-vr-rail-value${shown.tone !== 'value' ? ` is-${shown.tone}` : ''}`}>{shown.text}</span>
              <span className="db-vr-rail-no">{entry.draft ? <span className="db-draft-mark" title="新增草稿行">新</span> : entry.deleted ? <span className="db-row-deleted-dot" title="待保存删除" aria-label="待保存删除" /> : entry.row + 1}</span>
            </button>
          })}
        </div>
        <div className="db-vr-fields" tabIndex={-1}>
          {activeRow !== undefined && order.map(col => {
            const column = result.columns[col]
            if (column === undefined) return null
            const draft = activeRow < 0
            const draftRow = draft ? draftRows[-activeRow - 1] : undefined
            const cell = draft ? verticalDraftCellValue(draftRow, column) : verticalExistingCellValue(result, index, changed, activeRow, col)
            const shown = verticalCellText(cell)
            const pos: CellPos = { row: activeRow, col }
            const isEditing = editing?.row === activeRow && editing?.col === col
            const isSelected = selectedCol === col
            const hitKey = `${activeRow}:${col}`
            const field = columnFields?.[col]
            const type = formatType(field, result.columnMeta?.[col])
            const isMatch = matchSet.has(hitKey)
            const isCurrentMatch = currentMatchKey === hitKey
            const isFieldMatch = fieldMatchSet.has(col)
            const isCurrentField = currentColumn === col
            const writable = gridCellWritable({ result, index, deleted: deletedSet, editable, insertable, row: activeRow, col, value: cell.value, readOnly, allowInsert })
            const seed = draft
              ? draftRow && Object.prototype.hasOwnProperty.call(draftRow.values, column) ? draftRow.values[column] ?? '' : ''
              : cell.value ?? ''
            return <div
              key={column}
              className={[
                'db-vr-row',
                isSelected ? 'is-selected' : '',
                isMatch ? 'is-match' : '',
                isCurrentMatch ? 'is-match-current' : '',
                cell.dirty ? 'is-changed' : '',
                draft ? 'is-draft' : '',
                draft && !cell.assigned ? 'is-unassigned' : '',
                !writable ? 'is-locked' : '',
                entryDeleted(deletedSet, activeRow) ? 'is-deleted' : '',
              ].filter(Boolean).join(' ')}
              data-row={activeRow}
              data-col={col}
              role="group"
              aria-label={`${column} ${shown.text}`}
              tabIndex={0}
              onClick={() => onSelect(pos)}
              onDoubleClick={() => { if (!isEditing) beginEdit(pos, cell.value) }}
              onKeyDown={event => {
                if (event.target !== event.currentTarget) return
                if (event.key === 'Enter' || event.key === 'F2') { event.preventDefault(); if (!isEditing) beginEdit(pos, cell.value) }
              }}
            >
              <div
                className={['db-vr-label', isFieldMatch ? 'is-field-match' : '', isCurrentField ? 'is-field-current' : ''].filter(Boolean).join(' ')}
                data-vr-col={col}
                title={[column, type, columnComments?.[col] || field?.comment].filter(Boolean).join(' · ')}
              >
                <span className="db-vr-name">{column}</span>
                {type && <span className="db-vr-type">{type}</span>}
              </div>
              <div className={`db-vr-value${shown.tone !== 'value' ? ` is-${shown.tone}` : ''}`}>
                {isEditing ? <VerticalCellEditor
                  key={`${activeRow}:${col}`}
                  initial={seed}
                  label={column}
                  onCommit={value => {
                    if (draft) { onDraftChange?.(draftRow!.id, column, value); onEditCancel() }
                    else onEditCommit(pos, value)
                  }}
                  onCancel={onEditCancel}
                  onDirty={dirty => onEditDirty?.(dirty)}
                /> : <span className="db-vr-value-text">{shown.text}</span>}
              </div>
            </div>
          })}
        </div>
      </div>}
  </div>
}

function entryDeleted(deleted: ReadonlySet<number>, row: number): boolean {
  return row >= 0 && deleted.has(row)
}