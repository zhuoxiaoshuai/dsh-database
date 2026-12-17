import { rowKey as gridRowKey, editingSeedValue } from './editable-grid-state.ts'
import { useLiveCallbacks, sameDisplayProps } from './workspace/parts/hooks/live-render.ts'
import { useColumnResize, COLUMN_RESIZE_MAX_WIDTH } from './workspace/parts/hooks/use-column-resize.ts'
import React, { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Pin } from 'lucide-react'
import type { Result } from '../shared/workbench.ts'
import { formatGridCell, formatGridCellDetail, isBinaryCell, isBinaryPlaceholder, isLongCell } from '../shared/cell-value.ts'
import { selectionContains, type CellPos, type GridSelection } from './grid-copy/selection.ts'

export { isBinaryCell }

export type { CellPos } from './grid-copy/selection.ts'

/** 单元格 title 上限：只在显示值被截断时挂 title，且避免把超大原文整段挂到 DOM 属性上。 */
const CELL_TITLE_LIMIT = 2000

// 结果网格列宽刻度：与既有 CSS 的 36px 行号列、88px 列宽下限保持一致，避免出现第二套尺寸。
const GRID_ROW_NUMBER_WIDTH = 36
const GRID_COL_MIN_WIDTH = 88
/**
 * 初始化自适应的单列上限：12px 等宽字体下约 44 个半角字符，足以容纳日期、ID 与常见短文本。
 * 该上限只约束「初始化按内容测宽」，不约束手动拖拽（拖拽上限另见 use-column-resize）；
 * 超出上限的完整值仍可进字段详情查看。
 */
const GRID_COL_MAX_WIDTH = 320
/** 内容采样行数：长结果只按前 50 行估算，避免大结果集逐行测量拖慢首屏。 */
const GRID_COL_SAMPLE_ROWS = 50
/** 列宽兜底值：尚未完成内容测量时沿用原有 160px 口径。 */
const GRID_COL_DEFAULT_WIDTH = 160
const GRID_CELL_PADDING_X = 16 // th/td 左右各 8px（设计 main-v2 L235/L238）
const GRID_COL_SORT_WIDTH = 24
const GRID_COL_HEAD_GAP = 4
const GRID_COL_WIDTH_SLACK = 2
/** 置顶列在列头多出一个 16px 图标键（+4px 间隙）：测宽时按列预留，字段名不会被挤成省略号。 */
const GRID_COL_PIN_WIDTH = 16
const GRID_COL_PIN_GAP = 4
/**
 * 大结果只渲染视口附近的行：500×20 的全表在页签切换时要做一次整表样式重算与布局（实测约 100ms），
 * 窗口化后只排可视区，切页签不再卡顿。阈值以下保持全量渲染，避免小结果引入额外状态。
 */
const VIRTUAL_ROW_THRESHOLD = 120
const VIRTUAL_OVERSCAN = 10
const VIRTUAL_INITIAL_ROWS = 24
/** 与 CSS --db-row-height 同源，读取失败时兜底。 */
const ROW_HEIGHT_FALLBACK = 23

export type DataGridHandle = {
  getScroll(): { top: number; left: number }
  setScroll(pos: { top: number; left: number }): void
}

