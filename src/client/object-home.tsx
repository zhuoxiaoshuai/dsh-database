import { ResourceReadState } from './workspace/parts/feedback/resource-read-state.tsx'
import { memo, useCallback, useEffect } from 'react'
import { useLiveCallbacks, sameDisplayProps } from './workspace/parts/hooks/live-render.ts'
import {SearchField} from './workspace/parts/controls/search-field.tsx'
import {IconButton} from './workspace/parts/controls/button.tsx'
import {EmptyState} from './workspace/parts/feedback/empty-state.tsx'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Plus, RefreshCw, Share2 } from 'lucide-react'
import { catalogObjectKind } from '../shared/workbench.ts'
import { matchSearchFields } from '../shared/search-match.mjs'
import { canManualWrite } from '../shared/workbench.ts'
import { dialectCapabilities } from '../shared/dialect-capabilities.ts'
import type { Connection, WorkspaceBridge } from '../shared/workbench.ts'
import type { SchemaCache } from './schema/schema-cache.ts'
import type { TreeFocus } from './tree-focus.ts'
import { useColumnResize, COLUMN_RESIZE_MAX_WIDTH } from './workspace/parts/hooks/use-column-resize.ts'
import { usePanelSize } from './workspace/parts/hooks/use-panel-size.ts'
import { formatBytesText } from './table-structure.tsx'
import { ObjectDetailResizer, ObjectDetailSurface, formatDate, statText, useObjectDetailState } from './object-detail-pane.tsx'
import { DatabaseChatPanelHost } from './database-chat.tsx'
import { ObjectSelectionDetail } from './object-selection-detail.tsx'
import { TableStructureEditor } from './table-structure-editor.tsx'
import { createTableDraft, type StructureDraft } from './table-structure-draft.ts'
import { resolveObjectTarget } from './workspace-structure-scope.ts'
import { ObjectListShell } from './workspace/parts/layout/object-list-shell.tsx'
import { DialogFrame } from './workspace/parts/overlay/dialog-frame.tsx'
import { ErDiagram } from './er-diagram.tsx'
import { ER_UNSUPPORTED_MESSAGE, supportsErDiagram } from './er/er-model.ts'
import { SqlDumpDialog } from './sql-dump-dialog.tsx'
import type { SqlDumpTableItem } from './sql-dump-runner.ts'
import { CsvImportDialog } from './csv-import-dialog.tsx'
import { batchSizeFor, type CsvImportColumn } from './csv-import.ts'
import { isGeneratedColumn } from '../shared/column-write-policy.mjs'
import type { MaintenanceCapability } from '../shared/maintenance-capability.ts'
import { checkState, toggleIds } from './selection-model.ts'
import { SelectionCheckbox } from './workspace/parts/controls/selection-checkbox.tsx'

function csvColumnsFromCatalog(columns: readonly Record<string, unknown>[]): CsvImportColumn[] {
  const seen = new Set<string>()
  const list: CsvImportColumn[] = []
  for (const meta of columns) {
    const name = String(meta.name || '')
    if (!name || seen.has(name)) continue
    seen.add(name)
    const nullable = String(meta.nullable ?? '').toUpperCase()
    const hasDefault = meta.defaultValue !== undefined && meta.defaultValue !== null
    const generated = isGeneratedColumn(meta)
    const identityLike = generated || /auto_increment|identity/i.test(String(meta.extra || ''))
    list.push({
      name,
      allowed: !generated,
      required: (nullable === 'NO' || nullable === 'N') && !hasDefault && !identityLike,
      type: String(meta.type || ''),
    })
  }
  return list
}

type ObjectKind = 'table' | 'view'

type ObjectColumnId = 'name' | 'autoIncrement' | 'updatedAt' | 'dataBytes' | 'engine' | 'rows' | 'comment'

