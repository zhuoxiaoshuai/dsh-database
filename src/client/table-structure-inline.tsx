import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import {
  AlertTriangle, Check, ChevronLeft, ChevronRight, Columns3, Copy, Diff, FileCode2, Hash, Key, LoaderCircle, Pencil, Plus, RefreshCw, RotateCcw, ShieldCheck, Table2, Trash2,
} from 'lucide-react'
import type { CatalogResult } from '../shared/workbench.ts'
import type { DdlPreviewReceipt, MaintenanceExecuteReceipt } from '../shared/maintenance-contract.ts'
import { structureStatusLabel } from '../shared/structure-outcome.ts'
import { ResourceError } from './workspace/parts/feedback/resource-error.tsx'
import { ResourceReadState } from './workspace/parts/feedback/resource-read-state.tsx'
import { DialogFrame } from './workspace/parts/overlay/dialog-frame.tsx'
import { Button } from './workspace/parts/controls/button.tsx'
import {
  CONSTRAINT_KIND_LABELS,
  MAX_INDEX_COLUMNS,
  STRUCTURE_CHANGE_LABELS,
  TABLE_COMMENT_MAX_LENGTH,
  addColumnDraft,
  addConstraintDraft,
  addIndexDraft,
  columnKeyInfo,
  columnRowState,
  constraintChanged,
  dropColumnDraft,
  dropConstraintDraft,
  dropIndexDraft,
  indexChanged,
  setColumnKeyTag,
  structureErrors,
  structureSqlModes,
  undoStructureItem,
  updateColumnDraft,
  updateConstraintDraft,
  updateIndexDraft,
  updateTableCommentDraft,
  type ColumnDraft,
  type ColumnKeyTag,
  type CompiledChange,
  type ConstraintDraft,
  type ConstraintKind,
  type IndexDraft,
  type StructureChange,
  type StructureDraft,
  type StructureSqlMode,
} from './table-structure-draft.ts'

export type StructureOutcome = { receipt: MaintenanceExecuteReceipt; changes: CompiledChange[]; sql: string[] }
export type StructureSub = 'data' | 'columns' | 'indexes' | 'constraints' | 'comment' | 'preview'

const TYPE_OPTIONS: Record<string, string[]> = {
  mysql: ['bigint', 'int', 'tinyint', 'tinyint(1)', 'smallint', 'mediumint', 'varchar(16)', 'varchar(20)', 'varchar(32)', 'varchar(64)', 'varchar(128)', 'varchar(255)', 'varchar(256)', 'varchar(512)', 'char(32)', 'decimal(10,2)', 'decimal(12,2)', 'decimal(18,2)', 'double', 'float', 'datetime', 'timestamp', 'date', 'time', 'text', 'longtext', 'json', 'blob', 'bit(1)', 'boolean'],
  postgresql: ['bigint', 'integer', 'smallint', 'serial', 'bigserial', 'varchar(64)', 'varchar(255)', 'text', 'numeric(12,2)', 'double precision', 'boolean', 'timestamp', 'timestamptz', 'date', 'time', 'uuid', 'jsonb', 'bytea'],
  oracle: ['NUMBER(19)', 'NUMBER(10)', 'NUMBER(12,2)', 'VARCHAR2(64)', 'VARCHAR2(255)', 'NVARCHAR2(64)', 'CHAR(32)', 'DATE', 'TIMESTAMP', 'CLOB', 'BLOB', 'RAW(16)'],
  oceanbase: ['bigint', 'int', 'tinyint', 'varchar(64)', 'varchar(255)', 'decimal(12,2)', 'datetime', 'timestamp', 'date', 'text', 'json'],
  'oceanbase-oracle': ['NUMBER(19)', 'NUMBER(10)', 'NUMBER(12,2)', 'VARCHAR2(64)', 'VARCHAR2(255)', 'DATE', 'TIMESTAMP', 'CLOB', 'BLOB'],
  sqlserver: ['bigint', 'int', 'smallint', 'tinyint', 'nvarchar(64)', 'nvarchar(255)', 'varchar(64)', 'decimal(18,2)', 'float', 'datetime2', 'datetime', 'date', 'bit', 'uniqueidentifier', 'nvarchar(max)', 'varbinary(max)'],
  sqlite: ['TEXT', 'INTEGER', 'REAL', 'NUMERIC', 'BLOB'],
}

const EXTRA_OPTIONS = [
  { value: '', label: '无' },
  { value: 'auto_increment', label: 'auto_increment' },
  { value: 'on update CURRENT_TIMESTAMP', label: 'on update CURRENT_TIMESTAMP' },
]

const KEY_OPTIONS: Array<{ value: ColumnKeyTag; label: string }> = [
  { value: '', label: '无' },
  { value: 'PRI', label: 'PRI 主键' },
  { value: 'UNI', label: 'UNI 唯一' },
  { value: 'MUL', label: 'MUL 索引' },
]

const FIELD_GRID_COLUMNS = [
  {}, { width: 140 }, { width: 48 }, { width: 96 }, { width: 120 }, { width: 136 }, {}, { width: 70 },
]

const DEFAULT_OPTIONS = ['CURRENT_TIMESTAMP', 'CURRENT_DATE', 'CURRENT_TIME', 'NOW()', 'UUID()', '0', '1', "''", 'NULL']

const CHANGE_CLASS: Record<StructureChange['kind'], string> = { new: 'is-new', edit: 'is-edit', drop: 'is-drop' }

function typeOptionsFor(dialect: string, current: string): string[] {
  const base = TYPE_OPTIONS[dialect] || TYPE_OPTIONS.mysql
  return current && !base.includes(current) ? [current, ...base] : base
}

function ChangeBadge({ kind }: { kind: StructureChange['kind'] }) {
  return <span className={`db-inline-badge ${CHANGE_CLASS[kind]}`}>{STRUCTURE_CHANGE_LABELS[kind]}</span>
}

function KeyTag({ tag }: { tag: string }) {
  if (!tag) return <span className="db-inline-muted">—</span>
  return <span className={`db-inline-key-tag is-${tag.toLowerCase()}`}>{tag}</span>
}

function FieldChips({ columns }: { columns: readonly string[] }) {
  if (!columns.length) return <span className="db-inline-muted">未选择</span>
  return <span className="db-inline-field-chips">{columns.map((name, index) => <span key={`${name}-${index}`} className="db-inline-field-chip"><i>{index + 1}</i><span>{name}</span></span>)}</span>
}

function useFieldPicker() {
  const [picker, setPicker] = useState<{ kind: 'index' | 'constraint'; key: string; left: number; top: number }>()
  useEffect(() => {
    if (!picker) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null
      if (target?.closest('.db-inline-picker-pop')) return
      setPicker(undefined)
    }
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') setPicker(undefined) }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [picker])
  const toggle = (kind: 'index' | 'constraint', key: string, event: ReactMouseEvent<HTMLButtonElement>) => {
    event.stopPropagation()
    if (picker?.kind === kind && picker.key === key) { setPicker(undefined); return }
    const rect = event.currentTarget.getBoundingClientRect()
    const width = 276
    const estimated = 324
    const below = rect.bottom + 6
    setPicker({
      kind, key,
      left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 12)),
      top: below + estimated > window.innerHeight - 8 ? Math.max(8, rect.top - estimated - 6) : below,
    })
  }
  return { picker, toggle, close: () => setPicker(undefined) }
}

