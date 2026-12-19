import { useState } from 'react'
import { IconButton } from '../workspace/parts/controls/button.tsx'
import { ResultRowDeleteButton } from '../row-delete-button.tsx'
import { SqlPickersSlot } from '../sql-pickers-slot.tsx'
import { ChevronLeft, ChevronRight, Copy, Download, FileJson, Pin, PinOff, Plus, Redo2, Search, Undo2 } from 'lucide-react'
import type { Connection } from '../../shared/workbench.ts'
import type { SchemaCache } from '../schema/schema-cache.ts'
import { DEFAULT_QUERY_PAGE_SIZE } from '../../shared/limits.ts'
import { MenuSurface } from '../workspace/parts/overlay/menu.tsx'
import type { MenuAnchor } from '../workspace/parts/overlay/floating-surface.tsx'

export function SqlTabToolbarExtras({ connection, schema, schemas, cache, onSchemaChange, picked, onPickTable, keepResults, setKeepResults }: {
  connection: Connection
  schema: string
  schemas: string[]
  cache: SchemaCache
  onSchemaChange(schema: string): void
  picked: string
  onPickTable(name: string): void
  keepResults: boolean
  setKeepResults(updater: (value: boolean) => boolean): void
}): React.ReactElement {
  return <>
    <IconButton className="db-sql-keep-result" label={keepResults ? '保留上次结果：已开启' : '保留上次结果：已关闭'}
      aria-pressed={keepResults} onClick={() => setKeepResults(value => !value)}>
      {keepResults ? <Pin size={15} /> : <PinOff size={15} />}
    </IconButton>
    <SqlPickersSlot connection={connection}
      schema={schema} schemas={schemas} cache={cache} onSchemaChange={onSchemaChange}
      picked={picked} onPickTable={onPickTable} />
  </>
}

