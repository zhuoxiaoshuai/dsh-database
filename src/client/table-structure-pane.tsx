import {DrawerClose} from './workspace/parts/layout/drawer-chrome.tsx'
import {IconButton} from './workspace/parts/controls/button.tsx'
import {ResourceError} from './workspace/parts/feedback/resource-error.tsx'
import {Columns3, Key, RefreshCw, Table2} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { Connection } from '../shared/workbench.ts'
import { useDragResize } from './workspace/parts/hooks/use-drag-resize.ts'
import type { SchemaCache } from './schema/schema-cache.ts'

const PANE_DEFAULT = 460
const PANE_MIN = 180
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

export function TableStructurePane({
  cache, connection, schema, table, onClose,
}: {
  cache: SchemaCache
  connection: Connection
  schema: string
  table: string
  onClose(): void
}) {
  const paneRef = useRef<HTMLDivElement>(null)
  const widthRef = useRef(PANE_DEFAULT)
  const origin = useRef(PANE_DEFAULT)
  const [width, setWidth] = useState(PANE_DEFAULT)
  const cached = cache.detailSnapshot(connection, schema, table)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(!cached)
  const [reloads, setReloads] = useState(0)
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
  }, [])
  useEffect(() => {
    let alive = true
    setBusy(!cache.detailSnapshot(connection, schema, table))
    setError('')
    void cache.loadTable(connection, schema, table).catch(e => { if (alive) setError(e instanceof Error ? e.message : '无法读取结构') }).finally(() => { if (alive) setBusy(false) })
    return () => { alive = false }
  }, [cache, connection, schema, table, reloads])
  const detail = cache.detailSnapshot(connection, schema, table)
  const columns = detail?.columns || []
  return <div className="db-structure-pane" ref={paneRef} style={{ width }} aria-label={`${table} 表结构`}>
    <div className="db-structure-pane-resizer" role="separator" aria-orientation="vertical" aria-label="拖拽调整表结构宽度" onPointerDown={event => { origin.current = widthRef.current; onResize(event) }} />
    <div className="db-structure-head">
      <span className="db-structure-icon" aria-hidden="true"><Table2 size={13}/></span>
      <span className="db-structure-name">{table}</span>
      {detail && <span className="db-structure-count">{columns.length} 个字段</span>}
      <span className="db-structure-actions">
        <IconButton label="重新读取表结构" disabled={busy} onClick={() => setReloads(n => n + 1)}><RefreshCw size={13}/></IconButton>
        <DrawerClose label="关闭表结构" close={onClose}/>
      </span>
    </div>
    {busy && <p className="db-info-note db-structure-note" role="status">正在读取字段…</p>}
    {error && <div className="db-structure-note"><ResourceError message={error}/></div>}
    {detail && <div className="db-structure-body"><table className="db-structure-table">
      <colgroup><col style={{ width: '27%' }}/><col style={{ width: '27%' }}/><col style={{ width: '8%' }}/><col style={{ width: '13%' }}/><col/></colgroup>
      <thead><tr><th>字段</th><th>类型</th><th>空值</th><th>键</th><th>默认值</th></tr></thead>
      <tbody>{columns.map(column => {
        const key = String(column.key || column.columnKey || '').toUpperCase()
        const nullable = String(column.nullable ?? '')
        const extra = String(column.extra || '')
        const comment = fieldComment(column)
        const meta = [comment, extra].filter(Boolean).join(' · ')
        const fallback = column.defaultValue === undefined || column.defaultValue === null
        return <tr key={String(column.name)}>
          <td><span className="db-structure-field-cell">
            <span className="db-structure-field">{key === 'PRI' ? <Key size={12} className="is-key"/> : <Columns3 size={12}/>}<span className="db-structure-field-name">{String(column.name ?? '')}</span></span>
            {meta && <span className="db-structure-meta" title={meta}>{meta}</span>}
          </span></td>
          <td>{String(column.type || '') ? <span className="db-structure-type" title={String(column.type)}>{String(column.type)}</span> : <span className="db-structure-dash">—</span>}</td>
          <td><span className="db-structure-flag">{nullable}</span></td>
          <td>{key ? <span className={`db-structure-key is-${key.toLowerCase()}`}>{key}</span> : <span className="db-structure-dash">—</span>}</td>
          <td>{fallback ? <span className="db-structure-default is-null">NULL</span> : <span className="db-structure-default" title={String(column.defaultValue)}>{String(column.defaultValue)}</span>}</td>
        </tr>
      })}</tbody>
    </table></div>}
  </div>
}
