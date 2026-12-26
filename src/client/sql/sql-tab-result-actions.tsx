import { useState } from 'react'
import { IconButton } from '../workspace/parts/controls/button.tsx'
import { ResultRowDeleteButton } from '../row-delete-button.tsx'
import { SqlTableSlot } from '../sql-pickers-slot.tsx'
import { Check, ChevronLeft, ChevronRight, Copy, Download, FileDiff, FileJson, Pin, PinOff, Plus, Redo2, Search, Undo2, X } from 'lucide-react'
import type { Connection } from '../../shared/workbench.ts'
import type { SchemaCache } from '../schema/schema-cache.ts'
import { DEFAULT_QUERY_PAGE_SIZE } from '../../shared/limits.ts'
import { MenuSurface } from '../workspace/parts/overlay/menu.tsx'
import type { MenuAnchor } from '../workspace/parts/overlay/floating-surface.tsx'
import type { ResultViewMode } from '../vertical-record-model.ts'

export function SqlTabToolbarExtras({ connection, schema, cache, picked, onPickTable, keepResults, setKeepResults }: {
  connection: Connection
  schema: string
  cache: SchemaCache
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
    <SqlTableSlot connection={connection}
      schema={schema} cache={cache} picked={picked} onPickTable={onPickTable} />
  </>
}

/** 结果底栏左侧操作组：查找 / 新增 / 删除 / 撤销 / 重做 / 确认(✓)/取消(×)，纯图标 + title 提示。 */
export function SqlTabResultLeadingActions({ editLocked, capability, maintenanceReason, saving, capabilityBusy, hasEdits, canUndo, canRedo, onUndo, onRedo, addRow, save, discardEdits, uncertainSave, showEditActions, searchOpen, onOpenSearch }: {
  editLocked: boolean
  capability?: { canInsert?: boolean; canDelete?: boolean; deleteReason?: string }
  maintenanceReason?: string
  saving: boolean
  capabilityBusy: boolean
  hasEdits: boolean
  canUndo?: boolean
  canRedo?: boolean
  onUndo?(): void
  onRedo?(): void
  addRow(): void
  save(): void
  discardEdits(): void
  uncertainSave: { current: boolean }
  showEditActions?: boolean
  searchOpen?: boolean
  onOpenSearch?(): void
}): React.ReactElement {
  return <div className="db-foot-edit-actions" role="group" aria-label="结果操作">
    <button type="button" className={`db-foot-edit-icon${searchOpen ? ' is-on' : ''}`} data-db-action="grid-search" aria-label="查找，快捷键 Ctrl F" title="在结果中查找（Ctrl+F）" aria-pressed={searchOpen} onClick={onOpenSearch}>
      <Search size={14} strokeWidth={1.7} aria-hidden="true" />
    </button>
    <span className="db-foot-edit-sep" aria-hidden="true" />
    <button type="button" className="db-foot-edit-icon" data-db-action="row-add" aria-label="新增行" title="新增草稿行（Alt+N）" disabled={editLocked || capabilityBusy || !capability?.canInsert} onClick={() => void addRow()}>
      <Plus size={14} strokeWidth={1.8} aria-hidden="true" />
    </button>
    <ResultRowDeleteButton variant="status" extraDisabled={editLocked || capabilityBusy || !capability?.canDelete} hint={capability?.deleteReason || maintenanceReason} />
    {showEditActions && <>
      <span className="db-foot-edit-sep" aria-hidden="true" />
      <button type="button" className="db-foot-edit-icon" data-db-action="row-undo" aria-label="撤销" title="撤销（Ctrl+Z）" disabled={saving || !canUndo} onClick={onUndo}><Undo2 size={14} strokeWidth={1.7} aria-hidden="true" /></button>
      <button type="button" className="db-foot-edit-icon" data-db-action="row-redo" aria-label="重做" title="重做（Ctrl+Y）" disabled={saving || !canRedo} onClick={onRedo}><Redo2 size={14} strokeWidth={1.7} aria-hidden="true" /></button>
      <span className="db-foot-edit-sep" aria-hidden="true" />
      <button type="button" className="db-foot-edit-icon is-primary" data-db-action="row-save" aria-label="保存修改" title="保存修改（Ctrl+S）" disabled={saving || editLocked || !hasEdits} onClick={() => void save()}>
        <Check size={14} strokeWidth={2.2} aria-hidden="true" />
      </button>
      <button type="button" className="db-foot-edit-icon is-discard" data-db-action="row-discard" aria-label="撤销修改" title={uncertainSave.current ? '丢弃旧草稿并刷新' : '撤销全部未保存修改'} disabled={saving || (!hasEdits && !uncertainSave.current)} onClick={discardEdits}>
        <X size={14} strokeWidth={2} aria-hidden="true" />
      </button>
    </>}
  </div>
}

export function SqlTabResultActions({ pagedResult, busy, saving, pageIndex, turnManualPage, exporting, exportAll, cancelExport, singleSelect, capabilityBusy, maintenanceReason, copiedRowCount, onPasteCopiedRow, previewCount = 0, onPreview, viewMode = 'table', onViewModeChange }: {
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
  copiedRowCount?: number
  onPasteCopiedRow?(): void
  previewCount?: number
  onPreview?(): void
  viewMode?: ResultViewMode
  onViewModeChange?(mode: ResultViewMode): void
}): React.ReactElement {
  const [exportMenu, setExportMenu] = useState<MenuAnchor>()
  const exportingNow = exporting !== undefined
  const paged = !!pagedResult
  return <>
    {singleSelect && (capabilityBusy
      ? <span className="db-status-note">正在检查维护能力…</span>
      : maintenanceReason ? <span className="db-status-note" title={maintenanceReason}>不可维护<span className="db-maintenance-reason">：{maintenanceReason}</span></span> : null)}
    {copiedRowCount ? <button type="button" className="sact is-icon is-copied-paste" data-db-action="row-paste-copied" aria-label={`已复制 ${copiedRowCount} 行 · 粘贴为新行`} title="把最近复制的行粘贴为新增草稿行" onClick={onPasteCopiedRow}>
      <Copy size={14} strokeWidth={1.7} aria-hidden="true" />
    </button> : null}
    {exportingNow
      ? <button type="button" className="sact" aria-label="取消导出" title="停止逐页拉取，不会生成文件" onClick={cancelExport}><span>取消导出 {exporting} 行</span></button>
      : paged && <button type="button" className="sact is-icon" aria-label="导出全部" title="逐页拉取全部结果后导出" aria-haspopup="menu" aria-expanded={!!exportMenu} onClick={event => setExportMenu({ element: event.currentTarget })}><Download size={14} strokeWidth={1.7} aria-hidden="true" /></button>}
    {exportMenu && !exportingNow && paged && <MenuSurface anchor={exportMenu} close={() => setExportMenu(undefined)} label="导出全部">
      <button type="button" role="menuitem" onClick={() => exportAll('csv')}><Download size={13} aria-hidden="true" />导出全部 CSV</button>
      <button type="button" role="menuitem" onClick={() => exportAll('json')}><FileJson size={13} aria-hidden="true" />导出全部 JSON</button>
    </MenuSurface>}
    {onPreview && <button type="button" className="sact is-icon db-preview-button" data-db-action="row-preview" aria-label="变更预览" title="变更预览（Alt+P）" disabled={saving || capabilityBusy || previewCount <= 0} onClick={onPreview}>
      <FileDiff size={14} strokeWidth={1.7} aria-hidden="true" />
      {previewCount > 0 && <span className="db-preview-badge" aria-hidden="true">{previewCount > 99 ? '99+' : previewCount}</span>}
    </button>}
    {paged && <>
      <button type="button" className="db-maintenance-small db-pager-step" aria-label="上一页" title="上一页" disabled={busy || saving || exportingNow || pageIndex <= 0} onClick={() => turnManualPage(-1)}><ChevronLeft size={13} strokeWidth={1.7} aria-hidden="true" /></button>
      <span className="db-pager-index" title={pagedResult?.message || `第 ${pageIndex + 1} 页 · 每页 ${DEFAULT_QUERY_PAGE_SIZE} 行`}>{pageIndex + 1}</span>
      <button type="button" className="db-maintenance-small db-pager-step" aria-label="下一页" title="下一页" disabled={busy || saving || exportingNow || !pagedResult?.truncated} onClick={() => turnManualPage(1)}><ChevronRight size={13} strokeWidth={1.7} aria-hidden="true" /></button>
    </>}
    {onViewModeChange && <>
      <span className="ssep" aria-hidden="true" />
      <div className="db-view-switch" role="group" aria-label="视图切换">
        <button type="button" className={viewMode === 'table' ? 'is-on' : ''} aria-label="表格视图" title="表格视图" aria-pressed={viewMode === 'table'} onClick={() => onViewModeChange('table')}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="1.5" /><line x1="3" y1="9.5" x2="21" y2="9.5" /><line x1="3" y1="14.5" x2="21" y2="14.5" /><line x1="9" y1="9.5" x2="9" y2="20" /></svg>
        </button>
        <button type="button" className={viewMode === 'vertical' ? 'is-on' : ''} aria-label="纵向视图" title="纵向视图" aria-pressed={viewMode === 'vertical'} onClick={() => onViewModeChange('vertical')}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="6" rx="1.2" /><rect x="3" y="14" width="18" height="6" rx="1.2" /><line x1="8" y1="7" x2="8.01" y2="7" /><line x1="8" y1="17" x2="8.01" y2="17" /></svg>
        </button>
      </div>
    </>}
  </>
}