export type DataGridProps = {
  columnComments?: readonly (string | undefined)[]
  result: Result
  readOnly?: boolean
  allowInsert?: boolean
  primaryKeys: string[]
  changed: Record<string, Record<string, string | null>>
  draftRows: { id: string; values: Record<string, string | null> }[]
  selected?: CellPos
  editing?: CellPos
  sortField?: string
  sortOrder?: 'ASC' | 'DESC' | null
  autoIncrement?: string[]
  editableColumns?: string[]
  insertableColumns?: string[]
  onSelect(pos: CellPos): void
  onEditStart(pos: CellPos): void
  /** 双击被拦截时的可见反馈：reason 为空表示由调用方给出具体原因（权限、维护模式等）。 */
  onEditBlocked?(pos: CellPos, reason?: string): void
  onEditCommit(pos: CellPos, value: string | null): void
  onEditCancel(): void
  /** 编辑框内是否已有改动：让页脚的保存/撤销在输入过程中就能点，不必先点出单元格再点按钮。 */
  onEditDirty?(dirty: boolean): void
  onRowSelect(row: number): void
  onContext?(event: React.MouseEvent, pos: CellPos): void
  onSort?(column: string): void
  onDraftChange?(id: string, column: string, value: string | null): void
  onDetailEdit?(pos: CellPos): void
  selection?: GridSelection
  onColumnSelect?(event: React.MouseEvent, col: number): void
  onColumnContext?(event: React.MouseEvent, col: number): void
  matches?: CellPos[]
  currentMatch?: CellPos
  /** 「查找字段」命中的列下标：只给这些列头加独立高亮类，与单元格命中区分；不传则列头渲染不变。 */
  headerMatchColumns?: readonly number[]
  /** 显示顺序（显示位 → 原始列下标）：只换渲染顺序，`data-col` 与全部数据坐标仍是原始下标。 */
  columnOrder?: readonly number[]
  /** 已置顶列的原始下标：只用于列头标记与表头宽度预留。 */
  pinnedColumns?: readonly number[]
  onColumnUnpin?(col: number): void
  /** 0 行空态的“重新执行”入口：由结果区传入，复用调用方既有的重跑能力。 */
  emptyRetry?(): void
}

export const DataGrid = forwardRef<DataGridHandle, DataGridProps>(function DataGrid(props, ref) {
  return <GridContents {...useLiveCallbacks(props)} ref={ref} />
})

