import React, { cloneElement, useContext, useEffect, useRef, useState } from 'react'
import type { CellPos, DataGridProps } from '../data-grid.tsx'
import type { Dialect } from '../../shared/workbench.ts'
import { cellsInSelection, formatCommaList, formatInsert, formatTsv, formatUpdate, plainCell, writeClipboard, type CopyShape } from './format.ts'
import { cellSelection, selectColumn, selectionColumns, selectionContains, selectionRows, type GridSelection } from './selection.ts'
import { GridCopyMenu, type CopyAction } from './menu.tsx'
import { ResultCopyContext } from '../result-head-context.ts'

export function GridCopyShell({
  children, grid, dialect = 'mysql', schema = '', table = '', columnTypes = [], insertColumns, insertUnavailable, extraMenu, onCopyError,
}: {
  children: React.ReactElement
  /** 从 DataGrid 调用方传入的网格状态包；GridCopyShell 从此解构 result/draftRows/changed/primaryKeys/selected/editing，
   * 避免调用方在 GridCopyShell 和 DataGrid 两处重复挑选同一批字段。 */
  grid: Pick<DataGridProps, 'result' | 'draftRows' | 'changed' | 'primaryKeys' | 'selected' | 'editing'>
  dialect?: Dialect
  schema?: string
  table?: string
  insertColumns?: string[]
  insertUnavailable?: string
  columnTypes?: string[]
  extraMenu?: React.ReactNode | ((pos: CellPos) => React.ReactNode)
  onCopyError?(message: string): void
}): React.ReactElement {
  const { result, draftRows, changed, primaryKeys, selected, editing } = grid
  const root = useRef<HTMLDivElement>(null)
  const anchor = useRef<CellPos | null>(null)
  const columnAnchor = useRef<number | null>(null)
  const endDrag = useRef<(() => void) | undefined>(undefined)
  const suppressClick = useRef(false)
  const suppressTimer = useRef<number | undefined>(undefined)
  const [dragging, setDragging] = useState(false)
  const [selection, setSelection] = useState<GridSelection | null>()
  const previous = useRef({ result, selected })
  const [menu, setMenu] = useState<{ x: number; y: number; row: number; col: number; header?: boolean; rowMode?: boolean }>()
  useEffect(() => {
    if (previous.current.result !== result) {
      setSelection(null); setMenu(undefined)
      anchor.current = null; columnAnchor.current = null; suppressClick.current = false
      window.clearTimeout(suppressTimer.current)
      endDrag.current?.()
    } else if (previous.current.selected !== selected && selected) {
      // A new externally focused search hit can start a selection after a reset.
      setSelection(current => current === null ? cellSelection(selected) : current)
    }
    previous.current = { result, selected }
  }, [result, selected])
  useEffect(() => () => { endDrag.current?.(); window.clearTimeout(suppressTimer.current) }, [])

  const focusGrid = () => root.current?.querySelector<HTMLElement>('.db-grid-scroll')?.focus({ preventScroll: true })
  const span = (): GridSelection | undefined => selection === null ? undefined : selection ?? (selected ? cellSelection(selected) : undefined)
  // 整表选区：草稿行是负下标（-1 起），数据行从 0 起，两端各按自己的坐标系取，
  // 不能拼成 draftRows.length + result.rows.length - 1 这样一个「长度」（会越界取空）。
  const wholeGrid = (): GridSelection => ({
    kind: 'range',
    r1: -draftRows.length,
    c1: 0,
    r2: Math.max(-1, result.rows.length - 1),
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
      const grid = cellsInSelection(result, draftRows, changed, primaryKeys, current, columnTypes, 'rows')
      void copyText(action === 'rows' ? formatTsv(grid.columns, grid.rows, 'values') : formatInsert(dialect, table, insertColumns || grid.columns, grid.rows, grid.types, schema))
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
    const grid = cellsInSelection(result, draftRows, changed, primaryKeys, current, columnTypes)
    const shape: CopyShape = action === 'field' || action.endsWith('fields') ? 'fields' : action.endsWith('both') ? 'both' : 'values'
    void copyText(action.startsWith('comma') ? formatCommaList(grid.columns, grid.rows, shape, grid.types, dialect) : formatTsv(grid.columns, grid.rows, shape))
  }

  const onPick=(action:CopyAction)=>{try{performPick(action)}catch(error){onCopyError?.(error instanceof Error?error.message:'无法生成复制内容。')}}

  const copyGrid = (current: GridSelection) => {
    const grid = cellsInSelection(result, draftRows, changed, primaryKeys, current, columnTypes)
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

  const onKeyDown = (event: React.KeyboardEvent) => {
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
    if (event.button !== 0 || editing) return
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return
    if (event.target instanceof Element && event.target.closest('.db-grid-column-sort')) return
    const column = columnFrom(event.target, root.current, true)
    const cell = cellFrom(event.target, root.current)
    // 行号列（有 data-row 无 data-col）也能拖动连选整行；单元格与列头仍走各自原有路径。
    const rowMode = cell !== null && cell.col < 0
    if (column === null && !cell) return
    endDrag.current?.()
    window.clearTimeout(suppressTimer.current)
    suppressClick.current = false
    const last = Math.max(0, result.columns.length - 1)
    const start = { x: event.clientX, y: event.clientY, row: cell?.row ?? 0, col: column ?? Math.max(0, cell!.col), header: column !== null, rowMode, moved: false }
    const move = (ev: PointerEvent) => {
      if (!start.moved && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < 8) return
      const target = document.elementFromPoint(ev.clientX, ev.clientY)
      if (start.rowMode) {
        const row = cellFrom(target, root.current)?.row
        if (row === undefined || (!start.moved && row === start.row)) return
        if (!start.moved) {
          start.moved = true
          setDragging(true)
          setMenu(undefined)
          anchor.current = { row: start.row, col: 0 }
          columnAnchor.current = null
          focusGrid()
        }
        window.getSelection()?.removeAllRanges()
        if (ev.cancelable) ev.preventDefault()
        setSelection({ kind: 'range', r1: start.row, c1: 0, r2: row, c2: last })
        return
      }
      const next = start.header ? { row: 0, col: columnFrom(target, root.current) ?? -1 } : cellFrom(target, root.current)
      if (!next || next.col < 0 || (!start.moved && next.row === start.row && next.col === start.col)) return
      if (!start.moved) {
        start.moved = true
        setDragging(true)
        setMenu(undefined)
        anchor.current = start.header ? null : { row: start.row, col: start.col }
        columnAnchor.current = start.header ? start.col : null
        focusGrid()
      }
      window.getSelection()?.removeAllRanges()
      if (ev.cancelable) ev.preventDefault()
      setSelection(start.header
        ? selectColumn(undefined, next.col, start.col, true, false)
        : { kind: 'range', r1: start.row, c1: start.col, r2: next.row, c2: next.col })
    }
    const up = (ev?: PointerEvent) => {
      if (start.moved) {
        setDragging(false)
        if (ev?.type === 'pointerup' && ev.target instanceof Node && root.current?.contains(ev.target)) {
          suppressClick.current = true
          // The click generated by this release must not replace the drag selection.
          suppressTimer.current = window.setTimeout(() => { suppressClick.current = false }, 0)
        }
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

  const onClick = (event: React.MouseEvent) => {
    const cell = cellFrom(event.target)
    if (!cell) return
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return
    focusGrid()
    columnAnchor.current = null
    if (cell.col < 0) {
      const last = Math.max(0, result.columns.length - 1)
      // 行号区 Shift+点击：从锚点行扩展到当前行，整行整列（表格全宽）一起选中。
      if (event.shiftKey && anchor.current) {
        window.getSelection()?.removeAllRanges()
        setSelection({ kind: 'range', r1: anchor.current.row, c1: 0, r2: cell.row, c2: last })
        return
      }
      anchor.current = { row: cell.row, col: 0 }
      setSelection({ kind: 'range', r1: cell.row, c1: 0, r2: cell.row, c2: last })
      return
    }
    if (event.shiftKey && anchor.current) {
      window.getSelection()?.removeAllRanges()
      setSelection({ kind: 'range', r1: anchor.current.row, c1: anchor.current.col, r2: cell.row, c2: cell.col })
      return
    }
    anchor.current = cell
    setSelection(cellSelection(cell))
  }

  const onDoubleClick = (event: React.MouseEvent) => {
    const td = event.target instanceof Element ? event.target.closest('td[data-col]') : null
    if (!td) return
    window.setTimeout(() => {
      if (!td.isConnected || td.querySelector('input, textarea')) return
      const text = td.querySelector('.db-cell-text, .db-null')
      const selection = window.getSelection()
      if (!text || !selection) return
      const next = document.createRange()
      next.selectNodeContents(text)
      selection.removeAllRanges()
      selection.addRange(next)
    }, 0)
  }

  const openMenu = (event: React.MouseEvent, pos: CellPos) => {
    focusGrid()
    const last = Math.max(0, result.columns.length - 1)
    // 行号区右键：col -1 = 某一行的序号格，col -2 = 序号列表头（整表全选）。
    const rowMode = pos.col < 0
    const allRows = pos.col === -2
    setMenu({ x: event.clientX, y: event.clientY, row: pos.row, col: Math.max(0, pos.col), rowMode })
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
    setSelection(current => selectColumn(current ?? undefined, col, start, event.shiftKey, event.ctrlKey || event.metaKey))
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

  return <div className={`db-grid-copy${dragging ? ' is-drag-selecting' : ''}`} ref={root} onKeyDown={onKeyDown} onPointerDown={onPointerDown}
    onClickCapture={event => { if (suppressClick.current) { suppressClick.current = false; event.stopPropagation() } }} onClick={onClick} onDoubleClick={onDoubleClick}>
    {cloneElement(children as React.ReactElement<Pick<DataGridProps, 'selection' | 'onContext' | 'onColumnSelect' | 'onColumnContext'>>, { selection: selection ?? undefined, onContext: openMenu, onColumnSelect, onColumnContext })}
    {menu && <GridCopyMenu x={menu.x} y={menu.y} anchor={root.current} header={menu.header} rowMode={menu.rowMode} insertHint={insertHint} updateHint={updateHint} extra={menu.header || menu.rowMode ? undefined : typeof extraMenu === 'function' ? extraMenu(menu) : extraMenu} onPick={onPick} onClose={() => { setMenu(undefined); focusGrid() }} />}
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
