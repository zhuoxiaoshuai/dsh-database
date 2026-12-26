import { editingSeedValue } from './editable-grid-state.ts'
import { useLiveCallbacks, sameDisplayProps } from './workspace/parts/hooks/live-render.ts'
import { useColumnResize, COLUMN_RESIZE_MAX_WIDTH } from './workspace/parts/hooks/use-column-resize.ts'
import React, { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Pin } from 'lucide-react'
import type { Result } from '../shared/workbench.ts'
import { formatGridCell, formatGridCellDetail, isBinaryCell, isLongCell } from '../shared/cell-value.ts'
import { buildGridCellIndex, gridCellIsBinary, gridCellLockReason, gridCellWritable, gridExistingCellValue } from './grid-cell-access.ts'
import { cellSelection, selectionContains, selectionRows, type CellPos, type GridSelection } from './grid-copy/selection.ts'
import { partitionBulkTargets, selectionTargets, type BulkTarget } from './grid-bulk-fill.ts'
import { parseTsv, planPaste } from './grid-paste.ts'
import { planGridReplace } from './grid-search/replace.ts'
import { assistNativeInputKeyDown } from './workspace/parts/controls/native-input-assist.ts'
import { ColumnInfoCard } from './column-info-card.tsx'
import { columnInfoRows, type ColumnInfoField } from './column-info.ts'

export { isBinaryCell }

export type { CellPos } from './grid-copy/selection.ts'

/** 单元格 title 上限：只在显示值被截断时挂 title，且避免把超大原文整段挂到 DOM 属性上。 */
const CELL_TITLE_LIMIT = 2000

// 结果网格列宽刻度：与既有 CSS 的 40px 行号列（v1.3 设计）、88px 列宽下限保持一致，避免出现第二套尺寸。
const GRID_ROW_NUMBER_WIDTH = 40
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
/** 置顶列在列头多出一个 24px 图标键（+4px 间隙）：测宽时按列预留，字段名不会被挤成省略号。 */
const GRID_COL_PIN_WIDTH = 24
const GRID_COL_PIN_GAP = 4
/**
 * 大结果只渲染视口附近的行：500×20 的全表在页签切换时要做一次整表样式重算与布局（实测约 100ms），
 * 窗口化后只排可视区，切页签不再卡顿。阈值以下保持全量渲染，避免小结果引入额外状态。
 */
const VIRTUAL_ROW_THRESHOLD = 120
const VIRTUAL_OVERSCAN = 6
const VIRTUAL_INITIAL_ROWS = 24
/** 与 CSS --db-row-height 同源，读取失败时兜底。 */
const ROW_HEIGHT_FALLBACK = 23

export type DataGridHandle = {
  getScroll(): { top: number; left: number }
  setScroll(pos: { top: number; left: number }): void
  /** 把当前单格/批量编辑里尚未提交的输入同步落盘（不改布局），供页脚保存等动作直接接住正在输入的值。 */
  commitPending(): boolean
  /** 丢弃当前未提交的编辑输入（单格或批量），供「取消/撤销草稿」清空草稿时同步收掉编辑态。 */
  cancelPending(): boolean
  /** 按与单格编辑相同的可写判定，把查找命中批量替换为草稿（一次操作、一步撤销）。 */
  replaceMatches(options: {
    hits: readonly CellPos[]
    needle: string
    replacement: string
    matchCase?: boolean
    all: boolean
    current?: CellPos
  }): GridReplaceResult
}

export type GridReplaceResult = {
  replacedCells: number
  replacedOccurrences: number
  skipped: number
}

export type GridBatchEdit = {
  /** 已有行（含新增草稿行，草稿行下标为负）内的单元格写入。 */
  cells: { row: number; col: number; value: string | null }[]
  /** 粘贴超出表尾时自动追加的新增草稿行（只含可写列）。 */
  newDrafts: Record<string, string | null>[]
  source: 'bulk' | 'paste' | 'replace'
}

/** 双击单元格时从点击坐标反推原文中的字符位置（Chromium 走 caretRangeFromPoint，Firefox 走 caretPositionFromPoint）。 */
function caretOffsetAtPoint(x: number, y: number, boundary: HTMLElement | null): number | undefined {
  if (!boundary) return undefined
  const doc = document as Document & {
    caretRangeFromPoint?: (x: number, y: number) => Range | null
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null
  }
  let range: Range | null | undefined
  if (doc.caretRangeFromPoint) range = doc.caretRangeFromPoint(x, y)
  else if (doc.caretPositionFromPoint) {
    const point = doc.caretPositionFromPoint(x, y)
    if (point) {
      range = document.createRange()
      range.setStart(point.offsetNode, point.offset)
      range.collapse(true)
    }
  }
  if (!range || !boundary.contains(range.startContainer)) return undefined
  const prefix = document.createRange()
  prefix.selectNodeContents(boundary)
  prefix.setEnd(range.startContainer, range.startOffset)
  return prefix.toString().length
}