function FieldPicker({ draft, kind, itemKey, left, top, onChange }: {
  draft: StructureDraft
  kind: 'index' | 'constraint'
  itemKey: string
  left: number
  top: number
  onChange(next: StructureDraft): void
}) {
  const index = kind === 'index' ? draft.indexes.find(item => item.key === itemKey) : undefined
  const constraint = kind === 'constraint' ? draft.constraints.find(item => item.key === itemKey) : undefined
  const selected = index?.columns ?? constraint?.columns ?? []
  const candidates = draft.columns.filter(column => !column.deleted && column.name.trim())
  const applyColumns = (columns: string[]) => {
    if (kind === 'index') {
      onChange(updateIndexDraft(draft, itemKey, { columns }))
      return
    }
    if (!constraint) return
    let next = updateConstraintDraft(draft, itemKey, { columns })
    if (constraint.type === 'primary') {
      for (const name of columns) {
        const column = next.columns.find(item => item.name.toLowerCase() === name.toLowerCase())
        if (column && column.nullable && !column.blockedReason) next = updateColumnDraft(next, column.key, { nullable: false })
      }
    }
    onChange(next)
  }
  const toggleColumn = (name: string) => {
    const exists = selected.some(item => item.toLowerCase() === name.toLowerCase())
    if (exists) {
      applyColumns(selected.filter(item => item.toLowerCase() !== name.toLowerCase()))
      return
    }
    if (selected.length >= MAX_INDEX_COLUMNS) return
    applyColumns([...selected, name])
  }
  const move = (position: number, delta: number) => {
    const target = position + delta
    if (target < 0 || target >= selected.length) return
    const next = [...selected]
    const [item] = next.splice(position, 1)
    next.splice(target, 0, item)
    applyColumns(next)
  }
  return <div className="db-inline-picker-pop" style={{ left, top }} role="dialog" aria-label="选择字段">
    <div className="db-inline-picker-head">选择字段</div>
    <div className={`db-inline-picker-selected${selected.length ? '' : ' is-empty'}`} aria-hidden={selected.length ? undefined : true}>
      {selected.map((name, position) => <span key={`${name}-${position}`} className="db-inline-picker-chip">
        <span className="db-inline-picker-order">{position + 1}</span>
        <span className="db-inline-picker-name" title={name}>{name}</span>
        <button type="button" className="db-inline-picker-move" title="前移" aria-label="前移" disabled={position === 0} onClick={() => move(position, -1)}><ChevronLeft size={11} strokeWidth={2}/></button>
        <button type="button" className="db-inline-picker-move" title="后移" aria-label="后移" disabled={position === selected.length - 1} onClick={() => move(position, 1)}><ChevronRight size={11} strokeWidth={2}/></button>
      </span>)}
    </div>
    <div className="db-inline-picker-list">
      {candidates.length ? candidates.map(column => {
        const position = selected.findIndex(item => item.toLowerCase() === column.name.toLowerCase())
        const disabled = position < 0 && selected.length >= MAX_INDEX_COLUMNS
        return <button key={column.key} type="button" className={`db-inline-picker-option${position >= 0 ? ' is-selected' : ''}`} disabled={disabled} onClick={() => toggleColumn(column.name)}>
          <span className="db-inline-picker-check">{position >= 0 ? position + 1 : ''}</span>
          <span className="db-inline-picker-name" title={column.name}>{column.name}</span>
          <span className="db-inline-picker-type" title={column.type}>{column.type}</span>
        </button>
      }) : <div className="db-inline-picker-empty">暂无可选字段</div>}
    </div>
    <div className="db-inline-picker-foot">
      <button type="button" className="db-inline-link-btn" disabled={!selected.length} onClick={() => applyColumns([])}>清空</button>
    </div>
  </div>
}

function PanelHead({ icon, title, count, children }: { icon: ReactNode; title: string; count?: number; children?: ReactNode }) {
  return <div className="db-object-panel-head db-inline-panel-head">
    <span className="db-object-panel-title">{icon}{title}{count !== undefined && <span className="db-inline-head-count">{count}</span>}</span>
    <span className="db-object-panel-actions">{children}</span>
  </div>
}

