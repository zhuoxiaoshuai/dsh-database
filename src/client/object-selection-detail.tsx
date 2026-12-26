import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { Check, Columns3, Copy, Download, Key, Pencil, RefreshCw, Trash2, X } from 'lucide-react'
import { canManualWrite, type Connection, type WorkspaceBridge } from '../shared/workbench.ts'
import { clientWorkspaceDescriptor } from '../shared/data-sources/registry.ts'
import { dialectCapabilities } from '../shared/dialect-capabilities.ts'
import type { SchemaCache } from './schema/schema-cache.ts'
import { IconButton } from './workspace/parts/controls/button.tsx'
import { ResourceError } from './workspace/parts/feedback/resource-error.tsx'
import { copyText } from './workspace/parts/feedback/clipboard.ts'
import { TableInformation } from './table-information.tsx'
import { DropTableDialog } from './table-drop-dialog.tsx'
import { RenameTableDialog } from './table-rename-dialog.tsx'
import { TableCommentDialog } from './table-comment-dialog.tsx'
import {
  tableDefinitionPayload, tableDefinitionReason, tableDefinitionText,
} from './table-definition.ts'

type SelectionTab = 'detail' | 'fields' | 'ddl'
type CopyState = 'idle' | 'copied' | 'failed'

const SELECTION_TABS: readonly SelectionTab[] = ['detail', 'fields', 'ddl']

function nullableLabel(value: unknown): { text: string; notNull: boolean } {
  if (value === true) return { text: 'NULL', notNull: false }
  if (value === false) return { text: 'NOT NULL', notNull: true }
  const upper = String(value ?? '').trim().toUpperCase()
  if (upper === 'YES' || upper === 'Y' || upper === 'TRUE') return { text: 'NULL', notNull: false }
  if (upper === 'NO' || upper === 'N' || upper === 'FALSE') return { text: 'NOT NULL', notNull: true }
  return { text: upper || '—', notNull: false }
}

function keyLabelOf(key: string, primary: boolean): { label: string; className: string } {
  if (primary) return { label: 'PK', className: 'is-pk' }
  if (key === 'UNI') return { label: 'UNI', className: 'is-uni' }
  if (key === 'MUL') return { label: 'IDX', className: 'is-mul' }
  return key ? { label: key, className: 'is-mul' } : { label: '', className: '' }
}