export function SqlTabResultActions({ pagedResult, busy, saving, pageIndex, turnManualPage, exporting, exportAll, cancelExport, singleSelect, capabilityBusy, maintenanceReason, editLocked, capability, hasEdits, canUndo, canRedo, onUndo, onRedo, addRow, save, discardEdits, uncertainSave, searchOpen, onOpenSearch, copiedRowCount, onPasteCopiedRow, showEditActions }: {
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
  capability?: { canInsert?: boolean; canDelete?: boolean; deleteReason?: string }
  hasEdits: boolean
  canUndo?: boolean
  canRedo?: boolean
  onUndo?(): void
  onRedo?(): void
  addRow(): void
  save(): void
  discardEdits(): void
  uncertainSave: { current: boolean }
  gridHint: string
  searchOpen?: boolean
  onOpenSearch?(): void
  copiedRowCount?: number
  onPasteCopiedRow?(): void
  /** 可写单结果集：把取消/确认编辑按钮常驻在底栏，不再用浮动操作岛。 */
  showEditActions?: boolean
}): React.ReactElement {
  const [exportMenu, setExportMenu] = useState<MenuAnchor>()
  const exportingNow = exporting !== undefined
  const paged = !!pagedResult
  const multiPage = paged && (pageIndex > 0 || !!pagedResult?.truncated)
  return <>
    {singleSelect && (capabilityBusy
      ? <span className="db-status-note">正在检查维护能力…</span>
      : maintenanceReason ? <span className="db-status-note" title={maintenanceReason}>不可维护<span className="db-maintenance-reason">：{maintenanceReason}</span></span> : null)}
    <button type="button" className={`sact${searchOpen ? ' on' : ''}`} data-db-action="grid-search" aria-label="查找，快捷键 Ctrl F" title="在结果中查找（Ctrl+F）" onClick={onOpenSearch}>
      <Search size={12} strokeWidth={1.7} aria-hidden="true" /><span>查找</span>{!searchOpen && <kbd className="kbd">Ctrl F</kbd>}
    </button>
    {copiedRowCount ? <button type="button" className="sact is-copied-paste" data-db-action="row-paste-copied" aria-label={`已复制 ${copiedRowCount} 行 · 粘贴为新行`} title="把最近复制的行粘贴为新增草稿行" onClick={onPasteCopiedRow}>
      <Copy size={12} strokeWidth={1.7} aria-hidden="true" /><span>粘贴为新行</span>
    </button> : null}
    <button type="button" className="sact" data-db-action="row-add" aria-label="新增行" title="新增草稿行" disabled={editLocked || !capability?.canInsert} onClick={() => void addRow()}>
      <Plus size={12} strokeWidth={1.7} aria-hidden="true" /><span>新增行</span>
    </button>
    <ResultRowDeleteButton variant="status" extraDisabled={editLocked || !capability?.canDelete} hint={capability?.deleteReason || maintenanceReason} />
    {showEditActions && <div className="db-foot-edit-actions" role="group" aria-label="编辑操作">
      <button type="button" className="db-foot-edit-icon" data-db-action="row-undo" aria-label="撤销" title="撤销 (Ctrl+Z)" disabled={saving || !canUndo} onClick={onUndo}><Undo2 size={13} strokeWidth={1.7} aria-hidden="true" /></button>
      <button type="button" className="db-foot-edit-icon" data-db-action="row-redo" aria-label="重做" title="重做 (Ctrl+Y)" disabled={saving || !canRedo} onClick={onRedo}><Redo2 size={13} strokeWidth={1.7} aria-hidden="true" /></button>
      <span className="db-foot-edit-sep" aria-hidden="true" />
      <button type="button" className="db-foot-edit-button" data-db-action="row-discard" disabled={saving || (!hasEdits && !uncertainSave.current)} title={uncertainSave.current ? '丢弃旧草稿并刷新' : '撤销全部未保存修改'} onClick={discardEdits}>
        {uncertainSave.current ? '丢弃旧草稿' : '取消'}
      </button>
      <button type="button" className="db-foot-edit-button is-primary" data-db-action="row-save" disabled={saving || editLocked || !hasEdits} title="查看变更对比并确认保存" onClick={() => void save()}>确认修改</button>
    </div>}
    {exportingNow
      ? <button type="button" className="sact" aria-label="取消导出" title="停止逐页拉取，不会生成文件" onClick={cancelExport}><span>取消导出 {exporting} 行</span></button>
      : paged && <button type="button" className="sact" aria-label="导出全部" title="逐页拉取全部结果后导出" aria-haspopup="menu" aria-expanded={!!exportMenu} onClick={event => setExportMenu({ element: event.currentTarget })}><Download size={12} strokeWidth={1.7} aria-hidden="true" /><span>导出全部</span></button>}
    {exportMenu && !exportingNow && paged && <MenuSurface anchor={exportMenu} close={() => setExportMenu(undefined)} label="导出全部">
      <button type="button" role="menuitem" onClick={() => exportAll('csv')}><Download size={13} aria-hidden="true" />导出全部 CSV</button>
      <button type="button" role="menuitem" onClick={() => exportAll('json')}><FileJson size={13} aria-hidden="true" />导出全部 JSON</button>
    </MenuSurface>}
    {multiPage && <><span className="ssep" aria-hidden="true" /><div className="spager" role="group" aria-label="分页">
      <button type="button" aria-label="上一页" title="上一页" disabled={busy || saving || exportingNow || pageIndex <= 0} onClick={() => turnManualPage(-1)}><ChevronLeft size={12} strokeWidth={1.8} aria-hidden="true" /></button>
      <span className="idx" title={`第 ${pageIndex + 1} 页${pagedResult?.message ? ` · ${pagedResult.message}` : ''}`}>{pageIndex + 1} / {pagedResult?.truncated ? '…' : pageIndex + 1}</span>
      <button type="button" aria-label="下一页" title="下一页" disabled={busy || saving || exportingNow || !pagedResult?.truncated} onClick={() => turnManualPage(1)}><ChevronRight size={12} strokeWidth={1.8} aria-hidden="true" /></button>
      <span className="pgsize" title={`每页 ${DEFAULT_QUERY_PAGE_SIZE} 行`}>{DEFAULT_QUERY_PAGE_SIZE} 行/页</span>
    </div></>}
  </>
}