export function StructureFieldsPane({
  editing, draft, detail, metaBusy, metaError, locked, dialect, connectionLive, onDraftChange, onError, onCopy, onRefresh, onFieldMenu,
}: {
  editing: boolean
  draft?: StructureDraft
  detail?: CatalogResult
  metaBusy: boolean
  metaError: string
  locked: boolean
  dialect: string
  connectionLive: boolean
  onDraftChange(next: StructureDraft): void
  onError(message: string): void
  onCopy(): void
  onRefresh(): void
  onFieldMenu(name: string, element: HTMLElement, point?: { x: number; y: number }): void
}) {
  const rootRef = useRef<HTMLDivElement>(null)
  const [focusKey, setFocusKey] = useState<string>()
  const editable = editing && !!draft
  const editColumns = draft?.columns ?? []
  const readColumns = (detail?.columns ?? []) as Record<string, unknown>[]
  const activeCount = editable ? editColumns.filter(column => !column.deleted).length : readColumns.length

  useEffect(() => {
    if (!focusKey) return
    const input = rootRef.current?.querySelector(`input[data-column-key="${focusKey}"][data-column-prop="name"]`) as HTMLInputElement | null
    if (!input) return
    input.focus()
    input.select()
    setFocusKey(undefined)
  }, [focusKey, editColumns])

  const add = () => {
    if (!draft || locked) return
    const result = addColumnDraft(draft)
    onDraftChange(result.draft)
    setFocusKey(result.key)
  }
  const drop = (column: ColumnDraft) => {
    if (!draft || locked) return
    const next = dropColumnDraft(draft, column.key)
    if (column.original) {
      const errors = structureErrors(next)
      if (errors.length) { onError(errors[0]); return }
    }
    onDraftChange(next)
  }
  const update = (column: ColumnDraft, patch: Partial<Pick<ColumnDraft, 'name' | 'type' | 'nullable' | 'comment' | 'defaultValue' | 'extra'>>) => {
    if (!draft || locked) return
    onDraftChange(updateColumnDraft(draft, column.key, patch))
  }
  const changeKeyTag = (column: ColumnDraft, tag: ColumnKeyTag) => {
    if (!draft || locked) return
    let next = setColumnKeyTag(draft, column.key, tag)
    if (tag === 'PRI' && column.nullable && !column.blockedReason) next = updateColumnDraft(next, column.key, { nullable: false })
    onDraftChange(next)
  }

  const types = useMemo(() => {
    const base = typeOptionsFor(dialect, '')
    if (!editable) return base
    const extras = new Set<string>()
    for (const column of editColumns) if (column.type && !base.includes(column.type)) extras.add(column.type)
    return [...extras, ...base]
  }, [dialect, editable, editColumns])

  const columnsState = detail?.columnsUnavailable
  const unavailable = columnsState && columnsState.status !== 'actual' ? String(columnsState.reason || '字段信息不可用。') : ''
  const busy = metaBusy && !editable && !readColumns.length && !unavailable

  return <div className="db-meta-pane db-inline-pane" ref={rootRef}>
    <div className="db-object-panel">
      <PanelHead icon={<Table2 size={14} strokeWidth={1.7} aria-hidden="true"/>} title="字段" count={!busy && !metaError && !unavailable ? activeCount : undefined}>
        {editable && <button type="button" className="db-inline-add-btn" disabled={locked} onClick={add}><Plus size={13} strokeWidth={1.9} aria-hidden="true"/><span>新增字段</span></button>}
        <button type="button" className="db-object-icon-button" title="复制表结构" aria-label="复制表结构" onClick={onCopy}><Copy size={13} strokeWidth={1.7} aria-hidden="true"/></button>
        <button type="button" className="db-object-icon-button" title={editable ? '编辑中不可刷新' : '刷新'} aria-label="刷新字段" disabled={editable || metaBusy || !connectionLive} onClick={onRefresh}>
          <RefreshCw size={13} strokeWidth={1.7} className={metaBusy ? 'db-spin' : undefined} aria-hidden="true"/>
        </button>
      </PanelHead>
      <div className="db-object-panel-body db-inline-panel-body">
        <ResourceReadState busy={busy} error={metaError} hasContent={editable || readColumns.length > 0 || !!unavailable}/>
        {!metaError && unavailable && !readColumns.length && <p className="db-inline-panel-note">{unavailable}</p>}
        {!metaError && (editable || !unavailable || readColumns.length > 0) && (editable ? <div className="db-grid-scroll db-inline-grid-scroll">
          <table className="db-grid db-inline-grid">
            <colgroup>{FIELD_GRID_COLUMNS.map((col, index) => <col key={index} style={col.width ? { width: col.width } : undefined}/>)}</colgroup>
            <thead><tr><th>字段</th><th>类型</th><th className="is-center">NULL</th><th>KEY</th><th>默认值</th><th>Extra</th><th>注释</th><th/></tr></thead>
            <tbody>
              {editColumns.map(column => {
                const state = columnRowState(draft!, column)
                const keyInfo = columnKeyInfo(draft!, column)
                const deleted = column.deleted
                const blocked = !!column.original && !!column.blockedReason
                const rowLocked = locked || deleted || blocked
                const defaultEditable = !rowLocked && (column.original ? draft!.columnDefaultEditable : true)
                const extraEditable = !rowLocked && draft!.columnExtraEditable
                const commentEditable = !rowLocked && draft!.columnCommentEditable
                const isPk = keyInfo.tag === 'PRI'
                return <tr key={column.key} data-column-key={column.key} data-column-name={column.name} className={state ? CHANGE_CLASS[state] : undefined}>
                  <td>
                    <div className={`db-inline-name-cell${isPk ? ' is-pk' : ''}`}>
                      {isPk ? <Key size={13} strokeWidth={1.8} aria-hidden="true"/> : <Columns3 size={13} strokeWidth={1.6} aria-hidden="true"/>}
                      <input className="db-inline-input db-mono" data-column-key={column.key} data-column-prop="name" value={column.name} placeholder="字段名" aria-label="字段名称" disabled={rowLocked || (!!column.original && !draft!.columnRenameEditable)} title={blocked ? column.blockedReason : column.original && !draft!.columnRenameEditable ? '此数据源暂不支持修改字段名称。' : column.name || undefined} onChange={event => update(column, { name: event.target.value })}/>
                      {state && <ChangeBadge kind={state}/>}
                    </div>
                  </td>
                  <td><select className="db-inline-select db-mono" value={column.type} disabled={rowLocked} title={blocked ? column.blockedReason : undefined} aria-label={`${column.name || '新字段'} 类型`} onChange={event => update(column, { type: event.target.value })}>
                    {types.map(type => <option key={type} value={type}>{type}</option>)}
                  </select></td>
                  <td className="is-center"><input type="checkbox" className="db-inline-check" checked={column.nullable} disabled={rowLocked || isPk} title={isPk ? '主键不可为空' : undefined} aria-label={`${column.name || '新字段'} 允许 NULL`} onChange={event => update(column, { nullable: event.target.checked })}/></td>
                  <td>
                    <select className="db-inline-select" value={keyInfo.tag} disabled={rowLocked || !keyInfo.editable} title={!keyInfo.editable ? keyInfo.reason : undefined} aria-label={`${column.name || '新字段'} KEY`} onChange={event => changeKeyTag(column, event.target.value as ColumnKeyTag)}>
                      {KEY_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                    </select>
                  </td>
                  <td><input className="db-inline-input db-mono" value={column.defaultValue} placeholder="NULL" list="db-inline-field-defaults" disabled={!defaultEditable} title={column.original && !draft!.columnDefaultEditable ? '此数据源暂不支持修改已有字段默认值。' : undefined} onChange={event => update(column, { defaultValue: event.target.value })}/></td>
                  <td>
                    <select className="db-inline-select db-mono" value={column.extra} disabled={!extraEditable} title={!draft!.columnExtraEditable && column.extra ? '此数据源暂不支持修改 Extra。' : undefined} aria-label={`${column.name || '新字段'} Extra`} onChange={event => update(column, { extra: event.target.value })}>
                      {!EXTRA_OPTIONS.some(option => option.value === column.extra) && <option value={column.extra}>{column.extra}</option>}
                      {EXTRA_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                    </select>
                  </td>
                  <td><input className="db-inline-input" value={column.comment} placeholder="注释" disabled={!commentEditable} onChange={event => update(column, { comment: event.target.value })}/></td>
                  <td className="db-inline-actions">
                    {state === 'drop'
                      ? <button type="button" className="db-inline-icon-btn" title="撤销删除" aria-label="撤销删除" disabled={locked} onClick={() => onDraftChange(undoStructureItem(draft!, column.key))}><RotateCcw size={13} strokeWidth={1.7}/></button>
                      : <>
                        {state === 'edit' && <button type="button" className="db-inline-icon-btn" title="撤销修改" aria-label="撤销修改" disabled={locked} onClick={() => onDraftChange(undoStructureItem(draft!, column.key))}><RotateCcw size={13} strokeWidth={1.7}/></button>}
                        <button type="button" className="db-inline-icon-btn is-danger" title="删除字段" aria-label={`删除字段 ${column.name || ''}`} disabled={locked} onClick={() => drop(column)}><Trash2 size={13} strokeWidth={1.7}/></button>
                      </>}
                  </td>
                </tr>
              })}
              {!editColumns.length && <tr><td colSpan={8} className="db-inline-empty">暂无字段</td></tr>}
            </tbody>
          </table>
          <datalist id="db-inline-field-defaults">{DEFAULT_OPTIONS.map(option => <option key={option} value={option}/>)}</datalist>
        </div> : <div className="db-grid-scroll db-inline-grid-scroll">
          <table className="db-grid db-inline-grid db-inline-readonly-grid">
            <colgroup>{FIELD_GRID_COLUMNS.map((col, index) => <col key={index} style={col.width ? { width: col.width } : undefined}/>)}</colgroup>
            <thead><tr><th>字段</th><th>类型</th><th className="is-center">NULL</th><th>KEY</th><th>默认值</th><th>Extra</th><th>注释</th><th/></tr></thead>
            <tbody>
              {readColumns.map((column, index) => {
                const name = String(column.name ?? '')
                const key = String(column.key || column.columnKey || '').trim().toUpperCase()
                const compact = arrayColumnValue(column)
                const isPk = key === 'PRI'
                const defaultValue = column.defaultValue ?? column.default
                const extra = String(column.extra ?? '')
                const hasExtra = extra && !/^default_generated$/i.test(extra)
                return <tr key={`${name}-${index}`}>
                  <td><button type="button" className="db-text-button db-inline-name-button" title={name}
                    onContextMenu={event => { event.preventDefault(); onFieldMenu(name, event.currentTarget, event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : undefined) }}
                    onKeyDown={(event: ReactKeyboardEvent<HTMLButtonElement>) => { if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) { event.preventDefault(); onFieldMenu(name, event.currentTarget) } }}>
                    {isPk ? <Key size={13} strokeWidth={1.8} className="is-key" aria-hidden="true"/> : <Columns3 size={13} strokeWidth={1.6} aria-hidden="true"/>}<span className="db-inline-name-text">{name}</span>
                  </button></td>
                  <td className="db-mono" title={compact.type}>{compact.type || '—'}</td>
                  <td className="is-center">{compact.nullable}</td>
                  <td><KeyTag tag={key}/></td>
                  <td className="db-mono">{defaultValue === undefined || defaultValue === null ? <span className="db-inline-muted">NULL</span> : String(defaultValue) || <span className="db-inline-muted">&nbsp;</span>}</td>
                  <td className="db-mono" title={hasExtra ? extra : undefined}>{hasExtra ? extra : <span className="db-inline-muted">—</span>}</td>
                  <td title={compact.comment}>{compact.comment || <span className="db-inline-muted">—</span>}</td>
                  <td className="db-inline-actions"/>
                </tr>
              })}
              {!readColumns.length && <tr><td colSpan={8} className="db-inline-empty">暂无字段</td></tr>}
            </tbody>
          </table>
        </div>)}
      </div>
    </div>
  </div>
}

function arrayColumnValue(column: Record<string, unknown>) {
  const rawNullable = column.nullable
  const nullable = typeof rawNullable === 'boolean' ? (rawNullable ? 'YES' : 'NO') : String(rawNullable ?? '—').toUpperCase()
  return {
    type: String(column.type ?? ''),
    nullable: nullable === 'TRUE' ? 'YES' : nullable === 'FALSE' ? 'NO' : nullable,
    comment: String(column.comment ?? ''),
  }
}

export function StructureIndexesPane({
  editing, draft, detail, metaBusy, metaError, locked, connectionLive, onDraftChange, onRefresh,
}: {
  editing: boolean
  draft?: StructureDraft
  detail?: CatalogResult
  metaBusy: boolean
  metaError: string
  locked: boolean
  connectionLive: boolean
  onDraftChange(next: StructureDraft): void
  onRefresh(): void
}) {
  const editable = editing && !!draft
  const rootRef = useRef<HTMLDivElement>(null)
  const [focusKey, setFocusKey] = useState<string>()
  const { picker, toggle } = useFieldPicker()
  const rows = useMemo(() => (draft?.indexes ?? []).filter(index => !index.deleted), [draft])
  const activeCount = editable && draft ? draft.indexes.filter(index => !index.deleted).length : rows.length
  const indexState = detail?.indexes
  const unavailable = indexState && indexState.status !== 'actual' ? String(indexState.reason || '索引信息不可用。') : ''

  useEffect(() => {
    if (!focusKey) return
    const input = rootRef.current?.querySelector(`input[data-index-key="${focusKey}"]`) as HTMLInputElement | null
    if (!input) return
    input.focus()
    input.select()
    setFocusKey(undefined)
  }, [focusKey, draft])

  const add = () => {
    if (!draft || locked || !draft.indexesEditable) return
    const result = addIndexDraft(draft)
    onDraftChange(result.draft)
    setFocusKey(result.key)
  }
  const update = (index: IndexDraft, patch: Partial<Pick<IndexDraft, 'name' | 'unique' | 'columns'>>) => {
    if (!draft || locked) return
    onDraftChange(updateIndexDraft(draft, index.key, patch))
  }
  const applyDrop = (index: IndexDraft) => {
    if (!draft || locked) return
    if (index.deleted) { onDraftChange(undoStructureItem(draft, index.key)); return }
    onDraftChange(dropIndexDraft(draft, index.key))
  }

  const busy = metaBusy && !editable && !draft
  return <div className="db-meta-pane db-inline-pane" ref={rootRef}>
    <div className="db-object-panel">
      <PanelHead icon={<Hash size={14} strokeWidth={1.7} aria-hidden="true"/>} title="索引" count={!busy && !metaError ? activeCount : undefined}>
        {editable && <button type="button" className="db-inline-add-btn" disabled={locked || !draft!.indexesEditable} title={!draft!.indexesEditable ? draft!.indexesReason : undefined} onClick={add}><Plus size={13} strokeWidth={1.9} aria-hidden="true"/><span>新增索引</span></button>}
        <button type="button" className="db-object-icon-button" title={editable ? '编辑中不可刷新' : '刷新'} aria-label="刷新索引" disabled={editable || metaBusy || !connectionLive} onClick={onRefresh}>
          <RefreshCw size={13} strokeWidth={1.7} className={metaBusy ? 'db-spin' : undefined} aria-hidden="true"/>
        </button>
      </PanelHead>
      <div className="db-object-panel-body db-inline-panel-body">
        <ResourceReadState busy={busy} error={metaError} hasContent={editable || rows.length > 0 || !!unavailable}/>
        {!metaError && unavailable && !rows.length && <p className="db-inline-panel-note">{unavailable}</p>}
        {!metaError && (!unavailable || rows.length > 0) && <div className="db-grid-scroll db-inline-grid-scroll">
          <table className="db-grid db-inline-grid db-inline-index-grid">
            <colgroup><col style={{ width: 190 }}/><col style={{ width: 128 }}/><col/>{editable && <col style={{ width: 70 }}/>}</colgroup>
            <thead><tr><th>索引名</th><th>类型</th><th>字段</th>{editable && <th/>}</tr></thead>
            <tbody>
              {(draft?.indexes ?? []).map(index => {
                if (!editing && index.deleted) return null
                const state = indexRowState(index)
                const deleted = index.deleted
                const lockedRow = locked || deleted || !draft!.indexesEditable
                return <tr key={index.key} data-index-key={index.key} className={state ? CHANGE_CLASS[state] : undefined}>
                  <td>
                    {editable
                      ? <div className="db-inline-name-cell">
                        <Hash size={13} strokeWidth={1.7} aria-hidden="true"/>
                        <input className="db-inline-input db-mono" data-index-key={index.key} value={index.name} placeholder="索引名" disabled={lockedRow} onChange={event => update(index, { name: event.target.value })}/>
                        {state && <ChangeBadge kind={state}/>}
                      </div>
                      : <div className="db-inline-name-cell">
                        <Hash size={13} strokeWidth={1.7} aria-hidden="true"/>
                        <span className="db-inline-mono-text" title={index.name}>{index.name}</span>
                      </div>}
                  </td>
                  <td>
                    {editable
                      ? <select className="db-inline-select" value={index.unique ? 'unique' : 'normal'} disabled={lockedRow} aria-label={`${index.name || '新索引'} 类型`} onChange={event => update(index, { unique: event.target.value === 'unique' })}>
                        <option value="normal">普通索引</option><option value="unique">唯一索引</option>
                      </select>
                      : <span className="db-inline-type-pill">{index.unique ? '唯一索引' : '普通索引'}</span>}
                  </td>
                  <td>
                    {editable
                      ? <button type="button" className="db-inline-picker-trigger" disabled={lockedRow} aria-label={`${index.name || '新索引'} 字段`} onClick={event => toggle('index', index.key, event)}>
                        <FieldChips columns={index.columns}/><ChevronRight size={12} strokeWidth={1.7} aria-hidden="true"/>
                      </button>
                      : <FieldChips columns={index.columns}/>}
                  </td>
                  {editable && <td className="db-inline-actions">
                    {deleted
                      ? <button type="button" className="db-inline-icon-btn" title="撤销删除" aria-label="撤销删除" disabled={locked} onClick={() => applyDrop(index)}><RotateCcw size={13} strokeWidth={1.7}/></button>
                      : <>
                        {state === 'edit' && <button type="button" className="db-inline-icon-btn" title="撤销修改" aria-label="撤销修改" disabled={locked} onClick={() => onDraftChange(undoStructureItem(draft!, index.key))}><RotateCcw size={13} strokeWidth={1.7}/></button>}
                        <button type="button" className="db-inline-icon-btn is-danger" title="删除索引" aria-label={`删除索引 ${index.name || ''}`} disabled={locked} onClick={() => applyDrop(index)}><Trash2 size={13} strokeWidth={1.7}/></button>
                      </>}
                  </td>}
                </tr>
              })}
              {!rows.length && !(draft?.indexes ?? []).some(index => index.deleted) && <tr><td colSpan={editable ? 4 : 3} className="db-inline-empty">暂无索引</td></tr>}
            </tbody>
          </table>
        </div>}
      </div>
    </div>
    {picker && picker.kind === 'index' && draft && <FieldPicker draft={draft} kind="index" itemKey={picker.key} left={picker.left} top={picker.top} onChange={next => { onDraftChange(next) }}/>}
  </div>
}

function indexRowState(index: IndexDraft): StructureChange['kind'] | '' {
  if (index.deleted) return 'drop'
  if (!index.original) return 'new'
  return indexChanged(index) ? 'edit' : ''
}

export function StructureConstraintsPane({
  editing, draft, detail, metaBusy, metaError, locked, onDraftChange,
}: {
  editing: boolean
  draft?: StructureDraft
  detail?: CatalogResult
  metaBusy: boolean
  metaError: string
  locked: boolean
  onDraftChange(next: StructureDraft): void
}) {
  const editable = editing && !!draft
  const rootRef = useRef<HTMLDivElement>(null)
  const [focusKey, setFocusKey] = useState<string>()
  const { picker, toggle } = useFieldPicker()
  const rows = useMemo(() => (draft?.constraints ?? []).filter(constraint => !constraint.deleted), [draft])
  const activeCount = editable && draft ? draft.constraints.filter(constraint => !constraint.deleted).length : rows.length
  const constraintState = detail?.constraints
  const unavailable = constraintState && constraintState.status !== 'actual' ? String(constraintState.reason || '约束信息不可用。') : ''

  useEffect(() => {
    if (!focusKey) return
    const input = rootRef.current?.querySelector(`input[data-constraint-key="${focusKey}"]`) as HTMLInputElement | null
    if (!input) return
    input.focus()
    input.select()
    setFocusKey(undefined)
  }, [focusKey, draft])

  const add = () => {
    if (!draft || locked || !draft.constraintsEditable) return
    const result = addConstraintDraft(draft, 'unique', '')
    onDraftChange(result.draft)
    setFocusKey(result.key)
  }
  const update = (constraint: ConstraintDraft, patch: Partial<Pick<ConstraintDraft, 'name' | 'type' | 'columns'>>) => {
    if (!draft || locked) return
    onDraftChange(updateConstraintDraft(draft, constraint.key, patch))
  }
  const changeType = (constraint: ConstraintDraft, type: ConstraintKind) => {
    if (!draft || locked) return
    let next = updateConstraintDraft(draft, constraint.key, {
      type,
      name: type === 'primary' ? 'PRIMARY' : (constraint.name === 'PRIMARY' ? '' : constraint.name),
    })
    if (type === 'primary') {
      for (const name of constraint.columns) {
        const column = next.columns.find(item => item.name.toLowerCase() === name.toLowerCase())
        if (column && column.nullable && !column.blockedReason) next = updateColumnDraft(next, column.key, { nullable: false })
      }
    }
    onDraftChange(next)
  }
  const applyDrop = (constraint: ConstraintDraft) => {
    if (!draft || locked) return
    if (constraint.deleted) { onDraftChange(undoStructureItem(draft, constraint.key)); return }
    onDraftChange(dropConstraintDraft(draft, constraint.key))
  }

  const busy = metaBusy && !editable && !draft
  return <div className="db-meta-pane db-inline-pane" ref={rootRef}>
    <div className="db-object-panel">
      <PanelHead icon={<ShieldCheck size={14} strokeWidth={1.7} aria-hidden="true"/>} title="约束" count={!busy && !metaError ? activeCount : undefined}>
        {editable && <button type="button" className="db-inline-add-btn" disabled={locked || !draft!.constraintsEditable} title={!draft!.constraintsEditable ? draft!.constraintsReason : undefined} onClick={add}><Plus size={13} strokeWidth={1.9} aria-hidden="true"/><span>新增约束</span></button>}
      </PanelHead>
      <div className="db-object-panel-body db-inline-panel-body">
        <ResourceReadState busy={busy} error={metaError} hasContent={editable || rows.length > 0 || !!unavailable}/>
        {!metaError && unavailable && !rows.length && <p className="db-inline-panel-note">{unavailable}</p>}
        {!metaError && (!unavailable || rows.length > 0) && <div className="db-grid-scroll db-inline-grid-scroll">
          <table className="db-grid db-inline-grid db-inline-constraint-grid">
            <colgroup><col style={{ width: 190 }}/><col style={{ width: 128 }}/><col/>{editable && <col style={{ width: 70 }}/>}</colgroup>
            <thead><tr><th>约束名</th><th>类型</th><th>字段</th>{editable && <th/>}</tr></thead>
            <tbody>
              {(draft?.constraints ?? []).map(constraint => {
                if (!editing && constraint.deleted) return null
                const state = constraintRowState(constraint)
                const deleted = constraint.deleted
                const original = constraint.original
                const isPrimary = constraint.type === 'primary'
                const canRename = editable && !deleted && draft!.constraintsEditable && (!original || original.type !== 'check')
                const canType = editable && !deleted && !original && draft!.constraintsEditable
                const canPick = editable && !deleted && draft!.constraintsEditable && (!original || original.type === 'primary' || original.type === 'unique')
                const lockedRow = locked || deleted || !draft!.constraintsEditable
                const reference = constraint.type === 'foreign' && constraint.referencedTable
                  ? `${constraint.referencedTable}${constraint.referencedColumns.length ? `(${constraint.referencedColumns.join(', ')})` : ''}`
                  : ''
                return <tr key={constraint.key} data-constraint-key={constraint.key} className={state ? CHANGE_CLASS[state] : undefined}>
                  <td>
                    {editable
                      ? <div className={`db-inline-name-cell${isPrimary ? ' is-pk' : ''}`}>
                        {isPrimary ? <Key size={13} strokeWidth={1.7} aria-hidden="true"/> : <ShieldCheck size={13} strokeWidth={1.7} aria-hidden="true"/>}
                        <input className="db-inline-input db-mono" data-constraint-key={constraint.key} value={isPrimary ? 'PRIMARY' : constraint.name} placeholder={isPrimary ? 'PRIMARY' : '约束名'} disabled={!canRename || lockedRow} onChange={event => update(constraint, { name: event.target.value })}/>
                        {state && <ChangeBadge kind={state}/>}
                      </div>
                      : <div className={`db-inline-name-cell${isPrimary ? ' is-pk' : ''}`}>
                        {isPrimary ? <Key size={13} strokeWidth={1.7} aria-hidden="true"/> : <ShieldCheck size={13} strokeWidth={1.7} aria-hidden="true"/>}
                        <span className="db-inline-mono-text" title={constraint.name}>{isPrimary ? 'PRIMARY' : constraint.name}</span>
                      </div>}
                  </td>
                  <td>
                    {canType
                      ? <select className="db-inline-select" value={constraint.type} aria-label="约束类型" onChange={event => changeType(constraint, event.target.value as ConstraintKind)}>
                        <option value="unique">唯一约束</option><option value="primary">主键</option>
                      </select>
                      : <span className="db-inline-type-pill">{CONSTRAINT_KIND_LABELS[constraint.type] || constraint.type}</span>}
                  </td>
                  <td>
                    {canPick
                      ? <button type="button" className="db-inline-picker-trigger" disabled={lockedRow} aria-label={`${isPrimary ? 'PRIMARY' : constraint.name || '新约束'} 字段`} onClick={event => toggle('constraint', constraint.key, event)}>
                        <FieldChips columns={constraint.columns}/><ChevronRight size={12} strokeWidth={1.7} aria-hidden="true"/>
                      </button>
                      : <span className="db-inline-columns-static">
                        {constraint.type === 'check'
                          ? <span className="db-inline-mono-text">{constraint.rawExpression || (constraint.checkColumn ? `${constraint.checkColumn}` : '—')}</span>
                          : <FieldChips columns={constraint.columns}/>}
                        {reference && <span className="db-inline-reference" title={reference}>→ {reference}</span>}
                      </span>}
                  </td>
                  {editable && <td className="db-inline-actions">
                    {deleted
                      ? <button type="button" className="db-inline-icon-btn" title="撤销删除" aria-label="撤销删除" disabled={locked} onClick={() => applyDrop(constraint)}><RotateCcw size={13} strokeWidth={1.7}/></button>
                      : <>
                        {state === 'edit' && <button type="button" className="db-inline-icon-btn" title="撤销修改" aria-label="撤销修改" disabled={locked} onClick={() => onDraftChange(undoStructureItem(draft!, constraint.key))}><RotateCcw size={13} strokeWidth={1.7}/></button>}
                        <button type="button" className="db-inline-icon-btn is-danger" title="删除约束" aria-label={`删除约束 ${isPrimary ? 'PRIMARY' : constraint.name || ''}`} disabled={locked || !draft!.constraintsEditable} onClick={() => applyDrop(constraint)}><Trash2 size={13} strokeWidth={1.7}/></button>
                      </>}
                  </td>}
                </tr>
              })}
              {!rows.length && !(draft?.constraints ?? []).some(constraint => constraint.deleted) && <tr><td colSpan={editable ? 4 : 3} className="db-inline-empty">暂无约束</td></tr>}
            </tbody>
          </table>
        </div>}
      </div>
    </div>
    {picker && picker.kind === 'constraint' && draft && <FieldPicker draft={draft} kind="constraint" itemKey={picker.key} left={picker.left} top={picker.top} onChange={next => { onDraftChange(next) }}/>}
  </div>
}

function constraintRowState(constraint: ConstraintDraft): StructureChange['kind'] | '' {
  if (constraint.deleted) return 'drop'
  if (!constraint.original) return 'new'
  return constraintChanged(constraint) ? 'edit' : ''
}

export function TableCommentPane({
  editing, draft, tableComment, commentBusy, commentReason, locked, connectionLive, onDraftChange, onRefresh,
}: {
  editing: boolean
  draft?: StructureDraft
  tableComment: string
  commentBusy: boolean
  commentReason: string
  locked: boolean
  connectionLive: boolean
  onDraftChange(next: StructureDraft): void
  onRefresh(): void
}) {
  const editable = editing && !!draft && draft.tableCommentEditable
  const value = editing && draft ? draft.tableComment : tableComment
  const changed = editing && !!draft && draft.tableComment !== draft.originalTableComment
  const disabled = (editing && !editable) || locked
  const length = editing && draft ? draft.tableComment.length : tableComment.length
  return <div className="db-meta-pane db-inline-pane">
    <div className="db-object-panel">
      <PanelHead icon={<Pencil size={14} strokeWidth={1.7} aria-hidden="true"/>} title="表注释">
        <button type="button" className="db-object-icon-button" title={editable ? '编辑中不可刷新' : '刷新'} aria-label="刷新表注释" disabled={editable || commentBusy || !connectionLive} onClick={onRefresh}>
          <RefreshCw size={13} strokeWidth={1.7} className={commentBusy ? 'db-spin' : undefined} aria-hidden="true"/>
        </button>
      </PanelHead>
      <div className="db-object-panel-body db-inline-comment-body">
        <div className="db-inline-comment-editor">
          <div className="db-inline-comment-head"><span>表注释</span><span>{length} / {TABLE_COMMENT_MAX_LENGTH}</span></div>
          <textarea className="db-inline-textarea" value={value} readOnly={!editing} disabled={disabled}
            maxLength={TABLE_COMMENT_MAX_LENGTH} placeholder={commentBusy ? '正在读取表注释…' : '暂无表注释'}
            title={(editing && draft && !draft.tableCommentEditable) ? draft.tableCommentReason : (commentReason || undefined)}
            onChange={event => { if (draft && editable) onDraftChange(updateTableCommentDraft(draft, event.target.value)) }}/>
          {editing && draft && !draft.tableCommentEditable && draft.tableCommentReason && <p className="db-inline-panel-note">{draft.tableCommentReason}</p>}
          {!editing && !commentBusy && commentReason && !tableComment && <p className="db-inline-panel-note">{commentReason}</p>}
          {editing && draft && changed && <div className="db-inline-comment-diff">
            <ChangeBadge kind="edit"/><span>原注释</span><code title={draft.originalTableComment}>{draft.originalTableComment || '无'}</code><span>→</span><code title={draft.tableComment}>{draft.tableComment || '清空'}</code>
          </div>}
        </div>
      </div>
    </div>
  </div>
}

function receiptSqlStatements(receipt?: DdlPreviewReceipt): string[] {
  const steps = (receipt?.steps || []).map(step => step.sql).filter(Boolean)
  if (steps.length) return steps
  return receipt?.sql ? [receipt.sql] : []
}

/** 多条 DDL 时提供「合并一句 / 拆分多条」切换。 */
export function SqlModeSwitch({ canCombine, mode, onChange }: {
  canCombine: boolean
  mode: StructureSqlMode
  onChange(mode: StructureSqlMode): void
}) {
  if (!canCombine) return null
  return <span className="db-inline-sql-mode" role="group" aria-label="SQL 输出方式">
    <button type="button" className={mode === 'combined' ? 'is-active' : ''} aria-pressed={mode === 'combined'} onClick={() => onChange('combined')}>合并一句</button>
    <button type="button" className={mode === 'split' ? 'is-active' : ''} aria-pressed={mode === 'split'} onClick={() => onChange('split')}>拆分多条</button>
  </span>
}

export function StructurePreviewPane({
  editing, changes, review, outcome, previewBusy, previewError, actionError, errors, executing, canExecute, dialect, dialectLabel, onExecute, onCancelEdit, onGoToSub, onCopySql, lastEditSub,
}: {
  editing: boolean
  changes: StructureChange[]
  review?: { receipt: DdlPreviewReceipt; changes: CompiledChange[] }
  outcome?: StructureOutcome
  previewBusy: boolean
  previewError: string
  actionError: string
  errors: string[]
  executing: boolean
  canExecute: boolean
  dialect: string
  dialectLabel: string
  onExecute(): void
  onCancelEdit(): void
  onGoToSub(sub: StructureSub): void
  onCopySql(sql: string): void
  lastEditSub: StructureSub
}) {
  const [sqlMode, setSqlMode] = useState<StructureSqlMode>('combined')
  const shownChanges = editing ? changes : (outcome?.changes ?? []).map(item => item.change)
  const counts = {
    new: shownChanges.filter(change => change.kind === 'new').length,
    edit: shownChanges.filter(change => change.kind === 'edit').length,
    drop: shownChanges.filter(change => change.kind === 'drop').length,
  }
  const statements = editing ? receiptSqlStatements(review?.receipt) : (outcome?.sql ?? [])
  const modes = structureSqlModes(statements, dialect)
  const activeSql = sqlMode === 'split' ? modes.split : modes.combined
  const activeCount = sqlMode === 'split' ? modes.statementCount : modes.combinedCount
  const outcomeStatus = outcome?.receipt.status || ''
  const statementErrors = (editing ? errors : []).concat(previewError ? [previewError] : []).concat(actionError ? [actionError] : [])
  const stepErrorText = outcome
    ? (outcome.receipt.steps || []).filter(step => step.error).map((step, index) => `步骤 ${index + 1}：${step.error}`).join('\n')
    : ''

  const statusText = editing
    ? (statementErrors.length ? '需修正' : !review ? (previewBusy ? '生成中…' : '待预览') : `可执行 · ${activeCount} 条语句`)
    : (outcome ? (outcomeStatus === 'success' ? '已执行' : structureStatusLabel(outcomeStatus)) : '暂无变更')
  const statusTone = editing
    ? (statementErrors.length ? 'is-error' : (!review ? '' : 'is-ok'))
    : (outcome ? (outcomeStatus === 'success' ? 'is-ok' : 'is-error') : '')

  return <div className="db-meta-pane db-inline-pane db-inline-preview-pane">
    <div className="db-object-panel db-inline-preview-panel">
      <div className="db-object-panel-head db-inline-preview-head">
        <span className="db-object-panel-title">
          {editing ? <Diff size={14} strokeWidth={1.7} aria-hidden="true"/> : outcomeStatus === 'success' ? <Check size={14} strokeWidth={2} aria-hidden="true"/> : <Diff size={14} strokeWidth={1.7} aria-hidden="true"/>}
          变更预览
        </span>
        <span className="db-inline-preview-summary">
          {counts.new > 0 && <span className="db-inline-badge is-new">新增 {counts.new}</span>}
          {counts.edit > 0 && <span className="db-inline-badge is-edit">修改 {counts.edit}</span>}
          {counts.drop > 0 && <span className="db-inline-badge is-drop">删除 {counts.drop}</span>}
        </span>
        <span className={`db-inline-preview-status ${statusTone}`}>{previewBusy && editing ? <LoaderCircle size={12} className="db-spin" aria-hidden="true"/> : null}{statusText}</span>
        {editing && !executing && <button type="button" className="db-inline-ghost-btn" onClick={() => onGoToSub(lastEditSub)}><Pencil size={13} strokeWidth={1.7} aria-hidden="true"/><span>继续编辑</span></button>}
      </div>
      <div className="db-inline-preview-body">
        {statementErrors.length > 0 && <div className="db-inline-preview-errors" role="alert">
          {statementErrors.map((message, index) => <p key={`${message}-${index}`}>{message}</p>)}
        </div>}
        {!editing && outcome && outcomeStatus !== 'success' && <div className="db-inline-outcome is-error" role="status">
          <div className="db-inline-outcome-title">
            <AlertTriangle size={14} strokeWidth={1.8} aria-hidden="true"/>
            <span>{structureStatusLabel(outcomeStatus)}</span>
          </div>
          {outcome.receipt.message && <p>{outcome.receipt.message}</p>}
          {stepErrorText && <pre>{stepErrorText}</pre>}
        </div>}
        {shownChanges.length > 0 ? <div className="db-inline-preview-grid">
          <div className="db-inline-preview-changes">
            <div className="db-inline-preview-col-label">变更项</div>
            <div className="db-inline-change-list">
              {shownChanges.map(change => {
                const target: StructureSub = change.category === 'column' ? 'columns' : change.category === 'index' ? 'indexes' : change.category === 'constraint' ? 'constraints' : 'comment'
                const content = <>
                  <span className="db-inline-change-main">
                    <span className="db-inline-change-title"><ChangeBadge kind={change.kind}/><strong title={change.label}>{change.label}</strong></span>
                    {change.summary && <span className="db-inline-change-summary" title={change.summary}>{change.summary}</span>}
                  </span>
                  {editing && <ChevronRight size={12} strokeWidth={1.7} className="db-inline-change-arrow" aria-hidden="true"/>}
                </>
                return editing
                  ? <button key={change.key} type="button" className="db-inline-change-item is-clickable" onClick={() => onGoToSub(target)}>{content}</button>
                  : <div key={change.key} className="db-inline-change-item">{content}</div>
              })}
            </div>
          </div>
          <div className="db-inline-preview-sql">
            <div className="db-inline-preview-col-label">
              <span>{editing ? '执行语句' : '已执行 SQL'}</span>
              <span className="db-inline-dialect-pill">{dialectLabel}</span>
              {activeCount > 0 && <span className="db-inline-sql-count">{activeCount} 条语句</span>}
              <SqlModeSwitch canCombine={modes.canCombine} mode={sqlMode} onChange={setSqlMode}/>
              <button type="button" className="db-inline-sql-copy" disabled={!activeSql} title={editing ? '复制执行语句' : '复制已执行 SQL'} aria-label={editing ? '复制执行语句' : '复制已执行 SQL'} onClick={() => { if (activeSql) onCopySql(activeSql) }}><Copy size={12} strokeWidth={1.7} aria-hidden="true"/><span>复制</span></button>
            </div>
            <div className="db-inline-sql-scroll">
              {activeSql
                ? <pre className="db-inline-sql-code">{activeSql}</pre>
                : <div className="db-inline-sql-empty">{previewBusy ? '正在生成执行语句…' : (editing ? (errors.length ? '修正错误后生成执行语句' : '暂无可执行语句') : '暂无已执行语句')}</div>}
            </div>
          </div>
        </div> : <div className="db-inline-preview-empty">{editing ? '暂无变更' : '暂无待提交变更'}</div>}
      </div>
      {editing && <div className="db-inline-commit-bar">
        <span className="db-inline-commit-summary">
          {changes.length > 0 ? <strong>{changes.length} 项待变更</strong> : <span>尚未修改结构</span>}
          {counts.new > 0 && <span className="is-new">新增 {counts.new}</span>}
          {counts.edit > 0 && <span className="is-edit">修改 {counts.edit}</span>}
          {counts.drop > 0 && <span className="is-drop">删除 {counts.drop}</span>}
          {errors.length > 0 ? <span className="is-error">{errors.length} 项错误</span> : null}
        </span>
        <button type="button" className="db-inline-ghost-btn" disabled={executing} onClick={onCancelEdit}>取消</button>
        <button type="button" className="db-inline-run-btn" disabled={!canExecute || executing || previewBusy || !review || errors.length > 0}
          title={errors.length ? '修正错误后执行' : undefined} onClick={onExecute}>
          {executing ? <LoaderCircle size={13} className="db-spin" aria-hidden="true"/> : null}<span>{executing ? '执行中…' : '执行变更'}</span>
        </button>
      </div>}
    </div>
  </div>
}

export function StructureSubmitDialog({
  table, dialect, dialectLabel, changes, review, previewBusy, previewError, actionError, executing,
  onClose, onSubmit, onCopySql,
}: {
  table: string
  dialect: string
  dialectLabel: string
  changes: StructureChange[]
  review?: { receipt: DdlPreviewReceipt; changes: CompiledChange[] }
  previewBusy: boolean
  previewError: string
  actionError: string
  executing: boolean
  onClose(): void
  onSubmit(): void
  onCopySql(sql: string): void
}) {
  const [showPreview, setShowPreview] = useState(false)
  const counts = {
    new: changes.filter(change => change.kind === 'new').length,
    edit: changes.filter(change => change.kind === 'edit').length,
    drop: changes.filter(change => change.kind === 'drop').length,
  }
  const statements = receiptSqlStatements(review?.receipt)
  const modes = structureSqlModes(statements, dialect)
  const activeSql = modes.combined
  const activeCount = modes.combinedCount
  const errors = [previewError, actionError].filter(Boolean)
  const canSubmit = !!review && !previewBusy && !executing
  return <DialogFrame
    title="是否提交表结构变更？"
    context={`${table} · ${changes.length} 项变更`}
    size="form"
    className="db-inline-submit-dialog"
    close={onClose}
    busy={executing}
    footer={<>
      <Button onClick={onClose} disabled={executing}>取消</Button>
      <Button variant="primary" busy={executing} disabled={!canSubmit} onClick={onSubmit}>
        {executing ? '执行中…' : !review && previewBusy ? '准备中…' : '提交变更'}
      </Button>
    </>}
  >
    <div className="db-inline-submit-summary">
      <div className="db-inline-submit-counts">
        <strong>{changes.length} 项表结构变更</strong>
        <span className="db-inline-preview-summary">
          {counts.new > 0 && <span className="db-inline-badge is-new">新增 {counts.new}</span>}
          {counts.edit > 0 && <span className="db-inline-badge is-edit">修改 {counts.edit}</span>}
          {counts.drop > 0 && <span className="db-inline-badge is-drop">删除 {counts.drop}</span>}
        </span>
      </div>
      <button type="button" className="db-inline-preview-link" aria-expanded={showPreview} onClick={() => setShowPreview(value => !value)}>
        <Diff size={13} strokeWidth={1.7} aria-hidden="true"/><span>{showPreview ? '收起变更预览' : '变更预览'}</span>
      </button>
    </div>
    <div className="db-inline-submit-changes">
      {changes.map(change => <div key={change.key} className="db-inline-submit-change">
        <span className="db-inline-change-main">
          <span className="db-inline-change-title"><ChangeBadge kind={change.kind}/><strong title={change.label}>{change.label}</strong></span>
          {change.summary && <span className="db-inline-change-summary" title={change.summary}>{change.summary}</span>}
        </span>
      </div>)}
    </div>
    {errors.length > 0 && <div className="db-inline-submit-errors" role="alert">
      {errors.map((message, index) => <p key={`${message}-${index}`}>{message}</p>)}
    </div>}
    {showPreview && <div className="db-inline-submit-preview">
      <div className="db-inline-preview-col-label">
        <span>执行语句</span>
        <span className="db-inline-dialect-pill">{dialectLabel}</span>
        {activeCount > 0 && <span className="db-inline-sql-count">{activeCount} 条语句</span>}
        <button type="button" className="db-inline-sql-copy" disabled={!activeSql} title="复制执行语句" aria-label="复制执行语句" onClick={() => { if (activeSql) onCopySql(activeSql) }}><Copy size={12} strokeWidth={1.7} aria-hidden="true"/><span>复制</span></button>
      </div>
      <div className="db-inline-sql-scroll">
        {activeSql
          ? <pre className="db-inline-sql-code">{activeSql}</pre>
          : <div className="db-inline-sql-empty">{previewBusy ? '正在生成执行语句…' : '暂无可执行语句'}</div>}
      </div>
    </div>}
  </DialogFrame>
}

/** 右侧浮层里的建表语句内容。 */
export function StructureDdlView({
  ddl, reason, busy, error, dialectLabel, onCopy, onDownload, onRefresh,
}: {
  ddl: string
  reason: string
  busy: boolean
  error: string
  dialectLabel: string
  onCopy(): void
  onDownload(): void
  onRefresh(): void
}) {
  const hasDdl = !!ddl
  return <div className="db-inline-side-ddl">
    <div className="db-inline-side-toolbar">
      <span className="db-inline-dialect-pill">{dialectLabel}</span>
      <span className="db-inline-side-toolbar-actions">
        <button type="button" className="db-inline-mini-btn" title="复制建表语句" aria-label="复制建表语句" disabled={!hasDdl} onClick={onCopy}><Copy size={12} strokeWidth={1.7} aria-hidden="true"/><span>复制</span></button>
        <button type="button" className="db-object-icon-button" title="下载建表语句" aria-label="下载建表语句" disabled={!hasDdl} onClick={onDownload}><FileCode2 size={13} strokeWidth={1.7} aria-hidden="true"/></button>
        <button type="button" className="db-object-icon-button" title="刷新建表语句" aria-label="刷新建表语句" disabled={busy} onClick={onRefresh}><RefreshCw size={13} strokeWidth={1.7} className={busy ? 'db-spin' : undefined} aria-hidden="true"/></button>
      </span>
    </div>
    <div className="db-inline-side-ddl-scroll">
      {error
        ? <ResourceError message={error}/>
        : busy && !hasDdl
          ? <p className="db-inline-side-state" role="status">正在读取建表语句…</p>
          : hasDdl
            ? <pre className="db-inline-side-ddl-code">{ddl}</pre>
            : <div className="db-inline-side-state">{reason || '当前数据源不提供建表语句。'}</div>}
    </div>
  </div>
}

// 供调用方在无值展示时复用
export function StructureLoader() {
  return <LoaderCircle size={14} className="db-spin" aria-hidden="true"/>
}