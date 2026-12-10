import React, { memo, useLayoutEffect, useRef, useState } from 'react'
import { Download, Ellipsis, FileJson } from 'lucide-react'
import { exportResult, type Result } from '../shared/workbench.ts'
import type {OracleValueContext} from './oracle-value-panel.tsx'
import type { ResultCatalog } from './sql/result-columns.ts'
import { QueryResultGrid } from './query-result-grid.tsx'
import { downloadBlob } from './workspace/parts/feedback/download.ts'
import { MenuSurface } from './workspace/parts/overlay/menu.tsx'
import type { MenuAnchor } from './workspace/parts/overlay/floating-surface.tsx'

export function resultSummary(result: Result, notice?: string): string {
  const hint = [notice, result.cellStates?.some(state=>state.status!=='complete')?'部分字段为预览，请通过字段详情读取完整值':'', result.message, result.truncated ? '达到上限，仅展示部分结果' : ''].filter(Boolean).join(' · ')
  return `共 ${result.rows.length} 行 · ${result.elapsedMs} ms${hint ? ` · ${hint}` : ''}`
}

/** filename 缺省时保持「导出当前页」的原文件名；全量导出传入带 all-<行数> 的名称。 */
export function downloadResult(result: Result, format: 'csv' | 'json', filename = `query-loaded-${result.rows.length}.${format}`): void {
  downloadBlob(exportResult(result, format), filename)
}

/** 结果头容器低于该宽度时，CSV/JSON 收进「更多导出」菜单（与 style.css 的 db-result 容器查询同档）。 */
const EXPORT_OVERFLOW_WIDTH = 430

export function ResultExportButtons({ result }: { result: Result }): React.ReactElement {
  const group = useRef<HTMLSpanElement>(null)
  const [menu, setMenu] = useState<MenuAnchor>()
  const [overflow, setOverflow] = useState(false)
  // 以结果头部容器宽度分档：宽档平铺 CSV/JSON；窄档保留「⋯」入口，导出能力不丢失。
  useLayoutEffect(() => {
    const element = group.current
    const owner = element?.closest('.db-query-result-head') ?? element?.closest('.db-query-result-frame')
    if (!owner) return
    const measure = () => setOverflow(owner.clientWidth > 0 && owner.clientWidth <= EXPORT_OVERFLOW_WIDTH)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(owner)
    return () => observer.disconnect()
  }, [])
  const action = overflow
    ? <button type="button" className="db-icon-button" aria-label="更多导出" title="更多导出" aria-haspopup="menu" aria-expanded={!!menu} onClick={event => setMenu({ element: event.currentTarget })}><Ellipsis size={12} strokeWidth={1.7} aria-hidden="true" /><span className="db-result-action-label">更多导出</span></button>
    : <>
        <button type="button" className="db-maintenance-small" aria-label="CSV" title="导出 CSV" onClick={() => downloadResult(result, 'csv')}><Download size={12} strokeWidth={1.7} aria-hidden="true" /><span className="db-result-action-label">CSV</span></button>
        <button type="button" className="db-maintenance-small" aria-label="JSON" title="导出 JSON" onClick={() => downloadResult(result, 'json')}><FileJson size={12} strokeWidth={1.7} aria-hidden="true" /><span className="db-result-action-label">JSON</span></button>
      </>
  const buttons = <span ref={group} className="db-result-export-actions">
    {action}
    {overflow && menu && <MenuSurface anchor={menu} close={() => setMenu(undefined)} label="更多导出">
      <button type="button" role="menuitem" onClick={() => downloadResult(result, 'csv')}><Download size={13} aria-hidden="true" />导出 CSV</button>
      <button type="button" role="menuitem" onClick={() => downloadResult(result, 'json')}><FileJson size={13} aria-hidden="true" />导出 JSON</button>
    </MenuSurface>}
  </span>
  // 就地渲染，由调用方放进结果头动作组的指定位置（按设计顺序：复制 → CSV/JSON → 收起 → 删除）。
  // 不再 portal 到头部槽位：portal 只能追加到末尾，视觉顺序会与 DOM/Tab 顺序分离。
  return buttons
}

function ReadonlyResultGridContents({ result,valueContext,catalog }: { result: Result;valueContext?:OracleValueContext;catalog?:ResultCatalog }): React.ReactElement {
  const [selected, setSelected] = useState<{ row: number; col: number }>()
  const row = selected ? result.rows[selected.row] : undefined
  const raw = selected && row ? row[selected.col] : undefined
  return <QueryResultGrid
    valueContext={valueContext}
    catalog={catalog}
    result={result}
    readOnly
    allowInsert={false}
    primaryKeys={emptyKeys}
    changed={emptyChanges}
    draftRows={emptyDrafts}
    selected={selected}
    onSelect={setSelected}
    onEditStart={() => {}}
    onEditCommit={() => {}}
    onEditCancel={() => {}}
    onRowSelect={rowIndex => setSelected({ row: rowIndex, col: 0 })}
    detailColumn={selected ? result.columns[selected.col] : undefined}
    detailValue={raw}
  />
}

export const ReadonlyResultGrid = memo(ReadonlyResultGridContents)

const emptyKeys: string[] = []
const emptyChanges = {}
const emptyDrafts: [] = []