/** 对象列表右栏：表详情 / 字段 / 建表语句三页签，共用一套底栏操作。 */
export function ObjectSelectionDetail({
  connection, schema, table, kind, object, cache, bridge, historical, existingTableNames, onOpen, onClose, onRenamed, onDeleted, onCommentUpdated, onExportSql,
}: {
  connection: Connection
  schema: string
  table: string
  kind: 'table' | 'view'
  object?: Record<string, unknown>
  cache: SchemaCache
  bridge: WorkspaceBridge
  historical?: boolean
  existingTableNames?: readonly string[]
  onOpen(name: string, kind: 'table' | 'view'): void
  /** 表详情「建表语句」页签头部：打开单表导出 SQL 对话框。 */
  onExportSql?(table: string): void
  onClose(): void
  onRenamed?(previousTable: string, nextTable: string): void
  onDeleted?(tableName: string): void
  onCommentUpdated?(tableName: string): void
}) {
  const [, bump] = useState(0)
  const idPrefix = useId()
  const [tab, setTab] = useState<SelectionTab>('detail')
  const [busy, setBusy] = useState(!cache.detailSnapshot(connection, schema, table))
  const [error, setError] = useState('')
  const [detailReload, setDetailReload] = useState(0)
  const [definitionBusy, setDefinitionBusy] = useState(false)
  const [definitionError, setDefinitionError] = useState('')
  const [definitionReload, setDefinitionReload] = useState(0)
  const [ddlCopy, setDdlCopy] = useState<CopyState>('idle')
  const [dropOpen, setDropOpen] = useState(false)
  const [renameOpen, setRenameOpen] = useState(false)
  const [commentOpen, setCommentOpen] = useState(false)
  const detailRefreshNext = useRef(false)
  const definitionRefreshNext = useRef(false)
  const copyResetTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const mounted = useRef(true)
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([])
  useEffect(() => cache.subscribe(() => bump(value => value + 1)), [cache])
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (copyResetTimer.current) clearTimeout(copyResetTimer.current)
    }
  }, [])
  // 同实例切换对象/连接时回到默认页签并清空上一次交互状态；正常情况下宿主变更 key 会直接重挂载。
  useEffect(() => {
    setTab('detail')
    setError('')
    setDefinitionError('')
    setDefinitionBusy(false)
    setDdlCopy('idle')
    setDropOpen(false)
    setRenameOpen(false)
    setCommentOpen(false)
    if (copyResetTimer.current) { clearTimeout(copyResetTimer.current); copyResetTimer.current = null }
  }, [connection.id, connection.generation, schema, table, kind])
  useEffect(() => {
    let alive = true
    const refresh = detailRefreshNext.current
    detailRefreshNext.current = false
    const snapshot = cache.detailSnapshot(connection, schema, table)
    const structureResolved = ['actual', 'partial', 'unavailable'].includes(String(snapshot?.indexes?.status || ''))
    const needsStructure = kind === 'table' && (!snapshot || (snapshot.detailScope !== 'keys' && !structureResolved))
    setError('')
    setBusy(!snapshot || needsStructure)
    const options = kind === 'table'
      ? { detailScope: 'keys' as const, ...(refresh ? { refresh: true } : {}) }
      : refresh ? { refresh: true } : undefined
    void cache.loadTable(connection, schema, table, options)
      .catch(caught => { if (alive) setError(caught instanceof Error ? caught.message : '无法读取结构') })
      .finally(() => { if (alive) setBusy(false) })
    return () => { alive = false }
  }, [cache, connection.id, connection.generation, schema, table, kind, detailReload])
  useEffect(() => {
    if (tab !== 'ddl') return
    let alive = true
    const refresh = definitionRefreshNext.current
    definitionRefreshNext.current = false
    const cached = cache.definitionSnapshot(connection, schema, table)
    if (!refresh && cached) {
      setDefinitionError('')
      setDefinitionBusy(false)
      return
    }
    setDefinitionError('')
    setDefinitionBusy(true)
    void cache.loadTableDefinition(connection, schema, table, refresh ? { refresh: true } : undefined)
      .catch(caught => { if (alive) setDefinitionError(caught instanceof Error ? caught.message : '无法读取建表语句') })
      .finally(() => { if (alive) setDefinitionBusy(false) })
    return () => { alive = false }
  }, [cache, connection.id, connection.generation, schema, table, tab, definitionReload])

  const detail = cache.detailSnapshot(connection, schema, table)
  const columns = detail?.columns || []
  const stats = cache.statsStatus(connection, schema, table)
  const record = object || {}
  const comment = String(record.comment || '')
  const fieldsUnavailable = detail?.columnsUnavailable && detail.columnsUnavailable.status !== 'actual'
    ? String(detail.columnsUnavailable.reason || '字段信息不可用。')
    : ''
  const derivedPrimaryKeys = columns
    .filter(column => String(column.key || column.columnKey || '').toUpperCase() === 'PRI')
    .map(column => String(column.name ?? ''))
    .filter(Boolean)
  const primaryKeyNames = (detail?.primaryKeys?.length ? detail.primaryKeys.map(String) : derivedPrimaryKeys).filter(Boolean)
  const primaryKeys = new Set(primaryKeyNames)
  const canOpen = connection.live && !historical
  const openLabel = kind === 'view' ? '打开视图' : '打开表'
  const canMaintainStructure = kind === 'table' && !historical && connection.live
    && canManualWrite(connection.environment) && !!bridge.maintenance
    && clientWorkspaceDescriptor(connection.dialect).family === 'sql'
    && dialectCapabilities(connection.dialect).supportsStructureMaintenance !== false
  const canEditTableComment = canMaintainStructure
    && dialectCapabilities(connection.dialect).supportsTableComment !== false
  const definitionCatalog = cache.definitionSnapshot(connection, schema, table)
  const definitionPayload = tableDefinitionPayload(definitionCatalog)
  const ddlText = tableDefinitionText(definitionCatalog)
  const ddlReason = tableDefinitionReason(definitionCatalog)
  const dialectLabel = dialectCapabilities(connection.dialect).displayName || connection.dialect
  const refreshing = tab === 'ddl' ? definitionBusy : busy

  const tabs: { id: SelectionTab; label: string; count?: number }[] = [
    { id: 'detail', label: kind === 'view' ? '视图详情' : '表详情' },
    { id: 'fields', label: '字段', count: detail && !fieldsUnavailable ? columns.length : undefined },
    { id: 'ddl', label: '建表语句' },
  ]

  const changeTab = (next: SelectionTab) => {
    if (next === tab) return
    if (next === 'ddl' && !cache.definitionSnapshot(connection, schema, table)) setDefinitionBusy(true)
    setTab(next)
  }
  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let target = -1
    if (event.key === 'ArrowRight') target = (index + 1) % SELECTION_TABS.length
    else if (event.key === 'ArrowLeft') target = (index - 1 + SELECTION_TABS.length) % SELECTION_TABS.length
    else if (event.key === 'Home') target = 0
    else if (event.key === 'End') target = SELECTION_TABS.length - 1
    if (target < 0) return
    event.preventDefault()
    changeTab(tabs[target].id)
    tabRefs.current[target]?.focus()
  }

  const refreshCurrent = () => {
    if (!connection.live) return
    if (tab === 'ddl') {
      setDdlCopy('idle')
      definitionRefreshNext.current = true
      setDefinitionReload(value => value + 1)
      return
    }
    detailRefreshNext.current = true
    setDetailReload(value => value + 1)
  }

  const copyDefinition = async () => {
    if (!ddlText) return
    const copied = await copyText(ddlText)
    if (!mounted.current) return
    setDdlCopy(copied ? 'copied' : 'failed')
    if (copyResetTimer.current) clearTimeout(copyResetTimer.current)
    copyResetTimer.current = setTimeout(() => {
      copyResetTimer.current = null
      if (mounted.current) setDdlCopy('idle')
    }, 1400)
  }

  const refreshAfterComment = () => {
    cache.invalidateTable(connection, schema, table)
    setDdlCopy('idle')
    setDefinitionError('')
    detailRefreshNext.current = true
    setDetailReload(value => value + 1)
    if (tab === 'ddl') {
      definitionRefreshNext.current = true
      setDefinitionReload(value => value + 1)
    }
  }

  const fieldCount: string | number = detail ? (fieldsUnavailable ? '—' : columns.length) : busy ? '…' : '—'
  return <div className="db-object-selection-detail">
    <div className="db-selection-head">
      <div className="db-selection-tabs" role="tablist" aria-label={kind === 'view' ? '视图详情分类' : '表详情分类'}>
        {tabs.map((item, index) => {
          const active = tab === item.id
          return <button key={item.id} ref={node => { tabRefs.current[index] = node }} id={`${idPrefix}-tab-${item.id}`}
            type="button" role="tab" aria-selected={active} aria-controls={`${idPrefix}-panel-${item.id}`}
            tabIndex={active ? 0 : -1} className={`db-selection-tab${active ? ' is-active' : ''}`}
            onClick={() => changeTab(item.id)} onKeyDown={event => onTabKeyDown(event, index)}>
            <span>{item.label}</span>
            {item.count !== undefined && <span className="db-selection-tab-count">{item.count}</span>}
          </button>
        })}
      </div>
      <IconButton label="关闭详情" onClick={onClose}><X size={14} strokeWidth={1.8} aria-hidden="true"/></IconButton>
    </div>

    {tab === 'detail' && <div className="db-selection-pane" id={`${idPrefix}-panel-detail`} role="tabpanel" aria-labelledby={`${idPrefix}-tab-detail`}>
      <div className="db-selection-scroll db-selection-detail-scroll">
        <TableInformation
          table={table}
          kind={kind}
          schema={schema}
          record={record}
          stats={stats}
          fieldCount={fieldCount}
          comment={comment}
          structure={kind === 'table' ? {
            loading: busy,
            primaryKeys: primaryKeyNames,
            indexes: detail?.indexes,
            constraints: detail?.constraints,
          } : undefined}
          canEditComment={canEditTableComment}
          editDisabled={!connection.live}
          onEditComment={() => setCommentOpen(true)}
          error={error || fieldsUnavailable || undefined}
        />
      </div>
    </div>}

    {tab === 'fields' && <div className="db-selection-pane" id={`${idPrefix}-panel-fields`} role="tabpanel" aria-labelledby={`${idPrefix}-tab-fields`}>
      <div className="db-selection-toolbar">
        <span className="db-selection-toolbar-left">
          <span className="db-selection-count"><strong>{fieldCount}</strong> 个字段</span>
          {primaryKeyNames.length > 0 && <>
            <span className="db-selection-toolbar-dot" aria-hidden="true">·</span>
            <span className="db-selection-toolbar-hint" title={`主键 ${primaryKeyNames.join(', ')}`}>主键 {primaryKeyNames.join(', ')}</span>
          </>}
        </span>
        </div>
      <div className="db-selection-scroll db-selection-fields-scroll">
        {busy && !columns.length && <p className="db-selection-note" role="status">正在读取字段…</p>}
        {detail?.preview === true && busy && <p className="db-selection-note" role="status">正在补全字段详情…</p>}
        {error && <div className="db-selection-note"><ResourceError message={error}/></div>}
        {columns.map(column => {
          const name = String(column.name ?? '')
          const rawKey = String(column.key || column.columnKey || '').toUpperCase()
          const primary = rawKey === 'PRI' || primaryKeys.has(name)
          const keyBadge = keyLabelOf(rawKey, primary)
          const nullable = nullableLabel(column.nullable)
          const extra = String(column.extra || '')
          const fieldType = String(column.type || '')
          const fieldComment = String(column.comment ?? '').trim()
          const defaultRaw = column.defaultValue
          const defaultText = defaultRaw === undefined || defaultRaw === null
            ? '默认 —'
            : defaultRaw === '' ? "默认 ''" : `默认 ${String(defaultRaw)}`
          return <div className="db-selection-field" key={name}>
            <div className="db-selection-field-line">
              <span className={`db-selection-field-icon${primary ? ' is-key' : ''}`} aria-hidden="true">
                {primary ? <Key size={12} strokeWidth={1.8}/> : <Columns3 size={12} strokeWidth={1.7}/>}
              </span>
              <span className="db-selection-field-name" title={name}>{name}</span>
              {keyBadge.label && <span className={`db-selection-key ${keyBadge.className}`}>{keyBadge.label}</span>}
              <span className="db-selection-field-spacer"/>
              {fieldType
                ? <span className="db-selection-field-type" title={fieldType}>{fieldType}</span>
                : <span className="db-selection-field-type is-empty">—</span>}
            </div>
            <div className="db-selection-field-line db-selection-field-meta">
              <span className={`db-selection-null${nullable.notNull ? ' is-not-null' : ''}`}>{nullable.text}</span>
              {extra && <span className="db-selection-extra" title={extra}>{extra}</span>}
            </div>
            <div className="db-selection-field-line db-selection-field-foot">
              <span className="db-selection-field-comment" title={fieldComment || undefined}>{fieldComment || '—'}</span>
              <span className="db-selection-field-dot" aria-hidden="true">·</span>
              <span className="db-selection-field-default" title={defaultText}>{defaultText}</span>
            </div>
          </div>
        })}
        {!busy && !error && fieldsUnavailable && !columns.length && <p className="db-selection-note">{fieldsUnavailable}</p>}
        {!busy && !error && !fieldsUnavailable && !columns.length && <p className="db-selection-note">—</p>}
      </div>
    </div>}

    {tab === 'ddl' && <div className="db-selection-pane" id={`${idPrefix}-panel-ddl`} role="tabpanel" aria-labelledby={`${idPrefix}-tab-ddl`}>
      <div className="db-selection-toolbar">
        <span className="db-selection-dialect">{dialectLabel}</span>
        <button type="button" className="db-selection-mini-btn" disabled={!ddlText} onClick={() => void copyDefinition()}>
          {ddlCopy === 'copied' ? <Check size={12} strokeWidth={1.9} aria-hidden="true"/> : <Copy size={12} strokeWidth={1.7} aria-hidden="true"/>}
          <span>{ddlCopy === 'copied' ? '已复制' : ddlCopy === 'failed' ? '复制失败' : '复制'}</span>
        </button>
        {kind === 'table' && connection.live && onExportSql && <button type="button" className="db-selection-mini-btn" onClick={() => onExportSql(table)}>
          <Download size={12} strokeWidth={1.7} aria-hidden="true"/><span>导出 SQL…</span>
        </button>}
      </div>
      <div className="db-selection-scroll db-selection-ddl-scroll">
        {definitionBusy && !definitionPayload && <p className="db-selection-note" role="status">正在读取建表语句…</p>}
        {definitionError && <div className="db-selection-note"><ResourceError message={definitionError}/></div>}
        {ddlText && <pre className="db-selection-ddl-code">{ddlText}</pre>}
        {!definitionError && !ddlText && !definitionBusy && definitionPayload?.status === 'actual' && <p className="db-selection-note">建表语句为空。</p>}
        {!definitionError && !ddlText && !definitionBusy && definitionPayload && definitionPayload.status !== 'actual' && <p className="db-selection-note">{ddlReason}</p>}
        {!definitionError && !ddlText && !definitionBusy && !definitionPayload && <p className="db-selection-note">当前数据源不提供建表语句。</p>}
      </div>
    </div>}

    <div className="db-object-detail-foot db-selection-foot">
      <button type="button" className="db-primary db-object-detail-open" disabled={!canOpen}
        title={historical ? '显示上次目录，暂不能打开' : openLabel} onClick={() => { if (canOpen) onOpen(table, kind) }}>{openLabel}</button>
      <IconButton label="复制名称" title="复制名称" onClick={() => void copyText(table)}><Copy size={14} strokeWidth={1.7} aria-hidden="true"/></IconButton>
      <IconButton label="刷新结构" title="刷新结构" disabled={!connection.live || refreshing} onClick={refreshCurrent}>
        <RefreshCw size={14} strokeWidth={1.7} className={refreshing ? 'db-spin' : undefined} aria-hidden="true"/>
      </IconButton>
      {canMaintainStructure && <IconButton label="重命名表" title="重命名表" className="db-selection-rename-button" disabled={!connection.live}
        onClick={() => setRenameOpen(true)}>
        <Pencil size={14} strokeWidth={1.7} aria-hidden="true"/>
      </IconButton>}
      {canMaintainStructure && <IconButton label="删除表" title="删除表" className="db-selection-delete-button" disabled={!connection.live}
        onClick={() => setDropOpen(true)}>
        <Trash2 size={14} strokeWidth={1.7} aria-hidden="true"/>
      </IconButton>}
    </div>

    {dropOpen && canMaintainStructure && <DropTableDialog connection={connection} schema={schema} table={table}
      rowCount={record.estimatedRows} bridge={bridge}
      onClose={() => setDropOpen(false)}
      onDeleted={name => { setDropOpen(false); onDeleted?.(name) }}/>}
    {renameOpen && canMaintainStructure && <RenameTableDialog connection={connection} schema={schema} table={table}
      existingTableNames={existingTableNames} bridge={bridge}
      onClose={() => setRenameOpen(false)}
      onRenamed={nextName => { setRenameOpen(false); onRenamed?.(table, nextName) }}/>}
    {commentOpen && canEditTableComment && <TableCommentDialog connection={connection} schema={schema} table={table}
      comment={comment} bridge={bridge}
      onClose={() => setCommentOpen(false)}
      onSaved={() => { setCommentOpen(false); refreshAfterComment(); onCommentUpdated?.(table) }}/>}
  </div>
}