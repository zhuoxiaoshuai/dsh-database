import React, { cloneElement, useContext, useEffect, useRef, useState } from 'react'
import type { CellPos, DataGridProps } from '../data-grid.tsx'
import type { Dialect } from '../../shared/workbench.ts'
import { cellsInSelection, formatCommaList, formatInsert, formatTsv, formatUpdate, plainCell, writeClipboard, type CopyShape } from './format.ts'
import { cellSelection, sameSelection, selectColumn, selectionColumns, selectionContains, selectionRows, type GridSelection } from './selection.ts'
import { canPinColumns, columnsBetween } from '../grid-column-order.ts'
import { GridCopyMenu, type CopyAction } from './menu.tsx'
import { ResultCopyContext, ResultRowDeleteContext } from '../result-head-context.ts'

export function GridCopyShell({
  children, grid, dialect = 'mysql', schema = '', table = '', columnTypes = [], insertColumns, insertUnavailable, copyExtraMenu, extraMenu, onCopyError, onRowsCopied, onDeleteRows, canDeleteRows, deleteHint,
  columnOrder, pinnedColumns, onPinColumns, overlay,
}: {
  children: React.ReactElement
  /** 从 DataGrid 调用方传入的网格状态包；GridCopyShell 从此解构 result/draftRows/changed/primaryKeys/selected/editing，
   * 避免调用方在 GridCopyShell 和 DataGrid 两处重复挑选同一批字段。 */
  grid: Pick<DataGridProps, 'result' | 'draftRows' | 'changed' | 'primaryKeys' | 'selected' | 'editing' | 'onSelect'>
  dialect?: Dialect
  schema?: string
  table?: string
  insertColumns?: string[]
  insertUnavailable?: string
  columnTypes?: string[]
  copyExtraMenu?: React.ReactNode | ((pos: CellPos) => React.ReactNode)
  extraMenu?: React.ReactNode | ((pos: CellPos) => React.ReactNode)
  onCopyError?(message: string): void
  /** 「复制整行内容」成功写入剪贴板后上报行数据（按显示列序、含未保存改值），供底栏「粘贴已复制行」复用。 */
  onRowsCopied?(rows: Record<string, string | null>[]): void
  /** 删除当前选区行（含草稿行负下标）：右键菜单与底栏唯一按钮共用。 */
  onDeleteRows?(rows: number[]): void
  /** 是否具备行删除能力（权限/维护态/批量结果）：只控制入口可用性，不改变选区。 */
  canDeleteRows?: boolean
  /** 不可删除的可见原因：只挂 title，不阻止其它菜单项。 */
  deleteHint?: string
  /** 列置顶后的显示顺序（显示位 → 原始下标）：用于拖选与列头选区按视觉相邻取列。 */
  columnOrder?: readonly number[]
  /** 已置顶列的原始下标。 */
  pinnedColumns?: readonly number[]
  /** 置顶/取消置顶：names 为列名，next=false 表示取消。不传则菜单不出现列操作。 */
  onPinColumns?(names: string[], next: boolean): void
  /** 叠在网格之上、不占布局的附属层（滚动条 overlay 等），渲染在 .db-grid-copy 内、DataGrid 之后。 */
  overlay?: React.ReactNode
}): React.ReactElement {
  const { result, draftRows, changed, primaryKeys, selected, editing, onSelect } = grid
  const root = useRef<HTMLDivElement>(null)
  const anchor = useRef<CellPos | null>(null)
  const columnAnchor = useRef<number | null>(null)
  const endDrag = useRef<(() => void) | undefined>(undefined)
  const suppressClick = useRef(false)
  const [dragging, setDragging] = useState(false)
  const [selection, setSelection] = useState<GridSelection | null>()
  const previous = useRef({ result, selected })
  const [menu, setMenu] = useState<{ x: number; y: number; row: number; col: number; header?: boolean; rowMode?: boolean; allRows?: boolean }>()
  useEffect(() => {
    if (previous.current.result !== result) {
      setSelection(null); setMenu(undefined)
      anchor.current = null; columnAnchor.current = null; suppressClick.current = false
      endDrag.current?.()
    } else if (previous.current.selected !== selected && selected) {
      // A new externally focused search hit can start a selection after a reset.
      setSelection(current => current === null ? cellSelection(selected) : current)
    }
    previous.current = { result, selected }
  }, [result, selected])
  useEffect(() => () => { endDrag.current?.() }, [])

  const focusGrid = () => root.current?.querySelector<HTMLElement>('.db-grid-scroll')?.focus({ preventScroll: true })
  const span = (): GridSelection | undefined => selection === null ? undefined : selection ?? (selected ? cellSelection(selected) : undefined)
  // 整表选区：草稿行是负下标（-1 起），数据行从 0 起，两端各按自己的坐标系取，
  // 不能拼成 draftRows.length + result.rows.length - 1 这样一个「长度」（会越界取空）。
  const wholeGrid = (): GridSelection => ({
    kind: 'range',
    r1: draftRows.length ? -1 : 0,
    c1: 0,
    r2: result.rows.length ? result.rows.length - 1 : -draftRows.length,
    c2: Math.max(0, result.columns.length - 1),
  })

  const copyText = async (text: string) => {
    try { await writeClipboard(text) }
    catch { onCopyError?.('复制失败，请选中文字复制') }
  }

  const incomplete = result.cellStates?.some(state => state.status !== 'complete')
  // 提示而不是闸门：表名确认不了就用占位符，没有主键就按选中字段定位。
  // 生成一份需要手改的 SQL，比什么都不给有用；后缀压到 3 个字，208px 的菜单才不会横向溢出。
  const staleHint = insertUnavailable ? '已失效' : undefined
  const tableHint = table ? undefined : '缺表名'
  const valueHint = incomplete ? '预览值' : result.binaryColumns?.length ? '二进制' : undefined
  const insertHint = staleHint || tableHint || valueHint
  const updateHint = staleHint || tableHint || (primaryKeys.length ? undefined : '无主键') || valueHint
  const performPick = (action: CopyAction) => {
    if (!menu) return
    // 唯一还拦的情况：图上根本没有字段，复制出来只会是空串。
    if (!result.columns.length) { onCopyError?.('结果没有字段可复制。'); return }
    if (action === 'cell' && !menu.header) {
      const selectedText = textInsideCell(root.current)
      if (selectedText) { void copyText(selectedText); return }
      const grid = cellsInSelection(result, draftRows, changed, primaryKeys, cellSelection(menu), columnTypes)
      void copyText(plainCell(grid.rows[0]?.[0] ?? null))
      return
    }
    if (action === 'field' && !menu.header) { void copyText(result.columns[menu.col] || ''); return }
    const current = span() || cellSelection(menu)
    if (action === 'rows' || action === 'insert') {
      const grid = cellsInSelection(result, draftRows, changed, primaryKeys, current, columnTypes, 'rows', columnOrder)
      void copyText(action === 'rows' ? formatTsv(grid.columns, grid.rows, 'values') : formatInsert(dialect, table, insertColumns || grid.columns, grid.rows, grid.types, schema))
      if (action === 'rows' && grid.rows.length) {
        onRowsCopied?.(grid.rows.map(row => Object.fromEntries(grid.columns.map((column, index) => [column, row[index] ?? null]))))
      }
      return
    }
    if (action === 'update') {
      // SET 取当前选中的字段，WHERE 优先主键；没有主键时 formatUpdate 退化成用选中字段定位。
      const picked = selectionRows(current, draftRows.length, result.rows.length)
      const full = cellsInSelection(result, draftRows, changed, primaryKeys, current, columnTypes, 'rows')
      // 新增行还没写库，没有「原记录」可定位，跳过；整段选区都是新增行时才真的没内容可生成。
      const rows = full.rows.filter((_, index) => (picked[index] ?? -1) >= 0)
      if (!rows.length) throw new Error('选区内只有新增行（尚未写库），没有可更新的记录。')
      const names = insertColumns?.length === full.columns.length ? insertColumns : full.columns
      void copyText(formatUpdate(dialect, table, rows, names, full.types,
        selectionColumns(current, result.columns.length),
        primaryKeys.map(key => result.columns.indexOf(key)).filter(index => index >= 0), schema))
      return
    }
    const grid = cellsInSelection(result, draftRows, changed, primaryKeys, current, columnTypes, 'range', columnOrder)
    const shape: CopyShape = action === 'field' || action.endsWith('fields') ? 'fields' : action.endsWith('both') ? 'both' : 'values'
    void copyText(action.startsWith('comma') ? formatCommaList(grid.columns, grid.rows, shape, grid.types, dialect) : formatTsv(grid.columns, grid.rows, shape))
  }

  const onPick=(action:CopyAction)=>{try{performPick(action)}catch(error){onCopyError?.(error instanceof Error?error.message:'无法生成复制内容。')}}

  const copyGrid = (current: GridSelection) => {
    const grid = cellsInSelection(result, draftRows, changed, primaryKeys, current, columnTypes, 'range', columnOrder)
    if (!grid.columns.length) return
    const single = grid.rows.length === 1 && grid.columns.length === 1
    void copyText(single ? plainCell(grid.rows[0][0]) : formatTsv(grid.columns, grid.rows, 'values'))
  }
  // 结果头「复制」按钮：有选区复制选区，无选区复制整张结果表（设计：复制结果（Ctrl+C））。
  const copyApi = useContext(ResultCopyContext)
  const copyHandler = useRef<() => void>(() => {})
  copyHandler.current = () => {
    const current = span()
    copyGrid(current ?? wholeGrid())
  }
  useEffect(() => copyApi?.register(() => copyHandler.current()), [copyApi])

  // 行删除：选区只认 range（含行号区的整行选区）；列选区与 `#` 表头整表全选不参与，避免把整表当成待删行。
  const deletionRows = (current: GridSelection | null | undefined): number[] => {
    if (!current || current.kind !== 'range') return []
    return selectionRows(current, draftRows.length, result.rows.length)
  }
  const targetRows = deletionRows(span())
  const deleteEnabled = !!onDeleteRows && !!canDeleteRows && !editing && targetRows.length > 0
  const deleteHandler = useRef<() => void>(() => {})
  deleteHandler.current = () => { if (deleteEnabled) onDeleteRows!(targetRows) }
  // 底栏唯一「删除」按钮与右键删除共用同一个处理器：按钮只经 context 触发，不复制选区判断。
  const rowDeleteApi = useContext(ResultRowDeleteContext)
  useEffect(() => rowDeleteApi?.register(() => deleteHandler.current()), [rowDeleteApi])
  useEffect(() => {
    rowDeleteApi?.report({ count: targetRows.length, enabled: !!onDeleteRows && !!canDeleteRows && targetRows.length > 0 })
  }, [rowDeleteApi, onDeleteRows, canDeleteRows, targetRows.length])

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Delete' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
      if (editing || !deleteEnabled) return
      const target = event.target as HTMLElement | null
      if (target?.closest('input,textarea,button,a,select,[contenteditable="true"]')) return
      const active = document.activeElement
      if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) return
      const node = root.current
      if (!node || (active !== node && !node.contains(active))) return
      if (textInsideCell(node)) return
      event.preventDefault()
      event.stopPropagation()
      deleteHandler.current()
      return
    }
    if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'c') return
    if (editing) return
    const active = document.activeElement
    if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) return
    const node = root.current
    if (!node || (active !== node && !node.contains(active))) return
    if (textInsideCell(node)) return
    const current = span()
    if (!current) return
    event.preventDefault()
    copyGrid(current)
  }

  const onPointerDown = (event: React.PointerEvent) => {
    // 编辑态只让编辑输入框自己处理鼠标；按在别的格子上仍要能拖选（按下时原生 blur 会先提交当前编辑）。
    if (event.button !== 0) return
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return
    if (event.target instanceof Element && event.target.closest('select, [contenteditable="true"], .db-grid-column-sort, .db-grid-column-pin, .db-grid-column-resizer')) return
    const column = columnFrom(event.target, root.current, true)
    const cell = cellFrom(event.target, root.current)
    // 行号列（有 data-row 无 data-col）也能拖动连选整行；单元格与列头仍走各自原有路径。
    const rowMode = cell !== null && cell.col < 0
    if (column === null && !cell) return
    endDrag.current?.()
    // 拖选结束后的那次 click 只在这里按需吞掉：不用定时器清零，避免真实设备上 click 晚到把拖选重置回单格。
    suppressClick.current = false
    const last = Math.max(0, result.columns.length - 1)
    const start = { x: event.clientX, y: event.clientY, row: cell?.row ?? 0, col: column ?? Math.max(0, cell!.col), header: column !== null, rowMode, moved: false, pointerId: event.pointerId }
    // 拖拽命中改用网格内可见单元格的矩形缓存：不依赖 document.elementFromPoint，
    // 真实宿主把工作台放在 Shadow DOM / 覆盖层里时，elementFromPoint 只会命中外层宿主。
    const geometry = collectDragGeometry(root.current)
    // 指针事件按帧合流：一帧内多次 pointermove 只按最后一次坐标算选区并提交一次。
    let frame = 0
    let latest: { x: number; y: number } | null = null
    const beginDrag = () => {
      start.moved = true
      setDragging(true)
      setMenu(undefined)
      if (start.rowMode) {
        anchor.current = { row: start.row, col: 0 }
        columnAnchor.current = null
      } else if (start.header) {
        anchor.current = null
        columnAnchor.current = start.col
      } else {
        anchor.current = { row: start.row, col: start.col }
        columnAnchor.current = null
      }
      window.getSelection()?.removeAllRanges()
      focusGrid()
      // 指针捕获：拖出网格/窗口仍能持续收到 move/up，松手位置由缓存矩形命中。
      try { root.current?.setPointerCapture(start.pointerId) } catch { /* 指针已结束或环境不支持捕获时退回 window 监听 */ }
      // 旧焦点格必须立刻收进新选区，否则拖动期间会出现两个高亮格、粘贴锚点也指向旧格。
      if (!start.header) onSelect?.({ row: start.row, col: Math.max(0, start.col) })
    }
    const flush = () => {
      frame = 0
      const point = latest
      latest = null
      if (!point || !geometry) return
      if (start.rowMode) {
        const row = hitDragRow(geometry, point.x, point.y)
        if (row === undefined || (!start.moved && row === start.row)) return
        if (!start.moved) beginDrag()
        const next: GridSelection = { kind: 'range', r1: start.row, c1: 0, r2: row, c2: last }
        setSelection(previous => sameSelection(previous, next) ? previous : next)
        return
      }
      if (start.header) {
        const col = hitDragColumn(geometry, point.x, point.y)
        if (col === null || (!start.moved && col === start.col)) return
        if (!start.moved) beginDrag()
        const selection = selectColumn(undefined, col, start.col, true, false, columnOrder)
        setSelection(previous => sameSelection(previous, selection) ? previous : selection)
        return
      }
      const next = hitDragCell(geometry, point.x, point.y)
      if (!next || (!start.moved && next.row === start.row && next.col === start.col)) return
      if (!start.moved) beginDrag()
      // 列重排后「视觉相邻 ≠ 原始下标相邻」：跨列拖选按显示位取列集，恒等排列仍走原区间。
      const span = columnsBetween(columnOrder, start.col, next.col)
      const selection: GridSelection = { kind: 'range', r1: start.row, c1: Math.min(start.col, next.col), r2: next.row, c2: Math.max(start.col, next.col), ...(span ? { columns: span } : {}) }
      setSelection(previous => sameSelection(previous, selection) ? previous : selection)
    }
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== start.pointerId) return
      if (!start.moved && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < 4) return
      // preventDefault 必须在事件派发期同步调用，挪进 rAF 就失效了。
      if (ev.cancelable) ev.preventDefault()
      latest = { x: ev.clientX, y: ev.clientY }
      if (!frame) frame = requestAnimationFrame(flush)
    }
    const up = (ev?: PointerEvent) => {
      if (ev && ev.pointerId !== start.pointerId) return
      if (frame) {
        cancelAnimationFrame(frame)
        // 松手落在新格子上时用松手坐标补一次最终提交，避免最后一格丢失。
        if (ev?.type === 'pointerup') latest = { x: ev.clientX, y: ev.clientY }
        flush()
      }
      try { if (root.current?.hasPointerCapture(start.pointerId)) root.current.releasePointerCapture(start.pointerId) } catch { /* ignore */ }
      if (start.moved) {
        setDragging(false)
        // 这次松手产生的 click 必须吞掉；不依赖 setTimeout(0)——真实窗口里 click 可能晚于下一轮任务到达。
        suppressClick.current = true
      }
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      endDrag.current = undefined
    }
    endDrag.current = up
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
  }

  // 鼠标选区状态机唯一入口：click 在捕获阶段处理，阻止 DataGrid 单元格自带的 onClick 再次改单选格。
  const onClickCapture = (event: React.MouseEvent) => {
    if (suppressClick.current) {
      suppressClick.current = false
      event.stopPropagation()
      event.preventDefault()
      return
    }
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return
    if (event.target instanceof Element && event.target.closest('button, a, select, [contenteditable="true"]')) {
      // 列头按钮走自己的列选/排序/置顶/列宽逻辑；行号按钮由下面的单元格分支统一处理。
      if (!event.target.closest('td.db-row-number')) return
    }
    const cell = cellFrom(event.target, root.current)
    if (!cell) return
    event.stopPropagation()
    focusGrid()
    columnAnchor.current = null
    const last = Math.max(0, result.columns.length - 1)
    if (cell.col < 0) {
      // 行号区：Shift+点击从锚点行扩展到当前行；普通点击整行选中并把焦点放在首列。
      if (event.shiftKey && anchor.current) {
        const next: GridSelection = { kind: 'range', r1: anchor.current.row, c1: 0, r2: cell.row, c2: last }
        setSelection(previous => sameSelection(previous, next) ? previous : next)
      } else {
        anchor.current = { row: cell.row, col: 0 }
        const next: GridSelection = { kind: 'range', r1: cell.row, c1: 0, r2: cell.row, c2: last }
        setSelection(previous => sameSelection(previous, next) ? previous : next)
      }
      if (selected?.row !== cell.row || selected?.col !== 0) onSelect?.({ row: cell.row, col: 0 })
      return
    }
    if (event.shiftKey && anchor.current) {
      const span = columnsBetween(columnOrder, anchor.current.col, cell.col)
      const next: GridSelection = { kind: 'range', r1: anchor.current.row, c1: Math.min(anchor.current.col, cell.col), r2: cell.row, c2: Math.max(anchor.current.col, cell.col), ...(span ? { columns: span } : {}) }
      setSelection(previous => sameSelection(previous, next) ? previous : next)
    } else {
      anchor.current = cell
      const next = cellSelection(cell)
      setSelection(previous => sameSelection(previous, next) ? previous : next)
    }
    if (selected?.row !== cell.row || selected?.col !== cell.col) onSelect?.(cell)
  }
  const openMenu = (event: React.MouseEvent, pos: CellPos) => {
    focusGrid()
    const last = Math.max(0, result.columns.length - 1)
    // 行号区右键：col -1 = 某一行的序号格，col -2 = 序号列表头（整表全选）。
    const rowMode = pos.col < 0
    const allRows = pos.col === -2
    setMenu({ x: event.clientX, y: event.clientY, row: pos.row, col: Math.max(0, pos.col), rowMode, allRows })
    setSelection(current => {
      if (rowMode) {
        if (allRows) return wholeGrid()
        // 只在「整行宽的选区」命中所点行时沿用：行号区右键的默认语义是选中整行，
        // 单格或半截列的选区不能拿来做整行操作的依据。框选多行后右键仍整段保留。
        const spanned = current?.kind === 'range'
          && Math.min(current.c1, current.c2) <= 0 && Math.max(current.c1, current.c2) >= last
          && selectionContains(current, { row: pos.row, col: 0 }, draftRows.length, result.rows.length)
        return spanned ? current : { kind: 'range', r1: pos.row, c1: 0, r2: pos.row, c2: last }
      }
      return current?.kind === 'columns'
        ? current.columns.includes(pos.col) ? current : { kind: 'columns', columns: [pos.col] }
        : selectionContains(current ?? undefined, pos, draftRows.length, result.rows.length) ? current : cellSelection(pos)
    })
    anchor.current = rowMode ? { row: pos.row, col: 0 } : pos
  }

  const onColumnSelect = (event: React.MouseEvent, col: number) => {
    window.getSelection()?.removeAllRanges()
    focusGrid()
    const start = columnAnchor.current
    setSelection(current => selectColumn(current ?? undefined, col, start, event.shiftKey, event.ctrlKey || event.metaKey, columnOrder))
    if (!event.shiftKey || columnAnchor.current === null) columnAnchor.current = col
    anchor.current = null
  }

  const onColumnContext = (event: React.MouseEvent, col: number) => {
    focusGrid()
    setSelection(current => current?.kind === 'columns' && current.columns.includes(col) ? current : { kind: 'columns', columns: [col] })
    columnAnchor.current = col
    anchor.current = null
    setMenu({ x: event.clientX, y: event.clientY, row: 0, col, header: true })
  }

  /**
   * 列头右键的置顶入口：目标是当前列选区（没有列选区就只针对点中的列）。
   * 列名重复时整体禁用——按名还原列序会取错列，宁可不给入口也不给错顺序。
   */
  const headerPinActions = (col: number) => {
    if (!onPinColumns) return undefined
    const picked = selection?.kind === 'columns' && selection.columns.length ? selection.columns : [col]
    const ordered = columnOrder ? [...picked].sort((a, b) => columnOrder.indexOf(a) - columnOrder.indexOf(b)) : [...picked].sort((a, b) => a - b)
    const names = ordered.map(index => result.columns[index]).filter((name): name is string => !!name)
    if (!canPinColumns(result.columns) || !names.length) {
      return { pin: { label: '置顶列', hint: canPinColumns(result.columns) ? '没有可置顶的列' : '列名重复，无法置顶', disabled: true, run: () => {} } }
    }
    const pinned = new Set((pinnedColumns ?? []).map(index => result.columns[index]).filter(Boolean))
    const allPinned = names.every(name => pinned.has(name))
    const label = names.length > 1
      ? `${allPinned ? '取消置顶' : '置顶'} ${names.length} 列`
      : allPinned ? '取消置顶' : '置顶列'
    return {
      pin: { label, run: () => onPinColumns(names, !allPinned) },
      reset: pinned.size ? { label: '恢复默认列顺序', run: () => onPinColumns([...pinned], false) } : undefined,
    }
  }

  return <div className={`db-grid-copy${dragging ? ' is-drag-selecting' : ''}`} ref={root} onKeyDown={onKeyDown} onPointerDown={onPointerDown}
    onDragStart={event => event.preventDefault()}
    onClickCapture={onClickCapture}>
    {cloneElement(children as React.ReactElement<Pick<DataGridProps, 'selection' | 'onSelectionChange' | 'onContext' | 'onColumnSelect' | 'onColumnContext'>>, { selection: selection ?? undefined, onSelectionChange: setSelection, onContext: openMenu, onColumnSelect, onColumnContext })}
    {overlay}
    {menu && (() => {
      // 列头与 `#` 表头右键不出现删除：前者是整列，后者会把整表当成一次删除目标。
      const rows = menu.header || menu.allRows ? [] : deletionRows(menu.rowMode ? (selection ?? { kind: 'range', r1: menu.row, c1: 0, r2: menu.row, c2: Math.max(0, result.columns.length - 1) }) : span())
      const canDelete = !!onDeleteRows && !!canDeleteRows && rows.length > 0
      return <GridCopyMenu x={menu.x} y={menu.y} anchor={root.current} header={menu.header} rowMode={menu.rowMode} insertHint={insertHint} updateHint={updateHint}
        onDelete={canDelete ? () => onDeleteRows!(rows) : undefined}
        deleteLabel={rows.length > 1 ? `删除选中 ${rows.length} 行` : '删除行'}
        deleteHint={deleteHint}
        columnActions={menu.header ? headerPinActions(menu.col) : undefined}
        copyExtra={menu.header || menu.rowMode ? undefined : typeof copyExtraMenu === 'function' ? copyExtraMenu(menu) : copyExtraMenu}
        extra={menu.header || menu.rowMode ? undefined : typeof extraMenu === 'function' ? extraMenu(menu) : extraMenu}
        onPick={onPick} onClose={() => { setMenu(undefined); focusGrid() }} />
    })()}
  </div>
}

