import React, { useEffect, useRef, useState } from 'react'
import { SolidColumn, SolidFields, SolidIndex, SolidIndexes, SolidPrimaryKey, SolidTable, SolidView } from './workspace/tree/solid-icons.tsx'
import { indexRowsFromCatalog } from './catalog-indexes.ts'
import { TreeBranch } from './workspace/tree/tree-branch.tsx'
import { refreshCatalogLayer } from './schema/refresh.ts'
import { estimatedRowsTitle, formatEstimatedRows } from './workspace/tree/estimated-rows.ts'
import type { SchemaCache } from './schema/schema-cache.ts'
import { supportsTableStats, type Connection } from '../shared/workbench.ts'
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

  // 表估算行数：仅 MySQL（supportsTableStats）渲染，带 ≈；加载中 …，失败可重试 !；未加载/未知不渲染不占位（不出 —）。
  const statsSupported = objectKind === 'table' && supportsTableStats(connection.dialect)
  const stats = statsSupported ? cache.statsStatus(connection, schemaName, tableName) : undefined
  const estimateValue = stats?.value?.estimatedRows
  const estimateCompact = statsSupported && estimateValue !== undefined && estimateValue !== null && stats?.status !== 'loading' && stats?.status !== 'error'
    ? formatEstimatedRows(estimateValue)
    : null
  const statsMark = !statsSupported ? null
    : estimateCompact !== null
      ? <span className="db-tree-meta db-tree-meta-estimate" title={estimatedRowsTitle(estimateValue)} aria-label={`估算约 ${estimateCompact} 行`}>{`≈${estimateCompact}`}</span>
      : stats?.status === 'loading'
        ? <span className="db-tree-meta db-tree-meta-estimate" title="统计加载中" aria-label="统计加载中">…</span>
        : stats?.status === 'error'
          // 失败保留可重试错误标记，点击只重试该表统计，不动目录。
          ? <span className="db-tree-meta db-tree-meta-estimate is-err" role="button" tabIndex={0}
              title={stats.error ? `统计失败：${stats.error}（点击重试）` : '统计失败（点击重试）'} aria-label="统计失败，点击重试"
              onClick={event => { event.stopPropagation(); cache.loadTableStats(connection, schemaName, [tableName], { priority: true, force: true }) }}
              onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); cache.loadTableStats(connection, schemaName, [tableName], { priority: true, force: true }) } }}>!</span>
          : null
  const tableTitle = estimateCompact !== null ? `${tableName} · 约 ${estimateCompact} 行（估算；精确值请 COUNT(*)）` : tableName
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
      <span className="db-tree-label" data-title={tableName} title={tableTitle} ref={labelRef}><HighlightText text={tableName} query={query}/></span>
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
        {!fieldsOpen && !detailLoading && detail && <span className="db-tree-meta db-tree-meta-group" title={`共 ${columns.length} 个字段`}>{columns.length}</span>}
      </>}
    >
      {columns.map(column => {
        const colName = String(column.name || '')
        const colType = String(column.type || '').trim()
        const isPk = primary.has(colName) || /PRI/i.test(String(column.key || column.columnKey || ''))
        return <button key={colName} type="button" data-tree-kind="column" title={colType ? `${colName} · ${colType}` : colName} className={`db-tree-leaf ${isTreeFocusSelected(treeFocus, `column:${schemaName}:${tableName}:${colName}`) ? 'is-selected' : ''}`}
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
          {colType && <span className="db-tree-meta db-tree-meta-field db-tree-meta-mono" title={`类型：${colType}`}>{colType}</span>}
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
        {!indexesOpen && indexesLoaded && <span className="db-tree-meta db-tree-meta-group" title={`共 ${indexes.length} 个索引`}>{indexes.length}</span>}
      </>}
    >
      {indexes.map(index => {
        const unique = index.unique === 'YES'
        const singleColumn = index.columnNames.length === 1 ? index.columnNames[0] : ''
        const columnsTitle = index.columnNames.length ? `索引列：${index.columnNames.join(', ')}${unique ? '（唯一索引）' : ''}` : (unique ? '唯一索引' : '索引')
        return <button key={index.name} type="button" data-tree-kind="index" title={`${index.name} · ${columnsTitle}`} className={`db-tree-leaf ${isTreeFocusSelected(treeFocus, `index:${schemaName}:${tableName}:${index.name}`) ? 'is-selected' : ''}`}
          onClick={event => {
            event.stopPropagation()
            onFocus({ kind: 'index', schema: schemaName, table: tableName, index: index.name })
          }}>
          <span className="db-tree-pick db-tree-pick-empty" aria-hidden="true" />
          <span className="db-tree-twist db-tree-twist-empty" aria-hidden="true" />
          <span className="db-tree-mark"><SolidIndex size={14} className="db-tree-icon db-tree-icon-index" /></span>
          <span className="db-tree-label" data-title={index.name}>{index.name}</span>
          {unique && <span className="db-tree-uchip" title="唯一索引">唯一</span>}
          {singleColumn && <span className="db-tree-meta db-tree-meta-index db-tree-meta-mono" title={columnsTitle}>{singleColumn}</span>}
        </button>
      })}
      {indexesLoading && !indexes.length && <p className="db-muted db-tree-hint">正在读取索引…</p>}
      {!indexesLoading && !indexes.length && <p className="db-muted db-tree-hint">没有索引</p>}
    </TreeBranch>}
  </TreeBranch>
}