// 列宽基准按表头文案与单元格最小内容实测取值（12px 等宽字体，含左右各 10px 内边距）。
// 名称列给固定上限而不是跟随内容：auto 布局下宽内容列（表名、注释）会按内容无限膨胀。
const OBJECT_COLUMNS: readonly { id: ObjectColumnId; label: string; width: number; minWidth: number }[] = [
  { id: 'name', label: '名称', width: 180, minWidth: 96 },
  { id: 'autoIncrement', label: '自动递增值', width: 96, minWidth: 96 },
  // 18 字符的本地化日期（如 2026/11/7 16:09:10）在 12px 等宽数字下约 112px，加左右内边距需要 132，
  // 原 128 会把日期裁掉 4px。
  { id: 'updatedAt', label: '修改日期', width: 136, minWidth: 100 },
  { id: 'dataBytes', label: '数据大小', width: 80, minWidth: 72 },
  { id: 'engine', label: '引擎', width: 72, minWidth: 56 },
  { id: 'rows', label: '行', width: 80, minWidth: 72 },
  { id: 'comment', label: '注释', width: 140, minWidth: 72 },
]

function initialColumnWidths(): Record<ObjectColumnId, number> {
  return Object.fromEntries(OBJECT_COLUMNS.map(column => [column.id, column.width])) as Record<ObjectColumnId, number>
}

/** 大对象列表窗口化（与结果网格同一策略）：上千张表时只排可视区，切回表列表不再整表重排。 */
const OBJECT_VIRTUAL_THRESHOLD = 120
const OBJECT_VIRTUAL_OVERSCAN = 10
const OBJECT_VIRTUAL_INITIAL = 60
const OBJECT_ROW_HEIGHT_FALLBACK = 30

