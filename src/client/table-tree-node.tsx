import React, { useEffect, useRef, useState } from 'react'
import { SolidColumn, SolidFields, SolidIndex, SolidIndexes, SolidPrimaryKey, SolidTable, SolidView } from './workspace/tree/solid-icons.tsx'
import { indexRowsFromCatalog } from './catalog-indexes.ts'
import { TreeBranch } from './workspace/tree/tree-branch.tsx'
import { refreshCatalogLayer } from './schema/refresh.ts'
import { formatCount } from './table-structure.tsx'
import type { SchemaCache } from './schema/schema-cache.ts'
import type { Connection } from '../shared/workbench.ts'
import { isTreeFocusSelected, type TreeFocus } from './tree-focus.ts'
import { TreeRetryHint, TreeTypeIcon } from './workspace/tree/tree-loading-icon.tsx'
import { HighlightText } from './workspace/tree/highlight-text.tsx'

type ObjectKind = 'table' | 'view'

/** 共享视口观察器：只上报“进入视口”，整棵树共用一个 IntersectionObserver。 */
const visibilityCallbacks = new WeakMap<Element, () => void>()
let sharedVisibility: IntersectionObserver | undefined
function observeVisibility(node: Element, onVisible: () => void): () => void {
  if (typeof IntersectionObserver !== 'function') return () => {}
  visibilityCallbacks.set(node, onVisible)
  sharedVisibility ??= new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue
      visibilityCallbacks.get(entry.target)?.()
    }
  }, { rootMargin: '64px 0px' })
  sharedVisibility.observe(node)
  return () => {
    visibilityCallbacks.delete(node)
    sharedVisibility?.unobserve(node)
  }
}