const GridContents = memo(forwardRef<DataGridHandle, DataGridProps>(function GridContents({
  result, columnComments, readOnly, allowInsert, primaryKeys, changed, draftRows, selected, editing, sortField, sortOrder, autoIncrement, editableColumns, insertableColumns, onSelect, onEditStart, onEditBlocked = () => {}, onEditCommit, onEditCancel, onEditDirty = () => {}, onRowSelect, onContext = () => {}, onSort, onDraftChange, onDetailEdit, selection, onColumnSelect, onColumnContext, matches, currentMatch, headerMatchColumns, columnOrder, pinnedColumns, onColumnUnpin, emptyRetry,
}, ref) {
  const inputRef = useRef<HTMLInputElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const dirtyRef = useRef(false)
  // 上报函数在渲染期换新引用也无妨：这里只存 ref，避免把它写进 effect 依赖。
  const notifyDirty = useRef(onEditDirty)
  notifyDirty.current = onEditDirty
  const [draft, setDraft] = useState('')
  const identity = useMemo(() => new Set(autoIncrement || []), [autoIncrement])
  const editable = useMemo(() => editableColumns ? new Set(editableColumns) : undefined, [editableColumns])
  const insertable = useMemo(() => insertableColumns ? new Set(insertableColumns) : editable, [insertableColumns, editable])
  const canEditExisting = !readOnly
  const canEditDraft = allowInsert ?? !readOnly
  // 列置顶：只换渲染顺序；`data-col`、选中、编辑、查找、详情仍全部用原始列下标，因此没有第二套坐标。
  const order = useMemo(
    () => columnOrder && columnOrder.length === result.columns.length ? columnOrder : result.columns.map((_, index) => index),
    [columnOrder, result.columns],
  )
  const pinnedSet = useMemo(() => new Set(pinnedColumns ?? []), [pinnedColumns])
  useImperativeHandle(ref, () => ({
    getScroll: () => ({ top: rootRef.current?.scrollTop ?? 0, left: rootRef.current?.scrollLeft ?? 0 }),
    setScroll: pos => {
      if (!rootRef.current) return
      rootRef.current.scrollTop = pos.top
      rootRef.current.scrollLeft = pos.left
    },
  }))
  const tableRef = useRef<HTMLTableElement>(null)
  const colRefs = useRef<(HTMLTableColElement | null)[]>([])
  const [columnWidths, setColumnWidths] = useState<number[] | null>(null)
  const [measuredWidths, setMeasuredWidths] = useState<number[] | null>(null)
  const measuredResult = useRef<Result | null>(null)
  const measuredColumns = useRef('')
  // 行窗口化：只渲染视口附近的数据行，上下用 spacer 行占位保持滚动条总高度。
  const virtual = result.rows.length > VIRTUAL_ROW_THRESHOLD
  const rowHeight = useRef(ROW_HEIGHT_FALLBACK)
  const scrollFrame = useRef(0)
  const [virtualWindow, setVirtualWindow] = useState<{ result: Result; start: number; end: number } | null>(null)
  // 首帧就窗口化：容器已挂载时按可见高度估算，未挂载（首帧）用固定行数兜底，随后由布局测量修正。
  const initialVisibleRows = Math.max(VIRTUAL_INITIAL_ROWS, Math.ceil((rootRef.current?.clientHeight || 0) / rowHeight.current) + VIRTUAL_OVERSCAN * 2)
  const visibleRange = virtual
    ? (virtualWindow && virtualWindow.result === result ? virtualWindow : { start: 0, end: Math.min(result.rows.length, initialVisibleRows) })
    : { start: 0, end: result.rows.length }
  const measureWindow = useCallback(() => {
    const node = rootRef.current
    if (!node || !virtual) return
    const height = node.clientHeight
    if (height <= 0) return
    const size = rowHeight.current
    const start = Math.max(0, Math.floor(node.scrollTop / size) - VIRTUAL_OVERSCAN)
    const end = Math.min(result.rows.length, Math.ceil((node.scrollTop + height) / size) + VIRTUAL_OVERSCAN)
    setVirtualWindow(previous => previous && previous.result === result && previous.start === start && previous.end === end
      ? previous : { result, start, end })
  }, [virtual, result])
  useLayoutEffect(() => {
    const node = rootRef.current
    if (node) {
      const size = Number.parseFloat(getComputedStyle(node).getPropertyValue('--db-row-height'))
      if (Number.isFinite(size) && size > 0) rowHeight.current = size
    }
    if (!virtual) { setVirtualWindow(null); return }
    measureWindow()
    if (!node) return
    const onScroll = () => {
      if (scrollFrame.current) return
      scrollFrame.current = requestAnimationFrame(() => { scrollFrame.current = 0; measureWindow() })
    }
    node.addEventListener('scroll', onScroll, { passive: true })
    const observer = new ResizeObserver(measureWindow)
    observer.observe(node)
    return () => {
      node.removeEventListener('scroll', onScroll)
      observer.disconnect()
      if (scrollFrame.current) cancelAnimationFrame(scrollFrame.current)
      scrollFrame.current = 0
    }
  }, [virtual, measureWindow])
  // 查找命中、编辑或选中落在窗口外时先把目标行滚进视口，窗口随后由滚动事件重算。
  // 依赖只到目标行本身：用户手动滚动导致窗口变化时不得把视口拽回已选行。
  const focusRow = currentMatch?.row ?? editing?.row ?? selected?.row
  useLayoutEffect(() => {
    const node = rootRef.current
    if (!virtual || !node || focusRow === undefined || focusRow < 0) return
    if (focusRow >= visibleRange.start && focusRow < visibleRange.end) return
    const size = rowHeight.current
    node.scrollTop = focusRow < visibleRange.start ? focusRow * size : Math.max(0, (focusRow + 1) * size - node.clientHeight)
  }, [virtual, focusRow])
  // 列宽只按内容测一次：同一批结果内保留用户拖拽后的宽度，换结果时才重新自适应。
  useLayoutEffect(() => {
    const columnKey = JSON.stringify([result.columns, columnComments, Boolean(onSort), [...pinnedSet]])
    if (measuredResult.current === result && measuredColumns.current === columnKey) return
    measuredResult.current = result
    measuredColumns.current = columnKey
    setMeasuredWidths(measureGridWidths(tableRef.current, result, columnComments, Boolean(onSort), pinnedSet))
    setColumnWidths(null)
  }, [result, columnComments, onSort, pinnedSet])
  // 初始列宽 = 内容实测宽（已夹在 [GRID_COL_MIN_WIDTH, GRID_COL_MAX_WIDTH]）；
  // 字段多到一屏放不下时保持自适应宽度、由网格横向滚动承接，不再把所有列压成不可读的窄条。
  const defaultWidths = useMemo(
    () => measuredWidths && measuredWidths.length === result.columns.length
      ? measuredWidths
      : result.columns.map(() => GRID_COL_DEFAULT_WIDTH),
    [measuredWidths, result.columns.length],
  )
  const effectiveWidths = columnWidths && columnWidths.length === result.columns.length ? columnWidths : defaultWidths
  const tableWidth = GRID_ROW_NUMBER_WIDTH + effectiveWidths.reduce((sum, width) => sum + width, 0)
  // 列宽拖拽全站共用一套实现：只改目标列，表宽 = 行号列 + 各列宽之和。
  const resize = useColumnResize({
    widths: effectiveWidths,
    defaults: defaultWidths,
    // 列宽下限固定为设计值：字段多时自适应列宽保留下限、允许整表横向滚动，拖动不再把列压到更窄。
    minWidth: () => GRID_COL_MIN_WIDTH,
    maxWidth: () => COLUMN_RESIZE_MAX_WIDTH,
    onChange: setColumnWidths,
    leadingWidth: GRID_ROW_NUMBER_WIDTH,
    tableRef,
    colRefs,
  })
  useEffect(() => {
    if (!editing) return
    // 再次双击同一单元格时，输入框必须回填「未保存的改值」，否则会显示数据库原值，让用户误以为上次修改丢了。
    setDraft(editingSeedValue({ result, keys: primaryKeys, changed, drafts: draftRows, pos: editing }))
    dirtyRef.current = false
    notifyDirty.current(false)
    // 进入编辑即全选（设计 ui-redesign-spec-v2 L785「输入框获焦并全选」）：直接覆盖原值，不必先删。
    queueMicrotask(() => {
      const input = inputRef.current
      if (!input) return
      input.focus({ preventScroll: true })
      input.select()
    })
  }, [editing, result, draftRows, changed])
  // 每格每轮都要用的查询数据一次算好：行键（主键 JSON 序列化）、列名→原始列下标、未完整读取的单元格集合、
  // 逐列静态锁定标记与二进制列集合。滚动/拖选/查找触发的重渲染只做 O(1) 查表，不再每格扫 cellStates。
  const gridIndex = useMemo(() => {
    const columns = result.columns
    const colIndexOf = new Map<string, number>()
    columns.forEach((column, index) => { if (!colIndexOf.has(column)) colIndexOf.set(column, index) })
    const rowKeys = result.rows.map((row, index) => gridRowKey(result, primaryKeys, row, index))
    const incomplete = new Set<string>()
    for (const state of result.cellStates ?? []) {
      if (state.status !== 'complete') incomplete.add(`${state.row}:${state.column}`)
    }
    const notWritable = columns.map((_, index) => result.columnMeta?.[index]?.capabilities?.writable === false)
    const complexKind = columns.map((_, index) => ['object', 'lob', 'xml'].includes(result.columnMeta?.[index]?.kind || ''))
    const identityColumn = columns.map(column => identity.has(column))
    const binaryIndices = Array.isArray(result.binaryColumns) ? new Set(result.binaryColumns) : null
    return { colIndexOf, rowKeys, incomplete, notWritable, complexKind, identityColumn, binaryIndices }
  }, [result, primaryKeys, identity])
  const columnOf = (column: string) => gridIndex.colIndexOf.get(column) ?? -1
  const isBinaryValue = (index: number, value: string | null) => gridIndex.binaryIndices ? gridIndex.binaryIndices.has(index) : isBinaryPlaceholder(value)
  const display = (row: number, col: number, value: string | null) => {
    const key = gridIndex.rowKeys[row]
    if (!key) return value
    const overlay = changed[key]
    if (overlay && Object.prototype.hasOwnProperty.call(overlay, result.columns[col])) return overlay[result.columns[col]]
    return value
  }
  const lockedCell = (column: string, value: string | null, row: number, draft = false) => {
    const index = columnOf(column)
    if (gridIndex.notWritable[index]) return true
    if (!draft && gridIndex.incomplete.has(`${row}:${index}`)) return true
    if (gridIndex.complexKind[index]) return true
    if (gridIndex.identityColumn[index]) return true
    const allowed = draft ? insertable : editable
    if (allowed && !allowed.has(column)) return true
    return isBinaryValue(index, value)
  }
  /** 锁定原因：所有拦截路径都必须能说清“为什么不能改”，供调用方展示可见反馈。 */
  const lockedReason = (column: string, value: string | null, row: number, draft = false) => {
    const index = columnOf(column)
    if (gridIndex.notWritable[index]) return '该字段不可编辑。'
    if (!draft && gridIndex.incomplete.has(`${row}:${index}`)) return '该单元格内容尚未完整读取，暂不可编辑。'
    if (gridIndex.complexKind[index]) return '复杂类型字段请在字段详情中查看。'
    if (gridIndex.identityColumn[index]) return '自增列或生成列不可修改。'
    const allowed = draft ? insertable : editable
    if (allowed && !allowed.has(column)) return '该字段不在当前维护能力范围内。'
    if (isBinaryValue(index, value)) return '二进制字段只支持查看。'
    return ''
  }
  const startEdit = (pos: CellPos, writable: boolean, value: string | null) => {
    if (!writable) { onEditBlocked(pos); return }
    const reason = lockedReason(result.columns[pos.col], value, pos.row, pos.row < 0)
    if (reason) { onEditBlocked(pos, reason); return }
    if (isLongCell(value)) { onSelect(pos); onDetailEdit?.(pos); return }
    onEditStart(pos)
  }
  // F2 进入编辑：与双击共用同一条取值与拦截链（只读、锁定列、长文本都走 startEdit）。
  // 键位无设计出处，属实现不变式，已在 deviations D54 登记。
  const beginEditAt = (pos: CellPos) => {
    if (pos.col < 0 || pos.col >= result.columns.length) return
    if (pos.row < 0) {
      const row = draftRows[-pos.row - 1]
      if (!row) return
      startEdit(pos, canEditDraft, row.values[result.columns[pos.col]] ?? null)
      return
    }
    if (pos.row >= result.rows.length) return
    startEdit(pos, canEditExisting, display(pos.row, pos.col, result.rows[pos.row]?.[pos.col] ?? null))
  }
  /** 结束编辑并清掉「编辑中有改动」的上报：保存/撤销按钮不能靠用户先点出单元格才亮。 */
  const endEdit = () => {
    dirtyRef.current = false
    notifyDirty.current(false)
    onEditCancel()
  }
  const commitExisting = (pos: CellPos) => {
    if (!dirtyRef.current) { endEdit(); return }
    dirtyRef.current = false
    notifyDirty.current(false)
    onEditCommit(pos, draft)
  }
  const commitDraft = (id: string, column: string) => {
    if (!dirtyRef.current) { endEdit(); return }
    dirtyRef.current = false
    notifyDirty.current(false)
    onDraftChange?.(id, column, draft)
    onEditCancel()
  }
  // 命中集合按 matches 缓存：窗口化后滚动会频繁重渲染，避免每帧重建上万个字符串键。
  const matchSet = useMemo(() => new Set((matches ?? []).map(hit => `${hit.row}:${hit.col}`)), [matches])
  // 「查找字段」的列头高亮单独一套类名：不传时 headerMatchSet 为 undefined，列头输出与改动前逐字一致。
  const headerMatchSet = headerMatchColumns ? new Set(headerMatchColumns) : undefined
  const matchClass = (row: number, col: number) => {
    if (currentMatch?.row === row && currentMatch.col === col) return 'is-cell-match is-cell-match-current'
    return matchSet.has(`${row}:${col}`) ? 'is-cell-match' : ''
  }
  const renderText = (value: string | null, text?: string) => {
    if (value === null) return <em className="db-null">NULL</em>
    if (value === '') return <em className="db-null">""</em>
    return <span className="db-cell-text">{text ?? formatGridCell(value)}</span>
  }
  // 单元格 title 按「视觉上是否真被省略」挂载，而不是按字符数阈值：
  // 88px 列宽下十几个汉字就会被 ellipsis 截断，按长度判会漏掉大量视觉截断的单元格，
  // 这些格子因此完全没有全文入口。这里量 .db-cell-text 的 scrollWidth，只有溢出才写完整原文。
  useLayoutEffect(() => {
    const table = tableRef.current
    if (!table) return
    const cells = table.querySelectorAll<HTMLTableCellElement>('tbody td[data-row][data-col]')
    // 两段式：第一遍只读几何（数据层已截断的格子不再量宽），算出每格 title；
    // 第二遍统一写属性，读写不交替，避免逐格强制同步布局。
    const titles: string[] = new Array(cells.length)
    for (let i = 0; i < cells.length; i++) {
      const td = cells[i]
      const text = td.firstElementChild
      const clipped = text instanceof HTMLElement && text.classList.contains('db-cell-text') && text.scrollWidth > text.clientWidth + 1
      // 数据层截断（80 字 + 省略号）也算「显示值不完整」：列被拖宽后视觉不再溢出，
      // 若不看这个标记，这类格子会既无全文入口、又逃过 title 判据。
      const truncated = clipped || td.dataset.truncated === 'true'
      const row = Number(td.dataset.row)
      const col = Number(td.dataset.col)
      const value = truncated
        ? row < 0
          ? draftRows[-row - 1]?.values[result.columns[col]] ?? null
          : display(row, col, result.rows[row]?.[col] ?? null)
        : null
      // 二进制原值不能整段挂到 DOM 属性上，只能走字段详情查看。
      const full = truncated && value != null && !isBinaryValue(col, value)
        ? value.length > CELL_TITLE_LIMIT ? `${value.slice(0, CELL_TITLE_LIMIT)}…` : value
        : ''
      titles[i] = [full, td.dataset.editable === 'true' ? '双击编辑' : ''].filter(Boolean).join(' · ')
    }
    for (let i = 0; i < cells.length; i++) {
      const title = titles[i]
      if (title) cells[i].title = title
      else cells[i].removeAttribute('title')
    }
    // 只在影响截断的输入变化时重扫：否则每次按键渲染都要对 400 个格做一次强制布局测量。
    // 窗口化后还会随可视窗口变化重扫，保证新进视口的行同样有 title。
  }, [result, effectiveWidths, changed, draftRows, editing, visibleRange.start, visibleRange.end])
  return <div className="db-grid-scroll" tabIndex={0} ref={rootRef}
    onKeyDown={event => {
      // 只在网格自身接键：不注册 window 监听，避免与宿主快捷键抢事件；编辑中按 F2 不重入。
      if (event.key !== 'F2' || editing || !selected) return
      event.preventDefault()
      event.stopPropagation()
      beginEditAt(selected)
    }}>
    <table className={`db-grid db-data-grid${resize.resizingIndex === null ? '' : ' is-column-resizing'}`} ref={tableRef} style={{ width: tableWidth, minWidth: 0 }}>
      <colgroup>
        <col style={{ width: GRID_ROW_NUMBER_WIDTH }} />
        {order.map(col => <col key={col} ref={node => { colRefs.current[col] = node }} style={{ width: effectiveWidths[col] }} />)}
      </colgroup>
      <thead><tr>
      {/* 序号列表头：右键等同「选中整表」——整行级复制一律从这个入口发起。 */}
      <th className="db-row-number" onContextMenu={event => { event.preventDefault(); onContext(event, { row: 0, col: -2 }) }}>#</th>
      {order.map(col => {
        const column = result.columns[col]
        const picked = selection?.kind === 'columns' && selection.columns.includes(col)
        return <th key={col} data-col={col} data-has-comment={columnComments?.[col] ? 'true' : undefined} className={[picked ? 'is-column-selected' : '', headerMatchSet?.has(col) ? 'is-column-header-match' : '', pinnedSet.has(col) ? 'is-column-pinned' : ''].filter(Boolean).join(' ')}
          aria-sort={sortField === column && sortOrder ? (sortOrder === 'ASC' ? 'ascending' : 'descending') : undefined}
          onContextMenu={event => { event.preventDefault(); onColumnContext?.(event, col) }}>
          <div className="db-grid-column-head">
            {/* 置顶标记：位置在字段名左侧，点一下即取消置顶；按下不冒泡，避免顺手起一个列选区拖拽。 */}
            {pinnedSet.has(col) && onColumnUnpin && <button type="button" className="db-grid-column-pin" aria-label={`取消置顶 ${column}`} title={`已置顶，点击取消置顶 ${column}`} onClick={event => { event.stopPropagation(); onColumnUnpin(col) }} onPointerDown={event => event.stopPropagation()}><Pin size={12} strokeWidth={1.8} aria-hidden="true" /></button>}
            <button type="button" className="db-grid-column-select" aria-label={`选中列 ${column}`} aria-pressed={picked} onClick={event => onColumnSelect?.(event, col)}><span className="db-grid-column-label" title={column}>{column}</span>
              {columnComments?.[col] && <small className="db-grid-column-comment" title={columnComments[col]}>{columnComments[col]}</small>}
            </button>
            {onSort && <button type="button" className="db-grid-column-sort" disabled={result.columnMeta?.[col]?.capabilities?.sortable===false} aria-label={`排序 ${column}`} title={`排序 ${column}`} onClick={event => { event.stopPropagation(); onSort(column) }}>{sortField === column && sortOrder ? (sortOrder === 'ASC' ? '↑' : '↓') : '↕'}</button>}
          </div>
          {/* 列宽把手：7px 热区 + hover/拖拽时 2px 指示线，样式与对象列表共用。 */}
          <span className={resize.resizingIndex === col ? 'db-object-column-resizer is-resizing' : 'db-object-column-resizer'} role="separator" aria-orientation="vertical"
            aria-label={`调整 ${column} 列宽`} title="拖动调整列宽，双击恢复自适应"
            onPointerDown={event => resize.beginResize(event, col)}
            onDoubleClick={event => { event.stopPropagation(); resize.resetColumn(col) }} />
        </th>
      })}
    </tr></thead><tbody>
      {draftRows.map((row, i) => {
        const r = -(i + 1)
        return <tr key={row.id} className="db-draft-row">
          <td className="db-row-number" data-row={r} onContextMenu={event => { event.preventDefault(); onContext(event, { row: r, col: -1 }) }}>NEW</td>
          {order.map(c => {
            const column = result.columns[c]
            const cellValue = row.values[column] ?? null
            const cellShown = cellValue == null ? undefined : formatGridCellDetail(cellValue)
            const isEdit = editing?.row === r && editing?.col === c
            return <td key={column} data-row={r} data-col={c} data-editable={canEditDraft ? 'true' : undefined} data-truncated={cellShown?.truncated ? 'true' : undefined} className={[cellClass(selected?.row === r && selected?.col === c, true, selectionContains(selection, { row: r, col: c }, draftRows.length, result.rows.length)), matchClass(r, c)].filter(Boolean).join(' ')}
              onClick={() => onSelect({ row: r, col: c })}
              onDoubleClick={() => startEdit({ row: r, col: c }, canEditDraft, cellValue)}
              onContextMenu={event => { event.preventDefault(); onSelect({ row: r, col: c }); onContext(event, { row: r, col: c }) }}>
              {isEdit ? <input ref={inputRef} className="db-cell-editor" aria-label={`编辑 ${column}`} value={draft} onChange={e => { if (!dirtyRef.current) { dirtyRef.current = true; notifyDirty.current(true) } setDraft(e.target.value) }}
                onBlur={() => commitDraft(row.id, column)}
                onKeyDown={e => { if (e.key === 'Enter') commitDraft(row.id, column); if (e.key === 'Escape') endEdit() }} />
                : Object.hasOwn(row.values, column) ? renderText(cellValue, cellShown?.text) : <span className="db-muted">默认值</span>}
            </td>
          })}
        </tr>
      })}
      {/* 窗口化：上下 spacer 行撑出真实滚动高度，只渲染视口附近的行。 */}
      {visibleRange.start > 0 && <tr className="db-grid-spacer" aria-hidden="true"><td colSpan={result.columns.length + 1} style={{ height: visibleRange.start * rowHeight.current }} /></tr>}
      {result.rows.slice(visibleRange.start, visibleRange.end).map((row, offset) => {
        const r = visibleRange.start + offset
        return <tr key={r} className={selected?.row === r ? 'is-active' : ''}>
        <td className="db-row-number" data-row={r} onContextMenu={event => { event.preventDefault(); onContext(event, { row: r, col: -1 }) }}><button aria-label={`选中第 ${r + 1} 行`} onClick={() => onRowSelect(r)}>{r + 1}</button></td>
        {order.map(c => {
          const value = row[c] ?? null
          const displayed = display(r, c, value)
          const dirty = displayed !== value
          const isEdit = editing?.row === r && editing?.col === c
          const isSel = selected?.row === r && selected?.col === c
          const locked = lockedCell(result.columns[c], displayed, r)
          const editable = canEditExisting && !locked
          const shownCell = displayed == null ? undefined : formatGridCellDetail(displayed)
          return <td key={c} data-row={r} data-col={c} data-editable={editable ? 'true' : undefined} data-truncated={shownCell?.truncated ? 'true' : undefined} className={[cellClass(isSel, dirty, selectionContains(selection, { row: r, col: c }, draftRows.length, result.rows.length)), matchClass(r, c)].filter(Boolean).join(' ')}
            onClick={() => onSelect({ row: r, col: c })}
            onDoubleClick={() => startEdit({ row: r, col: c }, canEditExisting, displayed)}
            onContextMenu={event => { event.preventDefault(); onSelect({ row: r, col: c }); onContext(event, { row: r, col: c }) }}>
            {isEdit && !locked ? <input ref={inputRef} className="db-cell-editor" aria-label={`编辑 ${result.columns[c]}`} value={draft} onChange={e => { if (!dirtyRef.current) { dirtyRef.current = true; notifyDirty.current(true) } setDraft(e.target.value) }}
              onBlur={() => commitExisting({ row: r, col: c })}
              onKeyDown={e => { if (e.key === 'Enter') commitExisting({ row: r, col: c }); if (e.key === 'Escape') endEdit() }} />
              : renderText(displayed, shownCell?.text)}
          </td>
        })}
      </tr>})}
      {visibleRange.end < result.rows.length && <tr className="db-grid-spacer" aria-hidden="true"><td colSpan={result.columns.length + 1} style={{ height: (result.rows.length - visibleRange.end) * rowHeight.current }} /></tr>}
    </tbody></table>
    {/* 0 行空态：列头保留，提示居中弱化；sticky 保证横向滚动时仍停在可视区左侧。 */}
    {!result.rows.length && !draftRows.length && <div className="db-grid-empty">
      <p className="db-info-note">没有返回行。</p>
      {emptyRetry && <button type="button" className="db-grid-empty-retry" title="重新执行当前语句" onClick={emptyRetry}>重新执行</button>}
    </div>}
  </div>
}), sameDisplayProps)