function ObjectHomeContents({
  schema, folder, objects, busy, historical, highlight, connection, bridge, cache, treeFocus, onHighlight, onOpen, onNotice,
}: {
  schema: string
  folder: ObjectKind
  objects: Record<string, unknown>[]
  busy: boolean
  historical?: boolean
  highlight: string
  connection: Connection
  bridge: WorkspaceBridge
  cache: SchemaCache
  treeFocus?: TreeFocus
  onHighlight(name: string, kind: ObjectKind): void
  onOpen(name: string, kind: ObjectKind): void
  onNotice?(text: string, tone?: 'info' | 'error'): void
}) {
  const [query, setQuery] = useState('')
  const [erOpen, setErOpen] = useState(false)
  const [createDraft, setCreateDraft] = useState<StructureDraft>()
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [dumpDialog, setDumpDialog] = useState<{ tables: SqlDumpTableItem[]; initial: string[] }>()
  const [csvTarget, setCsvTarget] = useState<{ table: string; columns: CsvImportColumn[]; batchSize: number }>()
  const [csvLoading, setCsvLoading] = useState(false)
  const selectable = folder === 'table' && !historical && connection.live
  const csvCapable = selectable && !!bridge.maintenance && canManualWrite(connection.environment)
    && dialectCapabilities(connection.dialect).supportsBatchInsert === true
  const openBulkCsv = async () => {
    if (!csvCapable || picked.size !== 1) return
    const table = [...picked][0]
    setCsvLoading(true)
    try {
      const detail = await cache.loadTable(connection, schema, table)
      const columns = csvColumnsFromCatalog((detail.columns || []) as Record<string, unknown>[])
      if (!columns.length) { onNotice?.('未读取到表结构，暂不能导入 CSV。', 'error'); return }
      setCsvTarget({
        table, columns,
        batchSize: batchSizeFor(columns.filter(column => column.allowed !== false).length, dialectCapabilities(connection.dialect).batchParameterLimit),
      })
    } catch (reason) {
      onNotice?.(reason instanceof Error ? reason.message : '读取表结构失败。', 'error')
    } finally {
      setCsvLoading(false)
    }
  }
  const allTableItems = useMemo<SqlDumpTableItem[]>(() => objects
    .filter(item => catalogObjectKind(item.kind) === 'table')
    .map(item => ({
      name: String(item.name),
      ...(item.estimatedRows !== undefined && item.estimatedRows !== null && item.estimatedRows !== '' && Number.isFinite(Number(item.estimatedRows)) ? { rows: Number(item.estimatedRows) } : {}),
      ...(item.dataBytes !== undefined && item.dataBytes !== null && item.dataBytes !== '' && Number.isFinite(Number(item.dataBytes)) ? { sizeBytes: Number(item.dataBytes) } : {}),
    })), [objects])
  useEffect(() => { setPicked(new Set()) }, [folder, schema, connection.id, connection.generation])
  const [columnWidths, setColumnWidths] = useState<Record<ObjectColumnId, number>>(initialColumnWidths)
  const splitRef = useRef<HTMLDivElement>(null)
  const { width } = usePanelSize(splitRef)
  // 右栏宽度 / 段 / 收起 / 抽屉与工作区 dock 共用同一份状态机；对象列表详情默认收起，点击列表行、右侧图标轨或「详情」才展示。
  const detail = useObjectDetailState({ defaultCollapsed: true, containerWidth: width, defaultWidth: 340 })
  const canCreateTable = folder === 'table' && !!schema && !historical && connection.live
    && canManualWrite(connection.environment) && !!bridge.maintenance
    && dialectCapabilities(connection.dialect).supportsStructureMaintenance !== false
  const { compact } = detail
  const allTableNames = useMemo(() => objects
    .filter(item => catalogObjectKind(item.kind) === 'table')
    .map(item => String(item.name))
    .filter(Boolean), [objects])
  const openCreateTable = () => {
    if (!canCreateTable) return
    setCreateDraft(createTableDraft({ capabilities: dialectCapabilities(connection.dialect) }))
  }
  const handleTableCreated = async (createdName: string) => {
    setCreateDraft(undefined)
    setQuery('')
    try {
      await cache.loadTables(connection, schema, { refresh: true })
      onHighlight(createdName, 'table')
      detail.pick('structure')
      onNotice?.(`已创建表 ${schema}.${createdName}`)
    } catch {
      onNotice?.(`已创建表 ${schema}.${createdName}，但目录刷新失败，请手动刷新`, 'error')
    }
  }
  const handleTableDeleted = async (deletedName: string) => {
    const before = rows
      .filter(item => catalogObjectKind(item.kind) === 'table')
      .map(item => String(item.name))
    const index = before.indexOf(deletedName)
    const preferred = index >= 0 ? before[index + 1] ?? before[index - 1] : undefined
    const remainingBefore = before.filter(name => name !== deletedName)
    cache.invalidateTable(connection, schema, deletedName)
    try {
      const fresh = await cache.loadTables(connection, schema, { refresh: true })
      const freshTables = (fresh || [])
        .filter(item => catalogObjectKind(item.kind) === 'table')
        .map(item => String(item.name))
      const nextName = (preferred && freshTables.includes(preferred) ? preferred : undefined)
        || remainingBefore.find(name => freshTables.includes(name))
        || freshTables[0]
        || ''
      onHighlight(nextName, 'table')
      if (nextName) detail.pick('structure')
      onNotice?.(`已删除表 ${schema}.${deletedName}`)
    } catch {
      onHighlight('', 'table')
      onNotice?.(`已删除表 ${schema}.${deletedName}，但目录刷新失败，请手动刷新`, 'error')
    }
  }
  const handleTableRenamed = async (previousName: string, nextName: string) => {
    cache.invalidateTable(connection, schema, previousName)
    cache.invalidateTable(connection, schema, nextName)
    setQuery('')
    const message = `已重命名表 ${schema}.${previousName} → ${schema}.${nextName}`
    try {
      await cache.loadTables(connection, schema, { refresh: true })
      onHighlight(nextName, 'table')
      detail.pick('structure')
      onNotice?.(message)
    } catch {
      onHighlight(nextName, 'table')
      onNotice?.(`${message}，但目录刷新失败，请手动刷新`, 'error')
    }
  }
  const handleTableCommentUpdated = async (tableName: string) => {
    cache.invalidateTable(connection, schema, tableName)
    setQuery('')
    try {
      await cache.loadTables(connection, schema, { refresh: true })
    } catch {
      onNotice?.(`已修改表注释 ${schema}.${tableName}，但目录刷新失败，请手动刷新`, 'error')
    }
  }
  const rows = useMemo(() => objects
    .filter(item => folder === 'view' ? catalogObjectKind(item.kind) === 'view' : catalogObjectKind(item.kind) === 'table')
    .filter(item => matchSearchFields(query, [
      { text: String(item.name), weight: 1 },
      { text: String(item.comment || ''), weight: 0.45 },
    ]).matched), [objects, folder, query])
  // 名字先到先渲染；统计延后到空闲窗口分批补齐，不再在列表到达时全量排队。
  useEffect(() => {
    if (!connection.live || !schema) return
    return cache.deferTableStats(connection, schema, objects.map(item => String(item.name)))
  }, [cache, connection.live, connection.id, connection.generation, schema, objects])
  const status = cache.tablesStatus(connection, schema)
  const collectedAt = objects[0]?.collectedAt
  const refreshing = status?.status === 'loading' || !!status?.refreshing
  const selected = rows.find(item => String(item.name) === highlight)
  const focused = resolveObjectTarget({ connectionId: connection.id, schema, treeFocus, objects: rows as unknown as Record<string, unknown>[], highlight })
  const focusedRecord = focused ? objects.find(item => String(item.name) === focused.table) : selected
  // 表宽固定为各列宽度之和：否则 fixed 布局会把面板富余宽度按比例摊给所有列，拖拽位移被放大。
  const visiblePicked = rows.filter(item => picked.has(String(item.name))).length
  const visibleState = checkState(visiblePicked, rows.length)
  const visibleAllPicked = visibleState === 'checked'
  const togglePicked = (name: string) => setPicked(previous => {
    const next = new Set(previous)
    if (next.has(name)) next.delete(name)
    else next.add(name)
    return next
  })
  const togglePickVisible = (checked: boolean) => setPicked(previous => toggleIds(previous, rows.map(item => String(item.name)), checked))
  const tableWidth = OBJECT_COLUMNS.reduce((sum, column) => sum + columnWidths[column.id], 0) + (selectable ? 34 : 0)
  const tableRef = useRef<HTMLTableElement>(null)
  const colRefs = useRef<(HTMLTableColElement | null)[]>([])
  // 大列表窗口化：只渲染视口附近的行，上下 spacer 行撑出真实滚动高度。
  const scrollRef = useRef<HTMLDivElement>(null)
  const rowHeight = useRef(OBJECT_ROW_HEIGHT_FALLBACK)
  const frame = useRef(0)
  const windowKey = `${folder}\0${query}\0${rows.length}`
  const virtual = rows.length > OBJECT_VIRTUAL_THRESHOLD
  const [windowRange, setWindowRange] = useState<{ key: string; start: number; end: number } | null>(null)
  const range = virtual
    ? (windowRange && windowRange.key === windowKey ? windowRange : { key: windowKey, start: 0, end: Math.min(rows.length, OBJECT_VIRTUAL_INITIAL) })
    : { key: windowKey, start: 0, end: rows.length }
  const measureWindow = useCallback(() => {
    const node = scrollRef.current
    if (!node || !virtual) return
    const height = node.clientHeight
    if (height <= 0) return
    const size = rowHeight.current
    const start = Math.max(0, Math.floor(node.scrollTop / size) - OBJECT_VIRTUAL_OVERSCAN)
    const end = Math.min(rows.length, Math.ceil((node.scrollTop + height) / size) + OBJECT_VIRTUAL_OVERSCAN)
    setWindowRange(previous => previous && previous.key === windowKey && previous.start === start && previous.end === end
      ? previous : { key: windowKey, start, end })
  }, [virtual, windowKey, rows.length])
  useLayoutEffect(() => {
    const node = scrollRef.current
    if (node) {
      const size = Number.parseFloat(getComputedStyle(node).getPropertyValue('--db-row-height'))
      if (Number.isFinite(size) && size > 0) rowHeight.current = size
    }
    if (!virtual) { setWindowRange(null); return }
    measureWindow()
    if (!node) return
    const onScroll = () => {
      if (frame.current) return
      frame.current = requestAnimationFrame(() => { frame.current = 0; measureWindow() })
    }
    node.addEventListener('scroll', onScroll, { passive: true })
    const observer = new ResizeObserver(measureWindow)
    observer.observe(node)
    return () => {
      node.removeEventListener('scroll', onScroll)
      observer.disconnect()
      if (frame.current) cancelAnimationFrame(frame.current)
      frame.current = 0
    }
  }, [virtual, measureWindow])
  // 树/搜索定位到某个对象时把该行滚进视口；只响应高亮变化，用户手动滚动不拽回。
  const highlightIndex = rows.findIndex(item => String(item.name) === highlight)
  useLayoutEffect(() => {
    const node = scrollRef.current
    if (!virtual || !node || highlightIndex < 0) return
    if (highlightIndex >= range.start && highlightIndex < range.end) return
    const size = rowHeight.current
    node.scrollTop = highlightIndex < range.start ? highlightIndex * size : Math.max(0, (highlightIndex + 1) * size - node.clientHeight)
  }, [virtual, highlightIndex])
  const columnWidthList = OBJECT_COLUMNS.map(column => columnWidths[column.id])
  // 与结果网格共用同一套列宽拖拽：只改目标列，表宽同步，双击恢复默认宽度。
  const resize = useColumnResize({
    widths: columnWidthList,
    defaults: OBJECT_COLUMNS.map(column => column.width),
    minWidth: index => OBJECT_COLUMNS[index].minWidth,
    maxWidth: () => COLUMN_RESIZE_MAX_WIDTH,
    onChange: next => setColumnWidths(old => {
      const updated = { ...old }
      OBJECT_COLUMNS.forEach((column, index) => { updated[column.id] = next[index] })
      return updated
    }),
    tableRef,
    colRefs,
  })
  // 标题只在真实被裁切时挂载：按 scrollWidth/scrollHeight 判定，避免无条件 title 与长度猜测。
  useLayoutEffect(() => {
    const table = tableRef.current
    if (!table) return
    for (const cell of table.querySelectorAll<HTMLElement>('[data-title]')) {
      const full = cell.dataset.title || ''
      if (full && (cell.scrollWidth > cell.clientWidth + 1 || cell.scrollHeight > cell.clientHeight + 1)) cell.title = full
      else cell.removeAttribute('title')
    }
  }, [rows, columnWidths, range.start, range.end])
  // 关系图只读当前库：引擎不支持、连接断开或未选库时禁用，并在 title 里说明原因。
  const erUnavailable = !supportsErDiagram(connection.dialect)
    ? ER_UNSUPPORTED_MESSAGE
    : !connection.live ? '连接已断开' : !schema ? '请先选择数据库' : undefined
  const refreshTitle = collectedAt != null ? `刷新（数据库目录统计 · 采集于 ${formatDate(collectedAt)}）` : '刷新'
  return <div className={`db-object-home${compact ? ' is-object-compact is-detail-compact' : ''}${detail.open ? ' is-detail-open' : ''}`}>
    <ObjectListShell
      twoRow
      title={folder === 'view' ? '视图' : '表'}
      summary={schema}
      count={rows.length}
      primaryAction={canCreateTable ? { id: 'create', label: '新建表', priority: 'primary', icon: <Plus size={14} strokeWidth={1.8} aria-hidden="true"/>, disabled: !connection.live || !schema, onClick: openCreateTable } : undefined}
      tools={<SearchField label="搜索对象" value={query} onChange={setQuery} placeholder={folder === 'view' ? '搜索视图名或注释' : '搜索表名或注释'} clearLabel="清空对象搜索"/>}
      headerActions={<>
        {compact && <button ref={detail.triggerRef} type="button" className="db-text-button" aria-label="打开对象详情" aria-expanded={detail.open} onClick={() => detail.setOpen(true)}>详情</button>}
        {folder !== 'view' && <IconButton label="关系图" title={erUnavailable || '关系图'} disabled={!!erUnavailable} onClick={() => setErOpen(true)}><Share2 size={15} strokeWidth={1.7} aria-hidden="true"/></IconButton>}
        <IconButton label={refreshTitle} title={refreshTitle} disabled={busy || refreshing || !connection.live || !schema} onClick={() => void cache.loadTables(connection, schema, { refresh: true }).catch(() => {})}><RefreshCw size={15} strokeWidth={1.7} className={busy || refreshing ? 'db-spin' : undefined} aria-hidden="true"/></IconButton>
      </>}>
    {historical && <p className="db-muted db-info-note">显示上次目录</p>}
    <ResourceReadState busy={busy || refreshing} error={status?.status === 'error' ? status.error : undefined} hasContent={!!objects.length}/>
    <div className="db-object-home-split" ref={splitRef}>
      <div className="db-object-home-main">
      {selectable && picked.size > 0 && <div className="db-object-bulkbar" role="region" aria-label="批量操作">
        <span className="db-object-bulkbar-count">已选 {picked.size} 张表</span>
        <button type="button" className="db-btn" onClick={() => setDumpDialog({ tables: allTableItems, initial: [...picked] })}>导出 SQL…</button>
        <button type="button" className="db-btn" disabled={picked.size !== 1 || !csvCapable || csvLoading}
          title={picked.size !== 1 ? '请只选一张表' : !csvCapable ? '当前连接不可写入或数据源不支持批量插入' : undefined}
          onClick={() => void openBulkCsv()}>{csvLoading ? '读取表结构…' : '导入 CSV…'}</button>
        <button type="button" className="db-text-button" onClick={() => setPicked(new Set())}>清空</button>
      </div>}
      <div className="db-grid-scroll" ref={scrollRef}>
        <table className={`db-grid db-object-list${resize.resizingIndex === null ? '' : ' is-column-resizing'}`} ref={tableRef} style={{ width: tableWidth }}>
          <colgroup>{selectable && <col style={{ width: 34 }} />}{OBJECT_COLUMNS.map((column, index) => <col key={column.id} ref={node => { colRefs.current[index] = node }} style={{ width: columnWidths[column.id] }} />)}</colgroup>
          <thead><tr>
            {selectable && <th className="db-object-pick-th"><label className="db-pick-hit"><SelectionCheckbox checked={visibleAllPicked} indeterminate={visibleState === 'mixed'} disabled={!rows.length} aria-label="全选当前表" onChange={togglePickVisible} /></label></th>}
            {OBJECT_COLUMNS.map((column, index) => <th key={column.id} data-title={column.label}>
              {column.label}
              <span className={resize.resizingIndex === index ? 'db-object-column-resizer is-resizing' : 'db-object-column-resizer'} role="separator" aria-orientation="vertical"
                aria-label={`调整${column.label}列宽`} title="拖动调整列宽，双击恢复默认"
                onPointerDown={event => resize.beginResize(event, index)}
                onDoubleClick={event => { event.stopPropagation(); resize.resetColumn(index) }} />
            </th>)}
          </tr></thead><tbody>
          {/* 窗口化：上下 spacer 行撑出真实滚动高度，只渲染视口附近的行。 */}
          {range.start > 0 && <tr className="db-grid-spacer" aria-hidden="true"><td colSpan={OBJECT_COLUMNS.length + (selectable ? 1 : 0)} style={{ height: range.start * rowHeight.current }} /></tr>}
          {rows.slice(range.start, range.end).map(item => {
            const name = String(item.name)
            const comment = String(item.comment || '')
            const stats = cache.statsStatus(connection, schema, name)
            const autoIncrement = statText(stats, item.autoIncrement, String)
            const updatedAt = statText(stats, item.updatedAt ?? item.createdAt, formatDate)
            const dataBytes = statText(stats, item.dataBytes, formatBytesText)
            const engine = statText(stats, item.engine ?? item.tablespace, String)
            const estimatedRows = statText(stats, item.estimatedRows, String)
            const selectRow = () => { onHighlight(name, folder); detail.pick('structure') }
            return <tr key={name} className={highlight === name ? 'is-active' : ''}
              onClick={selectRow}
              onDoubleClick={() => onOpen(name, folder)}>
              {selectable && <td className="db-object-pick-td" onClick={event => event.stopPropagation()}><label className="db-pick-hit"><SelectionCheckbox checked={picked.has(name)} aria-label={`选择 ${name}`} onChange={() => togglePicked(name)} /></label></td>}
              <td><button className="db-text-button" data-title={name} onClick={event => { event.stopPropagation(); selectRow() }}>{name}</button></td>
              <td data-title={typeof autoIncrement === 'string' && autoIncrement ? autoIncrement : undefined}>{autoIncrement}</td>
              <td>{updatedAt}</td>
              <td>{dataBytes}</td>
              <td>{engine}</td>
              <td data-title={typeof estimatedRows === 'string' && estimatedRows ? estimatedRows : undefined}>{estimatedRows}</td>
              <td data-title={comment || undefined}>{comment}</td>
            </tr>
          })}
          {range.end < rows.length && <tr className="db-grid-spacer" aria-hidden="true"><td colSpan={OBJECT_COLUMNS.length + (selectable ? 1 : 0)} style={{ height: (rows.length - range.end) * rowHeight.current }} /></tr>}
        </tbody></table>
        {!busy && !rows.length && <EmptyState>{folder === 'view' ? '没有匹配的视图。' : canCreateTable
          ? <button type="button" className="db-text-button" onClick={openCreateTable}>没有匹配的表，新建第一张表</button>
          : '没有匹配的表。'}</EmptyState>}
      </div>
      </div>
      {!detail.collapsed && <ObjectDetailResizer onPointerDown={detail.startResize}/>}
      <ObjectDetailSurface state={detail} label="右栏" renderTab={tab => tab === 'structure'
        ? focused
          ? <ObjectSelectionDetail key={`${connection.id}:${connection.generation}:${focused.schema}:${focused.table}:${folder}`} connection={connection} schema={focused.schema} table={focused.table} kind={folder === 'view' ? 'view' : 'table'} object={focusedRecord as Record<string, unknown> | undefined} cache={cache} bridge={bridge} historical={historical} existingTableNames={allTableNames} onOpen={onOpen} onExportSql={folder === 'table' ? name => setDumpDialog({ tables: allTableItems.filter(table => table.name === name), initial: [name] }) : undefined} onDeleted={deletedName => void handleTableDeleted(deletedName)} onRenamed={(previousName, nextName) => void handleTableRenamed(previousName, nextName)} onCommentUpdated={tableName => void handleTableCommentUpdated(tableName)} onClose={() => detail.hidePanel()}/>
          : <div className="db-detail-empty"><EmptyState>选择一张{folder === 'view' ? '视图' : '表'}查看详情。</EmptyState></div>
        : <DatabaseChatPanelHost/>}/>
    </div>
    </ObjectListShell>
    {erOpen && <DialogFrame title="关系图" size="xwide" context={`${connection.name} · ${schema}`} close={() => setErOpen(false)}>
      <ErDiagram bridge={bridge} connection={connection} schema={schema}/>
    </DialogFrame>}
    {createDraft && <TableStructureEditor bridge={bridge} connection={connection} schema={schema}
      table={createDraft.table} draft={createDraft} existingTableNames={allTableNames}
      onDraftChange={setCreateDraft}
      onCreated={name => void handleTableCreated(name)}
      onClose={() => setCreateDraft(undefined)}/>}
    {dumpDialog && <SqlDumpDialog bridge={bridge} connection={connection} schema={schema} tables={dumpDialog.tables} initialSelection={dumpDialog.initial} onClose={() => setDumpDialog(undefined)}/>}
    {csvTarget && <CsvImportDialog
      bridge={bridge} connection={connection} schema={schema} table={csvTarget.table}
      columns={csvTarget.columns} batchSize={csvTarget.batchSize}
      ensure={async () => {
        if (!bridge.maintenance) return { ok: false, reason: '维护通道不可用。' }
        try {
          const capability = await bridge.maintenance(connection, { kind: 'capability', source: 'table', schema, table: csvTarget.table }) as MaintenanceCapability
          if (!capability?.canEnable || !capability.id) return { ok: false, reason: capability?.reason || '当前表不可维护。' }
          const value = await bridge.maintenance(connection, { kind: 'enable', enabled: true, capabilityId: capability.id })
          return value?.enabled ? { ok: true } : { ok: false, reason: capability.reason || '宿主未返回维护开启回执。' }
        } catch (reason) {
          return { ok: false, reason: reason instanceof Error ? reason.message : '无法开启维护。' }
        }
      }}
      isCurrent={() => true}
      onClose={() => setCsvTarget(undefined)}
      onImported={imported => {
        cache.invalidateTable(connection, schema, csvTarget.table)
        setPicked(new Set())
        void cache.loadTables(connection, schema, { refresh: true }).catch(() => {})
        if (imported > 0) onNotice?.(`已导入 ${imported} 行到 ${schema}.${csvTarget.table}`)
      }}
    />}
  </div>
}

const MemoObjectHome = memo(ObjectHomeContents, sameDisplayProps)
export function ObjectHome(props: Parameters<typeof ObjectHomeContents>[0]) {
  return <MemoObjectHome {...useLiveCallbacks(props)} />
}
