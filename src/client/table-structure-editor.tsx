import { useCallback, useMemo, useRef, useState } from 'react'
import { AlertTriangle, ArrowRight, Lock, Pencil, Plus, Table2, Trash2, Undo2 } from 'lucide-react'
import { environmentLabel, normalizeEnvironment, type Connection, type WorkspaceBridge } from '../shared/workbench.ts'
import type { DdlPreviewReceipt, MaintenanceReceipt, MaintenanceRequest } from '../shared/maintenance-contract.ts'
import { structureExecuteOutcome } from '../shared/structure-outcome.ts'
import { dialectCapabilities } from '../shared/dialect-capabilities.ts'
import { DialogFrame } from './workspace/parts/overlay/dialog-frame.tsx'
import { ResourceError } from './workspace/parts/feedback/resource-error.tsx'
import {
  addColumnDraft,
  addConstraintDraft,
  addIndexDraft,
  compileStructureDraft,
  columnAttributeTags,
  columnDraftError,
  constraintDraftError,
  createTableNameError,
  dropColumnDraft,
  dropConstraintDraft,
  dropIndexDraft,
  indexDraftError,
  CONSTRAINT_KIND_LABELS,
  STRUCTURE_CHANGE_LABELS,
  structureChanges,
  structureErrors,
  undoStructureItem,
  updateColumnDraft,
  updateConstraintDraft,
  updateIndexDraft,
  updateTableCommentDraft,
  updateTableNameDraft,
  type CheckOperator,
  type ConstraintKind,
  type StructureChange,
  type StructureDraft,
} from './table-structure-draft.ts'

type EditorTab = 'columns' | 'indexes' | 'constraints' | 'tableComment'

type ColumnValues = { name: string; type: string; nullable: boolean; comment: string }
type IndexValues = { name: string; unique: boolean; columns: string[] }
type ConstraintValues = {
  name: string
  type: ConstraintKind
  columns: string[]
  referencedTable: string
  referencedColumnsText: string
  checkColumn: string
  checkOperator: CheckOperator
  checkValue: string
}

type EditingState =
  | { kind: 'column'; key: string; values: ColumnValues; error: string; creating?: boolean }
  | { kind: 'index'; key: string; values: IndexValues; error: string; creating?: boolean }
  | { kind: 'constraint'; key: string; values: ConstraintValues; error: string; creating?: boolean }

type ReviewState = { receipt: DdlPreviewReceipt }

const operatorLabels: Record<CheckOperator, string> = { eq: '等于 =', ne: '不等于 <>', gt: '大于 >', lt: '小于 <', gte: '大于等于 >=', lte: '小于等于 <=' }
const operators: CheckOperator[] = ['gte', 'lte', 'eq', 'ne', 'gt', 'lt']

function changeBadge(change: StructureChange | undefined) {
  if (!change) return null
  return <span className={`db-structure-badge is-${change.kind}`}>{STRUCTURE_CHANGE_LABELS[change.kind]}</span>
}

function toggleSelection(values: string[], name: string): string[] {
  return values.includes(name) ? values.filter(item => item !== name) : [...values, name]
}

function splitColumns(value: string): string[] {
  return value.split(/[,，]/).map(item => item.trim()).filter(Boolean)
}