// 一个状态只有一处来源：有焦点的格只出 is-cell-selected（实底反白），
// 其余被框选的格才出 is-cell-range（55% 描边）。两者同时出现会让后加载的描边规则盖掉选中态。
function cellClass(selected: boolean, dirty: boolean, ranged: boolean): string {
  return [selected ? 'is-cell-selected' : ranged ? 'is-cell-range' : '', dirty ? 'is-cell-changed' : ''].filter(Boolean).join(' ')
}

/**
 * 按内容估算每列默认宽度：表头文案/注释 + 前 GRID_COL_SAMPLE_ROWS 行的显示文本，
 * 用 canvas 按表格实际字体实测像素宽，夹在 [GRID_COL_MIN_WIDTH, GRID_COL_MAX_WIDTH]。
 * 表格总宽由各列宽度求和；字段多到超出结果框时保持自适应宽度，由网格自身横向滚动承接。
 */
function measureGridWidths(
  table: HTMLTableElement | null,
  result: Result,
  comments: readonly (string | undefined)[] | undefined,
  sortable: boolean,
  pinned?: ReadonlySet<number>,
): number[] {
  const fallback = result.columns.map(() => GRID_COL_DEFAULT_WIDTH)
  if (!table || !result.columns.length) return fallback
  const context = document.createElement('canvas').getContext('2d')
  if (!context) return fallback
  const style = getComputedStyle(table)
  context.font = `${style.fontSize} ${style.fontFamily}`
  const measure = (text: string) => text ? context.measureText(text).width : 0
  const headExtra = GRID_CELL_PADDING_X + (sortable ? GRID_COL_SORT_WIDTH + GRID_COL_HEAD_GAP : 0)
  const pinExtra = GRID_COL_PIN_WIDTH + GRID_COL_PIN_GAP
  const rows = result.rows.slice(0, GRID_COL_SAMPLE_ROWS)
  return result.columns.map((column, index) => {
    const head = Math.max(measure(column), measure(comments?.[index] ?? '')) + headExtra + (pinned?.has(index) ? pinExtra : 0)
    let body = 0
    for (const row of rows) {
      const value = row[index]
      body = Math.max(body, measure(value == null ? 'NULL' : value === '' ? '""' : formatGridCell(value)))
    }
    const width = Math.ceil(Math.max(head, body + GRID_CELL_PADDING_X)) + GRID_COL_WIDTH_SLACK
    return Math.min(GRID_COL_MAX_WIDTH, Math.max(GRID_COL_MIN_WIDTH, width))
  })
}
