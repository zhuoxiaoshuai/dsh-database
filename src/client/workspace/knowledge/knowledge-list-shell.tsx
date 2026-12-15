import React from 'react'
import { KnowledgeItemList, type KnowledgeListRow } from './knowledge-parts.tsx'
import { KnowledgeTidyBanner } from './knowledge-tidy.tsx'
import type { KnowledgeTidyController } from './use-knowledge-tidy.ts'

/**
 * 查询页与经验库共用的列表壳：待审批横幅、变更快捷入口、条目列表/自定义表格。
 * 只收敛列表区，不接管编辑器与结果区。
 */
export function KnowledgeListShell({ tidy, selectedId = '', draftLabel, onDraft, items, busy = false, empty, archiveLabel, onSelect, onArchive, showTidyPicks = false, hideTidyError = false, children }: {
  tidy?: KnowledgeTidyController
  selectedId?: string
  draftLabel?: string
  onDraft?(): void
  items?: readonly KnowledgeListRow[]
  busy?: boolean
  empty?: string
  archiveLabel?: string
  onSelect?(id: string): void
  onArchive?(id: string, event: React.MouseEvent<HTMLButtonElement>): void
  showTidyPicks?: boolean
  hideTidyError?: boolean
  children?: React.ReactNode
}): React.ReactElement {
  const changes = tidy?.changes || []
  return <>
    {tidy && <KnowledgeTidyBanner tidy={tidy} hideError={hideTidyError} />}
    {showTidyPicks && changes.length > 0 && <div className="db-catalog-tools db-queries-tidy-picks" aria-label="待审批变更">
      {changes.slice(0, 3).map(change => <button key={change.id} type="button" className="db-text-button" onClick={() => tidy?.select(change.id)}>
        {change.kind === 'archive' ? '归档' : '更新'}「{change.before.title || '未命名查询'}」
      </button>)}
      {changes.length > 3 && <span className="db-muted">还有 {changes.length - 3} 条…</span>}
    </div>}
    {draftLabel && onDraft && <button type="button" className={`db-template-list-main${!selectedId ? ' is-active' : ''}`} onClick={onDraft}>{draftLabel}</button>}
    {items
      ? <KnowledgeItemList items={items} selectedId={selectedId} busy={busy} empty={empty || ''} archiveLabel={archiveLabel || '归档'} onSelect={onSelect || (() => {})} onArchive={onArchive || (() => {})} />
      : children}
  </>
}
