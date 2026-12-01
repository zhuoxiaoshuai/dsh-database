import React from 'react'
import { ExternalLink, Trash2 } from 'lucide-react'

export type KnowledgeListRow = { id: string; title: string; subtitle: string; summary: string }

export function KnowledgeItemList({ items, selectedId, busy, empty, archiveLabel = '归档', onSelect, onOpen, onArchive }: {
  items: readonly KnowledgeListRow[]
  selectedId?: string
  busy?: boolean
  empty: string
  archiveLabel?: string
  onSelect(id: string, event: React.MouseEvent<HTMLButtonElement>): void
  /** 行尾「打开查询」与双击行；缺省时保持旧的单选交互。 */
  onOpen?(id: string): void
  onArchive(id: string, event: React.MouseEvent<HTMLButtonElement>): void
}): React.ReactElement {
  return <>
    {items.map(item => <div key={item.id} className={`db-template-list-row${selectedId === item.id ? ' is-active' : ''}`}>
      <button type="button" className="db-template-list-main" onClick={event => onSelect(item.id, event)} onDoubleClick={() => onOpen?.(item.id)}>
        <strong title={item.title}>{item.title}</strong>
        <small title={item.subtitle}>{item.subtitle}</small>
      </button>
      {onOpen && <button type="button" className="db-icon-button db-template-list-open" aria-label={`打开查询 ${item.title}`} disabled={busy} onClick={() => onOpen(item.id)}><ExternalLink size={14} /></button>}
      <button type="button" className="db-icon-button db-template-list-delete" aria-label={`${archiveLabel} ${item.title}`} disabled={busy} onClick={event => onArchive(item.id, event)}><Trash2 size={14} /></button>
    </div>)}
    {!items.length && <p className="db-info-note">{empty}</p>}
  </>
}

export function KnowledgeMetadataFields({ title, summary, tags, onTitle, onSummary, onTags, disabled = false }: {
  disabled?: boolean
  title: string
  summary: string
  tags: string
  onTitle(value: string): void
  onSummary(value: string): void
  onTags(value: string): void
}): React.ReactElement {
  return <div className="db-template-meta-inline">
    <label className="db-form-label">标题<input disabled={disabled} value={title} onChange={event => onTitle(event.target.value)} maxLength={240} /></label>
    <label className="db-form-label">简介<input disabled={disabled} value={summary} onChange={event => onSummary(event.target.value)} maxLength={240} /></label>
    <label className="db-form-label" title="标签会按 SQL 里的表名自动补齐；若标签里出现正文没有的表名，说明这条曾被并入过别的 SQL（历史合并不会自动拆开）。">标签<input disabled={disabled} value={tags} onChange={event => onTags(event.target.value)} placeholder="用逗号分隔" /></label>
  </div>
}
