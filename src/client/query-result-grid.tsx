import React, { forwardRef, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { OracleValuePanel, useOracleValue, type OracleValueContext } from './oracle-value-panel.tsx'
import { CellDetailViewer, type CellDetailViewerHandle } from './cell-detail-viewer.tsx'
import { isBinaryCell } from '../shared/cell-value.ts'
import { DataGrid, type CellPos, type DataGridHandle, type DataGridProps } from './data-grid.tsx'
import { GridCopyShell } from './grid-copy/shell.tsx'
import { GridSearchBar } from './grid-search/bar.tsx'
import { searchCells, searchColumns, type SearchScope } from './grid-search/match.ts'
import { revealInScroller } from './grid-search/reveal.ts'
import { useFindShortcut } from './grid-search/use-find-shortcut.ts'
import { useDockSplit } from './dock-split-context.ts'
import { applyDockDrag, dockMaxHeight, DOCK_DEFAULT_HEIGHT, DOCK_MIN_HEIGHT } from './query-detail-layout.ts'
import { useResultColumns, type ResultCatalog } from './sql/result-columns.ts'
import type { Dialect } from '../shared/workbench.ts'

export type QueryResultGridProps = Omit<DataGridProps, 'onDetailEdit'> & {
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
  extraMenu?: React.ReactNode | ((pos: CellPos) => React.ReactNode)
  onCopyError?(message: string): void
}

export const QueryResultGrid = forwardRef<DataGridHandle, QueryResultGridProps>(function QueryResultGrid({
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
  extraMenu,
  onCopyError,
  ...grid
}, forwardedRef) {
  const metadata = useResultColumns(grid.result, catalog, schema && table ? { schema, table } : undefined)
  const insert = metadata?.insert
  const copyTypes = columnTypes || metadata?.types
  useEffect(()=>{
    if (retainOracleRefs) return
    const context=valueContext,result=grid.result
    return()=>{if(!context?.bridge.sourceRequest)return;const groups=new Set<string>();for(const parent of result.cellStates||[])for(const state of [parent,...(parent.nested||[])])if(state.ref&&state.group&&!groups.has(state.group)){groups.add(state.group);void context.bridge.sourceRequest(context.connection,'oracle-value',{operation:'release',ref:state.ref}).catch(()=>{})}}
  },[grid.result,valueContext?.connection.id,valueContext?.connection.generation,retainOracleRefs])
  const root = useRef<HTMLDivElement>(null)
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
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  // 查找条默认常驻；Esc 只临时关闭（Ctrl+F 可再打开），不改 26 高与版面。
  const [searchOpen, setSearchOpen] = useState(true)
  // 查找条件（main-v2 #L921-931 / #L1751）：查找数据、全部高亮、递进搜索默认开，大小写符合默认关。
  const [scope, setScope] = useState<SearchScope>('data')
  const [highlightAll, setHighlightAll] = useState(true)
  const [progressive, setProgressive] = useState(true)
  const [matchCase, setMatchCase] = useState(false)
  // 递进搜索关闭时键入只更新计数：定位要等 Enter / 上下键；locateTick 让单命中也能重定一次。
  const locateArmed = useRef(true)
  const [locateTick, setLocateTick] = useState(0)
  const pendingSearchFocus = useRef(false)
  useEffect(() => {
    if (!searchOpen || !pendingSearchFocus.current) return
    pendingSearchFocus.current = false
    searchInput.current?.focus()
    searchInput.current?.select()
  }, [searchOpen])
  const [slot, setSlot] = useState<HTMLElement | null>(null)
  const [resultSequence, setResultSequence] = useState(0)
  const seenResult = useRef(grid.result)
  if (seenResult.current !== grid.result) {
    seenResult.current = grid.result
    setResultSequence(value => value + 1)
    if (query) setQuery('')
    if (index) setIndex(0)
  }
  const hits = useMemo(() => searchCells({
    result: grid.result,
    draftRows: grid.draftRows,
    changed: grid.changed,
    primaryKeys: grid.primaryKeys,
    query,
    scope,
    matchCase,
  }), [grid.result, grid.draftRows, grid.changed, grid.primaryKeys, query, scope, matchCase])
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

  // 查找条落在网格底边之下（设计稿：表格 → 查找条 26 → 详情预览条 → 页脚），不再占用结果页脚。
  const searchSlotRef = useCallback((node: HTMLDivElement | null) => setSlot(node), [])

  // 宿主可能先注册全局 Ctrl+F；窗口捕获阶段的接管逻辑收在 hook 里，此处只传稳定引用。
  useFindShortcut({ root, searchInput, pendingSearchFocus, setSearchOpen })

  useEffect(() => {
    // 递进搜索关闭时，键入只更新计数，不抢定位。
    if (!locateKey || !locateArmed.current) return
    let frame = 0
    let cancelled = false
    const reveal = (attempt: number) => {
      if (cancelled) return
      const scroller = root.current?.querySelector<HTMLElement>('.db-grid-scroll')
      if (!scroller) return
      if (scope === 'field') {
        // 列头高亮由 headerMatchColumns 交给网格渲染；表头吸顶不动，只需保证当前列横向可见。
        const head = root.current?.querySelector<HTMLElement>(`th[data-col="${currentColumn}"]`)
        if (head) revealInScroller(scroller, head.getBoundingClientRect(), {}, { vertical: false })
        return
      }
      const [row, col] = locateKey.split(':').map(Number)
      // 查找是只读操作：只把命中格滚进可视区，绝不改用户已有的行选中。
      const cell = root.current?.querySelector<HTMLElement>(`td[data-row="${row}"][data-col="${col}"]`)
      // 行窗口化：目标行还没进窗口时，网格会在自身布局阶段先滚到该行，等下一帧渲染后再定位。
      if (!cell && attempt < 3) { frame = requestAnimationFrame(() => reveal(attempt + 1)); return }
      if (!cell) return
      // 吸顶表头会盖住滚动口上沿：可视带从表头下沿算起，避免命中被压在表头下。
      const headerHeight = root.current?.querySelector<HTMLElement>('.db-grid thead')?.getBoundingClientRect().height ?? 0
      revealInScroller(scroller, cell.getBoundingClientRect(), { top: headerHeight })
    }
    reveal(0)
    return () => { cancelled = true; if (frame) cancelAnimationFrame(frame) }
  }, [locateKey, locateTick, scope, currentColumn])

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
    setSearchOpen(false)
    root.current?.querySelector<HTMLElement>('.db-grid-scroll')?.focus({ preventScroll: true })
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

  // 展开走设计稿默认高 154（内容 150 + 分隔缝 4，D29）：拖动上限仍由 dockMaxHeight 动态兜底，不在这里铺满网格。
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

  return <div className="db-query-result-grid" ref={root}>
    {/* Esc 关闭时整条卸载（槽位此时 :empty 自动收起），Ctrl+F 重新挂载并聚焦。 */}
    {searchOpen && slot && createPortal(<GridSearchBar
      query={query}
      index={safeIndex}
      total={query.trim() ? total : 0}
      scope={scope}
      highlightAll={highlightAll}
      progressive={progressive}
      matchCase={matchCase}
      fields={grid.result.columns}
      inputRef={searchInput}
      onQuery={value => { locateArmed.current = progressive; setQuery(value); setIndex(0) }}
      onPrev={() => step(-1)}
      onNext={() => step(1)}
      onClose={closeSearch}
      onScopeChange={value => { locateArmed.current = progressive; setScope(value); setIndex(0) }}
      onHighlightAllChange={setHighlightAll}
      onProgressiveChange={setProgressive}
      onMatchCaseChange={value => { locateArmed.current = progressive; setMatchCase(value); setIndex(0) }}
    />, slot)}
    <GridCopyShell grid={grid} dialect={grid.result.sqlSource?.dialect || dialect} schema={schema || insert?.schema} table={table || insert?.table} columnTypes={copyTypes} insertColumns={table ? undefined : insert?.columns} insertUnavailable={insertUnavailable} extraMenu={extraMenu} onCopyError={onCopyError}>
      <DataGrid ref={forwardedRef} {...grid} columnComments={grid.columnComments || metadata?.comments} matches={query.trim() && scope === 'data' && highlightAll ? hits : undefined} currentMatch={current} headerMatchColumns={headerMatches} onDetailEdit={openDetail} />
    </GridCopyShell>
    <div className="db-query-result-search-slot" ref={searchSlotRef} />
    <CellDetailViewer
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
    />
  </div>
})
