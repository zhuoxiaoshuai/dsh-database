import { useCallback, useRef, useState } from 'react'
import type React from 'react'
import { useDragResize } from './use-drag-resize.ts'

/** 列宽拖拽硬上限：只防失控，超过后由网格自身横向滚动承接，不做列压缩。 */
export const COLUMN_RESIZE_MAX_WIDTH = 1200

export type ColumnResizeConfig = {
  /** 当前列宽，顺序与 colgroup 中可拖拽列一致。 */
  widths: readonly number[]
  /** 双击把手恢复的默认宽度（结果表格为内容测量值，对象列表为列定义值）。 */
  defaults: readonly number[]
  /** 每列下限，拖到边界即停住。 */
  minWidth(index: number): number
  /** 每列上限，拖到边界即停住。 */
  maxWidth(index: number): number
  /** 松手/双击时提交一次新列宽，拖拽过程不逐帧回调。 */
  onChange(widths: number[]): void
  /** 固定前置列（如结果表格的 36px 行号列）宽度，用于同步表宽。 */
  leadingWidth?: number
  tableRef: React.RefObject<HTMLTableElement>
  colRefs: React.MutableRefObject<(HTMLTableColElement | null)[]>
}

export type ColumnResizeHandle = {
  beginResize(event: React.PointerEvent, index: number): void
  resetColumn(index: number): void
  /** 正在拖拽的列序号：用于把手高亮与文字选择锁定。 */
  resizingIndex: number | null
}

/**
 * 全站唯一的列宽拖拽实现：只改目标列，表宽 = 前置列 + 各列宽之和。
 * 拖拽期间直接改 col/table 的内联宽度，避免长结果集每一帧重渲染整张表。
 */
export function useColumnResize(config: ColumnResizeConfig): ColumnResizeHandle {
  const configRef = useRef(config)
  configRef.current = config
  const dragRef = useRef<{ index: number; from: number; width: number } | null>(null)
  const [resizingIndex, setResizingIndex] = useState<number | null>(null)

  const applyWidth = useCallback((index: number, width: number): void => {
    const { colRefs, tableRef, widths, leadingWidth = 0 } = configRef.current
    const col = colRefs.current[index]
    if (col) col.style.width = `${width}px`
    const table = tableRef.current
    if (!table) return
    const total = widths.reduce((sum, current, at) => sum + (at === index ? width : current), leadingWidth)
    table.style.width = `${total}px`
  }, [])

  const finish = useCallback((): void => {
    const drag = dragRef.current
    if (!drag) return
    dragRef.current = null
    setResizingIndex(null)
    const { widths, onChange } = configRef.current
    if (widths[drag.index] === drag.width) return
    onChange(widths.map((width, index) => index === drag.index ? drag.width : width))
  }, [])

  const move = useDragResize((start, current) => {
    const drag = dragRef.current
    if (!drag) return
    const { minWidth, maxWidth } = configRef.current
    const raw = Math.round(drag.from + current.clientX - start.clientX)
    const width = Math.min(maxWidth(drag.index), Math.max(minWidth(drag.index), raw))
    if (width === drag.width) return
    drag.width = width
    applyWidth(drag.index, width)
  }, finish)

  const beginResize = useCallback((event: React.PointerEvent, index: number): void => {
    // 把手位于列头/网格内部：拦住冒泡，避免 pointerdown 激活列选中或单元格选区。
    event.stopPropagation()
    const { widths, defaults } = configRef.current
    const from = widths[index] ?? defaults[index]
    // 先让基座收尾上一次拖拽（若有），再登记本次，避免收尾逻辑把新拖拽一起结束。
    move(event)
    dragRef.current = { index, from, width: from }
    setResizingIndex(index)
  }, [move])

  const resetColumn = useCallback((index: number): void => {
    const { widths, defaults, onChange } = configRef.current
    const width = defaults[index]
    if (width == null || widths[index] === width) return
    applyWidth(index, width)
    onChange(widths.map((current, at) => at === index ? width : current))
  }, [applyWidth])

  return { beginResize, resetColumn, resizingIndex }
}
