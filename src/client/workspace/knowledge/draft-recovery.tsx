import React from 'react'
import type { DraftSession } from './draft-session.ts'

export function DraftRecovery({ drafts, disabled, onRestore, compact = false }: {
  drafts: (DraftSession & { title: string })[]; disabled?: boolean; onRestore(token: symbol): void
  /** 压进单行状态条时不再独占整行，而是按行内片段排布。 */
  compact?: boolean
}): React.ReactElement | null {
  if (!drafts.length) return null
  return <div className="db-info-note" aria-label="保留的草稿"
    style={compact ? { display: 'inline-flex', alignItems: 'center', gap: 6, flex: 'none', minWidth: 0, whiteSpace: 'nowrap' } : undefined}>
    {drafts.map((draft, index) => <p key={index}
      style={compact ? { display: 'inline-flex', alignItems: 'center', gap: 4, margin: 0, minWidth: 0, whiteSpace: 'nowrap' } : undefined}>
      <span style={compact ? { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } : undefined}>{draft.title || '未命名草稿'} </span>
      <button type="button" disabled={disabled} onClick={() => onRestore(draft.token)}
        style={compact ? { flex: 'none', minHeight: 20, height: 20, padding: '0 4px', fontSize: 12, whiteSpace: 'nowrap' } : undefined}>{!draft.dirty && !draft.pending && draft.executionSnapshot ? '恢复草稿与执行结果' : '恢复未保存草稿'}</button>
    </p>)}
  </div>
}