function columnFrom(target: EventTarget | null, root: HTMLElement | null, headerOnly = false): number | null {
  const node = target instanceof Element ? target.closest(headerOnly ? 'th[data-col]' : 'th[data-col], td[data-col]') : null
  if (!node || !root?.contains(node)) return null
  const col = Number(node.getAttribute('data-col'))
  return Number.isInteger(col) ? col : null
}

function cellFrom(target: EventTarget | null, root?: HTMLElement | null): CellPos | null {
  const node = target instanceof Element ? target.closest('td[data-row]') : null
  if (!node || (root && !root.contains(node))) return null
  const row = Number(node.getAttribute('data-row'))
  if (!Number.isInteger(row)) return null
  const colAttr = node.getAttribute('data-col')
  if (colAttr == null) return { row, col: -1 }
  const col = Number(colAttr)
  return Number.isInteger(col) ? { row, col } : null
}

function textInsideCell(root: HTMLElement | null): string {
  const selection = window.getSelection()
  if (!root || !selection || selection.isCollapsed || !selection.rangeCount) return ''
  const node = selection.anchorNode
  const el = node instanceof Element ? node : node?.parentElement
  if (!el || !root.contains(el) || !el.closest('td[data-row]')) return ''
  return selection.toString()
}

type DragCellRect = { row: number; col: number; rect: DOMRect }
type DragColumnRect = { col: number; rect: DOMRect }
type DragRowRect = { row: number; rect: DOMRect }
type DragGeometry = {
  cells: DragCellRect[]
  pinnedCells: DragCellRect[]
  headers: DragColumnRect[]
  pinnedHeaders: DragColumnRect[]
  rows: DragRowRect[]
}

