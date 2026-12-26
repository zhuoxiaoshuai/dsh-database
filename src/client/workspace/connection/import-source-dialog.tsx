import React, { useState } from 'react'
import { ChevronRight, Database, FileInput, FileText } from 'lucide-react'
import { DialogFrame } from '../parts/overlay/dialog-frame.tsx'
import { Button } from '../parts/controls/button.tsx'
import type { WorkspaceBridge } from '../../../shared/workbench.ts'
import type { NavicatScanResult } from '../../../shared/navicat.ts'
import { ImportDetailDialog, type ImportSource } from './import-detail.tsx'
import { ConfigImportDialog } from './config-import-dialog.tsx'
import type { DiscoveredPrefill } from './connection-form.tsx'

type SourceId = ImportSource | 'config'

const SOURCE_OPTIONS: { id: SourceId; name: string; ariaLabel: string; hint: string; icon: React.ReactNode }[] = [
  { id: 'navicat', name: 'Navicat', ariaLabel: '从 Navicat 导入', hint: '读取本机 Navicat 的连接与查询', icon: <FileInput size={16} aria-hidden="true" /> },
  { id: 'dbeaver', name: 'DBeaver', ariaLabel: '从 DBeaver 导入', hint: '读取本机 DBeaver 的连接', icon: <Database size={16} aria-hidden="true" /> },
  { id: 'config', name: '配置文件', ariaLabel: '从配置文件导入', hint: '读取本机配置文件或 Nacos 配置', icon: <FileText size={16} aria-hidden="true" /> },
]

function ImportSourcePicker({ onPick, onClose }: { onPick(source: SourceId): void; onClose(): void }) {
  return <DialogFrame
    title="从其它数据源导入"
    ariaLabel="从其它数据源导入"
    close={onClose}
    size="form"
    footer={<><span className="db-dialog-lead" /><Button onClick={onClose}>取消</Button></>}
  >
    <p className="db-import-source-intro">选择要导入的来源</p>
    <div className="db-import-source-list" role="group" aria-label="导入来源">
      {SOURCE_OPTIONS.map((option, index) => <button
        key={option.id}
        data-autofocus={index === 0 ? '' : undefined}
        type="button"
        className="db-import-source-item"
        aria-label={option.ariaLabel}
        onClick={() => onPick(option.id)}
      >
        <span className="db-import-source-icon" aria-hidden="true">{option.icon}</span>
        <span className="db-import-source-text">
          <span className="db-import-source-name">{option.name}</span>
          <span className="db-import-source-hint">{option.hint}</span>
        </span>
        <span className="db-import-source-chev" aria-hidden="true"><ChevronRight size={14} /></span>
      </button>)}
    </div>
  </DialogFrame>
}

export function ImportSourceDialog({ bridge, onClose, onImported, onPrefill }: {
  bridge: WorkspaceBridge
  onClose(): void
  onImported(): void
  onPrefill?(prefill: DiscoveredPrefill): void
}) {
  const [source, setSource] = useState<SourceId>()
  const [scans, setScans] = useState<Partial<Record<ImportSource, NavicatScanResult>>>({})
  if (!source) return <ImportSourcePicker onPick={setSource} onClose={onClose} />
  if (source === 'config') return <ConfigImportDialog key="config" bridge={bridge} onBack={() => setSource(undefined)} onClose={onClose} onImported={onImported} onPrefill={onPrefill} />
  const clientSource: ImportSource = source
  return <ImportDetailDialog
    key={clientSource}
    source={clientSource}
    bridge={bridge}
    initialScan={scans[clientSource]}
    onScanned={result => setScans(previous => ({ ...previous, [clientSource]: result }))}
    onBack={() => setSource(undefined)}
    onClose={onClose}
    onImported={onImported}
  />
}