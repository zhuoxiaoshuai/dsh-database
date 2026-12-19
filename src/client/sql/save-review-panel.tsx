import React, { useEffect, useMemo, useRef, useState } from 'react'
import { assistNativeInputKeyDown } from '../workspace/parts/controls/native-input-assist.ts'
import { createPortal } from 'react-dom'
import { LoaderCircle, Trash2, Undo2, X } from 'lucide-react'
import { useWorkbenchTheme } from '../workspace/parts/theme/use-workbench-theme.ts'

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
  const editingRef = useRef<EditState>()
  const editorRef = useRef<HTMLInputElement>(null)
  const checkAll = useRef<HTMLInputElement>(null)
  const dialogRef = useRef<HTMLElement>(null)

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
  const visibleSavable = useMemo(() => visibleItems.filter(item => !item.blocked), [visibleItems])
  const visibleSelected = visibleItems.filter(item => activeSelected.has(item.id)).length
  const allChecked = visibleSavable.length > 0 && visibleSelected === visibleSavable.length
  const partial = visibleSelected > 0 && !allChecked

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
  const beginEdit = (item: SaveReviewItem, cell: SaveReviewCell) => {
    if (saving || item.blocked || item.kind === 'delete' || !cell.editable) return
    if (editingRef.current?.itemId === item.id && editingRef.current.column === cell.column) return
    const seed = editSeed(item.kind, cell)
    setEditState({ itemId: item.id, column: cell.column, value: seed.value, placeholder: seed.placeholder, dirty: false })
  }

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
    if (checkAll.current) checkAll.current.indeterminate = partial
  }, [partial])
  useEffect(() => {
    if (editing && !items.some(item => item.id === editing.itemId)) setEditState(undefined)
  }, [items, editing])
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || saving) return
      // 输入框内的 Esc 只取消当前格编辑；由输入框自己的 keydown 处理。
      if (editingRef.current) return
      event.preventDefault()
      event.stopPropagation()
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
  const toggleAll = () => {
    setSelected(current => {
      const next = new Set(current)
      for (const item of visibleSavable) {
        if (allChecked) next.delete(item.id)
        else next.add(item.id)
      }
      return next
    })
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
  const targetText = connection ? `${connection} · ${target || '未知表'}` : target || '未知表'
  const revokeSelectedLabel = activeSelected.size ? `还原所选 ${activeSelected.size} 项` : '还原所选'

  const content = <div
    className={`db-workbench db-save-review-layer${theme.dark ? ' db-dark' : ''}`}
    {...theme.attributes}
    style={theme.style}
    role="presentation"
  >
    <section ref={dialogRef} className="db-save-review" role="dialog" aria-modal="true" aria-label="变更对比" tabIndex={-1}>
      <header className="db-save-review-head">
        <strong className="db-save-review-title">变更对比</strong>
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
        {visibleItems.length > 0 ? <div className="db-save-review-table-wrap">
          <table className="db-review-table">
            <thead>
              <tr>
                <th className="db-review-col-check">
                  <input ref={checkAll} type="checkbox" aria-label="全选" checked={allChecked} disabled={saving || !visibleSavable.length} onChange={toggleAll} />
                </th>
                <th className="db-review-col-kind">状态</th>
                {columns.map(column => <th key={column} className="db-review-col-field"><span>{column}</span></th>)}
                <th className="db-review-col-act">操作</th>
              </tr>
            </thead>
            <tbody>
              {visibleItems.map(item => <tr key={item.id} className={`db-review-row is-${item.kind}${item.blocked ? ' is-blocked' : ''}`}>
                <td className="db-review-col-check">
                  <input type="checkbox" aria-label={`选择 ${item.keyLabel}`} checked={activeSelected.has(item.id)}
                    disabled={saving || !!item.blocked} onChange={() => toggle(item.id)} />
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
                  const className = [
                    'db-review-cell',
                    item.kind === 'update' && cell.changed ? 'is-changed' : '',
                    item.kind === 'insert' ? 'is-insert' : '',
                    item.kind === 'delete' ? 'is-deleted' : '',
                    canEdit ? 'is-editable' : '',
                    isEditing ? 'is-editing' : '',
                    hasCellRevert ? 'has-cell-revert' : '',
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
                    body = <span className="db-review-diff">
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
            </tbody>
          </table>
        </div> : <div className="db-review-empty-state"><Trash2 size={16} strokeWidth={1.6} aria-hidden="true" /><p>当前筛选下没有变更。</p></div>}
      </div>

      {error && <div className="db-save-review-error" role="alert">{error}</div>}
      <footer className="db-save-review-foot">
        {blockedCount > 0 && <span className="db-save-review-foot-note is-warn" role="note">{blockedCount} 项缺少完整且非空的主键/唯一键，不会提交</span>}
        <div className="db-save-review-foot-actions">
          <button type="button" className="db-save-review-back" disabled={saving} onClick={onBack}>取消</button>
          <button type="button" className="db-save-review-confirm" disabled={saving || !savableItems.length} onClick={confirmAll}>
            {saving && <LoaderCircle size={13} strokeWidth={2} className="db-save-review-spin" aria-hidden="true" />}
            {saving ? '正在保存…' : `确认保存 ${savableItems.length} 项`}
          </button>
        </div>
      </footer>
    </section>
  </div>

  return createPortal(content, document.body)
}