/** 拖拽开始时缓存可见单元格/列头/行号的视口矩形，拖拽中只做纯几何命中。 */
function collectDragGeometry(root: HTMLElement | null): DragGeometry | null {
  if (!root) return null
  const geometry: DragGeometry = { cells: [], pinnedCells: [], headers: [], pinnedHeaders: [], rows: [] }
  const rectOf = (node: Element): DOMRect | null => {
    const rect = node.getBoundingClientRect()
    return rect.width > 0 && rect.height > 0 ? rect : null
  }
  root.querySelectorAll<HTMLElement>('td[data-row][data-col]').forEach(node => {
    const row = Number(node.dataset.row)
    const col = Number(node.dataset.col)
    if (!Number.isInteger(row) || !Number.isInteger(col)) return
    const rect = rectOf(node)
    if (!rect) return
    const hit = { row, col, rect }
    ;(node.classList.contains('is-column-pinned') ? geometry.pinnedCells : geometry.cells).push(hit)
  })
  root.querySelectorAll<HTMLElement>('th[data-col]').forEach(node => {
    const col = Number(node.dataset.col)
    if (!Number.isInteger(col)) return
    const rect = rectOf(node)
    if (!rect) return
    const hit = { col, rect }
    ;(node.classList.contains('is-column-pinned') ? geometry.pinnedHeaders : geometry.headers).push(hit)
  })
  root.querySelectorAll<HTMLElement>('td.db-row-number[data-row]').forEach(node => {
    const row = Number(node.dataset.row)
    if (!Number.isInteger(row)) return
    const rect = rectOf(node)
    if (rect) geometry.rows.push({ row, rect })
  })
  return geometry
}