export type DataGridProps = {
  columnComments?: readonly (string | undefined)[]
  /** 来自表结构缓存的原始字段元数据（按结果列下标对齐），用于列头字段信息卡片。 */
  columnFields?: readonly (ColumnInfoField | null | undefined)[]
  result: Result
  readOnly?: boolean
  allowInsert?: boolean
  primaryKeys: string[]
  changed: Record<string, Record<string, string | null>>
  draftRows: { id: string; values: Record<string, string | null> }[]
  /** 待保存删除的数据行下标：行保留展示并弱化划线，保存对比页确认/撤销前不可编辑。 */
  deletedRows?: readonly number[]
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
  /** 批量填入、粘贴等非单格修改的合并上报（由调用方一次性落入 changed/draftRows）。 */
  onApplyEdits?(edits: GridBatchEdit): void
  /** 轻量操作提示：批量填入计数、粘贴跳过、只读拦截等。 */
  onHint?(message: string): void
  onContext?(event: React.MouseEvent, pos: CellPos): void
  onSort?(column: string): void
  onDraftChange?(id: string, column: string, value: string | null): void
  onDetailEdit?(pos: CellPos): void
  selection?: GridSelection
  onSelectionChange?(selection: GridSelection): void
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
  result, columnComments, columnFields, readOnly, allowInsert, primaryKeys, changed, draftRows, deletedRows, selected, editing, sortField, sortOrder, autoIncrement, editableColumns, insertableColumns, onSelect, onEditStart, onEditBlocked = () => {}, onEditCommit, onEditCancel, onEditDirty = () => {}, onRowSelect, onApplyEdits, onHint, onContext = () => {}, onSort, onDraftChange, onDetailEdit, selection, onSelectionChange, onColumnSelect, onColumnContext, matches, currentMatch, headerMatchColumns, columnOrder, pinnedColumns, onColumnUnpin, emptyRetry,
}, ref) {
  const inputRef = useRef<HTMLInputElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const dirtyRef = useRef(false)
  // 页脚动作可能在输入框尚未失焦时触发：由这里同步提交当前草稿，父级才能在同一个事件里读到最新草稿。
  const flushPendingRef = useRef<() => boolean>(() => false)
  const cancelPendingRef = useRef<() => boolean>(() => false)
  // 上报函数在渲染期换新引用也无妨：这里只存 ref，避免把它写进 effect 依赖。
  const notifyDirty = useRef(onEditDirty)
  notifyDirty.current = onEditDirty
  // 单格与批量编辑共用一条「编辑中有改动」上报：首次改动/进入键入即点亮保存与撤销，提交/取消即熄灭。
  const markDirty = (dirty: boolean) => {
    if (dirtyRef.current === dirty) return
    dirtyRef.current = dirty
    notifyDirty.current(dirty)
  }
  const [draft, setDraft] = useState('')
  // 光标/键入模式跨过异步维护检查：onEditStart 之后 editing 才真正落到父组件，这里记住本次意图。
  const pendingIntent = useRef<{ row: number; col: number; result: Result; mode: 'type' | 'caret'; initial?: string; caret?: number } | null>(null)
  // 多选批量填入：输入框挂在锚点格（或首个可写格），其余选区保持原值。
  const [bulk, setBulk] = useState<{ host: CellPos; value: string; targets: BulkTarget[]; skipped: number; selectionKind: GridSelection['kind'] }>()
  // 失焦与 Enter 可能同时触发提交；ref 作为唯一在途源，提交一次后立刻失效，避免重复写入或撤销栈多记一笔。
  const bulkRef = useRef(bulk)
  bulkRef.current = bulk
  const closeBulk = () => {
    if (!bulkRef.current) return
    bulkRef.current = undefined
    setBulk(undefined)
    markDirty(false)
  }
  // 键入（无边框）与双击/Enter（蓝框）是两种编辑态；编辑意图跨过异步维护检查后落到这里。
  const [editMode, setEditMode] = useState<'type' | 'caret' | null>(null)
  const [scrolledX, setScrolledX] = useState(false)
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
  const deletedSet = useMemo(() => new Set(deletedRows ?? []), [deletedRows])
  // 列头字段信息卡片：悬停/聚焦显示，指针移入卡片保持，点击列头立即收起并在本次悬停内抑制重开。
  const [columnInfo, setColumnInfo] = useState<{ col: number; anchor: HTMLElement }>()
  const columnInfoTimer = useRef<number | undefined>(undefined)
  const suppressedInfoCol = useRef<number | undefined>(undefined)
  const cancelColumnInfoTimer = () => {
    if (columnInfoTimer.current !== undefined) {
      window.clearTimeout(columnInfoTimer.current)
      columnInfoTimer.current = undefined
    }
  }
  const hideColumnInfoSoon = () => {
    cancelColumnInfoTimer()
    columnInfoTimer.current = window.setTimeout(() => {
      columnInfoTimer.current = undefined
      setColumnInfo(undefined)
    }, 160)
  }
  const showColumnInfo = (col: number, anchor: HTMLElement) => {
    cancelColumnInfoTimer()
    if (suppressedInfoCol.current === col) return
    setColumnInfo(current => current?.col === col && current.anchor === anchor ? current : { col, anchor })
  }
  const dismissColumnInfo = (col: number) => {
    cancelColumnInfoTimer()
    suppressedInfoCol.current = col
    setColumnInfo(undefined)
  }
  const leaveColumnInfo = (col: number) => {
    if (suppressedInfoCol.current === col) suppressedInfoCol.current = undefined
    hideColumnInfoSoon()
  }
  useEffect(() => () => {
    if (columnInfoTimer.current !== undefined) window.clearTimeout(columnInfoTimer.current)
  }, [])
  useEffect(() => {
    cancelColumnInfoTimer()
    suppressedInfoCol.current = undefined
    setColumnInfo(undefined)
  }, [result, columnOrder])
  useImperativeHandle(ref, () => ({
    getScroll: () => ({ top: rootRef.current?.scrollTop ?? 0, left: rootRef.current?.scrollLeft ?? 0 }),
    setScroll: pos => {
      if (!rootRef.current) return
      rootRef.current.scrollTop = pos.top
      rootRef.current.scrollLeft = pos.left
    },
    commitPending: () => flushPendingRef.current(),
    cancelPending: () => cancelPendingRef.current(),
    replaceMatches: options => {
      if (!onApplyEdits) return { replacedCells: 0, replacedOccurrences: 0, skipped: 0 }
      const plan = planGridReplace({
        hits: options.hits,
        needle: options.needle,
        replacement: options.replacement,
        matchCase: options.matchCase,
        all: options.all,
        current: options.current,
        valueAt: hit => {
          if (hit.row < -draftRows.length || hit.row >= result.rows.length) return null
          if (hit.col < 0 || hit.col >= result.columns.length) return null
          return cellValue(hit.row, hit.col)
        },
        writable: (hit, value) => writableAt(hit.row, hit.col, value),
      })
      if (plan.cells.length) onApplyEdits({ cells: plan.cells, newDrafts: [], source: 'replace' })
      return { replacedCells: plan.cells.length, replacedOccurrences: plan.occurrences, skipped: plan.skipped }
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
    const onScroll = () => measureWindow()
    node.addEventListener('scroll', onScroll, { passive: true })
    const observer = new ResizeObserver(measureWindow)
    observer.observe(node)
    return () => {
      node.removeEventListener('scroll', onScroll)
      observer.disconnect()
    }
  }, [virtual, measureWindow])
  // 横向滚动状态：决定置顶列右边界是否出现（未滚动时保持干净细线，不画常驻阴影）。
  useLayoutEffect(() => {
    const node = rootRef.current
    if (!node) return
    let frame = 0
    const update = () => { frame = 0; setScrolledX(node.scrollLeft > 0) }
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(update) }
    update()
    node.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      node.removeEventListener('scroll', onScroll)
      if (frame) cancelAnimationFrame(frame)
    }
  }, [])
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
  // 置顶列吸左偏移：只累计置顶列自身宽度，行号栏始终占最左。列宽拖拽后按同一份有效宽度重算。
  const stickyOffsets = useMemo(() => {
    const map = new Map<number, number>()
    let left = 0
    for (const col of order) {
      if (!pinnedSet.has(col)) continue
      map.set(col, left)
      left += effectiveWidths[col] ?? GRID_COL_DEFAULT_WIDTH
    }
    return map
  }, [order, pinnedSet, effectiveWidths])
  const pinnedInOrder = useMemo(() => order.filter(col => pinnedSet.has(col)), [order, pinnedSet])
  const firstPinned = pinnedInOrder[0]
  const lastPinned = pinnedInOrder[pinnedInOrder.length - 1]
  // 列宽拖拽全站共用一套实现：只改目标列，表宽 = 行号列 + 各列宽之和。
  const resize = useColumnResize({
    widths: effectiveWidths,
    defaults: defaultWidths,
    // 列宽下限固定为设计值：字段多时自适应列宽保留下限、允许整表横向滚动，拖动不再把列压到更窄。
    minWidth: () => GRID_COL_MIN_WIDTH,
    maxWidth: () => COLUMN_RESIZE_MAX_WIDTH,
    onChange: setColumnWidths,
    // 行号列已移到最右，置顶列从表格左缘 0 开始吸附。
    leadingWidth: 0,
    tableRef,
    colRefs,
  })
  // 编辑态首帧就必须带上单元格原值：draft 回填放在 layout effect（浏览器绘制前同步刷完），
  // 不能放 passive effect，否则输入框会先以空值绘制一帧再显示文本，双击时出现空白闪烁。
  useLayoutEffect(() => {
    if (!editing) { pendingIntent.current = null; setEditMode(null); return }
    const intent = pendingIntent.current && pendingIntent.current.result === result
      && pendingIntent.current.row === editing.row && pendingIntent.current.col === editing.col
      ? pendingIntent.current : null
    pendingIntent.current = null
    setEditMode(intent?.mode ?? 'caret')
    closeBulk()
    // 再次双击同一单元格时，输入框必须回填「未保存的改值」，否则会显示数据库原值，让用户误以为上次修改丢了。
    // 直接键入模式则从按下的那个字符起编，不保留旧值。
    const seed = intent?.mode === 'type'
      ? intent.initial ?? ''
      : editingSeedValue({ result, keys: primaryKeys, changed, drafts: draftRows, pos: editing })
    setDraft(seed)
    const typed = intent?.mode === 'type' && seed !== ''
    markDirty(typed)
    queueMicrotask(() => {
      const input = inputRef.current
      if (!input) return
      input.focus({ preventScroll: true })
      const end = seed.length
      if (intent?.mode === 'type') {
        // 直接键入：光标放在已输入字符之后，后续字符自然续写。
        input.setSelectionRange(end, end)
      } else {
        // 光标模式：双击落在点击字符位置，Enter/F2 落在原文末尾，不再全选覆盖。
        const caret = Math.max(0, Math.min(end, intent?.caret ?? end))
        input.setSelectionRange(caret, caret)
      }
    })
  }, [editing, result, draftRows, changed])
  // 结果集更换或选区被清空时，丢弃未提交的批量输入与一次性编辑意图。
  useEffect(() => {
    if (bulk && ((!selection && !selected) || bulk.selectionKind !== (selection?.kind ?? 'range'))) closeBulk()
  }, [bulk, selected, selection])
  useEffect(() => {
    if (!bulk) return
    queueMicrotask(() => {
      const input = inputRef.current
      if (!input) return
      input.focus({ preventScroll: true })
      input.setSelectionRange(input.value.length, input.value.length)
    })
  }, [bulk?.host.row, bulk?.host.col])
  // 新增行是负下标草稿行：自动把焦点交给网格，用户落座后可直接键入或 Ctrl+V 粘贴。
  useEffect(() => {
    if (!selected || selected.row >= 0 || editing || bulk) return
    rootRef.current?.focus({ preventScroll: true })
  }, [selected?.row, selected?.col, editing, bulk])
  // 每格每轮都要用的查询数据一次算好：行键（主键 JSON 序列化）、列名→原始列下标、未完整读取的单元格集合、
  // 逐列静态锁定标记与二进制列集合。滚动/拖选/查找触发的重渲染只做 O(1) 查表，不再每格扫 cellStates。
  const gridIndex = useMemo(() => buildGridCellIndex(result, primaryKeys, identity), [result, primaryKeys, identity])
  const columnOf = (column: string) => gridIndex.colIndexOf.get(column) ?? -1
  const isBinaryValue = (index: number, value: string | null) => gridCellIsBinary(gridIndex, index, value)
  const display = (row: number, col: number, value: string | null) => gridExistingCellValue(result, gridIndex, changed, row, col, value)
  // 单元格显示格式化结果按原文缓存：滚动换窗时重叠行复用同一批字符串，避免每帧对长文本重复做空白压缩与截断。
  const cellDetailCache = useRef<{ result: Result; details: Map<string, ReturnType<typeof formatGridCellDetail>> }>()
  if (cellDetailCache.current?.result !== result) cellDetailCache.current = { result, details: new Map() }
  const gridCellDetail = (value: string) => {
    const cache = cellDetailCache.current!.details
    const hit = cache.get(value)
    if (hit) return hit
    const detail = formatGridCellDetail(value)
    if (cache.size >= 8192) cache.clear()
    cache.set(value, detail)
    return detail
  }
  const cellLockInput = (column: string, value: string | null, row: number) => ({
    result, index: gridIndex, deleted: deletedSet, editable, insertable, row, col: columnOf(column), value,
  })
  const lockedCell = (column: string, value: string | null, row: number) => gridCellLockReason(cellLockInput(column, value, row)) !== ''
  /** 锁定原因：所有拦截路径都必须能说清“为什么不能改”，供调用方展示可见反馈。 */
  const lockedReason = (column: string, value: string | null, row: number) => gridCellLockReason(cellLockInput(column, value, row))
  const startEdit = (pos: CellPos, writable: boolean, value: string | null, intent: { mode: 'type' | 'caret'; initial?: string; caret?: number } = { mode: 'caret' }) => {
    if (!writable) { onEditBlocked(pos); return }
    const reason = lockedReason(result.columns[pos.col], value, pos.row)
    if (reason) { onEditBlocked(pos, reason); return }
    if (isLongCell(value)) { onSelect(pos); onDetailEdit?.(pos); return }
    // 先落编辑态：父组件即使异步做维护检查，input 第一次挂载也能直接带上正确边框（键入无框 / 双击蓝框）。
    setEditMode(intent.mode)
    pendingIntent.current = { row: pos.row, col: pos.col, result, ...intent }
    onEditStart(pos)
  }
  // 单击选中后键入、双击/Enter/F2 定位光标共用同一条取值与拦截链（只读、锁定列、长文本都走 startEdit）。
  const beginEditAt = (pos: CellPos, intent: { mode: 'type' | 'caret'; initial?: string; caret?: number } = { mode: 'caret' }) => {
    if (pos.col < 0 || pos.col >= result.columns.length) return
    if (pos.row < 0) {
      const row = draftRows[-pos.row - 1]
      if (!row) return
      startEdit(pos, canEditDraft, row.values[result.columns[pos.col]] ?? null, intent)
      return
    }
    if (pos.row >= result.rows.length) return
    startEdit(pos, canEditExisting, display(pos.row, pos.col, result.rows[pos.row]?.[pos.col] ?? null), intent)
  }
  const cellValue = (row: number, col: number): string | null => {
    if (row < 0) return draftRows[-row - 1]?.values[result.columns[col]] ?? null
    return display(row, col, result.rows[row]?.[col] ?? null)
  }
  /** 目标格是否可写入（与单格编辑同一套锁定判定）。 */
  const writableAt = (row: number, col: number, draftValue?: string | null): boolean => {
    const column = result.columns[col]
    if (column === undefined) return false
    const value = draftValue !== undefined ? draftValue : cellValue(row, col)
    return gridCellWritable({
      result, index: gridIndex, deleted: deletedSet, editable, insertable, row, col, value,
      readOnly, allowInsert,
    })
  }
  /** 当前选区展开后的全部格（未框选时回落到单选格）。 */
  const currentTargets = (): CellPos[] => selectionTargets({
    selection: selection ?? (selected ? cellSelection(selected) : undefined),
    selected,
    draftCount: draftRows.length,
    dataCount: result.rows.length,
    columnCount: result.columns.length,
    order,
  })
  /** 选区锚点：拖选/整行选不会回写 selected，粘贴和 Enter 都以当前选区内的格为准。 */
  const activeAnchor = (): CellPos | undefined => {
    const targets = currentTargets()
    if (!targets.length) return selected
    return selected && targets.some(pos => pos.row === selected.row && pos.col === selected.col) ? selected : targets[0]
  }
  const startBulk = (initial: string) => {
    const active = selection ?? (selected ? cellSelection(selected) : undefined)
    if (!active || !onApplyEdits) return false
    const targets: BulkTarget[] = currentTargets().map(pos => ({ ...pos, writable: writableAt(pos.row, pos.col) }))
    const { writable, skipped } = partitionBulkTargets(targets, target => target.writable)
    if (!writable.length) {
      onHint?.(active.kind === 'columns' ? '所选列不可编辑。' : '所选单元格不可编辑。')
      return true
    }
    const anchor = activeAnchor()
    const host = anchor && writable.some(pos => pos.row === anchor.row && pos.col === anchor.col) ? anchor : writable[0]
    const nextBulk = { host, value: initial, targets, skipped, selectionKind: active.kind }
    bulkRef.current = nextBulk
    setBulk(nextBulk)
    markDirty(true)
    onHint?.(`已选 ${targets.length} 格 · 可写入 ${writable.length} 格 · Enter 或点空白提交`)
    return true
  }
  const commitBulk = () => {
    const current = bulkRef.current
    if (!current || !onApplyEdits) return
    const writable = current.targets.filter(target => target.writable)
    const cells = writable.map(target => ({ row: target.row, col: target.col, value: current.value }))
    closeBulk()
    onApplyEdits({ cells, newDrafts: [], source: 'bulk' })
    onHint?.(`已写入 ${cells.length} 格${current.skipped ? ` · 跳过 ${current.skipped} 个只读格` : ''}`)
  }
  const pasteAtSelection = (text: string) => {
    const anchor = activeAnchor()
    if (!anchor || !onApplyEdits) return
    if (!text) { onHint?.('剪贴板没有可粘贴的文本。'); return }
    const matrix = parseTsv(text)
    if (!matrix.length) { onHint?.('剪贴板没有可粘贴的文本。'); return }
    const plan = planPaste({
      matrix,
      anchor,
      draftCount: draftRows.length,
      dataCount: result.rows.length,
      columns: result.columns,
      order,
      writable: (row, col, value) => writableAt(row, col, row < 0 ? value : undefined),
    })
    const notes: string[] = []
    if (plan.skipped) notes.push(`跳过 ${plan.skipped} 个只读格`)
    if (plan.ignored) notes.push(`忽略 ${plan.ignored} 格超出列`)
    if (!plan.written) {
      onHint?.(`没有可写入的单元格${notes.length ? ` · ${notes.join(' · ')}` : ''}`)
      return
    }
    closeBulk()
    onApplyEdits({ cells: plan.edits, newDrafts: plan.newDrafts, source: 'paste' })
    onHint?.([
      `已粘贴 ${plan.written} 格`,
      ...(plan.newDrafts.length ? [`新增 ${plan.newDrafts.length} 行`] : []),
      ...notes,
    ].join(' · '))
  }
  /** 结束编辑并清掉「编辑中有改动」的上报：保存/撤销按钮不能靠用户先点出单元格才亮。 */
  const endEdit = () => {
    markDirty(false)
    onEditCancel()
  }
  const commitExisting = (pos: CellPos) => {
    if (!dirtyRef.current) { endEdit(); return }
    markDirty(false)
    onEditCommit(pos, draft)
  }
  const commitDraft = (id: string, column: string) => {
    if (!dirtyRef.current) { endEdit(); return }
    markDirty(false)
    onDraftChange?.(id, column, draft)
    onEditCancel()
  }
  // 每次渲染后刷新：输入框当前值、父级最新回调与当前编辑坐标都在闭包里，调用时一次提交到位。
  flushPendingRef.current = () => {
    if (bulkRef.current) { commitBulk(); return true }
    const pos = editing
    if (!pos) return false
    if (pos.row < 0) {
      const id = draftRows[-pos.row - 1]?.id
      if (id) commitDraft(id, result.columns[pos.col])
      else endEdit()
    } else commitExisting(pos)
    return true
  }
  cancelPendingRef.current = () => {
    if (bulkRef.current) { closeBulk(); return true }
    if (editing) { endEdit(); return true }
    if (dirtyRef.current) { markDirty(false); return true }
    return false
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
  // title 测量增量进行：只有新进渲染窗口的行或影响截断的输入（结果、列宽、改动、草稿、编辑态）变化时才量宽。
  // 滚动换窗时复用 WeakMap 缓存并放到 passive effect（绘制后执行），避免每帧同步强制布局阻塞滚动。
  const titleSourcesRef = useRef<unknown[]>([])
  const titleEpochRef = useRef(0)
  const titleSources = [result, effectiveWidths, changed, draftRows, editing]
  if (titleSources.some((value, index) => !Object.is(value, titleSourcesRef.current[index]))) {
    titleSourcesRef.current = titleSources
    titleEpochRef.current += 1
  }
  const titleEpoch = titleEpochRef.current
  const measuredTitlesRef = useRef(new WeakMap<HTMLTableCellElement, number>())
  useEffect(() => {
    const table = tableRef.current
    if (!table) return
    const cells = table.querySelectorAll<HTMLTableCellElement>('tbody td[data-row][data-col]')
    const measured = measuredTitlesRef.current
    const pending: HTMLTableCellElement[] = []
    for (let i = 0; i < cells.length; i++) {
      const td = cells[i]
      if (measured.get(td) === titleEpoch) continue
      measured.set(td, titleEpoch)
      pending.push(td)
    }
    if (!pending.length) return
    // 两段式：第一遍只读几何（数据层已截断的格子不再量宽），算出每格 title；
    // 第二遍统一写属性，读写不交替，避免逐格强制同步布局。
    const titles: string[] = new Array(pending.length)
    for (let i = 0; i < pending.length; i++) {
      const td = pending[i]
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
      // 原生 title 只承载被截断的全文；编辑提示常驻底栏，不挂在每个可编辑格上遮挡选区与数据。
      titles[i] = full
    }
    for (let i = 0; i < pending.length; i++) {
      const title = titles[i]
      if (title) pending[i].title = title
      else pending[i].removeAttribute('title')
    }
  }, [titleEpoch, visibleRange.start, visibleRange.end, virtual])
  // 列头字段名同样只在视觉被省略时挂原生 title，避免鼠标停在完整列头上弹提示遮住数据行。
  useLayoutEffect(() => {
    const table = tableRef.current
    if (!table) return
    for (const label of table.querySelectorAll<HTMLElement>('thead .db-grid-column-label')) {
      if (label.scrollWidth > label.clientWidth + 1) label.title = label.textContent ?? ''
      else label.removeAttribute('title')
    }
  }, [result, effectiveWidths, columnOrder, columnComments, pinnedColumns])
  // 批量键入时所有可写目标格同步预览当前输入值；失焦/Enter 才一次性提交为一个撤销步骤，Esc 还原。
  const bulkPreview = useMemo(
    () => new Set((bulk?.targets ?? []).filter(target => target.writable).map(target => `${target.row}:${target.col}`)),
    [bulk],
  )
  const bulkValue = bulk?.value ?? ''
  const selectedRows = useMemo(() => {
    if (!selection) return new Set<number>()
    // 行号只在整行选区（行号点击/拖动或整表全选）时高亮；单元格框选、列选区不把行号刷蓝。
    const lastCol = Math.max(0, result.columns.length - 1)
    const fullRow = selection.kind === 'range'
      && Math.min(selection.c1, selection.c2) <= 0
      && Math.max(selection.c1, selection.c2) >= lastCol
    return fullRow ? new Set(selectionRows(selection, draftRows.length, result.rows.length)) : new Set<number>()
  }, [selection, draftRows.length, result.rows.length, result.columns.length])
  const eachRow = (r: number) => selectedRows.has(r)
  const pinnedClass = (col: number) => pinnedSet.has(col) && stickyOffsets.has(col)
    ? ['is-column-pinned', col === firstPinned ? 'is-pinned-first' : '', col === lastPinned ? 'is-pinned-last' : ''].filter(Boolean).join(' ')
    : ''
  const pinnedStyle = (col: number): React.CSSProperties | undefined => {
    const left = stickyOffsets.get(col)
    return left === undefined ? undefined : { left }
  }
  const rowDirty = (r: number) => {
    const key = gridIndex.rowKeys[r]
    const overlay = key ? changed[key] : undefined
    return !!overlay && Object.keys(overlay).length > 0
  }
  const changeDraft = (next: string) => {
    markDirty(true)
    setDraft(next)
  }
  const changeBulk = (next: string) => {
    const current = bulkRef.current
    if (!current) return
    markDirty(true)
    const value = { ...current, value: next }
    bulkRef.current = value
    setBulk(value)
  }
  const singleEditor = (label: string, onCommit: () => void) => <input ref={inputRef} className={`db-cell-editor ${editMode === 'type' ? 'is-type-editor' : 'is-caret-editor'}`} aria-label={`编辑 ${label}`} spellCheck={false} autoComplete="off" value={draft}
    onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
    onChange={e => changeDraft(e.target.value)}
    onBlur={onCommit}
    onKeyDown={e => {
      if (assistNativeInputKeyDown(e, draft, changeDraft)) return
      e.stopPropagation()
      if (e.key === 'Enter') { e.preventDefault(); onCommit() }
      else if (e.key === 'Escape') { e.preventDefault(); endEdit() }
    }} />
  const bulkEditor = () => <input ref={inputRef} className="db-cell-editor is-bulk-editor" aria-label="批量填入" spellCheck={false} autoComplete="off" value={bulk?.value ?? ''}
    onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
    onChange={e => changeBulk(e.target.value)}
    onBlur={commitBulk}
    onKeyDown={e => {
      if (assistNativeInputKeyDown(e, bulk?.value ?? '', changeBulk)) return
      e.stopPropagation()
      if (e.key === 'Enter') { e.preventDefault(); commitBulk() }
      else if (e.key === 'Escape') { e.preventDefault(); closeBulk() }
    }} />
  const activeColumnInfo = columnInfo && columnInfo.col >= 0 && columnInfo.col < result.columns.length ? columnInfo : undefined
  const activeColumnInfoRows = activeColumnInfo ? columnInfoRows({
    name: result.columns[activeColumnInfo.col],
    field: columnFields?.[activeColumnInfo.col],
    meta: result.columnMeta?.[activeColumnInfo.col],
    origin: result.sqlSource?.columns?.[activeColumnInfo.col],
    comment: columnComments?.[activeColumnInfo.col],
  }) : []
  return <div className={`db-grid-scroll${scrolledX ? ' is-scrolled-x' : ''}`} tabIndex={0} ref={rootRef}
    onKeyDown={event => {
      // 只在网格自身接键：不注册 window 监听，避免与宿主快捷键抢事件；按钮/输入框里的按键不转成编辑键。
      const target = event.target as HTMLElement | null
      if (target?.closest('input,textarea,button,a,select,[contenteditable="true"]')) return
      if (editing) return
      const mod = event.ctrlKey || event.metaKey
      if (mod && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'a') {
        if (!result.columns.length || (!result.rows.length && !draftRows.length)) return
        event.preventDefault(); event.stopPropagation()
        const all: GridSelection = {
          kind: 'range',
          r1: draftRows.length ? -1 : 0,
          c1: Math.min(...order),
          r2: result.rows.length ? result.rows.length - 1 : -draftRows.length,
          c2: Math.max(...order),
        }
        onSelectionChange?.(all)
        const first = { row: draftRows.length ? -1 : 0, col: order[0] ?? 0 }
        if (!selected || selected.row !== first.row || selected.col !== first.col) onSelect(first)
        return
      }
      if (!mod && !event.altKey && !event.shiftKey && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) {
        const rows = [...Array.from({ length: draftRows.length }, (_, i) => -(i + 1)), ...result.rows.map((_, i) => i)]
        if (!rows.length || !order.length) return
        const current = activeAnchor() ?? { row: rows[0], col: order[0] }
        let rowIndex = rows.indexOf(current.row)
        if (rowIndex < 0) rowIndex = current.row < 0 ? -current.row - 1 : draftRows.length + current.row
        rowIndex = Math.max(0, Math.min(rows.length - 1, rowIndex))
        let colIndex = order.indexOf(current.col)
        if (colIndex < 0) colIndex = 0
        if (event.key === 'ArrowUp') rowIndex = Math.max(0, rowIndex - 1)
        else if (event.key === 'ArrowDown') rowIndex = Math.min(rows.length - 1, rowIndex + 1)
        else if (event.key === 'ArrowLeft') colIndex = Math.max(0, colIndex - 1)
        else if (event.key === 'ArrowRight') colIndex = Math.min(order.length - 1, colIndex + 1)
        else if (event.key === 'Home') colIndex = 0
        else if (event.key === 'End') colIndex = order.length - 1
        const next = { row: rows[rowIndex], col: order[colIndex] }
        event.preventDefault(); event.stopPropagation()
        if (next.row === current.row && next.col === current.col) return
        onSelectionChange?.(cellSelection(next))
        onSelect(next)
        return
      }
      const anchor = activeAnchor()
      if (!anchor) return
      if (event.key === 'F2' || event.key === 'Enter') {
        event.preventDefault(); event.stopPropagation()
        // 多选时 Enter/F2 只进入锚点格的光标编辑；批量写入走「直接键入」路径，避免空值一次写满选区。
        beginEditAt(anchor, { mode: 'caret' })
        return
      }
      if (event.key.length !== 1 || event.ctrlKey || event.metaKey || event.altKey) return
      event.preventDefault(); event.stopPropagation()
      const multi = currentTargets().length > 1
      if (multi && onApplyEdits) { startBulk(event.key); return }
      beginEditAt(anchor, { mode: 'type', initial: event.key })
    }}
    onPaste={event => {
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return
      if (!onApplyEdits) return
      event.preventDefault()
      if (!selected) { onHint?.('请先选中单元格再粘贴。'); return }
      pasteAtSelection(event.clipboardData.getData('text/plain'))
    }}>
    <table className={`db-grid db-data-grid${resize.resizingIndex === null ? '' : ' is-column-resizing'}`} ref={tableRef} style={{ width: tableWidth, minWidth: 0 }}>
      <colgroup>
        {order.map(col => <col key={col} ref={node => { colRefs.current[col] = node }} style={{ width: effectiveWidths[col] }} />)}
        <col style={{ width: GRID_ROW_NUMBER_WIDTH }} />
      </colgroup>
      <thead><tr>
      {order.map(col => {
        const column = result.columns[col]
        const picked = selection?.kind === 'columns' && selection.columns.includes(col)
        return <th key={col} data-col={col} data-has-comment={columnComments?.[col] ? 'true' : undefined} className={[picked ? 'is-column-selected' : '', headerMatchSet?.has(col) ? 'is-column-header-match' : '', pinnedClass(col)].filter(Boolean).join(' ')}
          style={pinnedStyle(col)}
          aria-sort={sortField === column && sortOrder ? (sortOrder === 'ASC' ? 'ascending' : 'descending') : undefined}
          onPointerEnter={event => showColumnInfo(col, event.currentTarget)}
          onPointerLeave={() => leaveColumnInfo(col)}
          onFocusCapture={event => showColumnInfo(col, event.currentTarget)}
          onBlurCapture={() => hideColumnInfoSoon()}
          onPointerDownCapture={event => { if (event.button === 0 || event.button === 2) dismissColumnInfo(col) }}
          onClickCapture={() => dismissColumnInfo(col)}
          onContextMenu={event => { event.preventDefault(); onColumnContext?.(event, col) }}>
          <div className="db-grid-column-head">
            {/* 置顶标记：位置在字段名左侧，点一下即取消置顶；按下不冒泡，避免顺手起一个列选区拖拽。 */}
            {pinnedSet.has(col) && onColumnUnpin && <button type="button" className="db-grid-column-pin" aria-label={`取消置顶 ${column}`} title={`已置顶，点击取消置顶 ${column}`} onClick={event => { event.stopPropagation(); onColumnUnpin(col) }} onPointerDown={event => event.stopPropagation()}><Pin size={12} strokeWidth={1.8} aria-hidden="true" /></button>}
            <button type="button" className="db-grid-column-select" aria-label={`选中列 ${column}`} aria-pressed={picked} onClick={event => onColumnSelect?.(event, col)}><span className="db-grid-column-label">{column}</span>
              {columnComments?.[col] && <small className="db-grid-column-comment">{columnComments[col]}</small>}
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
      {/* 序号列表头：移到表尾并吸附右侧；右键等同「选中整表」——整行级复制一律从这个入口发起。 */}
      <th className="db-row-number" onContextMenu={event => { event.preventDefault(); onContext(event, { row: 0, col: -2 }) }}>#</th>
    </tr></thead><tbody>
      {draftRows.map((row, i) => {
        const r = -(i + 1)
        return <tr key={row.id} className={[selected?.row === r ? 'is-active' : '', eachRow(r) ? 'is-row-selected' : '', 'db-draft-row'].filter(Boolean).join(' ')}>
          {order.map(c => {
            const column = result.columns[c]
            const cellValue = row.values[column] ?? null
            const cellShown = cellValue == null ? undefined : gridCellDetail(cellValue)
            const isEdit = editing?.row === r && editing?.col === c
            const isBulk = bulk?.host.row === r && bulk.host.col === c
            const isBulkPreview = bulk !== undefined && !isBulk && bulkPreview.has(`${r}:${c}`)
            const editableDraft = canEditDraft && !lockedCell(column, cellValue, r)
            return <td key={column} data-row={r} data-col={c} data-editable={editableDraft ? 'true' : undefined} data-truncated={cellShown?.truncated ? 'true' : undefined} className={[cellClass(selected?.row === r && selected?.col === c && (!selection || selectionContains(selection, { row: r, col: c }, draftRows.length, result.rows.length)), true, selectionContains(selection, { row: r, col: c }, draftRows.length, result.rows.length)), matchClass(r, c), pinnedClass(c)].filter(Boolean).join(' ')}
              style={pinnedStyle(c)}
              onClick={() => onSelect({ row: r, col: c })}
              onDoubleClick={event => startEdit({ row: r, col: c }, canEditDraft, cellValue, { mode: 'caret', caret: caretOffsetAtPoint(event.clientX, event.clientY, event.currentTarget) })}
              onContextMenu={event => { event.preventDefault(); onSelect({ row: r, col: c }); onContext(event, { row: r, col: c }) }}>
              {isBulk ? bulkEditor() : isBulkPreview ? <span className="db-cell-text">{bulkValue}</span> : isEdit && editableDraft ? singleEditor(column, () => commitDraft(row.id, column))
                : Object.hasOwn(row.values, column) ? renderText(cellValue, cellShown?.text) : <span className="db-muted">默认值</span>}
            </td>
          })}
          <td className="db-row-number" data-row={r} onContextMenu={event => { event.preventDefault(); onContext(event, { row: r, col: -1 }) }}><span className="db-draft-mark" title="新增草稿行">新</span></td>
        </tr>
      })}
      {/* 窗口化：上下 spacer 行撑出真实滚动高度，只渲染视口附近的行。 */}
      {visibleRange.start > 0 && <tr className="db-grid-spacer" aria-hidden="true"><td colSpan={result.columns.length + 1} style={{ height: visibleRange.start * rowHeight.current }} /></tr>}
      {result.rows.slice(visibleRange.start, visibleRange.end).map((row, offset) => {
        const r = visibleRange.start + offset
        const hasChanges = rowDirty(r)
        return <tr key={r} className={[selected?.row === r ? 'is-active' : '', eachRow(r) ? 'is-row-selected' : '', deletedSet.has(r) ? 'is-row-deleted' : ''].filter(Boolean).join(' ')}>
        {order.map(c => {
          const value = row[c] ?? null
          const displayed = display(r, c, value)
          const dirty = displayed !== value
          const isEdit = editing?.row === r && editing?.col === c
          const isBulk = bulk?.host.row === r && bulk.host.col === c
          const isBulkPreview = bulk !== undefined && !isBulk && bulkPreview.has(`${r}:${c}`)
          const isSel = selected?.row === r && selected?.col === c
          const locked = lockedCell(result.columns[c], displayed, r)
          const editable = canEditExisting && !locked
          const shownCell = displayed == null ? undefined : gridCellDetail(displayed)
          return <td key={c} data-row={r} data-col={c} data-editable={editable ? 'true' : undefined} data-truncated={shownCell?.truncated ? 'true' : undefined} className={[cellClass(isSel && (!selection || selectionContains(selection, { row: r, col: c }, draftRows.length, result.rows.length)), dirty, selectionContains(selection, { row: r, col: c }, draftRows.length, result.rows.length)), matchClass(r, c), pinnedClass(c)].filter(Boolean).join(' ')}
            style={pinnedStyle(c)}
            onClick={() => onSelect({ row: r, col: c })}
            onDoubleClick={event => startEdit({ row: r, col: c }, canEditExisting, displayed, { mode: 'caret', caret: caretOffsetAtPoint(event.clientX, event.clientY, event.currentTarget) })}
            onContextMenu={event => { event.preventDefault(); onSelect({ row: r, col: c }); onContext(event, { row: r, col: c }) }}>
            {isBulk ? bulkEditor() : isBulkPreview ? <span className="db-cell-text">{bulkValue}</span> : isEdit && !locked ? singleEditor(result.columns[c], () => commitExisting({ row: r, col: c }))
              : renderText(displayed, shownCell?.text)}
          </td>
        })}
        <td className="db-row-number" data-row={r} onContextMenu={event => { event.preventDefault(); onContext(event, { row: r, col: -1 }) }}>
          {deletedSet.has(r) ? <span className="db-row-deleted-dot" title="待保存删除" aria-label="待保存删除" /> : hasChanges && <span className="db-row-dirty" title="有未保存修改" aria-label="有未保存修改" />}
          <button aria-label={`选中第 ${r + 1} 行`} onClick={() => onRowSelect(r)}>{r + 1}</button>
        </td>
      </tr>})}
      {visibleRange.end < result.rows.length && <tr className="db-grid-spacer" aria-hidden="true"><td colSpan={result.columns.length + 1} style={{ height: (result.rows.length - visibleRange.end) * rowHeight.current }} /></tr>}
    </tbody></table>
    {/* 0 行空态：列头保留，提示居中弱化；sticky 保证横向滚动时仍停在可视区左侧。 */}
    {!result.rows.length && !draftRows.length && <div className="db-grid-empty">
      <p className="db-info-note">没有返回行。</p>
      {emptyRetry && <button type="button" className="db-grid-empty-retry" title="重新执行当前语句" onClick={emptyRetry}>重新执行</button>}
    </div>}
    {activeColumnInfo && activeColumnInfoRows.length > 0 && <ColumnInfoCard
      anchor={activeColumnInfo.anchor}
      title={result.columns[activeColumnInfo.col]}
      rows={activeColumnInfoRows}
      onPointerEnter={cancelColumnInfoTimer}
      onPointerLeave={hideColumnInfoSoon}
    />}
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