export function TableStructureEditor({ bridge, connection, schema, table, draft, existingTableNames = [], onDraftChange, onCreated, onClose }: {
  bridge: WorkspaceBridge
  connection: Connection
  schema: string
  table: string
  draft: StructureDraft
  existingTableNames?: readonly string[]
  onDraftChange(draft: StructureDraft): void
  onCreated?(tableName: string): void
  onClose(): void
}) {
  const capabilities = useMemo(() => dialectCapabilities(connection.dialect), [connection.dialect])
  const environment = normalizeEnvironment(connection.environment)
  const [enabled, setEnabled] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [actionError, setActionError] = useState('')
  const [tab, setTab] = useState<EditorTab>('columns')
  const [editing, setEditing] = useState<EditingState>()
  const [review, setReview] = useState<ReviewState>()
  const pending = useRef(false)
  const draftCallback = useRef(onDraftChange)
  draftCallback.current = onDraftChange

  const activeColumns = useMemo(() => draft.columns.filter(column => !column.deleted), [draft])
  const changes = useMemo(() => structureChanges(draft), [draft])
  const compiled = useMemo(() => compileStructureDraft(draft), [draft])
  const createNameError = useMemo(() => createTableNameError(draft, existingTableNames), [draft, existingTableNames])
  const validationErrors = useMemo(() => {
    if (!createNameError || compiled.errors.includes(createNameError)) return compiled.errors
    return [createNameError, ...compiled.errors]
  }, [compiled.errors, createNameError])
  const createPrimaryNames = useMemo(() => {
    const primary = draft.constraints.find(constraint => !constraint.deleted && constraint.type === 'primary')
    return new Set((primary?.columns || []).map(column => column.trim().toLowerCase()))
  }, [draft])
  const changeMap = useMemo(() => new Map(changes.map(change => [change.key, change])), [changes])
  const supportsConstraints = capabilities.supportsConstraints !== false
  const supportsTableComment = capabilities.supportsTableComment !== false
  const tabs: { id: EditorTab; label: string; count?: number }[] = [
    { id: 'columns', label: '字段', count: activeColumns.length },
    { id: 'indexes', label: '索引', count: (draft?.indexes || []).filter(row => !row.deleted).length },
    ...(supportsConstraints ? [{ id: 'constraints' as const, label: '约束', count: (draft?.constraints || []).filter(row => !row.deleted).length }] : []),
    ...(supportsTableComment ? [{ id: 'tableComment' as const, label: '表注释' }] : []),
  ]
  const task = async <R extends MaintenanceRequest,>(body: R): Promise<MaintenanceReceipt<R> | undefined> => {
    if (pending.current) return undefined
    pending.current = true
    setBusy(true)
    setError('')
    try {
      return await bridge.maintenance!(connection, body) as MaintenanceReceipt<R>
    } catch (e) {
      setError(e instanceof Error ? e.message : '建表操作失败')
      return undefined
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  const applyDraft = (next: StructureDraft) => {
    setActionError('')
    draftCallback.current(next)
  }

  const cancelEditing = useCallback(() => {
    if (!editing) return
    if (editing.creating) applyDraft(undoStructureItem(draft, editing.key))
    setEditing(undefined)
    setActionError('')
  }, [draft, editing])

  const close = useCallback(() => {
    if (pending.current) return
    if (editing?.creating) applyDraft(undoStructureItem(draft, editing.key))
    setEditing(undefined)
    if (review?.receipt.id) void bridge.maintenance?.(connection, { kind: 'reject', id: review.receipt.id }).catch(() => {})
    onClose()
  }, [editing, draft, review, bridge, connection, onClose])

  const switchTab = (next: EditorTab) => {
    if (next === tab) return
    if (editing) cancelEditing()
    setActionError('')
    setTab(next)
  }

  const startEditColumn = (key: string) => {
    if (!draft) return
    const column = draft.columns.find(row => row.key === key)
    if (!column || column.deleted || column.blockedReason) return
    setActionError('')
    setEditing({
      kind: 'column', key,
      values: { name: column.name, type: column.type, nullable: column.nullable, comment: column.comment },
      error: '',
    })
  }

  const addColumn = () => {
    if (!draft || editing) return
    const result = addColumnDraft(draft)
    const column = result.draft.columns.find(row => row.key === result.key)!
    applyDraft(result.draft)
    setEditing({
      kind: 'column', key: result.key, creating: true,
      values: { name: '', type: column.type, nullable: column.nullable, comment: column.comment },
      error: '',
    })
  }

  const addIndex = () => {
    if (!draft || editing || !draft.indexesEditable) return
    const result = addIndexDraft(draft)
    applyDraft(result.draft)
    setEditing({ kind: 'index', key: result.key, creating: true, values: { name: '', unique: false, columns: [] }, error: '' })
  }

  const startEditIndex = (key: string) => {
    if (!draft) return
    const index = draft.indexes.find(row => row.key === key)
    if (!index || index.original || index.deleted) return
    setActionError('')
    setEditing({ kind: 'index', key, values: { name: index.name, unique: index.unique, columns: [...index.columns] }, error: '' })
  }

  const addConstraint = () => {
    if (!draft || editing || !draft.constraintsEditable) return
    const firstColumn = activeColumns[0]?.name || ''
    const result = addConstraintDraft(draft, 'unique', firstColumn)
    applyDraft(result.draft)
    setEditing({
      kind: 'constraint', key: result.key, creating: true,
      values: {
        name: '', type: 'unique', columns: [], referencedTable: '', referencedColumnsText: '',
        checkColumn: firstColumn, checkOperator: 'gte', checkValue: '0',
      },
      error: '',
    })
  }

  const startEditConstraint = (key: string) => {
    if (!draft) return
    const constraint = draft.constraints.find(row => row.key === key)
    if (!constraint || constraint.original || constraint.deleted) return
    setActionError('')
    setEditing({
      kind: 'constraint', key,
      values: {
        name: constraint.name,
        type: constraint.type,
        columns: [...constraint.columns],
        referencedTable: constraint.referencedTable,
        referencedColumnsText: constraint.referencedColumns.join(', '),
        checkColumn: constraint.checkColumn || constraint.columns[0] || activeColumns[0]?.name || '',
        checkOperator: constraint.checkOperator,
        checkValue: constraint.checkValue,
      },
      error: '',
    })
  }

  const finishEditing = () => {
    if (!draft || !editing) return
    if (editing.kind === 'column') {
      const column = draft.columns.find(row => row.key === editing.key)
      if (!column) { setEditing(undefined); return }
      const primary = createPrimaryNames.has(column.name.trim().toLowerCase())
      const values = {
        ...editing.values,
        name: column.original ? column.name : editing.values.name.trim(),
        type: editing.values.type.trim(),
        nullable: primary ? false : editing.values.nullable,
      }
      const next = updateColumnDraft(draft, editing.key, values)
      const updated = next.columns.find(row => row.key === editing.key)
      const message = updated ? columnDraftError(next, updated) : '字段不存在。'
      if (message) { setEditing({ ...editing, values, error: message }); return }
      applyDraft(next)
      setEditing(undefined)
      return
    }
    if (editing.kind === 'index') {
      const values = { ...editing.values, name: editing.values.name.trim() }
      const next = updateIndexDraft(draft, editing.key, values)
      const updated = next.indexes.find(row => row.key === editing.key)
      const message = updated ? indexDraftError(next, updated) : '索引不存在。'
      if (message) { setEditing({ ...editing, values, error: message }); return }
      applyDraft(next)
      setEditing(undefined)
      return
    }
    const values = {
      ...editing.values,
      name: editing.values.name.trim(),
      referencedTable: editing.values.referencedTable.trim(),
      checkValue: editing.values.checkValue.trim(),
    }
    const columns = values.type === 'check' ? (values.checkColumn ? [values.checkColumn] : []) : values.columns
    const next = updateConstraintDraft(draft, editing.key, {
      name: values.name,
      type: values.type,
      columns,
      referencedTable: values.referencedTable,
      referencedColumns: splitColumns(values.referencedColumnsText),
      checkColumn: values.checkColumn,
      checkOperator: values.checkOperator,
      checkValue: values.checkValue,
    })
    const updated = next.constraints.find(row => row.key === editing.key)
    const message = updated ? constraintDraftError(next, updated) : '约束不存在。'
    if (message) { setEditing({ ...editing, values, error: message }); return }
    applyDraft(next)
    setEditing(undefined)
  }

  const removeRow = (kind: 'column' | 'index' | 'constraint', key: string) => {
    if (!draft) return
    let next: StructureDraft
    if (kind === 'column') next = dropColumnDraft(draft, key)
    else if (kind === 'index') next = dropIndexDraft(draft, key)
    else next = dropConstraintDraft(draft, key)
    if (kind === 'column') {
      const errors = structureErrors(next)
      if (errors.length) {
        setActionError(errors[0])
        return
      }
    }
    if (editing?.key === key) setEditing(undefined)
    applyDraft(next)
  }

  const undoRow = (key: string) => {
    if (!draft) return
    if (editing?.key === key) setEditing(undefined)
    applyDraft(undoStructureItem(draft, key))
  }

  const preview = async () => {
    const result = compileStructureDraft(draft)
    const errors = [createTableNameError(draft, existingTableNames), ...result.errors].filter(Boolean)
    if (errors.length) {
      setActionError(errors[0])
      return
    }
    if (!result.operations.length) return
    const receipt = await task({
      kind: 'ddl-preview', schema, table: draft.table.trim(), operations: result.operations.map(entry => entry.operation),
    })
    if (receipt && (receipt.steps || receipt.sql || receipt.id)) {
      setReview({ receipt })
    }
  }

  const backToEdit = async () => {
    if (!review) return
    const result = await task({ kind: 'reject', id: review.receipt.id })
    if (result) setReview(undefined)
  }

  const execute = async () => {
    if (!review) return
    const result = await task({ kind: 'execute', id: review.receipt.id, confirmed: true, targetName: '' })
    if (!result) return
    const receipt = structureExecuteOutcome(result, result.steps || review.receipt.steps)
    if (receipt.status === 'success') {
      setReview(undefined)
      onCreated?.(draft.table.trim())
      return
    }
    setError(receipt.message || '创建表失败')
  }

  const fieldPicker = (selected: string[], onToggle: (name: string) => void, labelPrefix: string) => (
    <div className="db-structure-field-picker" role="group" aria-label={labelPrefix}>
      {activeColumns.map(column => {
        const index = selected.indexOf(column.name)
        return <button
          key={column.key}
          type="button"
          className={`db-structure-field-option${index >= 0 ? ' is-selected' : ''}`}
          aria-pressed={index >= 0}
          aria-label={`${labelPrefix} ${column.name}`}
          onClick={() => onToggle(column.name)}
        >
          {index >= 0 && <span className="db-structure-order">{index + 1}</span>}
          <span>{column.name}</span>
        </button>
      })}
    </div>
  )

  const reviewTable = (draft?.table || table).trim()
  const reviewPrimary = (draft?.constraints || [])
    .find(constraint => !constraint.deleted && constraint.type === 'primary')
    ?.columns.filter(Boolean) || []
  const createStatements = review
    ? [
        ...(review.receipt.steps || []).map(step => step.sql).filter(Boolean),
        ...(!(review.receipt.steps || []).length && review.receipt.sql ? [review.receipt.sql] : []),
      ]
    : []

  const footer = !enabled ? (
    <button className="db-primary" disabled={busy} onClick={async () => {
      const result = await task({ kind: 'enable', enabled: true })
      if (result?.enabled) setEnabled(true)
    }}>开启 {environmentLabel[environment] || '结构'} 维护</button>
  ) : review ? <>
    <span className="db-structure-footer-summary">将创建 {schema}.{reviewTable}</span>
    <button className="db-btn" disabled={busy} onClick={() => void backToEdit()}>返回编辑</button>
    <button className="db-primary" disabled={busy} onClick={() => void execute()}>
      {busy ? '正在创建…' : '确认创建'}
    </button>
  </> : (
    <>
      <span className="db-structure-footer-summary" role="status">
        {activeColumns.length ? <><strong>{activeColumns.length}</strong> 项待新增</> : '尚未添加字段'}
      </span>
      <button
        className="db-primary db-structure-preview-button"
        aria-label="预览建表语句"
        disabled={busy || !!editing || activeColumns.length === 0 || validationErrors.length > 0}
        onClick={() => void preview()}
      >
        预览建表语句<ArrowRight size={13} aria-hidden="true" />
      </button>
    </>
  )

  const footerError = actionError || (!editing ? validationErrors[0] : '')

  const environmentBadge = environment === 'unset' ? '未设置' : environment.toUpperCase()
  return <DialogFrame
    title="新建表"
    ariaLabel="新建表"
    closeLabel="关闭新建表"
    close={close}
    busy={busy}
    size="wide"
    className="db-structure-editor is-create"
    icon={<Table2 size={16} aria-hidden="true" />}
    badge={environmentBadge}
    context={<>{connection.name} · {schema} · {capabilities.displayName || connection.dialect}</>}
    footer={footer}
  >
    {error && <ResourceError message={error} />}
    {!enabled ? (
      <div className="db-structure-gate">
        <div className="db-info-note"><p>建表会直接影响数据库，创建后不可整体回滚。</p></div>
      </div>
    ) : review ? (
      <div className="db-structure-review is-create">
        <div className="db-structure-create-summary">
          <div><span>表名</span><strong>{reviewTable || '—'}</strong></div>
          <div><span>字段</span><strong>{activeColumns.length}</strong></div>
          <div><span>主键</span><strong>{reviewPrimary.length ? reviewPrimary.join(', ') : '未设置'}</strong></div>
        </div>
        <div className="db-structure-create-sql">
          <div className="db-structure-create-sql-head">
            <strong>建表语句</strong>
            <span className="db-structure-dialect">{capabilities.displayName || connection.dialect}</span>
          </div>
          {createStatements.length
            ? createStatements.map((sql, index) => <pre key={index} className="db-object-code db-structure-sql">{sql}</pre>)
            : <p className="db-structure-muted">服务端未返回建表语句。</p>}
        </div>
      </div>
    ) : (
      <div className="db-structure-editor-body">
        <div className="db-structure-tabs" role="tablist" aria-label="表结构分类">
          {tabs.map(item => <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            className={`db-structure-tab${tab === item.id ? ' is-active' : ''}`}
            onClick={() => switchTab(item.id)}
          >
            <span>{item.label}</span>
            {item.count !== undefined && <span className="db-structure-tab-count">{item.count}</span>}
          </button>)}
        </div>
        <div className="db-structure-create-meta">
          <label className="db-form-label">表名<span className="db-structure-required">必填</span>
            <input aria-label="表名称" value={draft.table} disabled={busy}
              onChange={event => applyDraft(updateTableNameDraft(draft, event.target.value))} />
          </label>
        </div>

        {tab === 'columns' && <div className="db-structure-pane">
          <div className="db-structure-pane-bar">
            <button type="button" className="db-btn db-structure-add" disabled={busy || !!editing} onClick={addColumn}>
              <Plus size={13} aria-hidden="true" />新增字段
            </button>
            {draft.tableComment && <span className="db-structure-pane-hint" title={draft.tableComment}>{draft.tableComment}</span>}
          </div>
          <div className="db-structure-scroll">
            <table className="db-structure-table db-structure-columns-table">
              <thead><tr><th>字段名</th><th>类型</th><th>可空</th><th>注释</th><th>状态</th><th>操作</th></tr></thead>
              <tbody>
                {draft.columns.map(column => {
                  const change = changeMap.get(column.key)
                  const label = column.name || (column.original ? column.original.name : '新字段')
                  const primary = createPrimaryNames.has(column.name.trim().toLowerCase())
                  const tags = [
                    ...(primary ? ['主键'] : []),
                    ...columnAttributeTags(column),
                    ...(column.identity && !column.original ? ['自增'] : []),
                  ]
                  const editingThis = editing?.kind === 'column' && editing.key === column.key
                  const activeCount = activeColumns.length
                  const editingPrimary = editingThis && primary
                  return <ColumnRow key={column.key}
                    column={column} change={change} label={label} tags={tags}
                    editing={editingThis} busy={busy}
                    onEdit={() => startEditColumn(column.key)}
                    onDrop={() => removeRow('column', column.key)}
                    canDrop={activeCount > 1}
                  >
                    {editing?.kind === 'column' && editing.key === column.key && <div className="db-structure-inline-form">
                      <div className="db-structure-form-grid">
                        <label className="db-form-label">字段名称
                          <input aria-label="字段名称" value={editing.values.name} readOnly={!!column.original}
                            title={column.original ? '已有字段名称不可修改' : undefined}
                            onChange={event => setEditing({ ...editing, values: { ...editing.values, name: event.target.value }, error: '' })} />
                        </label>
                        <label className="db-form-label">字段类型
                          <input aria-label="字段类型" value={editing.values.type}
                            onChange={event => setEditing({ ...editing, values: { ...editing.values, type: event.target.value }, error: '' })} />
                        </label>
                        <label className="db-form-label db-structure-check">允许空值
                          <input type="checkbox" aria-label="允许空值" checked={editingPrimary ? false : editing.values.nullable}
                            disabled={editingPrimary} title={editingPrimary ? '主键字段不可为空' : undefined}
                            onChange={event => setEditing({ ...editing, values: { ...editing.values, nullable: event.target.checked }, error: '' })} />
                        </label>
                        {draft.columnCommentEditable ? <label className="db-form-label db-structure-comment-field">注释
                          <input aria-label="字段注释" value={editing.values.comment}
                            onChange={event => setEditing({ ...editing, values: { ...editing.values, comment: event.target.value }, error: '' })} />
                        </label> : <span className="db-structure-muted db-structure-comment-field">此数据源不支持字段注释。</span>}
                      </div>
                      {column.original && <div className="db-structure-attribute-note">
                        原值 {column.original.type} · {column.original.nullable ? '可空' : '非空'}{column.original.comment ? ` · ${column.original.comment}` : ''}
                      </div>}
                      {tags.length > 0 && <div className="db-structure-attribute-note">{column.original ? '保留属性' : '字段属性'}：{tags.join(' · ')}</div>}
                      {column.blockedReason && <div className="db-structure-inline-error"><AlertTriangle size={13} aria-hidden="true" />{column.blockedReason}</div>}
                      {editing.error && <div className="db-structure-inline-error" role="alert"><AlertTriangle size={13} aria-hidden="true" />{editing.error}</div>}
                      <div className="db-structure-form-actions">
                        <button type="button" className="db-btn" onClick={cancelEditing}>取消</button>
                        <button type="button" className="db-primary" onClick={finishEditing}>完成</button>
                      </div>
                    </div>}
                  </ColumnRow>
                })}
              </tbody>
            </table>
          </div>
        </div>}

        {tab === 'indexes' && <div className="db-structure-pane">
          <div className="db-structure-pane-bar">
            <button type="button" className="db-btn db-structure-add" disabled={busy || !!editing || !draft.indexesEditable} title={draft.indexesEditable ? undefined : draft.indexesReason} onClick={addIndex}>
              <Plus size={13} aria-hidden="true" />新增索引
            </button>
          </div>
          {!draft.indexesEditable && <div className="db-warning-note" role="note"><AlertTriangle size={13} aria-hidden="true" />{draft.indexesReason}</div>}
          <div className="db-structure-scroll">
            <table className="db-structure-table">
              <thead><tr><th>索引名</th><th>类型</th><th>字段 / 规则</th><th>状态</th><th>操作</th></tr></thead>
              <tbody>
                {draft.indexes.map(index => {
                  const change = changeMap.get(index.key)
                  const editingThis = editing?.kind === 'index' && editing.key === index.key
                  return <tr key={index.key} className={`${change ? `is-${change.kind}` : ''} ${index.deleted ? 'is-deleted' : ''} ${editingThis ? 'is-editing' : ''}`}>
                    <td className="db-structure-name-cell"><span>{index.name || '新索引'}</span></td>
                    <td>{index.unique ? '唯一索引' : '普通索引'}</td>
                    <td>{index.columns.length ? index.columns.map((column, position) => <span key={`${column}-${position}`} className="db-structure-field-chip"><span className="db-structure-order">{position + 1}</span>{column}</span>) : <span className="db-structure-muted">未选择字段</span>}</td>
                    <td className="db-structure-status-cell">{index.deleted ? changeBadge(change) : change?.kind === 'new' ? changeBadge(change) : null}</td>
                    <td className="db-structure-actions-cell">
                      {index.deleted ? <button type="button" className="db-object-icon-button" title="撤销删除" aria-label={`撤销删除索引 ${index.name}`} onClick={() => undoRow(index.key)}><Undo2 size={13} aria-hidden="true" /></button>
                        : index.original ? <button type="button" className="db-object-icon-button" title={draft.indexesEditable ? '删除索引' : draft.indexesReason} aria-label={`删除索引 ${index.name}`} disabled={!draft.indexesEditable || !!editing} onClick={() => removeRow('index', index.key)}><Trash2 size={13} aria-hidden="true" /></button>
                          : <>
                            <button type="button" className="db-object-icon-button" title="编辑索引" aria-label={`编辑索引 ${index.name || '新索引'}`} disabled={!!editing} onClick={() => startEditIndex(index.key)}><Pencil size={13} aria-hidden="true" /></button>
                            <button type="button" className="db-object-icon-button" title="撤销新增" aria-label={`撤销新增索引 ${index.name || '新索引'}`} disabled={!!editing} onClick={() => undoRow(index.key)}><Undo2 size={13} aria-hidden="true" /></button>
                          </>}
                    </td>
                    {editing?.kind === 'index' && editing.key === index.key && <td colSpan={5} className="db-structure-inline-cell">
                      <div className="db-structure-inline-form">
                        <div className="db-structure-form-grid">
                          <label className="db-form-label">索引名称<input aria-label="索引名称" value={editing.values.name} onChange={event => setEditing({ ...editing, values: { ...editing.values, name: event.target.value }, error: '' })} /></label>
                          <label className="db-form-label db-structure-check">唯一索引<input type="checkbox" aria-label="唯一索引" checked={editing.values.unique} onChange={event => setEditing({ ...editing, values: { ...editing.values, unique: event.target.checked }, error: '' })} /></label>
                        </div>
                        <div className="db-structure-field-label">选择字段（点击顺序即组合顺序）</div>
                        {fieldPicker(editing.values.columns, name => setEditing({ ...editing, values: { ...editing.values, columns: toggleSelection(editing.values.columns, name) }, error: '' }), '选择索引字段')}
                        {editing.values.columns.length > 0 && <div className="db-structure-selected-preview">已选：{editing.values.columns.map((name, position) => <span key={name} className="db-structure-field-chip"><span className="db-structure-order">{position + 1}</span>{name}</span>)}</div>}
                        {editing.error && <div className="db-structure-inline-error" role="alert"><AlertTriangle size={13} aria-hidden="true" />{editing.error}</div>}
                        <div className="db-structure-form-actions">
                          <button type="button" className="db-btn" onClick={cancelEditing}>取消</button>
                          <button type="button" className="db-primary" onClick={finishEditing}>完成</button>
                        </div>
                      </div>
                    </td>}
                  </tr>
                })}
              </tbody>
            </table>
          </div>
        </div>}

        {tab === 'constraints' && supportsConstraints && <div className="db-structure-pane">
          <div className="db-structure-pane-bar">
            <button type="button" className="db-btn db-structure-add" disabled={busy || !!editing || !draft.constraintsEditable} title={draft.constraintsEditable ? undefined : draft.constraintsReason} onClick={addConstraint}>
              <Plus size={13} aria-hidden="true" />新增约束
            </button>
          </div>
          {!draft.constraintsEditable && <div className="db-warning-note" role="note"><AlertTriangle size={13} aria-hidden="true" />{draft.constraintsReason}</div>}
          <div className="db-structure-scroll">
            <table className="db-structure-table">
              <thead><tr><th>约束名</th><th>类型</th><th>字段 / 规则</th><th>状态</th><th>操作</th></tr></thead>
              <tbody>
                {draft.constraints.map(constraint => {
                  const change = changeMap.get(constraint.key)
                  const editingThis = editing?.kind === 'constraint' && editing.key === constraint.key
                  const checkRule = constraint.type === 'check'
                    ? (constraint.original ? (constraint.rawExpression || constraint.columns.join(', ')) : `${constraint.checkColumn} ${operatorLabels[constraint.checkOperator] || constraint.checkOperator} ${constraint.checkValue}`)
                    : ''
                  const foreignTarget = constraint.type === 'foreign' && constraint.referencedTable
                    ? `→ ${constraint.referencedTable}${constraint.referencedColumns.length ? ` (${constraint.referencedColumns.join(', ')})` : ''}`
                    : ''
                  return <tr key={constraint.key} className={`${change ? `is-${change.kind}` : ''} ${constraint.deleted ? 'is-deleted' : ''} ${editingThis ? 'is-editing' : ''}`}>
                    <td className="db-structure-name-cell"><span>{constraint.name || '新约束'}</span></td>
                    <td>{CONSTRAINT_KIND_LABELS[constraint.type]}</td>
                    <td>
                      {constraint.columns.length > 0
                        ? constraint.columns.map((column, position) => <span key={`${column}-${position}`} className="db-structure-field-chip"><span className="db-structure-order">{position + 1}</span>{column}</span>)
                        : constraint.type !== 'foreign' && <span className="db-structure-muted">未配置</span>}
                      {constraint.type === 'foreign' && foreignTarget && <span className="db-structure-rule">{foreignTarget}</span>}
                      {constraint.type === 'check' && <span className="db-structure-rule">{checkRule || '检查约束'}</span>}
                    </td>
                    <td className="db-structure-status-cell">{constraint.deleted ? changeBadge(change) : change?.kind === 'new' ? changeBadge(change) : null}</td>
                    <td className="db-structure-actions-cell">
                      {constraint.deleted ? <button type="button" className="db-object-icon-button" title="撤销删除" aria-label={`撤销删除约束 ${constraint.name}`} onClick={() => undoRow(constraint.key)}><Undo2 size={13} aria-hidden="true" /></button>
                        : constraint.original ? <button type="button" className="db-object-icon-button" title={draft.constraintsEditable ? '删除约束' : draft.constraintsReason} aria-label={`删除约束 ${constraint.name}`} disabled={!draft.constraintsEditable || !!editing} onClick={() => removeRow('constraint', constraint.key)}><Trash2 size={13} aria-hidden="true" /></button>
                          : <>
                            <button type="button" className="db-object-icon-button" title="编辑约束" aria-label={`编辑约束 ${constraint.name || '新约束'}`} disabled={!!editing} onClick={() => startEditConstraint(constraint.key)}><Pencil size={13} aria-hidden="true" /></button>
                            <button type="button" className="db-object-icon-button" title="撤销新增" aria-label={`撤销新增约束 ${constraint.name || '新约束'}`} disabled={!!editing} onClick={() => undoRow(constraint.key)}><Undo2 size={13} aria-hidden="true" /></button>
                          </>}
                    </td>
                    {editing?.kind === 'constraint' && editing.key === constraint.key && <td colSpan={5} className="db-structure-inline-cell">
                      <div className="db-structure-inline-form">
                        <div className="db-structure-form-grid">
                          <label className="db-form-label">约束名称<input aria-label="约束名称" value={editing.values.name} onChange={event => setEditing({ ...editing, values: { ...editing.values, name: event.target.value }, error: '' })} /></label>
                          <label className="db-form-label">约束类型
                            <select aria-label="约束类型" value={editing.values.type} onChange={event => {
                              const nextType = event.target.value as ConstraintKind
                              const first = editing.values.columns[0] || activeColumns[0]?.name || ''
                              setEditing({
                                ...editing,
                                values: {
                                  ...editing.values,
                                  type: nextType,
                                  columns: nextType === 'check' ? (editing.values.checkColumn ? [editing.values.checkColumn] : first ? [first] : []) : editing.values.columns,
                                  checkColumn: editing.values.checkColumn || first,
                                },
                                error: '',
                              })
                            }}>
                              {(['primary', 'unique', 'foreign', 'check'] as ConstraintKind[]).map(type => <option key={type} value={type}>{CONSTRAINT_KIND_LABELS[type]}</option>)}
                            </select>
                          </label>
                        </div>
                        {editing.values.type === 'check' ? <div className="db-structure-form-grid db-structure-check-grid">
                          <label className="db-form-label">检查字段
                            <select aria-label="检查字段" value={editing.values.checkColumn} onChange={event => setEditing({
                              ...editing,
                              values: { ...editing.values, checkColumn: event.target.value, columns: event.target.value ? [event.target.value] : [] },
                              error: '',
                            })}>
                              <option value="">选择字段</option>
                              {activeColumns.map(column => <option key={column.key} value={column.name}>{column.name}</option>)}
                            </select>
                          </label>
                          <label className="db-form-label">比较运算
                            <select aria-label="检查运算符" value={editing.values.checkOperator} onChange={event => setEditing({ ...editing, values: { ...editing.values, checkOperator: event.target.value as CheckOperator }, error: '' })}>
                              {operators.map(operator => <option key={operator} value={operator}>{operatorLabels[operator]}</option>)}
                            </select>
                          </label>
                          <label className="db-form-label">比较值
                            <input aria-label="检查数值" value={editing.values.checkValue} onChange={event => setEditing({ ...editing, values: { ...editing.values, checkValue: event.target.value }, error: '' })} />
                          </label>
                        </div> : <>
                          <div className="db-structure-field-label">选择字段（点击顺序即组合顺序）</div>
                          {fieldPicker(editing.values.columns, name => setEditing({ ...editing, values: { ...editing.values, columns: toggleSelection(editing.values.columns, name) }, error: '' }), '选择约束字段')}
                          {editing.values.columns.length > 0 && <div className="db-structure-selected-preview">已选：{editing.values.columns.map((name, position) => <span key={name} className="db-structure-field-chip"><span className="db-structure-order">{position + 1}</span>{name}</span>)}</div>}
                        </>}
                        {editing.values.type === 'foreign' && <div className="db-structure-form-grid">
                          <label className="db-form-label">引用表<input aria-label="引用表" placeholder="同 Schema 引用表" value={editing.values.referencedTable} onChange={event => setEditing({ ...editing, values: { ...editing.values, referencedTable: event.target.value }, error: '' })} /></label>
                          <label className="db-form-label">引用字段<input aria-label="引用字段" placeholder="逗号分隔，顺序对应所选字段" value={editing.values.referencedColumnsText} onChange={event => setEditing({ ...editing, values: { ...editing.values, referencedColumnsText: event.target.value }, error: '' })} /></label>
                        </div>}
                        {editing.error && <div className="db-structure-inline-error" role="alert"><AlertTriangle size={13} aria-hidden="true" />{editing.error}</div>}
                        <div className="db-structure-form-actions">
                          <button type="button" className="db-btn" onClick={cancelEditing}>取消</button>
                          <button type="button" className="db-primary" onClick={finishEditing}>完成</button>
                        </div>
                      </div>
                    </td>}
                  </tr>
                })}
              </tbody>
            </table>
          </div>
        </div>}

        {tab === 'tableComment' && supportsTableComment && <div className="db-structure-pane db-structure-comment-pane">
          <div className="db-structure-pane-bar">
            <span className="db-structure-pane-title">表注释</span>
            {draft.tableCommentEditable && draft.tableComment !== draft.originalTableComment && <button type="button" className="db-object-icon-button" title="撤销修改" aria-label="撤销表注释" onClick={() => undoRow('table-comment')}><Undo2 size={13} aria-hidden="true" /></button>}
          </div>
          {draft.tableCommentEditable ? <div className="db-structure-table-comment-editor">
            <label className="db-form-label">表注释
              <textarea aria-label="表注释" value={draft.tableComment} rows={5} onChange={event => {
                if (!draft) return
                applyDraft(updateTableCommentDraft(draft, event.target.value))
              }} />
            </label>
          </div> : <div className="db-warning-note" role="note"><AlertTriangle size={13} aria-hidden="true" />{draft.tableCommentReason}</div>}
        </div>}
        {footerError && <div className="db-structure-inline-error db-structure-footer-error" role="alert"><AlertTriangle size={13} aria-hidden="true" />{footerError}</div>}
      </div>
    )}
  </DialogFrame>
}

function ColumnRow({ column, change, label, tags, editing, busy, canDrop, onEdit, onDrop, children }: {
  column: StructureDraft['columns'][number]
  change: StructureChange | undefined
  label: string
  tags: string[]
  editing: boolean
  busy: boolean
  canDrop: boolean
  onEdit(): void
  onDrop(): void
  children?: React.ReactNode
}) {
  const blocked = !!column.blockedReason
  return <>
    <tr className={`${change ? `is-${change.kind}` : ''} ${column.deleted ? 'is-deleted' : ''} ${editing ? 'is-editing' : ''}`}>
      <td className="db-structure-name-cell">
        <div className="db-structure-name-line"><span>{label}</span></div>
        {tags.length > 0 && <div className="db-structure-row-tags">{tags.map(tag => <span key={tag}>{tag}</span>)}</div>}
        {blocked && <div className="db-structure-row-block" title={column.blockedReason}><Lock size={11} aria-hidden="true" />{column.blockedReason}</div>}
      </td>
      <td>{column.type || <span className="db-structure-muted">未设置类型</span>}</td>
      <td>{column.nullable ? '是' : '否'}</td>
      <td className="db-structure-comment-cell">{column.comment || <span className="db-structure-muted">—</span>}</td>
      <td className="db-structure-status-cell">{changeBadge(change)}</td>
      <td className="db-structure-actions-cell">
        <button type="button" className="db-object-icon-button" title={blocked ? column.blockedReason : '编辑字段'} aria-label={`编辑字段 ${label}`} disabled={busy || blocked || editing} onClick={onEdit}><Pencil size={13} aria-hidden="true" /></button>
        <button type="button" className="db-object-icon-button" title={canDrop ? '删除字段' : '至少保留一个字段'} aria-label={`删除字段 ${label}`} disabled={busy || editing || !canDrop} onClick={onDrop}><Trash2 size={13} aria-hidden="true" /></button>
      </td>
    </tr>
    {children && <tr className="db-structure-inline-row"><td colSpan={6}>{children}</td></tr>}
  </>
}