import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { OracleValuePanel, useOracleValue, type OracleValueContext } from './oracle-value-panel.tsx'
import { CellDetailViewer, type CellDetailViewerHandle } from './cell-detail-viewer.tsx'
import { isBinaryCell } from '../shared/cell-value.ts'
import { DataGrid, type CellPos, type DataGridHandle, type DataGridProps } from './data-grid.tsx'
import { VerticalRecordView } from './vertical-record-view.tsx'
import type { ResultViewMode } from './vertical-record-model.ts'
import { buildGridCellIndex, gridCellWritable, gridExistingCellValue } from './grid-cell-access.ts'
import { planGridReplace } from './grid-search/replace.ts'
import { GridCopyShell } from './grid-copy/shell.tsx'
import { GridScrollbars } from './grid-scrollbars.tsx'
import { GridSearchBar } from './grid-search/bar.tsx'
import { Search } from 'lucide-react'
import { buildSearchIndex, searchCells, searchColumns, type SearchScope } from './grid-search/match.ts'
import { revealInScroller } from './grid-search/reveal.ts'
import { useFindShortcut } from './grid-search/use-find-shortcut.ts'
import { selectedTextForSearch } from './workspace/parts/controls/search-selection.ts'
import { useDockSplit } from './dock-split-context.ts'
import { applyDockDrag, dockMaxHeight, DOCK_DEFAULT_HEIGHT, DOCK_MIN_HEIGHT } from './query-detail-layout.ts'
import { useResultColumns, type ResultCatalog } from './sql/result-columns.ts'
import { orderByPinned, pinColumnNames, pinnedIndices, unpinColumnNames } from './grid-column-order.ts'
import type { Dialect } from '../shared/workbench.ts'

const EMPTY_PINNED: string[] = []
const EMPTY_COLUMNS: number[] = []

export type QueryResultGridProps = Omit<DataGridProps, 'onDetailEdit'> & {
  /** 结果展示形态：表格（默认）或纵向记录视图。 */
  viewMode?: ResultViewMode
  valueContext?: OracleValueContext
  /** SQL workspaces retain refs at the tab owner; standalone grids still release on replacement/unmount. */
  retainOracleRefs?: boolean
  detailColumn?: string
  detailValue: string | null | undefined
  detailEditable?: boolean
  onDetailApply?(value: string | null): void
  onDetailEdit?(pos: { row: number; col: number }): void
  dialect?: Dialect
  catalog?: ResultCatalog
  insertUnavailable?: string
  schema?: string
  table?: string
  columnTypes?: string[]
  copyExtraMenu?: React.ReactNode | ((pos: CellPos) => React.ReactNode)
  extraMenu?: React.ReactNode | ((pos: CellPos) => React.ReactNode)
  onCopyError?(message: string): void
  /** 「复制整行内容」成功后上报行数据，供底栏「粘贴已复制行」复用。 */
  onRowsCopied?(rows: Record<string, string | null>[]): void
  /** 删除当前选区行：网格右键与底栏唯一按钮共用，rows 可含草稿行的负下标。 */
  onRowsDelete?(rows: number[]): void
  /** 是否具备行删除能力；只读、无权限、批量结果时传 false（入口仍可见但禁用）。 */
  canDeleteRows?: boolean
  /** 不可删除的可见原因，仅作为菜单 title。 */
  deleteHint?: string
  /** 列置顶的页签级记忆表（本文件按**结果列清单**取条目）：只在内存里，不落盘。不传则网格不提供列置顶。 */
  columnViews?: Map<string, string[]>
  /** 查找条开关：不传则网格自管（默认收起）；传了由调用方持有，页脚「查找」按钮与 Ctrl+F 共用这一份。 */
  searchOpen?: boolean
  onSearchOpenChange?(open: boolean): void
}

