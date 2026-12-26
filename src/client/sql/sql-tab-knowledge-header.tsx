import React, { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, Copy, CopyPlus, GitCompare, Info, MoreHorizontal, X } from 'lucide-react'
import type { KnowledgeTabBinding } from '../../shared/workbench.ts'
import type { SimilarHit } from './knowledge-dialogs.tsx'
import { IconButton } from '../workspace/parts/controls/button.tsx'
import { copyText } from '../workspace/parts/feedback/clipboard.ts'
import { useFloatingSurface, type MenuAnchor } from '../workspace/parts/overlay/floating-surface.tsx'
import { TreeMenu } from '../workspace/tree/tree-menu.tsx'

export type SqlTabKnowledgeHeaderProps = {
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
  /** 归属展示：当前库 · 方言（只读展示，不参与写入）。 */
  scope?: string
  /** 当前正文：供详情弹层「复制 SQL」使用。 */
  sql?: string
}

export type SqlTabKnowledgeHeaderSlot = {
  entryActions: React.ReactNode
  context: React.ReactNode
  end: React.ReactNode
  overlays: React.ReactNode
  banners: React.ReactNode
}

/** 左侧连接树与右栏展开时，卡头会比视口窄。 */
function useNarrowHeader(menuButton: React.RefObject<HTMLButtonElement>, entryId?: string): boolean {
  const query = '(max-width: 760px)'
  const [narrow, setNarrow] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches)
  useEffect(() => {
    const media = window.matchMedia(query)
    const toolbar = menuButton.current?.closest<HTMLElement>('.db-sql-toolbar')
    const update = () => setNarrow(media.matches || !!toolbar && toolbar.clientWidth > 0 && toolbar.clientWidth < 900)
    const observer = toolbar ? new ResizeObserver(update) : undefined
    if (toolbar) observer?.observe(toolbar)
    update()
    media.addEventListener('change', update)
    return () => {
      observer?.disconnect()
      media.removeEventListener('change', update)
    }
  }, [menuButton, entryId])
  return narrow
}

/**
 * 查询卡片 28px 卡头的条目片段（V8）：条目动作 / 右端上下文 / 尾部 ⋯ 与弹层。
 * 查询名称只在页签与连接树显示；重命名走连接树，卡头不再占用标题槽。
 */
