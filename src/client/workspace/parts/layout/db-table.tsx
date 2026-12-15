import React, { useState } from 'react'
import { dbRowClass, nextDbSort, sortDbRows, type DbSortOrder } from './db-table.ts'

export type DbColumn<T> = {
  key: string
  title: React.ReactNode
  width?: number | string
  /** 列级类名：用于窄屏按列隐藏或调整单元格表现。 */
  className?: string
  align?: 'left' | 'right' | 'center'
  sortable?: boolean
  compare?(left: unknown, right: unknown): number
  render?(row: T, index: number): React.ReactNode
}

function cellValue<T>(row: T, key: string): unknown {
  return (row as Record<string, unknown>)[key]
}

/** Read-only grid. Editing, copy and search stay on the query DataGrid. */
export function DbTable<T>({ columns, rows, rowKey, empty = '没有数据。', loading = false, sortKey, sortOrder, onSort, activeKey, onRowClick, onRowDoubleClick, onRowContextMenu, numbered = false, expandedKey, renderExpanded, fixed = false }: {
  columns: readonly DbColumn<T>[]
  rows: readonly T[]
  rowKey(row: T, index: number): string | number
  empty?: React.ReactNode
  loading?: boolean
  sortKey?: string
  sortOrder?: DbSortOrder
  onSort?(key: string): void
  activeKey?: string | number
  onRowClick?(row: T, index: number): void
  onRowDoubleClick?(row: T, index: number): void
  /** 行级右键；调用方按显示顺序拿到的 index 与 rows 排序结果一致。 */
  onRowContextMenu?(row: T, index: number, event: React.MouseEvent<HTMLTableRowElement>): void
  numbered?: boolean
  /** 二级展开：命中该 key 的行紧随其后插入一行，承载子表格（如消费方 IP 列表）。 */
  expandedKey?: string | number
  renderExpanded?(row: T, index: number): React.ReactNode
  /** 固定列宽：内容变化（读取中→数值、行内展开）不再改变各列宽度，避免整表抖动。 */
  fixed?: boolean
}): React.ReactElement {
  const [localKey, setLocalKey] = useState<string>()
  const [localOrder, setLocalOrder] = useState<DbSortOrder>()
  const key = onSort ? sortKey : localKey
  const order = onSort ? sortOrder : localOrder
  const shown = sortDbRows(rows, key, order, cellValue, columns.find(column => column.key === key)?.compare)
  const sortBy = (column: string) => {
    if (onSort) { onSort(column); return }
    const next = nextDbSort(localKey, localOrder, column)
    setLocalKey(next.key)
    setLocalOrder(next.order)
  }
  return <div className="db-table">
    {loading && <p className="db-info-note" role="status">正在读取…</p>}
    <div className="db-grid-scroll">
      <table className="db-grid" style={fixed ? { tableLayout: 'fixed' } : undefined}>
        <thead><tr>
          {numbered && <th className="db-row-number">#</th>}
          {columns.map(column => <th key={column.key} className={column.className} style={{ width: column.width, textAlign: column.align }}>
            {column.sortable
              ? <button type="button" title="点击列头排序" onClick={() => sortBy(column.key)}>{column.title}{key === column.key ? (order === 'asc' ? ' ↑' : order === 'desc' ? ' ↓' : '') : ''}</button>
              : column.title}
          </th>)}
        </tr></thead>
        <tbody>
          {shown.map((row, index) => {
            const id = rowKey(row, index)
            const expanded = renderExpanded !== undefined && expandedKey !== undefined && expandedKey === id
            return <React.Fragment key={id}>
              <tr className={dbRowClass(activeKey !== undefined && activeKey === id)}
                onClick={onRowClick ? () => onRowClick(row, index) : undefined}
                onDoubleClick={onRowDoubleClick ? () => onRowDoubleClick(row, index) : undefined}
                onContextMenu={onRowContextMenu ? event => { event.preventDefault(); onRowContextMenu(row, index, event) } : undefined}>
                {numbered && <td className="db-row-number">{index + 1}</td>}
                {columns.map(column => <td key={column.key} className={column.className} style={{ textAlign: column.align }}>{column.render ? column.render(row, index) : cellValue(row, column.key) == null ? '' : String(cellValue(row, column.key))}</td>)}
              </tr>
              {expanded && <tr className="db-row-expanded">
                <td colSpan={columns.length + (numbered ? 1 : 0)} style={{ padding: 0, background: 'transparent' }}>
                  {renderExpanded!(row, index)}
                </td>
              </tr>}
            </React.Fragment>
          })}
        </tbody>
      </table>
    </div>
    {!loading && !shown.length && <p className="db-info-note">{empty}</p>}
  </div>
}
