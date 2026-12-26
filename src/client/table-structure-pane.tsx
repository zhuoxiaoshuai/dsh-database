import {DrawerClose} from './workspace/parts/layout/drawer-chrome.tsx'
import {IconButton} from './workspace/parts/controls/button.tsx'
import {ResourceError} from './workspace/parts/feedback/resource-error.tsx'
import {Columns3, Key, RefreshCw, Table2} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { Connection } from '../shared/workbench.ts'
import { supportsTableStats } from '../shared/workbench.ts'
import { useDragResize } from './workspace/parts/hooks/use-drag-resize.ts'
import type { SchemaCache } from './schema/schema-cache.ts'
import { tableDefinitionPayload, tableDefinitionReason, tableDefinitionText } from './table-definition.ts'

const PANE_DEFAULT = 460
const PANE_MIN = 180
const COMPACT_BELOW = 360
const EDITOR_MIN = 160

function clampPaneWidth(width: number, rowWidth: number): number {
  if (rowWidth <= 0) return width
  // Nested workspaces can be narrower than the usual editor minimum. Keep
  // both the editor and the structure header (including Close) reachable.
  const editorMin = Math.min(EDITOR_MIN, Math.max(24, rowWidth - PANE_MIN))
  const max = Math.max(0, rowWidth - editorMin)
  const min = Math.min(PANE_MIN, max)
  return Math.min(max, Math.max(min, width))
}

function fieldComment(column: Record<string, unknown>): string {
  return String(column.comment ?? '').trim()
}

type StructureTab = 'fields' | 'definition'