export function useSqlTabKnowledgeHeader({ unavailable, similarHits, binding, onSimilar, dirty, meta, setMeta, remote, applyRemote, saveBound, saveAsNew, onCloseTab, saveError, saveOpen, scope, sql }: SqlTabKnowledgeHeaderProps): SqlTabKnowledgeHeaderSlot {
  const [detailOpen, setDetailOpen] = useState(false)
  const [moreAnchor, setMoreAnchor] = useState<MenuAnchor>()
  const [copied, setCopied] = useState('')
  const copyTimer = useRef(0)
  const detailButton = useRef<HTMLButtonElement>(null)
  const moreButton = useRef<HTMLButtonElement>(null)
  const detailAnchor = useRef<HTMLButtonElement | null>(null)
  const popRef = useRef<HTMLDivElement>(null)
  const narrow = useNarrowHeader(moreButton, binding?.entryId)
  const closeDetail = () => setDetailOpen(false)
  const { theme, position } = useFloatingSurface({ open: detailOpen && !!binding, anchor: detailAnchor, surface: popRef, close: closeDetail, width: 320, exclusive: true })

  useEffect(() => () => window.clearTimeout(copyTimer.current), [])
  // 条目切换或归档时收起弹层。
  useEffect(() => { setDetailOpen(false) }, [binding?.entryId])
  // 窄档时详情入口在 ⋯ 菜单中，收起已打开的详情浮层，避免脱离按钮定位。
  useEffect(() => { if (narrow) setDetailOpen(false) }, [narrow])

  const copySql = async () => {
    const ok = await copyText(sql || '')
    setCopied(ok ? '已复制 SQL' : '复制失败')
    window.clearTimeout(copyTimer.current)
    copyTimer.current = window.setTimeout(() => setCopied(''), 1600)
  }

  const entryActions = binding && !narrow
    ? <>
      <button ref={detailButton} type="button" className={`db-cmd-text db-knowledge-detail-toggle${detailOpen ? ' is-on' : ''}`}
        aria-label="条目详情" title="条目详情" aria-haspopup="dialog" aria-expanded={detailOpen} aria-controls="db-knowledge-detail-pop"
        onClick={() => { detailAnchor.current = detailButton.current; setDetailOpen(value => !value) }}><span>详情</span><ChevronDown size={10} strokeWidth={1.8} aria-hidden="true" /></button>
      {!unavailable && !!similarHits.length && <button type="button" className="db-cmd-text db-knowledge-similar-toggle"
        aria-label={`相似 ${similarHits.length}`} title="查看相似条目"
        onClick={() => onSimilar?.(binding.entryId, similarHits)}>相似 {similarHits.length}</button>}
    </>
    : null

  const context = binding
    ? <>
      <span className="db-cmd-ver" title={`版本 v${binding.version}`}>v{binding.version}</span>
      {dirty && <span className="db-cmd-dirty" role="status" aria-label="有未保存修改"><i aria-hidden="true" />未保存</span>}
    </>
    : null

  const end = binding
    ? <>
      <span className="db-cmd-sep" aria-hidden="true"><i /></span>
      <IconButton ref={moreButton} className="db-cmd-more" label="更多条目操作" title="更多条目操作" aria-haspopup="menu" aria-expanded={!!moreAnchor}
        onClick={event => setMoreAnchor({ element: event.currentTarget })}><MoreHorizontal size={14} strokeWidth={1.6} aria-hidden="true" /></IconButton>
    </>
    : null

  const overlays = <>
    {detailOpen && binding && createPortal(
      <div ref={popRef} id="db-knowledge-detail-pop" className={`db-workbench db-popover-layer db-knowledge-pop${theme.dark ? ' db-dark' : ''}`} {...theme.attributes}
        style={{ ...theme.style, ...position }} role="dialog" aria-label="条目详情"
        onKeyDown={event => {
          if (event.key !== 'Escape') return
          event.preventDefault(); event.stopPropagation()
          setDetailOpen(false); (detailButton.current || moreButton.current)?.focus({ preventScroll: true })
        }}>
        <div className="db-knowledge-pop-head">
          <strong>条目详情</strong>
        </div>
        <div className="db-knowledge-pop-body">
          <label className="db-knowledge-pop-field"><span>简介</span>
            <textarea aria-label="条目简介" rows={3} value={meta.summary} disabled={unavailable} placeholder="一句话说明这条查询的用途"
              onChange={event => setMeta(old => ({ ...old, summary: event.target.value }))} />
          </label>
          <label className="db-knowledge-pop-field"><span>标签</span>
            <input aria-label="条目标签" value={meta.tags} disabled={unavailable} placeholder="用逗号分隔，如 订单, 日报"
              onChange={event => setMeta(old => ({ ...old, tags: event.target.value }))} />
          </label>
          <dl className="db-knowledge-pop-meta">
            {scope && <div><dt>归属</dt><dd>{scope}</dd></div>}
            <div><dt>版本</dt><dd>v{binding.version}</dd></div>
            <div><dt>状态</dt><dd>{dirty ? '未保存' : '已保存'}</dd></div>
            {remote && <div><dt>远端</dt><dd>v{remote.version}</dd></div>}
          </dl>
        </div>
        <div className="db-knowledge-pop-foot">
          {!unavailable && !!similarHits.length && <button type="button" className="db-text-button" onClick={() => { setDetailOpen(false); onSimilar?.(binding.entryId, similarHits) }}>查看相似 {similarHits.length}</button>}
          <button type="button" className="db-text-button" onClick={() => void copySql()}><Copy size={12} strokeWidth={1.7} aria-hidden="true" />复制 SQL</button>
          {copied && <span className="db-knowledge-copied" role="status">{copied}</span>}
        </div>
      </div>, document.body)}
    {binding && moreAnchor && <TreeMenu anchor={moreAnchor} label="更多条目操作" close={() => setMoreAnchor(undefined)}>
      {narrow && <button type="button" role="menuitem" onClick={() => { setMoreAnchor(undefined); detailAnchor.current = moreButton.current; setDetailOpen(true) }}><Info size={14} aria-hidden="true"/>条目详情</button>}
      {narrow && !unavailable && !!similarHits.length && <button type="button" role="menuitem" onClick={() => { setMoreAnchor(undefined); onSimilar?.(binding.entryId, similarHits) }}><GitCompare size={14} aria-hidden="true"/>查看相似 {similarHits.length}</button>}
      <button type="button" role="menuitem" onClick={() => { setMoreAnchor(undefined); void saveAsNew() }}><CopyPlus size={14} aria-hidden="true"/>另存为新条目</button>
      {onCloseTab && <button type="button" role="menuitem" onClick={() => { setMoreAnchor(undefined); onCloseTab() }}><X size={14} aria-hidden="true"/>关闭页签</button>}
    </TreeMenu>}
  </>

  const banners = <>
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

  return { entryActions, context, end, overlays, banners }
}
