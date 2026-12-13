import React, { memo, useState } from 'react'
import { ChevronDown, Copy, Download, FileJson } from 'lucide-react'
import { exportResult, type Result } from '../shared/workbench.ts'
import type {OracleValueContext} from './oracle-value-panel.tsx'
import type { ResultCatalog } from './sql/result-columns.ts'
import { QueryResultGrid } from './query-result-grid.tsx'
import { downloadBlob } from './workspace/parts/feedback/download.ts'
import { MenuSurface } from './workspace/parts/overlay/menu.tsx'
import type { MenuAnchor } from './workspace/parts/overlay/floating-surface.tsx'
import { ResultCopyContext } from './result-head-context.ts'

export function resultSummary(result: Result, notice?: string): string {
  const hint = [notice, result.cellStates?.some(state=>state.status!=='complete')?'部分字段为预览，请通过字段详情读取完整值':'', result.message, result.truncated ? '达到上限，仅展示部分结果' : ''].filter(Boolean).join(' · ')
  return `共 ${result.rows.length} 行 · ${result.elapsedMs} ms${hint ? ` · ${hint}` : ''}`
}

/** filename 缺省时保持「导出当前页」的原文件名；全量导出传入带 all-<行数> 的名称。 */
export function downloadResult(result: Result, format: 'csv' | 'json', filename = `query-loaded-${result.rows.length}.${format}`): void {
  downloadBlob(exportResult(result, format), filename)
}

/** 结果头容器低于该宽度时，CSV/JSON 收进「更多导出」菜单（与 style.css 的 db-result 容器查询同档）。 */
export function ResultExportButtons({ result }: { result: Result }): React.ReactElement {
  const [menu, setMenu] = useState<MenuAnchor>()
  // 「复制」并入本下拉（2026-12-13 裁决）：动作组只留「导出 ⌄」，菜单里先复制、再两种导出。
  const copy = React.useContext(ResultCopyContext)
  // 单一「导出」按钮 + 下拉（2026-12-12 裁决）：CSV / JSON 不再各占一个位置，
  // 结果头动作组只留一个导出入口，宽窄档同一形态（不再按宽度在平铺/省略号之间切换）。
  return <span className="db-result-export-actions">
    <button type="button" className="db-maintenance-small" aria-label="导出" title="导出结果" aria-haspopup="menu" aria-expanded={!!menu} onClick={event => { const element = event.currentTarget; setMenu(current => current ? undefined : { element }) }}>
      <Download size={12} strokeWidth={1.7} aria-hidden="true" />
      <span className="db-result-action-label">导出</span>
      <ChevronDown size={11} strokeWidth={1.7} aria-hidden="true" />
    </button>
    {menu && <MenuSurface anchor={menu} close={() => setMenu(undefined)} label="导出">
      {copy && <button type="button" role="menuitem" onClick={() => { setMenu(undefined); copy.run() }}><Copy size={13} aria-hidden="true" />复制结果</button>}
      <button type="button" role="menuitem" onClick={() => { setMenu(undefined); downloadResult(result, 'csv') }}><Download size={13} aria-hidden="true" />导出 CSV</button>
      <button type="button" role="menuitem" onClick={() => { setMenu(undefined); downloadResult(result, 'json') }}><FileJson size={13} aria-hidden="true" />导出 JSON</button>
    </MenuSurface>}
  </span>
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