export function TableStructurePane({
  cache, connection, schema, table, onClose, embedded = false,
}: {
  cache: SchemaCache
  connection: Connection
  schema: string
  table: string
  onClose(): void
  /** 嵌入右侧表结构面板：宽度交给宿主，不画独立卡片边框和自己的拖拽条。 */
  embedded?: boolean
}) {
  const paneRef = useRef<HTMLDivElement>(null)
  const widthRef = useRef(PANE_DEFAULT)
  const origin = useRef(PANE_DEFAULT)
  const [width, setWidth] = useState(PANE_DEFAULT)
  const [narrow, setNarrow] = useState(false)
  const cached = cache.detailSnapshot(connection, schema, table)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(!cached)
  const [tab, setTab] = useState<StructureTab>('fields')
  const [reloadVersion, setReloadVersion] = useState(0)
  const reloadTarget = useRef<StructureTab | null>(null)
  const [definitionBusy, setDefinitionBusy] = useState(false)
  const [definitionError, setDefinitionError] = useState('')
  const [, bump] = useState(0)
  const applyWidth = (next: number) => {
    // 宽度取整：拖动差值来自 clientX，缩放屏上是小数。
    const aligned = Math.round(next)
    widthRef.current = aligned
    setWidth(aligned)
  }
  const onResize = useDragResize((start, next) => {
    const row = paneRef.current?.parentElement?.clientWidth || 0
    applyWidth(clampPaneWidth(origin.current + start.clientX - next.clientX, row))
  })
  useEffect(() => {
    if (embedded) return
    const row = paneRef.current?.parentElement
    if (!row) return
    const clamp = () => {
      const next = clampPaneWidth(widthRef.current, row.clientWidth)
      if (next !== widthRef.current) applyWidth(next)
    }
    clamp()
    const observer = new ResizeObserver(clamp)
    observer.observe(row)
    return () => observer.disconnect()
  }, [embedded])
  // 面板变窄（对象页 264 / 拖窄至 360 以下）自动切双行紧凑字段行，不需要按容器查询另写一套 DOM。
  useEffect(() => {
    const node = paneRef.current
    if (!node) return
    const sync = () => setNarrow(node.clientWidth > 0 && node.clientWidth < COMPACT_BELOW)
    sync()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(sync)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  useEffect(() => cache.subscribe(() => bump(n => n + 1)), [cache])
  useEffect(() => {
    setTab('fields')
  }, [connection.id, connection.generation, schema, table])
  useEffect(() => {
    let alive = true
    setBusy(!cache.detailSnapshot(connection, schema, table))
    setError('')
    const refresh = reloadTarget.current === 'fields'
    void cache.loadTable(connection, schema, table, { refresh }).catch(e => { if (alive) setError(e instanceof Error ? e.message : '无法读取结构') }).finally(() => { if (alive) setBusy(false) })
    return () => { alive = false }
  }, [cache, connection, schema, table, reloadVersion])
  useEffect(() => {
    if (tab !== 'definition') return
    let alive = true
    setDefinitionError('')
    setDefinitionBusy(!cache.definitionSnapshot(connection, schema, table))
    const refresh = reloadTarget.current === 'definition'
    void cache.loadTableDefinition(connection, schema, table, { refresh }).catch(e => { if (alive) setDefinitionError(e instanceof Error ? e.message : '无法读取建表语句') }).finally(() => { if (alive) setDefinitionBusy(false) })
    return () => { alive = false }
  }, [cache, connection, schema, table, tab, reloadVersion])
  useEffect(() => { reloadTarget.current = null }, [reloadVersion])
  const detail = cache.detailSnapshot(connection, schema, table)
  const tableRow = cache.tablesSnapshot(connection, schema)?.find(item => item.name.toLowerCase() === table.toLowerCase())
  const tableStats = cache.statsSnapshot(connection, schema, table)
  const tableComment = (String(detail?.tableComment ?? detail?.comment ?? '') || tableRow?.comment || tableStats?.comment || '').trim()
  // 表注释统一来自表列表；MySQL 系列表不返回注释，由表统计通道补 Comment 并回写缓存。
  useEffect(() => {
    if (!connection.live) return
    if (cache.tablesSnapshot(connection, schema) === undefined) {
      void cache.loadTables(connection, schema, { quiet: true, background: true }).catch(() => {})
      return
    }
    if (tableComment || !supportsTableStats(connection.dialect)) return
    if (cache.statsStatus(connection, schema, table)?.status === 'ready') return
    cache.loadTableStats(connection, schema, [table], { priority: true })
  }, [cache, connection, schema, table, tableComment, tableRow])
  const columns = detail?.columns || []
  const definitionCatalog = cache.definitionSnapshot(connection, schema, table)
  const definitionPayload = tableDefinitionPayload(definitionCatalog)
  const ddlText = tableDefinitionText(definitionCatalog)
  const ddlReason = tableDefinitionReason(definitionCatalog)
  const requestReload = () => {
    reloadTarget.current = tab
    setReloadVersion(n => n + 1)
  }
  return <div className={`db-structure-pane${embedded ? ' is-embedded' : ''}${narrow ? ' is-narrow' : ''}`} ref={paneRef} style={embedded ? undefined : { width }} aria-label={`${table} 表结构`}>
    {!embedded && <div className="db-structure-pane-resizer" role="separator" aria-orientation="vertical" aria-label="拖拽调整表结构宽度" onPointerDown={event => { origin.current = widthRef.current; onResize(event) }} />}
    <div className="db-structure-head">
      <span className="db-structure-icon" aria-hidden="true"><Table2 size={13}/></span>
      <span className="db-structure-heading">
        <span className="db-structure-name" title={table}>{table}</span>
        {tableComment && <span className="db-structure-table-comment" title={tableComment}>{tableComment}</span>}
      </span>
      <span className="db-structure-actions">
        <IconButton label="重新读取表结构" disabled={busy || definitionBusy} onClick={requestReload}><RefreshCw size={13}/></IconButton>
        <DrawerClose label="关闭表结构" close={onClose}/>
      </span>
    </div>
    <div className="db-structure-tabs" role="tablist" aria-label="表结构视图">
      <button type="button" role="tab" aria-selected={tab === 'fields'} className={tab === 'fields' ? 'is-active' : ''} onClick={() => setTab('fields')}>字段</button>
      <button type="button" role="tab" aria-selected={tab === 'definition'} className={tab === 'definition' ? 'is-active' : ''} onClick={() => setTab('definition')}>建表语句</button>
    </div>
    {tab === 'fields' && <>
      {busy && !detail && <p className="db-info-note db-structure-note" role="status">正在读取字段…</p>}
      {detail?.preview === true && busy && <p className="db-info-note db-structure-note" role="status">正在补全字段详情…</p>}
      {error && <div className="db-structure-note"><ResourceError message={error}/></div>}
      {detail && (narrow
        ? <div className="db-structure-body db-structure-compact" role="tabpanel" aria-label="字段">
          {columns.map(column => {
            const key = String(column.key || column.columnKey || '').toUpperCase()
            const nullable = String(column.nullable ?? '')
            const extra = String(column.extra || '')
            const comment = fieldComment(column)
            const fallback = column.defaultValue === undefined || column.defaultValue === null
            const defaultValue = fallback ? '—' : String(column.defaultValue)
            const type = String(column.type || '')
            const name = String(column.name ?? '')
            return <div className="db-structure-compact-row" key={name}>
              <span className="db-structure-compact-icon" aria-hidden="true">
                {key === 'PRI' ? <Key size={12} className="is-key"/> : <Columns3 size={12}/>}
              </span>
              <div className="db-structure-compact-main">
                <div className="db-structure-compact-top">
                  <span className="db-structure-compact-name" title={name}>{name}</span>
                  {key && <span className={`db-structure-key is-${key.toLowerCase()}`}>{key}</span>}
                </div>
                <div className="db-structure-compact-meta">
                  {type ? <span className="db-structure-type" title={type}>{type}</span> : <span className="db-structure-dash">—</span>}
                  {nullable && <span className="db-structure-flag">{nullable}</span>}
                  {extra && <span className="db-structure-meta" title={extra}>{extra}</span>}
                </div>
                <div className="db-structure-compact-meta db-structure-compact-detail">
                  <span className="db-structure-comment">{comment || '—'}</span>
                  <span className="db-structure-compact-sep" aria-hidden="true">·</span>
                  <span className="db-structure-compact-default" title={defaultValue}>默认 {defaultValue}</span>
                </div>
              </div>
            </div>
          })}
        </div>
        : <div className="db-structure-body" role="tabpanel" aria-label="字段">
          <table className="db-structure-table">
            <colgroup><col style={{ width: '25%' }}/><col style={{ width: '23%' }}/><col style={{ width: '8%' }}/><col style={{ width: '10%' }}/><col style={{ width: '17%' }}/><col style={{ width: '17%' }}/></colgroup>
            <thead><tr><th>字段</th><th>类型</th><th>空值</th><th>键</th><th>默认值</th><th>备注</th></tr></thead>
            <tbody>{columns.map(column => {
              const key = String(column.key || column.columnKey || '').toUpperCase()
              const nullable = String(column.nullable ?? '')
              const extra = String(column.extra || '')
              const comment = fieldComment(column)
              const fallback = column.defaultValue === undefined || column.defaultValue === null
              const name = String(column.name ?? '')
              return <tr key={name}>
                <td><span className="db-structure-field-cell">
                  <span className="db-structure-field">{key === 'PRI' ? <Key size={12} className="is-key"/> : <Columns3 size={12}/>}<span className="db-structure-field-name" title={name}>{name}</span></span>
                  {extra && <span className="db-structure-meta" title={extra}>{extra}</span>}
                </span></td>
                <td>{String(column.type || '') ? <span className="db-structure-type" title={String(column.type)}>{String(column.type)}</span> : <span className="db-structure-dash">—</span>}</td>
                <td><span className="db-structure-flag">{nullable}</span></td>
                <td>{key ? <span className={`db-structure-key is-${key.toLowerCase()}`}>{key}</span> : <span className="db-structure-dash">—</span>}</td>
                <td>{fallback ? <span className="db-structure-default is-null">NULL</span> : <span className="db-structure-default" title={String(column.defaultValue)}>{String(column.defaultValue)}</span>}</td>
                <td>{comment ? <span className="db-structure-comment" title={comment}>{comment}</span> : <span className="db-structure-dash">—</span>}</td>
              </tr>
            })}</tbody>
          </table>
        </div>)}
    </>}
    {tab === 'definition' && <div className="db-structure-body db-structure-ddl-body" role="tabpanel" aria-label="建表语句">
      {definitionBusy && !definitionPayload && <p className="db-info-note db-structure-note" role="status">正在读取建表语句…</p>}
      {definitionError && <div className="db-structure-note"><ResourceError message={definitionError}/></div>}
      {ddlText && <pre className="db-structure-ddl">{ddlText}</pre>}
      {!definitionError && !ddlText && definitionPayload?.status === 'actual' && <p className="db-info-note db-structure-note">建表语句为空。</p>}
      {!definitionError && !ddlText && definitionPayload && definitionPayload.status !== 'actual' && <p className="db-info-note db-structure-note">{ddlReason}</p>}
      {!definitionError && !ddlText && !definitionPayload && !definitionBusy && <p className="db-info-note db-structure-note">当前数据源不提供建表语句。</p>}
    </div>}
  </div>
}