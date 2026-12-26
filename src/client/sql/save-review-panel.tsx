import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { assistNativeInputKeyDown } from '../workspace/parts/controls/native-input-assist.ts'
import { SelectionCheckbox } from '../workspace/parts/controls/selection-checkbox.tsx'
import { checkState, toggleIds } from '../selection-model.ts'
import { createPortal } from 'react-dom'
import { LoaderCircle, Trash2, Undo2, X } from 'lucide-react'
import { useWorkbenchTheme } from '../workspace/parts/theme/use-workbench-theme.ts'
import { CompareDialog } from '../workspace/parts/layout/compare-dialog.tsx'
import { cellReviewText, needsReviewDiffDetail, summarizeReviewDiff, type ReviewDiffSummary } from './save-review-diff.ts'

/** 变更对比表格的一格：同一列在不同变更类型下的原值/新值。 */
export type SaveReviewCell = {
  column: string
  /** 修改/删除：原始值。新增没有原值。 */
  before?: string | null
  /** 修改：当前新值（未改列同原值）；新增：已填值。删除没有新值。 */
  after?: string | null
  /** 新增行该列未赋值，提交时交给数据库默认值。 */
  absent?: boolean
  /** 修改行：该列存在未保存改值，渲染为「划掉的原文 + 新值」。 */
  changed?: boolean
  /** 对比弹窗里可直接点击修改新值。 */
  editable?: boolean
}

export type SaveReviewItem = {
  /** 不透明 ID：update:<rowKey> / insert:<draftId> / delete:<rowKey>。 */
  id: string
  kind: 'update' | 'insert' | 'delete'
  /** 定位胶囊：主键 / 行号。 */
  keyLabel: string
  /** 与结果列严格同序的整行快照。 */
  cells: SaveReviewCell[]
  /** 缺少完整且非空的主键/唯一键：展示但禁止勾选、编辑与提交，只允许还原。 */
  blocked?: boolean
}

type ReviewKind = SaveReviewItem['kind']
type ReviewFilter = 'all' | ReviewKind
type EditState = { itemId: string; column: string; value: string; placeholder?: string; dirty: boolean }

const VIRTUAL_ROW_THRESHOLD = 80
const VIRTUAL_OVERSCAN = 8
const VIRTUAL_INITIAL_ROWS = 24
const REVIEW_ROW_HEIGHT = 41
const REVIEW_DIFF_ROW_HEIGHT = 49

/** 修改行里存在未保存改值的单元格时展示双行 diff，行高与普通行不同；虚拟滚动按结构高度累加偏移。 */
function isDiffItem(item: SaveReviewItem): boolean {
  return item.kind === 'update' && item.cells.some(cell => cell.changed)
}

const KIND_LABEL: Record<ReviewKind, string> = { update: '修改', insert: '新增', delete: '删除' }
const FILTERS: { key: ReviewFilter; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'update', label: '修改' },
  { key: 'insert', label: '新增' },
  { key: 'delete', label: '删除' },
]

function valueNode(value: string | null | undefined): React.ReactNode {
  if (value === undefined) return <em className="db-review-default">默认值</em>
  if (value === null) return <em className="db-review-null">NULL</em>
  if (value === '') return <em className="db-review-null">""</em>
  return <span className="db-review-value">{value}</span>
}

/** 对比表格内的输入初值：NULL 留空并用占位符提示，未赋值的新增列提示「默认值」。 */
function editSeed(kind: ReviewKind, cell: SaveReviewCell): { value: string; placeholder?: string } {
  if (kind === 'insert' && cell.absent) return { value: '', placeholder: '默认值' }
  if (cell.after === null) return { value: '', placeholder: 'NULL' }
  return { value: cell.after ?? '' }
}

type ReviewDetail = { itemId: string; column: string }
type SummaryCacheEntry = { before: string | null | undefined; after: string | null | undefined; summary: ReviewDiffSummary }

/** 长文本改值：只展示去掉公共前后缀后的改动片段；完整对照在「详情」弹层里用双栏差异查看。 */
function CompactReviewDiff({ summary }: { summary: ReviewDiffSummary }) {
  const prefix = <>{summary.prefixOmitted && '…'}<span className="db-review-ctx">{summary.prefix}</span></>
  const suffix = <><span className="db-review-ctx">{summary.suffix}</span>{summary.suffixOmitted && '…'}</>
  return <span className="db-review-diff is-compact">
    <span className="db-review-old">{prefix}<span className="db-review-removed">{summary.removed || '∅'}</span>{suffix}</span>
    <span className="db-review-new">{prefix}<span className="db-review-added">{summary.added || '∅'}</span>{suffix}</span>
  </span>
}

