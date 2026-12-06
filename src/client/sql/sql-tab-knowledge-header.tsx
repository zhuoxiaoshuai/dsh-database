import type { KnowledgeTabBinding } from '../../shared/workbench.ts'
import type { SimilarHit } from './knowledge-dialogs.tsx'

export function SqlTabKnowledgeHeader({ title, setTitle, onTitle, unavailable, similarHits, binding, onSimilar, dirty, meta, setMeta, remote, applyRemote, saveBound, saveAsNew, onCloseTab, saveError, saveOpen }: {
  title: string
  setTitle(value: string): void
  onTitle?(title: string): void
  unavailable: boolean
  similarHits: SimilarHit[]
  binding?: KnowledgeTabBinding
  onSimilar?(entryId: string, hits: SimilarHit[]): void
  dirty: boolean
  meta: { summary: string; tags: string }
  setMeta(updater: (old: { summary: string; tags: string }) => { summary: string; tags: string }): void
  remote?: { title: string; version: number; item: { id: string; title: string; version: number; originalSql?: string; summary?: string; tags?: string[] } }
  applyRemote(item: { id: string; title: string; version: number; originalSql?: string; summary?: string; tags?: string[] }): void
  saveBound(version?: number): Promise<boolean>
  saveAsNew(): Promise<boolean>
  onCloseTab?(): void
  saveError: string
  saveOpen: boolean
}): React.ReactElement {
  return <>
    {binding && <div className="db-knowledge-tab-head">
      <input className="db-knowledge-tab-title" aria-label="条目标题" value={title} disabled={unavailable}
        onChange={event => { setTitle(event.target.value); onTitle?.(event.target.value) }} />
      <span className="db-muted">v{binding.version}</span>
      {!unavailable && !!similarHits.length && <button type="button" className="db-text-button" aria-label={`相似 ${similarHits.length}`}
        onClick={() => onSimilar?.(binding.entryId, similarHits)}>相似 {similarHits.length}</button>}
      {dirty && <span className="db-knowledge-dirty" role="status" aria-label="有未保存修改" />}
      <details className="db-knowledge-tab-meta">
        <summary>{meta.summary || meta.tags ? `${meta.summary || '无简介'}${meta.tags ? ` · ${meta.tags}` : ''}` : '简介与标签'}</summary>
        <label>简介<input aria-label="条目简介" value={meta.summary} disabled={unavailable} onChange={event => setMeta(old => ({ ...old, summary: event.target.value }))} /></label>
        <label>标签<input aria-label="条目标签" value={meta.tags} disabled={unavailable} onChange={event => setMeta(old => ({ ...old, tags: event.target.value }))} /></label>
      </details>
    </div>}
    {unavailable && <div className="db-knowledge-banner" role="alert">
      <span>条目已归档、已并入或不存在，页签已转为只读。</span>
      <button type="button" className="db-text-button" onClick={() => void saveAsNew()}>另存为新条目</button>
      {onCloseTab && <button type="button" className="db-text-button" onClick={onCloseTab}>关闭页签</button>}
    </div>}
    {remote && !unavailable && <div className="db-knowledge-banner" role="alert">
      <span>《{remote.title}》已在别处更新到 v{remote.version}。</span>
      <button type="button" className="db-text-button" onClick={() => applyRemote(remote.item)}>重新加载（丢弃我的修改）</button>
      <button type="button" className="db-text-button" onClick={() => void saveBound(remote.version)}>覆盖保存（以我的为准）</button>
      <button type="button" className="db-text-button" onClick={() => void saveAsNew()}>另存为新条目</button>
    </div>}
    {saveError && !saveOpen && <p className="db-error" role="alert">{saveError}</p>}
  </>
}