function pointInRect(rect: DOMRect, x: number, y: number): boolean {
  return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom
}

function nearestRect<T extends { rect: DOMRect }>(hits: readonly T[], x: number, y: number, axis: 'both' | 'x' | 'y'): T | undefined {
  let best: T | undefined
  let bestDistance = Number.POSITIVE_INFINITY
  for (const hit of hits) {
    const { left, right, top, bottom } = hit.rect
    const dx = axis === 'y' ? 0 : x < left ? left - x : x > right ? x - right : 0
    const dy = axis === 'x' ? 0 : y < top ? top - y : y > bottom ? y - bottom : 0
    const distance = dx * dx + dy * dy
    if (distance < bestDistance) { best = hit; bestDistance = distance }
  }
  return best
}

function hitDragCell(geometry: DragGeometry, x: number, y: number): CellPos | null {
  // 置顶列在视觉上压在滚动列之上，同时命中时必须先取置顶列。
  const pinned = geometry.pinnedCells.find(cell => pointInRect(cell.rect, x, y))
  if (pinned) return { row: pinned.row, col: pinned.col }
  const cell = geometry.cells.find(candidate => pointInRect(candidate.rect, x, y))
  if (cell) return { row: cell.row, col: cell.col }
  // 拖出表格边界后吸附到最近的可见格，不会因为离开单元格而回退成单选。
  const near = nearestRect([...geometry.pinnedCells, ...geometry.cells], x, y, 'both')
  return near ? { row: near.row, col: near.col } : null
}

function hitDragColumn(geometry: DragGeometry, x: number, _y: number): number | null {
  const inside = (hit: DragColumnRect) => x >= hit.rect.left && x <= hit.rect.right
  const header = geometry.pinnedHeaders.find(inside) ?? geometry.headers.find(inside)
  if (header) return header.col
  const near = nearestRect([...geometry.pinnedHeaders, ...geometry.headers], x, 0, 'x')
  return near ? near.col : null
}

function hitDragRow(geometry: DragGeometry, _x: number, y: number): number | undefined {
  const inside = (hit: DragRowRect) => y >= hit.rect.top && y <= hit.rect.bottom
  const row = geometry.rows.find(inside) ?? nearestRect(geometry.rows, 0, y, 'y')
  return row?.row
}
