import { useEffect, useState } from 'react'
import { Copy, MoreHorizontal, X } from 'lucide-react'
import type { Connection } from '../shared/workbench.ts'
import type { SchemaCache } from './schema/schema-cache.ts'
import { IconButton } from './workspace/parts/controls/button.tsx'
import { copyText } from './workspace/parts/feedback/clipboard.ts'
import { MenuSurface } from './workspace/parts/overlay/menu.tsx'
import type { MenuAnchor } from './workspace/parts/overlay/floating-surface.tsx'
import { DialogFrame } from './workspace/parts/overlay/dialog-frame.tsx'
import { formatBytesText } from './table-structure.tsx'
import { TableStructurePane } from './table-structure-pane.tsx'
import { formatDate, statText } from './object-detail-pane.tsx'

/** 对象列表右栏的表 / 视图详情：字段预览 + 基本信息 + 底部主操作，同一套骨架。 */
export function ObjectSelectionDetail({
  connection, schema, table, kind, object, cache, historical, onOpen, onClose,
}: {
  connection: Connection
  schema: string
  table: string
  kind: 'table' | 'view'
  object?: Record<string, unknown>
  cache: SchemaCache
  historical?: boolean
  onOpen(name: string, kind: 'table' | 'view'): void
  onClose(): void
}) {
  const [, bump] = useState(0)
  const [busy, setBusy] = useState(!cache.detailSnapshot(connection, schema, table))
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const [menu, setMenu] = useState<MenuAnchor>()
  const [structureOpen, setStructureOpen] = useState(false)
  useEffect(() => cache.subscribe(() => bump(value => value + 1)), [cache])
  useEffect(() => {
    let alive = true
    setError('')
    setBusy(!cache.detailSnapshot(connection, schema, table))
    void cache.loadTable(connection, schema, table, reload ? { refresh: true } : undefined)
      .catch(caught => { if (alive) setError(caught instanceof Error ? caught.message : '无法读取结构') })
      .finally(() => { if (alive) setBusy(false) })
    return () => { alive = false }
  }, [cache, connection.id, connection.generation, schema, table, reload])
  const detail = cache.detailSnapshot(connection, schema, table)
  const columns = detail?.columns || []
  const stats = cache.statsStatus(connection, schema, table)
  const record = object || {}
  const engine = record.engine ?? record.tablespace
  const comment = String(record.comment || '')
  const primaryKeys = new Set((detail?.primaryKeys || []).map(String))
  const canOpen = connection.live && !historical
  const openLabel = kind === 'view' ? '打开视图' : '打开表'
  return <div className="db-object-selection-detail">
    <div className="db-object-detail-head">
      <span>{kind === 'view' ? '视图详情' : '表详情'}</span>
      <IconButton label="关闭详情" onClick={onClose}><X size={14} strokeWidth={1.8} aria-hidden="true"/></IconButton>
    </div>
    <div className="db-object-detail-body">
      <div className="db-object-detail-titleblock">
        <h2 className="db-object-detail-title">{table}</h2>
        <div className="db-object-detail-flags">
          {engine != null && String(engine) && <span className="db-object-detail-tag">{statText(stats, engine, String)}</span>}
          <span className="db-object-detail-sub" title={comment || schema}>
            {schema}{comment ? ` · ${comment}` : ''}
          </span>
        </div>
      </div>
      <section className="db-object-detail-section">
        <h3 className="db-object-detail-label">字段</h3>
        <div className="db-object-detail-fields">
          {busy && !columns.length && <p className="db-object-detail-note" role="status">正在读取字段…</p>}
          {error && <p className="db-object-detail-note db-error">{error}</p>}
          {columns.map(column => {
            const name = String(column.name ?? '')
            const key = String(column.key || column.columnKey || '').toUpperCase()
            const primary = key === 'PRI' || primaryKeys.has(name)
            return <div className="db-object-detail-field" key={name}>
              <span className="db-object-detail-field-name" title={name}>{name}</span>
              <span className="db-object-detail-field-type" title={String(column.type || '')}>{String(column.type || '') || '—'}</span>
              {primary && <span className="db-object-detail-pk">PK</span>}
            </div>
          })}
          {!busy && !error && !columns.length && <span className="db-object-detail-note">—</span>}
        </div>
      </section>
      <section className="db-object-detail-section">
        <h3 className="db-object-detail-label">{kind === 'view' ? '视图信息' : '表信息'}</h3>
        <dl className="db-object-detail-kv">
          {kind === 'view'
            ? <>
              <div><dt>字段数</dt><dd>{columns.length ? String(columns.length) : '—'}</dd></div>
              <div><dt>行数</dt><dd>{statText(stats, record.estimatedRows, String)}</dd></div>
              <div><dt>数据大小</dt><dd>{statText(stats, record.dataBytes, formatBytesText)}</dd></div>
              <div><dt>创建时间</dt><dd>{statText(stats, record.createdAt ?? record.updatedAt, formatDate)}</dd></div>
            </>
            : <>
              <div><dt>行数</dt><dd>{statText(stats, record.estimatedRows, String)}</dd></div>
              <div><dt>数据大小</dt><dd>{statText(stats, record.dataBytes, formatBytesText)}</dd></div>
              <div><dt>自动递增</dt><dd>{statText(stats, record.autoIncrement, String)}</dd></div>
              <div><dt>修改时间</dt><dd>{statText(stats, record.updatedAt ?? record.createdAt, formatDate)}</dd></div>
            </>}
        </dl>
      </section>
    </div>
    <div className="db-object-detail-foot">
      <button type="button" className="db-primary db-object-detail-open" disabled={!canOpen}
        title={historical ? '显示上次目录，暂不能打开' : openLabel} onClick={() => { if (canOpen) onOpen(table, kind) }}>{openLabel}</button>
      <IconButton label="复制名称" title="复制名称" onClick={() => void copyText(table)}><Copy size={14} strokeWidth={1.7} aria-hidden="true"/></IconButton>
      <IconButton label="更多操作" title="更多" aria-haspopup="menu"
        onClick={event => setMenu({ element: event.currentTarget })}><MoreHorizontal size={15} strokeWidth={1.7} aria-hidden="true"/></IconButton>
    </div>
    {menu && <MenuSurface anchor={menu} close={() => setMenu(undefined)} label={`${table} 更多操作`}>
      <button type="button" role="menuitem" onClick={() => { setMenu(undefined); setReload(value => value + 1) }}>刷新结构</button>
      <button type="button" role="menuitem" onClick={() => { setMenu(undefined); setStructureOpen(true) }}>查看建表语句</button>
      <button type="button" role="menuitem" onClick={() => { setMenu(undefined); void copyText(table) }}>复制名称</button>
    </MenuSurface>}
    {structureOpen && <DialogFrame title={kind === 'view' ? '视图结构' : '表结构'} size="wide" close={() => setStructureOpen(false)}>
      <div className="db-object-structure-dialog">
        <TableStructurePane cache={cache} connection={connection} schema={schema} table={table} embedded onClose={() => setStructureOpen(false)}/>
      </div>
    </DialogFrame>}
  </div>
}