/**
 * 保存前「变更对比」大弹窗：按结果表原列结构展示整行；
 * 修改格上行为划掉的原文、下行是新值；新值可直接点击编辑（复用结果表格的单元格编辑器样式，不改变行高/列宽），
 * 行与单元格均可单独还原（纯图标），勾选后可批量还原。
 */
export function SaveReviewPanel({
  target, connection, columns, items, saving, error, onBack, onConfirm, onRevoke, onEditCell, onRevertCell,
}: {
  target: string
  connection?: string
  /** 结果集列顺序，与每项 cells 对齐。 */
  columns: string[]
  items: SaveReviewItem[]
  saving: boolean
  error?: string
  onBack(): void
  onConfirm(): void
  onRevoke(ids: string[]): void
  onEditCell(id: string, column: string, value: string): boolean
  onRevertCell(id: string, column: string): void
}) {
  const theme = useWorkbenchTheme()
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [filter, setFilter] = useState<ReviewFilter>('all')
  const [editing, setEditing] = useState<EditState>()
  const [detail, setDetail] = useState<ReviewDetail>()
  const editingRef = useRef<EditState>()
  const detailRef = useRef<ReviewDetail>()
  detailRef.current = detail
  const editorRef = useRef<HTMLInputElement>(null)
  const dialogRef = useRef<HTMLElement>(null)
  const tableWrapRef = useRef<HTMLDivElement>(null)
  const summaryCacheRef = useRef<WeakMap<SaveReviewItem, Map<string, SummaryCacheEntry>>>(new WeakMap())

  const savableItems = useMemo(() => items.filter(item => !item.blocked), [items])
  const savableIds = useMemo(() => new Set(savableItems.map(item => item.id)), [savableItems])
  const counts = useMemo(() => ({
    update: items.filter(item => item.kind === 'update').length,
    insert: items.filter(item => item.kind === 'insert').length,
    delete: items.filter(item => item.kind === 'delete').length,
  }), [items])
  const blockedCount = items.length - savableItems.length
  const activeSelected = useMemo(() => new Set([...selected].filter(id => savableIds.has(id))), [selected, savableIds])
  const visibleItems = useMemo(
    () => filter === 'all' ? items : items.filter(item => item.kind === filter),
    [items, filter],
  )
  // 变更很多时只挂载视口附近的行（上下 spacer 占位保持滚动条总高度），避免一次生成几百行整行 DOM。
  const isVirtual = visibleItems.length > VIRTUAL_ROW_THRESHOLD
  const rowsLayout = useMemo(() => {
    const offsets = new Array<number>(visibleItems.length + 1)
    offsets[0] = 0
    for (let index = 0; index < visibleItems.length; index++) {
      offsets[index + 1] = offsets[index] + (isDiffItem(visibleItems[index]) ? REVIEW_DIFF_ROW_HEIGHT : REVIEW_ROW_HEIGHT)
    }
    return { offsets }
  }, [visibleItems])
  const [virtualRange, setVirtualRange] = useState({ start: 0, end: VIRTUAL_INITIAL_ROWS })
  const measureVirtualWindow = useCallback(() => {
    const node = tableWrapRef.current
    if (!node || !isVirtual) return
    const viewport = node.clientHeight
    if (viewport <= 0) return
    const { offsets } = rowsLayout
    const count = offsets.length - 1
    if (!count) return
    const top = Math.max(0, node.scrollTop)
    const bottom = top + viewport
    let low = 0
    let high = count - 1
    let first = count - 1
    while (low <= high) {
      const mid = (low + high) >> 1
      if (offsets[mid + 1] > top) { first = mid; high = mid - 1 } else low = mid + 1
    }
    let lo = first
    let hi = count - 1
    let last = first
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      if (offsets[mid] < bottom) { last = mid; lo = mid + 1 } else hi = mid - 1
    }
    const start = Math.max(0, first - VIRTUAL_OVERSCAN)
    const end = Math.min(count, last + 1 + VIRTUAL_OVERSCAN)
    setVirtualRange(previous => previous.start === start && previous.end === end ? previous : { start, end })
  }, [isVirtual, rowsLayout])
  useLayoutEffect(() => {
    if (!isVirtual) return
    const node = tableWrapRef.current
    measureVirtualWindow()
    if (!node) return
    const onScroll = () => measureVirtualWindow()
    node.addEventListener('scroll', onScroll, { passive: true })
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measureVirtualWindow)
    observer?.observe(node)
    return () => {
      node.removeEventListener('scroll', onScroll)
      observer?.disconnect()
    }
  }, [isVirtual, measureVirtualWindow])
  useEffect(() => {
    if (tableWrapRef.current) tableWrapRef.current.scrollTop = 0
    setVirtualRange(previous => previous.start === 0 && previous.end === VIRTUAL_INITIAL_ROWS ? previous : { start: 0, end: VIRTUAL_INITIAL_ROWS })
  }, [filter])
  const visibleSavable = useMemo(() => visibleItems.filter(item => !item.blocked), [visibleItems])
  const visibleSelected = visibleItems.filter(item => activeSelected.has(item.id)).length
  const visibleState = checkState(visibleSelected, visibleSavable.length)
  const allChecked = visibleState === 'checked'
  const partial = visibleState === 'mixed'

  const setEditState = (next: EditState | undefined) => {
    editingRef.current = next
    setEditing(next)
  }
  const changeEditing = (patch: Partial<EditState>) => {
    if (!editingRef.current) return
    setEditState({ ...editingRef.current, ...patch })
  }
  const cancelEditing = () => {
    if (!editingRef.current) return
    setEditState(undefined)
  }
  const commitEditing = (): boolean => {
    const current = editingRef.current
    if (!current) return true
    setEditState(undefined)
    if (!current.dirty) return true
    return onEditCell(current.itemId, current.column, current.value)
  }
  const confirmAll = () => {
    if (saving) return
    const current = editingRef.current
    if (current) {
      // 输入框未失焦就点「确认保存」：先把当前格的值提交进草稿与保存快照，再继续确认，避免丢掉刚输入的内容。
      setEditState(undefined)
      if (current.dirty && !onEditCell(current.itemId, current.column, current.value)) return
    }
    onConfirm()
  }
  const summaryOf = (item: SaveReviewItem, cell: SaveReviewCell): ReviewDiffSummary => {
    let entries = summaryCacheRef.current.get(item)
    if (!entries) {
      entries = new Map()
      summaryCacheRef.current.set(item, entries)
    }
    const hit = entries.get(cell.column)
    if (hit && hit.before === cell.before && hit.after === cell.after) return hit.summary
    const summary = summarizeReviewDiff(cell.before, cell.after)
    entries.set(cell.column, { before: cell.before, after: cell.after, summary })
    return summary
  }
  const openDetail = (item: SaveReviewItem, cell: SaveReviewCell) => {
    cancelEditing()
    setDetail({ itemId: item.id, column: cell.column })
  }
  const beginEdit = (item: SaveReviewItem, cell: SaveReviewCell) => {
    if (saving || item.blocked || item.kind === 'delete' || !cell.editable) return
    if (editingRef.current?.itemId === item.id && editingRef.current.column === cell.column) return
    const seed = editSeed(item.kind, cell)
    setEditState({ itemId: item.id, column: cell.column, value: seed.value, placeholder: seed.placeholder, dirty: false })
  }

  // 编辑中的行滚出渲染窗口后主动提交，避免输入框随虚拟化卸载而丢值（与失焦提交一致）。
  useEffect(() => {
    if (!isVirtual) return
    const current = editingRef.current
    if (!current) return
    const index = visibleItems.findIndex(item => item.id === current.itemId)
    const clampedStart = Math.min(virtualRange.start, Math.max(0, visibleItems.length - 1))
    const clampedEnd = Math.min(visibleItems.length, Math.max(clampedStart + 1, virtualRange.end))
    if (index >= clampedStart && index < clampedEnd) return
    commitEditing()
  }, [isVirtual, virtualRange.start, virtualRange.end, visibleItems])
  useEffect(() => {
    dialogRef.current?.focus({ preventScroll: true })
  }, [])
  useEffect(() => {
    if (!editing) return
    const input = editorRef.current
    if (!input) return
    input.focus({ preventScroll: true })
    input.select()
  }, [editing?.itemId, editing?.column])
  // 当前筛选下的项被全部还原/改回原值后回到「全部」，避免停在一个空页签。
  useEffect(() => {
    if (filter !== 'all' && !items.some(item => item.kind === filter)) setFilter('all')
  }, [items, filter])
  useEffect(() => {
    if (editing && !items.some(item => item.id === editing.itemId)) setEditState(undefined)
  }, [items, editing])
  // 详情对应的行/单元格被还原或改回原值后自动收起，避免停留在过期快照上。
  useEffect(() => {
    if (!detail) return
    const item = items.find(entry => entry.id === detail.itemId)
    const cell = item?.cells.find(entry => entry.column === detail.column)
    if (!item || !cell || item.kind !== 'update' || !cell.changed) setDetail(undefined)
  }, [items, detail])
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || saving) return
      // 输入框内的 Esc 只取消当前格编辑；由输入框自己的 keydown 处理。
      if (editingRef.current) return
      event.preventDefault()
      event.stopPropagation()
      // 详情弹层在最上层：Esc 先关它，不关闭整个变更对比弹窗。
      if (detailRef.current) { setDetail(undefined); return }
      onBack()
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  }, [saving, onBack])

  const toggle = (id: string) => {
    setSelected(current => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }
  const toggleAll = (checked: boolean) => {
    setSelected(current => toggleIds(current, visibleSavable.map(item => item.id), checked))
  }
  const revoke = (ids: string[]) => {
    if (saving || !ids.length) return
    cancelEditing()
    onRevoke(ids)
    setSelected(current => {
      const next = new Set(current)
      for (const id of ids) next.delete(id)
      return next
    })
  }
  const selectFilter = (next: ReviewFilter) => {
    if (next === filter) return
    cancelEditing()
    setFilter(next)
    setSelected(new Set())
  }
  const clampedRangeStart = isVirtual ? Math.min(virtualRange.start, Math.max(0, visibleItems.length - 1)) : 0
  const clampedRangeEnd = isVirtual
    ? Math.min(visibleItems.length, Math.max(clampedRangeStart + 1, virtualRange.end))
    : visibleItems.length
  const rangeStart = virtualRange.end > 0 ? clampedRangeStart : 0
  const renderedItems = isVirtual ? visibleItems.slice(rangeStart, clampedRangeEnd) : visibleItems
  const topPad = isVirtual ? rowsLayout.offsets[rangeStart] : 0
  const bottomPad = isVirtual ? rowsLayout.offsets[visibleItems.length] - rowsLayout.offsets[clampedRangeEnd] : 0
  const targetText = connection ? `${connection} · ${target || '未知表'}` : target || '未知表'
  const revokeSelectedLabel = activeSelected.size ? `还原所选 ${activeSelected.size} 项` : '还原所选'
  const detailItem = detail ? items.find(item => item.id === detail.itemId) : undefined
  const detailCell = detail && detailItem ? detailItem.cells.find(cell => cell.column === detail.column) : undefined

  const content = <div
    className={`db-workbench db-save-review-layer${theme.dark ? ' db-dark' : ''}`}
    {...theme.attributes}
    style={theme.style}
    role="presentation"
  >
    <section ref={dialogRef} className="db-save-review" role="dialog" aria-modal="true" aria-label="变更预览" tabIndex={-1}>
      <header className="db-save-review-head">
        <strong className="db-save-review-title">变更预览</strong>
        <span className="db-save-review-target" title={targetText}>{targetText}</span>
        <button type="button" className="db-save-review-close" aria-label="关闭" disabled={saving} onClick={onBack}>
          <X size={16} strokeWidth={1.8} aria-hidden="true" />
        </button>
      </header>

      <div className="db-review-toolbar">
        <div className="db-review-tabs" role="tablist" aria-label="变更类型">
          {FILTERS.map(tab => {
            const count = tab.key === 'all' ? items.length : counts[tab.key]
            return <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={filter === tab.key}
              className={`db-review-tab${filter === tab.key ? ' on' : ''}`}
              disabled={tab.key !== 'all' && count === 0}
              onClick={() => selectFilter(tab.key)}
            >{tab.label} <b>{count}</b></button>
          })}
        </div>
        <button type="button" className="db-save-review-revoke-selected" disabled={saving || !activeSelected.size}
          aria-label={revokeSelectedLabel} title={revokeSelectedLabel}
          onClick={() => revoke([...activeSelected])}>
          <Undo2 size={14} strokeWidth={1.8} aria-hidden="true" />
          {activeSelected.size > 0 && <span className="db-review-revoke-count" aria-hidden="true">{activeSelected.size}</span>}
        </button>
      </div>

      <div className="db-save-review-body">
        {visibleItems.length > 0 ? <div ref={tableWrapRef} className="db-save-review-table-wrap">
          <table className={`db-review-table${isVirtual ? ' is-virtual' : ''}`}
            style={isVirtual ? { minWidth: 182 + columns.length * 240 } : undefined}>
            {isVirtual && <colgroup>
              <col style={{ width: 42 }} />
              <col style={{ width: 84 }} />
              {columns.map(column => <col key={column} style={{ width: 240 }} />)}
              <col style={{ width: 56 }} />
            </colgroup>}
            <thead>
              <tr>
                <th className="db-review-col-check">
                  <label className="db-pick-hit"><SelectionCheckbox aria-label="全选" checked={allChecked} indeterminate={partial} disabled={saving || !visibleSavable.length} onChange={toggleAll} /></label>
                </th>
                <th className="db-review-col-kind">状态</th>
                {columns.map(column => <th key={column} className="db-review-col-field"><span>{column}</span></th>)}
                <th className="db-review-col-act">操作</th>
              </tr>
            </thead>
            <tbody>
              {isVirtual && rangeStart > 0 && <tr className="db-review-spacer" aria-hidden="true">
                <td colSpan={columns.length + 3} style={{ height: topPad }} />
              </tr>}
              {renderedItems.map(item => <tr key={item.id} className={`db-review-row is-${item.kind}${item.blocked ? ' is-blocked' : ''}${isDiffItem(item) ? ' is-diff' : ''}`}>
                <td className="db-review-col-check">
                  <label className="db-pick-hit"><SelectionCheckbox aria-label={`选择 ${item.keyLabel}`} checked={activeSelected.has(item.id)} disabled={saving || !!item.blocked} onChange={() => toggle(item.id)} /></label>
                </td>
                <td className="db-review-cell-kind">
                  <span className={`db-review-badge is-${item.kind}`}>{KIND_LABEL[item.kind]}</span>
                  {item.blocked && <span className="db-review-blocked" role="note">缺少键</span>}
                </td>
                {item.cells.map(cell => {
                  const isEditing = editing?.itemId === item.id && editing.column === cell.column
                  const canEdit = !saving && !item.blocked && item.kind !== 'delete' && !!cell.editable
                  // 是否具备单元格还原资格只看数据本身（编辑中不摘掉 class/内边距，避免进入编辑时列宽抖动）
                  const hasCellRevert = !saving
                    && ((item.kind === 'update' && !!cell.changed) || (item.kind === 'insert' && !cell.absent))
                  const showCellRevert = hasCellRevert && !isEditing
                  const longDiff = item.kind === 'update' && !!cell.changed && needsReviewDiffDetail(cell.before, cell.after)
                  const summary = longDiff ? summaryOf(item, cell) : undefined
                  const showCellDetail = longDiff && !isEditing && !saving
                  const className = [
                    'db-review-cell',
                    item.kind === 'update' && cell.changed ? 'is-changed' : '',
                    item.kind === 'insert' ? 'is-insert' : '',
                    item.kind === 'delete' ? 'is-deleted' : '',
                    canEdit ? 'is-editable' : '',
                    isEditing ? 'is-editing' : '',
                    hasCellRevert ? 'has-cell-revert' : '',
                    longDiff ? 'has-cell-detail' : '',
                  ].filter(Boolean).join(' ')
                  const editor = <input
                    ref={editorRef}
                    className="db-cell-editor is-caret-editor db-review-editor"
                    aria-label={`修改 ${cell.column}`}
                    spellCheck={false}
                    autoComplete="off"
                    value={editing?.value ?? ''}
                    placeholder={editing?.placeholder}
                    onClick={event => event.stopPropagation()}
                    onDoubleClick={event => event.stopPropagation()}
                    onChange={event => changeEditing({ value: event.target.value, dirty: true })}
                    onBlur={() => { commitEditing() }}
                    onKeyDown={event => {
                      if (assistNativeInputKeyDown(event, editing?.value ?? '', value => changeEditing({ value, dirty: true }))) return
                      event.stopPropagation()
                      if (event.key === 'Enter') { event.preventDefault(); commitEditing() }
                      else if (event.key === 'Escape') { event.preventDefault(); cancelEditing() }
                    }}
                  />
                  let body: React.ReactNode
                  if (isEditing) {
                    // 编辑态只叠加绝对定位的输入框，原内容作为不可见占位保留：行高、列宽与查看态逐像素一致，不抖动。
                    if (item.kind === 'update' && cell.changed) {
                      body = <span className="db-review-diff">
                        <span className="db-review-old">{valueNode(cell.before)}</span>
                        <span className="db-review-new-slot">
                          <span className="db-review-new is-ghost" aria-hidden="true">{valueNode(cell.after)}</span>
                          {editor}
                        </span>
                      </span>
                    } else {
                      const kept = item.kind === 'insert'
                        ? (cell.absent ? valueNode(undefined) : valueNode(cell.after))
                        : valueNode(cell.after)
                      body = <span className="db-review-edit-slot">
                        <span className="db-review-edit-ghost" aria-hidden="true">{kept}</span>
                        {editor}
                      </span>
                    }
                  } else if (item.kind === 'update' && cell.changed) {
                    body = longDiff && summary
                      ? <CompactReviewDiff summary={summary} />
                      : <span className="db-review-diff">
                        <span className="db-review-old">{valueNode(cell.before)}</span>
                        <span className="db-review-new">{valueNode(cell.after)}</span>
                      </span>
                  } else if (item.kind === 'delete') {
                    body = <span className="db-review-old is-deleted">{valueNode(cell.before)}</span>
                  } else if (item.kind === 'insert') {
                    body = cell.absent ? valueNode(undefined) : valueNode(cell.after)
                  } else {
                    body = valueNode(cell.after)
                  }
                  return <td
                    key={cell.column}
                    className={className}
                    tabIndex={canEdit ? 0 : undefined}
                    onClick={event => {
                      if ((event.target as HTMLElement | null)?.closest('input,button')) return
                      beginEdit(item, cell)
                    }}
                    onKeyDown={event => {
                      if (event.target !== event.currentTarget) return
                      if (event.key !== 'Enter' && event.key !== 'F2') return
                      event.preventDefault()
                      event.stopPropagation()
                      beginEdit(item, cell)
                    }}
                  >
                    {body}
                    {showCellDetail && <button
                      type="button"
                      className="db-review-cell-detail"
                      aria-label={`查看 ${cell.column} 详情`}
                      title="查看完整差异"
                      onClick={event => {
                        event.stopPropagation()
                        openDetail(item, cell)
                      }}
                    >详情</button>}
                    {showCellRevert && <button
                      type="button"
                      className="db-review-cell-revert"
                      aria-label={`还原 ${cell.column}`}
                      title="还原此单元格"
                      onClick={event => {
                        event.stopPropagation()
                        cancelEditing()
                        onRevertCell(item.id, cell.column)
                      }}
                    ><Undo2 size={12} strokeWidth={1.8} aria-hidden="true" /></button>}
                  </td>
                })}
                <td className="db-review-col-act">
                  <button type="button" className="db-review-revert" disabled={saving}
                    aria-label="还原该行" title="还原该行" onClick={() => revoke([item.id])}>
                    <Undo2 size={14} strokeWidth={1.8} aria-hidden="true" />
                  </button>
                </td>
              </tr>)}
              {isVirtual && bottomPad > 0 && <tr className="db-review-spacer" aria-hidden="true">
                <td colSpan={columns.length + 3} style={{ height: bottomPad }} />
              </tr>}
            </tbody>
          </table>
        </div> : <div className="db-review-empty-state"><Trash2 size={16} strokeWidth={1.6} aria-hidden="true" /><p>当前筛选下没有变更。</p></div>}
      </div>

      {error && <div className="db-save-review-error" role="alert">{error}</div>}
      <footer className="db-save-review-foot">
        {blockedCount > 0 && <span className="db-save-review-foot-note is-warn" role="note">{blockedCount} 项缺少完整且非空的主键/唯一键，不会提交</span>}
        <div className="db-save-review-foot-actions">
          <button type="button" className="db-save-review-back" disabled={saving} onClick={onBack}>关闭</button>
          <button type="button" className="db-save-review-confirm" disabled={saving || !savableItems.length} onClick={confirmAll}>
            {saving && <LoaderCircle size={13} strokeWidth={2} className="db-save-review-spin" aria-hidden="true" />}
            {saving ? '正在保存…' : `保存 ${savableItems.length} 项`}
          </button>
        </div>
      </footer>
      {detailItem && detailCell && <CompareDialog
        title={`${detailCell.column} 变更详情`}
        target={`${KIND_LABEL[detailItem.kind]} · ${detailItem.keyLabel}`}
        closeLabel="关闭详情"
        onClose={() => setDetail(undefined)}
        before={cellReviewText(detailCell.before)}
        after={cellReviewText(detailCell.after)}
        beforeLabel="修改前"
        afterLabel="修改后"
        label="单元格差异"
        autoFocus
      />}
    </section>
  </div>

  return createPortal(content, document.body)
}