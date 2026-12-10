import { useState } from 'react'
import { IconButton } from '../workspace/parts/controls/button.tsx'
import { SqlPickersSlot } from '../sql-pickers-slot.tsx'
import { Check, Download, FileJson, Pin, PinOff, Plus, Trash2, X } from 'lucide-react'
import type { Connection, WorkspaceBridge } from '../../shared/workbench.ts'
import type { SchemaCache } from '../schema/schema-cache.ts'
import { DEFAULT_QUERY_PAGE_SIZE } from '../../shared/limits.ts'
import { MenuSurface } from '../workspace/parts/overlay/menu.tsx'
import type { MenuAnchor } from '../workspace/parts/overlay/floating-surface.tsx'

export function SqlTabToolbarExtras({ bridge, connection, connections, onConnectionChange, schema, schemas, cache, onSchemaChange, picked, onPickTable, templateReloadKey, onInsert, keepResults, setKeepResults }: {
  bridge: WorkspaceBridge
  connection: Connection
  connections?: readonly Connection[]
  onConnectionChange?(id: string): void
  schema: string
  schemas: string[]
  cache: SchemaCache
  onSchemaChange(schema: string): void
  picked: string
  onPickTable(name: string): void
  templateReloadKey?: number
  onInsert(sql: string): void
  keepResults: boolean
  setKeepResults(updater: (value: boolean) => boolean): void
}): React.ReactElement {
  return <>
    <IconButton className="db-sql-keep-result" label={keepResults ? '保留上次结果：已开启' : '保留上次结果：已关闭'}
      aria-pressed={keepResults} onClick={() => setKeepResults(value => !value)}>
      {keepResults ? <Pin size={15} /> : <PinOff size={15} />}
    </IconButton>
    <SqlPickersSlot bridge={bridge} connection={connection} connections={connections} onConnectionChange={onConnectionChange}
      schema={schema} schemas={schemas} cache={cache} onSchemaChange={onSchemaChange}
      picked={picked} onPickTable={onPickTable} templateReloadKey={templateReloadKey} onInsert={onInsert} />
  </>
}

export function SqlTabResultActions({ pagedResult, busy, saving, pageIndex, turnManualPage, exporting, exportAll, cancelExport, singleSelect, capabilityBusy, maintenanceReason, editLocked, capability, cell, hasEdits, addRow, deleteSelected, save, discardEdits, uncertainSave, gridHint }: {
  pagedResult?: { message?: string; truncated?: boolean }
  busy: boolean
  saving: boolean
  pageIndex: number
  turnManualPage(delta: number): void
  /** 非 undefined 表示全量导出进行中，数值为已读取行数。 */
  exporting?: number
  exportAll(format: 'csv' | 'json'): void
  cancelExport(): void
  singleSelect: boolean
  capabilityBusy: boolean
  maintenanceReason?: string
  editLocked: boolean
  capability?: { canInsert?: boolean; canDelete?: boolean }
  cell?: { row: number; col: number }
  hasEdits: boolean
  addRow(): void
  deleteSelected(): void
  save(): void
  discardEdits(): void
  uncertainSave: { current: boolean }
  gridHint: string
}): React.ReactElement {
  const [exportMenu, setExportMenu] = useState<MenuAnchor>()
  const exportingNow = exporting !== undefined
  return <>
    {pagedResult && <>
      <button type="button" className="db-maintenance-small" aria-label="上一页" title={pagedResult.message} disabled={busy || saving || exportingNow || pageIndex <= 0} onClick={() => turnManualPage(-1)}>上一页</button>
      <span className="db-muted" title={pagedResult.message}>第 {pageIndex + 1} 页 · 每页 {DEFAULT_QUERY_PAGE_SIZE} 行</span>
      <button type="button" className="db-maintenance-small" aria-label="下一页" title={pagedResult.message} disabled={busy || saving || exportingNow || !pagedResult.truncated} onClick={() => turnManualPage(1)}>下一页</button>
    </>}
    {exportingNow
      ? <button type="button" className="db-maintenance-small" aria-label="取消导出" title="停止逐页拉取，不会生成文件" onClick={cancelExport}>取消导出 {exporting} 行</button>
      : pagedResult && <button type="button" className="db-maintenance-small" aria-label="导出全部" title="逐页拉取全部结果后导出" aria-haspopup="menu" aria-expanded={!!exportMenu} onClick={event => setExportMenu({ element: event.currentTarget })}>导出全部</button>}
    {exportMenu && !exportingNow && pagedResult && <MenuSurface anchor={exportMenu} close={() => setExportMenu(undefined)} label="导出全部">
      <button type="button" role="menuitem" onClick={() => exportAll('csv')}><Download size={13} aria-hidden="true" />导出全部 CSV</button>
      <button type="button" role="menuitem" onClick={() => exportAll('json')}><FileJson size={13} aria-hidden="true" />导出全部 JSON</button>
    </MenuSurface>}
    {singleSelect && (capabilityBusy
      ? <span className="db-muted">正在检查维护能力…</span>
      : maintenanceReason ? <span title={maintenanceReason}>不可维护<span className="db-maintenance-reason">：{maintenanceReason}</span></span> : null)}
    <IconButton data-db-action="row-add" label="新增行" disabled={editLocked || !capability?.canInsert} onClick={() => void addRow()}>
      <Plus size={14} strokeWidth={1.7} aria-hidden="true" />
    </IconButton>
    <IconButton data-db-action="row-delete" label="删除行" disabled={editLocked || !capability?.canDelete || cell == null || cell.row < 0} onClick={() => void deleteSelected()}>
      <Trash2 size={14} strokeWidth={1.7} aria-hidden="true" />
    </IconButton>
    <IconButton data-db-action="row-save" label="保存修改" disabled={editLocked || !hasEdits} onClick={() => void save()}>
      <Check size={14} strokeWidth={1.7} aria-hidden="true" />
    </IconButton>
    <IconButton data-db-action="row-discard" label={uncertainSave.current ? '丢弃旧草稿并刷新' : '撤销修改'} disabled={saving || !hasEdits} onClick={discardEdits}>
      <X size={14} strokeWidth={1.7} aria-hidden="true" />
    </IconButton>
    {gridHint && <span className="db-muted db-query-result-hint" role="status" title={gridHint}>{gridHint}</span>}
  </>
}