export const QueryResultGrid = forwardRef<DataGridHandle, QueryResultGridProps>(function QueryResultGrid({
  viewMode = 'table',
  valueContext,
  retainOracleRefs = false,
  detailColumn,
  detailValue,
  detailEditable,
  onDetailApply,
  onDetailEdit,
  dialect,
  catalog,
  insertUnavailable,
  schema,
  table,
  columnTypes,
  copyExtraMenu,
  extraMenu,
  onCopyError,
  onRowsCopied,
  onRowsDelete,
  searchOpen: searchOpenProp,
  onSearchOpenChange,
  canDeleteRows,
  deleteHint,
  columnViews,
  ...grid
}, forwardedRef) {
  const metadata = useResultColumns(grid.result, catalog, schema && table ? { schema, table } : undefined)
  const insert = metadata?.insert
  const copyTypes = columnTypes || metadata?.types
  // 列置顶：页签按**结果列清单**记一份置顶列名。条件、排序、分页怎么改都不影响；
  // 只有列清单本身变了（换字段、换表）才算另一份视图。
  const columnsKey = grid.result.columns.join('\u0000')
  const pinning = !!columnViews && !!grid.result.columns.length
  const [columnView, setColumnView] = useState<{ key: string; pinned: string[] }>(
    () => ({ key: columnsKey, pinned: columnViews?.get(columnsKey) ?? [] }),
  )
  if (columnView.key !== columnsKey) setColumnView({ key: columnsKey, pinned: columnViews?.get(columnsKey) ?? [] })
  // 列清单刚变的当帧就用新清单的置顶，不等补一次渲染。
  const pinned = pinning
    ? columnView.key === columnsKey ? columnView.pinned : columnViews!.get(columnsKey) ?? []
    : EMPTY_PINNED
  const pinnedColumns = pinning ? pinnedIndices(grid.result.columns, pinned) : EMPTY_COLUMNS
  const columnOrder = pinning ? orderByPinned(grid.result.columns, pinned) : undefined
  const changePinned = (names: string[], next: boolean) => {
    if (!pinning) return
    const current = columnViews!.get(columnsKey) ?? []
    const updated = next ? pinColumnNames(current, names) : unpinColumnNames(current, names)
    if (updated.length) columnViews!.set(columnsKey, updated)
    else columnViews!.delete(columnsKey)
    setColumnView({ key: columnsKey, pinned: updated })
  }
  useEffect(()=>{
    if (retainOracleRefs) return
    const context=valueContext,result=grid.result
    return()=>{if(!context?.bridge.sourceRequest)return;const groups=new Set<string>();for(const parent of result.cellStates||[])for(const state of [parent,...(parent.nested||[])])if(state.ref&&state.group&&!groups.has(state.group)){groups.add(state.group);void context.bridge.sourceRequest(context.connection,'oracle-value',{operation:'release',ref:state.ref}).catch(()=>{})}}
  },[grid.result,valueContext?.connection.id,valueContext?.connection.generation,retainOracleRefs])
  const root = useRef<HTMLDivElement>(null)
  const gridRef = useRef<DataGridHandle>(null)
  useImperativeHandle(forwardedRef, () => gridRef.current as DataGridHandle)
  const detail = useRef<CellDetailViewerHandle>(null)
  const pinToMax = useRef(true)
  const dragOrigin = useRef(0)
  const dragGrid = useRef(0)
  const stealPeak = useRef(0)
  const { beginSteal, stealEditor } = useDockSplit()
  const [expanded, setExpanded] = useState(false)
  const [height, setHeight] = useState(DOCK_DEFAULT_HEIGHT)
  const [maxHeight, setMaxHeight] = useState(DOCK_MIN_HEIGHT)
  const searchInput = useRef<HTMLInputElement>(null)
  const replaceInput = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const [replaceOpen, setReplaceOpen] = useState(false)
  const [replaceWith, setReplaceWith] = useState('')
  // 查找条默认收起：版面让给数据，入口是页脚「查找」按钮与 Ctrl+F；Esc 关闭后仍可再次唤出。
  const [searchOpenLocal, setSearchOpenLocal] = useState(false)
  const searchOpen = searchOpenProp ?? searchOpenLocal
  const setSearchOpen = useCallback((open: boolean) => {
    setSearchOpenLocal(open)
    onSearchOpenChange?.(open)
  }, [onSearchOpenChange])
  // 查找条件（main-v2 #L921-931 / #L1751）：查找数据、全部高亮、递进搜索默认开，大小写符合默认关。
  const [scope, setScope] = useState<SearchScope>('data')
  const [highlightAll, setHighlightAll] = useState(true)
  const [progressive, setProgressive] = useState(true)
  const [matchCase, setMatchCase] = useState(false)
  // 递进搜索关闭时键入只更新计数：定位要等 Enter / 上下键；locateTick 让单命中也能重定一次。
  const locateArmed = useRef(true)
  const [locateTick, setLocateTick] = useState(0)
  useEffect(() => {
    // 打开来源有两处（Ctrl+F / 页脚按钮）：都在展开后把焦点交给输入框，避免"条开了但要再点一下"。
    if (!searchOpen) { setReplaceOpen(false); return }
    searchInput.current?.focus()
    searchInput.current?.select()
  }, [searchOpen])
  useEffect(() => {
    if (replaceOpen && searchOpen && scope === 'data') {
      replaceInput.current?.focus()
      replaceInput.current?.select()
    }
  }, [replaceOpen, searchOpen, scope])
  // 查找条已改为停靠行：独占版面、点击网格不自动收起（仅 Esc / 关闭按钮收起）。
  // 按钮可能因结果变化变禁用而把焦点丢回 body（例如全部替换后 0 命中）；
  // 此时 Esc 仍应收起查找条并回焦网格。焦点还在条内时交给条自己的 Esc 分层处理。
  useEffect(() => {
    if (!searchOpen) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      const inside = event.composedPath().some(node => node instanceof Element && node.matches('.db-grid-search-popover'))
      if (inside) return
      const target = event.target instanceof Element ? event.target : null
      // 其他浮层（右键菜单、弹窗）打开时 Esc 归它们自己，不能借查找浮层把 Esc 吞掉。
      if (target?.closest('[role="menu"], .db-operation-menu, .db-context-menu, [data-db-dialog-id], [aria-modal="true"]')) return
      event.preventDefault()
      event.stopPropagation()
      setQuery('')
      setIndex(0)
      setReplaceOpen(false)
      setReplaceWith('')
      setSearchOpen(false)
      root.current?.querySelector<HTMLElement>(viewMode === 'vertical' ? '.db-vr-fields' : '.db-grid-scroll')?.focus({ preventScroll: true })
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [searchOpen, setSearchOpen, viewMode])
  const [resultSequence, setResultSequence] = useState(0)
  const seenResult = useRef(grid.result)
  if (seenResult.current !== grid.result) {
    seenResult.current = grid.result
    setResultSequence(value => value + 1)
    if (query) setQuery('')
    if (index) setIndex(0)
    setReplaceWith('')
    setReplaceOpen(false)
  }
  // 小写文本索引只在「查找条打开 + 查询非空 + 查找数据 + 大小写不敏感」时惰性构建，
  // 清空查询/关闭查找条/切大小写即随 useMemo 释放，不常驻在结果上（多页签、多窗口不放大内存）。
  const searchIndex = useMemo(
    () => query.trim() && scope === 'data' && !matchCase
      ? buildSearchIndex({ result: grid.result, draftRows: grid.draftRows, changed: grid.changed, primaryKeys: grid.primaryKeys })
      : undefined,
    [query.trim() !== '', scope, matchCase, grid.result, grid.draftRows, grid.changed, grid.primaryKeys],
  )
  const hits = useMemo(() => searchCells({
    result: grid.result,
    draftRows: grid.draftRows,
    changed: grid.changed,
    primaryKeys: grid.primaryKeys,
    query,
    scope,
    matchCase,
    index: searchIndex,
  }), [grid.result, grid.draftRows, grid.changed, grid.primaryKeys, query, scope, matchCase, searchIndex])
  const columns = useMemo(
    () => scope === 'field' ? searchColumns(grid.result.columns, query, matchCase) : [],
    [scope, grid.result.columns, query, matchCase],
  )
  const total = scope === 'field' ? columns.length : hits.length
  const safeIndex = total ? Math.min(index, total - 1) : 0
  const current = query.trim() && scope === 'data' && hits.length ? hits[safeIndex] : undefined
  const currentColumn = scope === 'field' && columns.length ? columns[safeIndex] : undefined
  const hitKey = current ? `${current.row}:${current.col}` : ''
  const locateKey = currentColumn === undefined ? hitKey : `col:${currentColumn}`
  // 查找字段的列头高亮：全部高亮关时只亮当前列；数据范围不传，网格列头渲染保持原样。
  const headerMatches = scope === 'field' && query.trim()
    ? (highlightAll ? columns : currentColumn === undefined ? [] : [currentColumn])
    : undefined

  // 查找改成右上角浮层（v3.5）：不再占一条横带，按钮打开后就近浮出，点外部/Esc 收起。

  
  useEffect(() => {
    // 递进搜索关闭时，键入只更新计数，不抢定位。
    if (!locateKey || !locateArmed.current) return
    let frame = 0
    let cancelled = false
    const vertical = viewMode === 'vertical'
    const reveal = (attempt: number) => {
      if (cancelled) return
      const scroller = root.current?.querySelector<HTMLElement>(vertical ? '.db-vr-fields' : '.db-grid-scroll')
      if (!scroller) return
      if (scope === 'field') {
        // 列头高亮由表头/纵向字段标签渲染；只需保证当前列可见。
        const head = root.current?.querySelector<HTMLElement>(vertical ? `.db-vr-label[data-vr-col="${currentColumn}"]` : `th[data-col="${currentColumn}"]`)
        if (head) revealInScroller(scroller, head.getBoundingClientRect(), {}, vertical ? { vertical: true, horizontal: false } : { vertical: false })
        return
      }
      const [row, col] = locateKey.split(':').map(Number)
      // 纵向视图一次只显示选中行，跨行命中必须先把命中行切为当前行；表格视图仍只滚动不改行选中。
      if (vertical) grid.onSelect({ row, col })
      const cell = root.current?.querySelector<HTMLElement>(vertical ? `.db-vr-row[data-row="${row}"][data-col="${col}"]` : `td[data-row="${row}"][data-col="${col}"]`)
      // 行窗口化：目标行还没进窗口时，网格会在自身布局阶段先滚到该行，等下一帧渲染后再定位。
      if (!cell && attempt < 3) { frame = requestAnimationFrame(() => reveal(attempt + 1)); return }
      if (!cell) return
      // 吸顶表头会盖住滚动口上沿：可视带从表头下沿算起，避免命中被压在表头下。
      const headerHeight = vertical ? 0 : root.current?.querySelector<HTMLElement>('.db-grid thead')?.getBoundingClientRect().height ?? 0
      revealInScroller(scroller, cell.getBoundingClientRect(), { top: headerHeight }, vertical ? { vertical: true, horizontal: false } : undefined)
    }
    reveal(0)
    return () => { cancelled = true; if (frame) cancelAnimationFrame(frame) }
  }, [locateKey, locateTick, scope, currentColumn, viewMode])

  const step = (delta: number) => {
    if (!total) return
    locateArmed.current = true
    setLocateTick(value => value + 1)
    setIndex(value => {
      const base = Math.min(value, total - 1)
      return (base + delta + total) % total
    })
  }
  // 清除 = 只清空查询（焦点留在查找框）；关闭 = 清空并回焦网格（Esc 语义）。
  const clearSearch = () => {
    setQuery('')
    setIndex(0)
  }
  const closeSearch = () => {
    clearSearch()
    setReplaceOpen(false)
    setReplaceWith('')
    setSearchOpen(false)
    root.current?.querySelector<HTMLElement>(viewMode === 'vertical' ? '.db-vr-fields' : '.db-grid-scroll')?.focus({ preventScroll: true })
  }
  const replaceMatchesInVertical = (options: { hits: readonly CellPos[]; needle: string; replacement: string; matchCase: boolean; all: boolean; current?: CellPos }) => {
    if (!grid.onApplyEdits) return { replacedCells: 0, replacedOccurrences: 0, skipped: 0 }
    const index = buildGridCellIndex(grid.result, grid.primaryKeys, new Set(grid.autoIncrement || []))
    const editable = grid.editableColumns ? new Set(grid.editableColumns) : undefined
    const insertable = grid.insertableColumns ? new Set(grid.insertableColumns) : editable
    const deleted = new Set(grid.deletedRows ?? [])
    const plan = planGridReplace({
      ...options,
      valueAt: hit => {
        if (hit.col < 0 || hit.col >= grid.result.columns.length) return null
        if (hit.row < 0) return grid.draftRows[-hit.row - 1]?.values[grid.result.columns[hit.col]] ?? null
        if (hit.row >= grid.result.rows.length) return null
        return gridExistingCellValue(grid.result, index, grid.changed, hit.row, hit.col, grid.result.rows[hit.row]?.[hit.col] ?? null)
      },
      writable: (hit, value) => gridCellWritable({
        result: grid.result, index, deleted, editable, insertable, row: hit.row, col: hit.col, value,
        readOnly: grid.readOnly, allowInsert: grid.allowInsert,
      }),
    })
    if (plan.cells.length) grid.onApplyEdits({ cells: plan.cells, newDrafts: [], source: 'replace' })
    return { replacedCells: plan.cells.length, replacedOccurrences: plan.occurrences, skipped: plan.skipped }
  }
  const applyReplace = (all: boolean) => {
    if (scope !== 'data' || !query.trim()) return
    const result = viewMode === 'vertical'
      ? replaceMatchesInVertical({ hits, needle: query, replacement: replaceWith, matchCase, all, current })
      : gridRef.current?.replaceMatches({ hits, needle: query, replacement: replaceWith, matchCase, all, current })
    if (!result) return
    if (result.replacedCells) {
      const parts = [`已替换 ${result.replacedCells} 格`]
      if (result.replacedOccurrences > result.replacedCells) parts.push(`${result.replacedOccurrences} 处`)
      if (result.skipped) parts.push(`跳过 ${result.skipped} 个不可编辑格`)
      grid.onHint?.(parts.join(' · '))
      if (all) setIndex(0)
      setLocateTick(value => value + 1)
    } else if (result.skipped) {
      grid.onHint?.(all ? `没有可替换的匹配 · 跳过 ${result.skipped} 个不可编辑格` : '当前匹配不可编辑。')
    } else {
      grid.onHint?.('没有可替换的匹配。')
    }
  }

  useEffect(() => {
    const node = root.current
    if (!node) return
    const measure = () => {
      const next = dockMaxHeight(node.clientHeight)
      setMaxHeight(next)
      if (next < DOCK_MIN_HEIGHT) {
        setExpanded(false)
        return
      }
      setHeight(current => pinToMax.current ? next : Math.min(current, Math.max(DOCK_MIN_HEIGHT, next)))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  // 展开走 v1.3 默认高 178（预览条 28 + 分隔条 4 + 详情头 34 + 正文约 112）；拖动上限仍由 dockMaxHeight 动态兜底，不在这里铺满网格。
  const expandDock = () => {
    const ceiling = dockMaxHeight(root.current?.clientHeight || 0)
    if (ceiling < DOCK_MIN_HEIGHT) return false
    pinToMax.current = false
    setMaxHeight(ceiling)
    setHeight(Math.min(DOCK_DEFAULT_HEIGHT, ceiling))
    setExpanded(true)
    return true
  }

  const openDetail = (pos: { row: number; col: number }) => {
    onDetailEdit?.(pos)
    if (!expandDock()) return
    queueMicrotask(() => detail.current?.focusEditor())
  }

  const onExpandedChange = (next: boolean) => {
    if (next) expandDock()
    else setExpanded(false)
  }

  const onResizeStart = () => {
    dragOrigin.current = height
    dragGrid.current = root.current?.clientHeight || 0
    stealPeak.current = 0
    beginSteal()
  }

  const onHeightChange = (desired: number) => {
    const result = applyDockDrag({
      startHeight: dragOrigin.current,
      startGridHeight: dragGrid.current,
      currentGridHeight: root.current?.clientHeight || 0,
      deltaY: desired - dragOrigin.current,
    })
    pinToMax.current = result.pinToMax
    if (result.stealPx > stealPeak.current) {
      stealPeak.current = result.stealPx
      stealEditor(result.stealPx)
    }
    setHeight(Math.round(result.height))
  }

  // 长文本预览：状态、展开全文与下载都收在这一处，详情组件只负责渲染。
  const detailPos = grid.selected && grid.selected.row >= 0 ? grid.selected : undefined
  const detailMeta = detailPos ? grid.result.columnMeta?.[detailPos.col] : undefined
  const detailState = detailPos ? grid.result.cellStates?.find(state => state.row === detailPos.row && state.column === detailPos.col) : undefined
  const oracle = useOracleValue({ context: valueContext, result: grid.result, row: detailPos?.row ?? -1, column: detailPos?.col ?? -1, value: detailValue, meta: detailMeta, state: detailState })
  const replaceAvailable = !!grid.onApplyEdits && (!grid.readOnly || !!grid.allowInsert)
  // 选中文本优先取真实 DOM 选区；没有文本选区但选中了单个单元格时，用该单元格的值兜底。
  const gridSelectedText = (): string => {
    const node = root.current
    if (!node) return ''
    const domText = selectedTextForSearch(node, '.db-cell-detail-viewer, .db-grid-search-popover, .cm-editor, .db-sql-editor')
    if (domText) return domText
    const selected = grid.selected
    if (!selected || selected.col < 0 || selected.col >= grid.result.columns.length) return ''
    if (selected.row < 0) return (grid.draftRows[-selected.row - 1]?.values[grid.result.columns[selected.col]] ?? '').trim()
    if (selected.row >= grid.result.rows.length) return ''
    if (detailPos?.row === selected.row && detailPos?.col === selected.col && detailValue != null) return detailValue.trim()
    const cell = node.querySelector<HTMLElement>(`td.is-cell-selected[data-row="${selected.row}"][data-col="${selected.col}"] .db-cell-text`)
    return (cell?.textContent ?? grid.result.rows[selected.row]?.[selected.col] ?? '').trim()
  }
  const findFromShortcut = (text: string): void => {
    locateArmed.current = true
    if (text && text !== query) {
      setQuery(text)
      setIndex(0)
    }
    setLocateTick(value => value + 1)
  }
  const replaceFromShortcut = (text: string): void => {
    locateArmed.current = true
    if (text && text !== query) {
      setQuery(text)
      setIndex(0)
    }
    setScope('data')
    setReplaceOpen(true)
    setLocateTick(value => value + 1)
  }
  // 宿主可能先注册全局 Ctrl+F；窗口捕获阶段的接管逻辑收在 hook 里，此处只传稳定引用。
  useFindShortcut({ root, searchInput, replaceInput, setSearchOpen, onFindText: findFromShortcut, onOpenReplace: replaceFromShortcut, replaceAvailable, readSelection: gridSelectedText })

  return <div className={`db-query-result-grid${searchOpen ? ' has-search' : ''}`} ref={root}>
    {/* 左下角浮动入口只在网格自管查找时保留（v1.3：SQL 结果的查找入口在底栏左侧）。
        pointerdown 必须就地截住：网格的拖拽选区会 setPointerCapture，否则这次点击被捕获成选格、入口收不到 click。 */}
    {!searchOpen && !onSearchOpenChange && <button type="button" className="db-grid-find-entry" data-db-action="grid-search" aria-label="查找" title="在结果中查找（Ctrl+F）"
      onPointerDown={event => event.stopPropagation()}
      onClick={() => setSearchOpen(true)}>
      <Search size={12} strokeWidth={1.7} aria-hidden="true" />
      <span>查找</span>
      <kbd>Ctrl F</kbd>
    </button>}
    {viewMode === 'vertical'
      ? <VerticalRecordView
        result={grid.result}
        columnFields={metadata?.fields}
        columnComments={grid.columnComments || metadata?.comments}
        readOnly={grid.readOnly}
        allowInsert={grid.allowInsert}
        primaryKeys={grid.primaryKeys}
        changed={grid.changed}
        draftRows={grid.draftRows}
        deletedRows={grid.deletedRows}
        selected={grid.selected}
        editing={grid.editing}
        autoIncrement={grid.autoIncrement}
        editableColumns={grid.editableColumns}
        insertableColumns={grid.insertableColumns}
        columnOrder={columnOrder}
        matches={query.trim() && scope === 'data' && highlightAll ? hits : undefined}
        currentMatch={current}
        headerMatchColumns={headerMatches}
        currentColumn={currentColumn}
        onSelect={grid.onSelect}
        onEditStart={grid.onEditStart}
        onEditBlocked={grid.onEditBlocked}
        onEditCommit={grid.onEditCommit}
        onEditCancel={grid.onEditCancel}
        onEditDirty={grid.onEditDirty}
        onDraftChange={grid.onDraftChange}
        onDetailEdit={openDetail}
        onRowsDelete={onRowsDelete}
        canDeleteRows={canDeleteRows}
        emptyRetry={grid.emptyRetry}
      />
      : <GridCopyShell grid={grid} dialect={grid.result.sqlSource?.dialect || dialect} schema={schema || insert?.schema} table={table || insert?.table} columnTypes={copyTypes} insertColumns={table ? undefined : insert?.columns} insertUnavailable={insertUnavailable} copyExtraMenu={copyExtraMenu} extraMenu={extraMenu} onCopyError={onCopyError} onRowsCopied={onRowsCopied} onDeleteRows={onRowsDelete} canDeleteRows={canDeleteRows} deleteHint={deleteHint}
        columnOrder={columnOrder} pinnedColumns={pinnedColumns} onPinColumns={pinning ? changePinned : undefined} overlay={<GridScrollbars />}>
        <DataGrid ref={gridRef} {...grid} columnFields={metadata?.fields} columnComments={grid.columnComments || metadata?.comments} matches={query.trim() && scope === 'data' && highlightAll ? hits : undefined} currentMatch={current} headerMatchColumns={headerMatches} onDetailEdit={openDetail}
          columnOrder={columnOrder} pinnedColumns={pinnedColumns}
          onColumnUnpin={pinning ? col => { const name = grid.result.columns[col]; if (name) changePinned([name], false) } : undefined} />
      </GridCopyShell>}
    {/* 列表查找条：紧贴网格下缘、详情/底栏上方，独占一行，不覆盖数据。 */}
    {searchOpen && <div className="db-grid-search-popover" role="dialog" aria-label="结果内查找"><GridSearchBar
      query={query}
      index={safeIndex}
      total={query.trim() ? total : 0}
      scope={scope}
      highlightAll={highlightAll}
      progressive={progressive}
      matchCase={matchCase}
      fields={grid.result.columns}
      inputRef={searchInput}
      replaceOpen={replaceOpen}
      replaceWith={replaceWith}
      replaceInputRef={replaceInput}
      replaceAvailable={replaceAvailable}
      onQuery={value => { locateArmed.current = progressive; setQuery(value); setIndex(0) }}
      onPrev={() => step(-1)}
      onNext={() => step(1)}
      onClose={closeSearch}
      onReplaceOpenChange={open => setReplaceOpen(open)}
      onReplaceWithChange={setReplaceWith}
      onReplace={() => applyReplace(false)}
      onReplaceAll={() => applyReplace(true)}
      onScopeChange={value => { locateArmed.current = progressive; setScope(value); setIndex(0); if (value !== 'data') setReplaceOpen(false) }}
      onHighlightAllChange={setHighlightAll}
      onProgressiveChange={setProgressive}
      onMatchCaseChange={value => { locateArmed.current = progressive; setMatchCase(value); setIndex(0) }}
    /></div>}
    {/* 详情位常驻 28px 展开条高度：选中/取消选中不改变网格可视高度，底部行与双击目标不会跳动。 */}
    <div className="db-cell-preview-slot">
      {detailPos ? <CellDetailViewer
      ref={detail}
      column={detailColumn}
      resetKey={detailPos ? `${resultSequence}:${detailPos.row}:${detailPos.col}` : undefined}
      value={detailValue}
      incomplete={detailState ? detailState.status !== 'complete' : false}
      binary={isBinaryCell(grid.result, grid.result.columns.indexOf(detailColumn || ''), detailValue)}
      editable={detailEditable && (detailState?.status ?? 'complete') === 'complete' && !['object','lob','xml'].includes(detailMeta?.kind || '')}
      text={oracle.text}
      scrollLoad={expanded && oracle.visible ? { loading: oracle.loading, loadingAll: oracle.loadingAll, done: oracle.done, canLoad: oracle.canLoad, status: oracle.status, onReachEnd: oracle.loadMore, onLoadAll: oracle.loadAll } : undefined}
      onDownload={expanded && oracle.canDownload ? oracle.download : undefined}
      downloadDisabled={oracle.loading || oracle.downloading}
      extra={expanded && valueContext && detailPos && detailMeta ? <OracleValuePanel context={valueContext} result={grid.result} row={detailPos.row} column={detailPos.col} value={detailValue} meta={detailMeta} state={detailState} writable={!grid.readOnly}/> : undefined}
      onApply={onDetailApply}
      expanded={expanded}
      height={height}
      maxHeight={maxHeight}
      onExpandedChange={onExpandedChange}
      onHeightChange={onHeightChange}
      onResizeStart={onResizeStart}
    /> : <div className="db-cell-preview-bar db-cell-preview-placeholder" aria-hidden="true" />}
    </div>
  </div>
})