export function TableTreeNode({
  schemaName, tableName, objectKind, query, connection, cache, treeFocus, onFocus, onOpen, onMenu,
}: {
  schemaName: string
  tableName: string
  objectKind: ObjectKind
  query?: string
  connection: Connection
  cache: SchemaCache
  treeFocus?: TreeFocus
  onFocus(next: TreeFocus): void
  onOpen(schemaName: string, tableName: string, kind: ObjectKind): void
  onMenu(event: React.MouseEvent, schemaName: string, tableName: string, kind: ObjectKind): void
}) {
  const [open, setOpen] = useState(false)
  const [fieldsOpen, setFieldsOpen] = useState(false)
  const [indexesOpen, setIndexesOpen] = useState(false)
  const current = cache.detailSnapshot(connection, schemaName, tableName)
  const previous = useRef(current)
  if (current) previous.current = current
  const detail = current ?? previous.current
  const detailState = cache.detailStatus(connection, schemaName, tableName)
  const detailLoading = detailState?.status === 'loading'
  const detailError = detailState?.status === 'error' ? detailState.error : ''
  const indexesLoaded = ['actual', 'partial'].includes((detail?.indexes as { status?: string } | undefined)?.status || '')
  const indexesLoading = indexesOpen && !indexesLoaded && objectKind === 'table'
  const live = !!connection.live
  const labelRef = useRef<HTMLSpanElement>(null)

  // 视口优先：行进入视口就补该表统计，同一屏的可见行由缓存合并成一条语句。
  useEffect(() => {
    if (!live) return
    const node = labelRef.current
    if (!node) return
    return observeVisibility(node, () => cache.prioritizeTableStats(connection, schemaName, [tableName]))
  }, [cache, live, connection.id, connection.generation, schemaName, tableName])

  useEffect(() => {
    if (!fieldsOpen || !live) return
    const controller = new AbortController()
    void cache.loadTable(connection, schemaName, tableName, { signal: controller.signal }).catch(() => {})
    return () => controller.abort()
  }, [fieldsOpen, live, connection.id, connection.generation, cache, schemaName, tableName])
  useEffect(() => {
    if (!indexesOpen || !live || objectKind !== 'table') return
    const controller = new AbortController()
    void cache.loadIndexes(connection, schemaName, tableName, { signal: controller.signal }).catch(() => {})
    return () => controller.abort()
  }, [indexesOpen, live, objectKind, connection.id, connection.generation, cache, schemaName, tableName])

  // 行数三态：已到值就显示真实值（0 也是真实值）；加载中显示 …；已尝试但库端无值显示 —；失败显示可重试的错误态。
  const stats = cache.statsStatus(connection, schemaName, tableName)
  const rowEstimate = objectKind === 'table' ? formatCount(stats?.value?.estimatedRows) : null
  const statsMark = rowEstimate
    ? <small className="db-tree-stat" title="估算行数">{rowEstimate.value}</small>
    : stats?.status === 'loading'
      ? <small className="db-tree-stat" title="统计加载中" aria-label="统计加载中">…</small>
      : stats?.status === 'error'
        // 失败不再“图标突然消失”：保留可重试的错误标记，点击只重试该表统计，不动目录。
        ? <small className="db-tree-stat" role="button" tabIndex={0} style={{color:'var(--db-error)'}}
            title={stats.error ? `统计失败：${stats.error}（点击重试）` : '统计失败（点击重试）'} aria-label="统计失败，点击重试"
            onClick={event => { event.stopPropagation(); cache.loadTableStats(connection, schemaName, [tableName], { priority: true, force: true }) }}
            onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); cache.loadTableStats(connection, schemaName, [tableName], { priority: true, force: true }) } }}>!</small>
        : stats?.status === 'ready'
          ? <small className="db-tree-stat" title="统计未知" aria-label="统计未知">—</small>
          : null
  const columns = (detail?.columns || []) as Record<string, unknown>[]
  const indexes = indexRowsFromCatalog(detail)
  const primary = new Set((detail?.primaryKeys || []).map(String))
  const selectTable = () => {
    onFocus({ kind: 'table', schema: schemaName, table: tableName, objectKind })
    }

  return <TreeBranch
    className="db-table-node"
    expanded={open}
    selected={isTreeFocusSelected(treeFocus, `table:${schemaName}:${tableName}`)}
    twistLabel={open ? `折叠 ${tableName}` : `展开 ${tableName}`}
    onToggle={() => setOpen(value => !value)}
    onSelect={selectTable}
    onDoubleClick={event => { event.preventDefault(); if (!live) return; selectTable(); onOpen(schemaName, tableName, objectKind) }}
    onContextMenu={event => { event.preventDefault(); if (!live) return; selectTable(); onMenu(event, schemaName, tableName, objectKind) }}
    row={<>
      <span className="db-tree-mark">
        <TreeTypeIcon loading={detailLoading && fieldsOpen} loadingLabel={objectKind === 'view' ? '正在读取视图' : '正在读取表'}>
          {objectKind === 'view'
            ? <SolidView size={14} className="db-tree-icon db-tree-icon-view" />
            : <SolidTable size={14} className="db-tree-icon db-tree-icon-table" />}
        </TreeTypeIcon>
      </span>
      <span className="db-tree-label" data-title={tableName} ref={labelRef}><HighlightText text={tableName} query={query}/></span>
      {statsMark}
    </>}
  >
    <TreeBranch
      className="db-meta-folder"
      expanded={fieldsOpen}
      twistLabel={fieldsOpen ? '折叠字段' : '展开字段'}
      onToggle={() => setFieldsOpen(value => !value)}
      onSelect={selectTable}
      row={<>
        <span className="db-tree-mark">
          <TreeTypeIcon loading={detailLoading} loadingLabel="正在读取字段">
            <SolidFields size={14} className="db-tree-icon db-tree-icon-fields" />
          </TreeTypeIcon>
        </span>
        <span className="db-tree-label">字段</span>
      </>}
    >
      {columns.map(column => {
        const colName = String(column.name || '')
        const isPk = primary.has(colName) || /PRI/i.test(String(column.key || column.columnKey || ''))
        return <button key={colName} type="button" className={`db-tree-leaf ${isTreeFocusSelected(treeFocus, `column:${schemaName}:${tableName}:${colName}`) ? 'is-selected' : ''}`}
          onClick={event => {
            event.stopPropagation()
            onFocus({ kind: 'column', schema: schemaName, table: tableName, objectKind, column: colName })
          }}
          onDoubleClick={() => { onOpen(schemaName, tableName, objectKind) }}
          onContextMenu={event => { event.preventDefault(); onMenu(event, schemaName, tableName, objectKind) }}>
          <span className="db-tree-pick db-tree-pick-empty" aria-hidden="true" />
          <span className="db-tree-twist db-tree-twist-empty" aria-hidden="true" />
          <span className="db-tree-mark">{isPk ? <SolidPrimaryKey size={14} className="db-tree-icon db-tree-icon-pk" /> : <SolidColumn size={14} className="db-tree-icon db-tree-icon-col" />}</span>
          <span className="db-tree-label" data-title={colName}>{colName}</span>
        </button>
      })}
      {detailLoading && !columns.length && <p className="db-muted db-tree-hint">正在读取字段…</p>}
      {detailError && !columns.length && <TreeRetryHint text={detailError} onRetry={() => { void refreshCatalogLayer(cache, connection, { layer: 'table', schema: schemaName, table: tableName }).catch(() => {}) }} />}
      {!detailLoading && !detailError && !columns.length && <p className="db-muted db-tree-hint">没有字段</p>}
    </TreeBranch>
    {objectKind === 'table' && <TreeBranch
      className="db-meta-folder"
      expanded={indexesOpen}
      twistLabel={indexesOpen ? '折叠索引' : '展开索引'}
      onToggle={() => setIndexesOpen(value => !value)}
      onSelect={selectTable}
      row={<>
        <span className="db-tree-mark">
          <TreeTypeIcon loading={indexesLoading} loadingLabel="正在读取索引">
            <SolidIndexes size={14} className="db-tree-icon db-tree-icon-indexes" />
          </TreeTypeIcon>
        </span>
        <span className="db-tree-label">索引</span>
      </>}
    >
      {indexes.map(index => <button key={index.name} type="button" className={`db-tree-leaf ${isTreeFocusSelected(treeFocus, `index:${schemaName}:${tableName}:${index.name}`) ? 'is-selected' : ''}`}
        onClick={event => {
          event.stopPropagation()
          onFocus({ kind: 'index', schema: schemaName, table: tableName, index: index.name })
        }}>
        <span className="db-tree-pick db-tree-pick-empty" aria-hidden="true" />
        <span className="db-tree-twist db-tree-twist-empty" aria-hidden="true" />
        <span className="db-tree-mark"><SolidIndex size={14} className="db-tree-icon db-tree-icon-index" /></span>
        <span className="db-tree-label" data-title={index.name}>{index.name}</span>
      </button>)}
      {indexesLoading && !indexes.length && <p className="db-muted db-tree-hint">正在读取索引…</p>}
      {!indexesLoading && !indexes.length && <p className="db-muted db-tree-hint">没有索引</p>}
    </TreeBranch>}
  </TreeBranch>
}
