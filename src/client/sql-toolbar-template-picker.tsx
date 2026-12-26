import {useFloatingSurface} from './workspace/parts/overlay/floating-surface.tsx'
import {listboxKeyDown} from './workspace/parts/controls/listbox.ts'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown } from 'lucide-react'
import { overlayMenuClass } from './workspace/parts/overlay-menu.ts'
import { ResourceError } from './workspace/parts/feedback/resource-error.tsx'
import { useWorkbenchTheme } from './workspace/parts/theme/use-workbench-theme.ts'
import type { WorkspaceBridge } from '../shared/workbench.ts'

type TemplateItem = { id: string; title: string; summary: string; originalSql?: string }

/**
 * 模板/查询选择器。
 *
 * 2026-12-13 用户裁决：命令条不再挂载它（查找入口在命令条「清空」后），`SqlPickersSlot` 只渲染连接 › 库 › 表。
 * 组件保留是因为公共组件夹具（public-components-ui-acceptance）与本文件同源的交互仍按它验收；
 * 以后要恢复模板入口时从这里挂载，不要另写一套浮层逻辑。
 */
export function SqlToolbarTemplatePicker({
  bridge,
  connectionId,
  dialect,
  reloadKey,
  onInsert,
}: {
  bridge: WorkspaceBridge
  connectionId: string
  dialect: string
  reloadKey?: number
  onInsert(sql: string): void
}) {
  const box = useRef<HTMLDivElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const theme = useWorkbenchTheme(box.current)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [items, setItems] = useState<TemplateItem[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const seq = useRef(0), detail = useRef(0)
  const owner = `${connectionId}\0${dialect}\0${reloadKey || 0}`, ownerRef = useRef(owner)
  if (ownerRef.current !== owner) { ownerRef.current = owner; detail.current++ }

  const load = async (text: string) => {
    if (!bridge.templates) return
    const n = ++seq.current
    setLoading(true)
    setError('')
    try {
      const result = await bridge.templates('knowledge-template-search', { query: text, dialect, connectionId }) as { items?: TemplateItem[] }
      if (n !== seq.current) return
      setItems(result.items || [])
    } catch (err) {
      // 失败必须显形：静默清空会把「出错」伪装成「没有」，用户只会觉得「选不对」。
      if (n !== seq.current) return
      setItems([])
      setError(err instanceof Error && err.message ? err.message : '查询加载失败')
    } finally {
      if (n === seq.current) setLoading(false)
    }
  }

  useEffect(() => { void load('') }, [bridge, connectionId, dialect, reloadKey])
  useEffect(() => {
    if (!open) return
    const timer = window.setTimeout(() => { void load(query) }, 300)
    return () => window.clearTimeout(timer)
  }, [query, open, bridge, connectionId, dialect])

  // 浮层宽按设计 main-v2 L382 .picker-menu 定 186（原 320 过宽），与锚点左对齐。
  // swallowDismissClick：点浮层外只关闭、不把这次 click 传给下层按钮（m04-I3）。
  const {position:pos}=useFloatingSurface({open,anchor:box,surface:menu,width:186,align:'start',close:()=>{setOpen(false);setQuery('')},swallowDismissClick:true})

  const pick = async (item: TemplateItem) => {
    setOpen(false)
    setQuery('')
    const ticket = ++detail.current, requestedOwner = ownerRef.current
    try {
      const full = await bridge.templates!('knowledge-template-get', { id: item.id, connectionId }) as TemplateItem
      if (ticket !== detail.current || requestedOwner !== ownerRef.current) return
      const text = full.originalSql || item.originalSql || ''
      if (text) onInsert(text)
    } catch { /* ignore */ }
  }

  const list = open ? createPortal(
    <div
      ref={menu}
      className={overlayMenuClass(box.current, 'db-template-picker-menu')}
      {...theme.attributes}
      role="listbox"
      data-db-parent-dialog={box.current?.closest('[data-db-dialog-id]')?.getAttribute('data-db-dialog-id')}
      style={{...theme.style,position:'fixed',...pos,zIndex:80}}
      onKeyDown={event=>listboxKeyDown(event,menu.current,()=>setOpen(false))}
    >
      {items.map(item => (
        <button key={item.id} type="button" role="option" aria-selected={false} tabIndex={-1} className="db-template-picker-option" onClick={() => void pick(item)}>
          <strong title={item.title}>{item.title}</strong>
          {item.summary ? <small title={item.summary}>{item.summary}</small> : null}
        </button>
      ))}
      {error
        ? <ResourceError message={error} actions={<button type="button" onClick={() => { void load(query) }}>重试加载</button>} />
        : !items.length && (loading
          ? <div className="db-muted" role="status" aria-live="polite">正在加载…</div>
          : <div className="db-muted" role="status">没有匹配的查询。</div>)}
    </div>,
    document.body,
  ) : null

  return <div className="db-menu-owner db-search-select db-template-toolbar-picker" ref={box}>
    <input
      className="db-search-select-input"
      aria-label="搜索查询"
      aria-expanded={open}
      placeholder="查询"
      value={query}
      onChange={e => { setQuery(e.target.value); setOpen(true) }}
      onFocus={() => setOpen(true)}
      onKeyDown={event=>listboxKeyDown(event,menu.current,()=>{setOpen(false);setQuery('')})}
    />
    <ChevronDown className="db-picker-caret" size={10} aria-hidden="true" />
    {list}
  </div>
}
