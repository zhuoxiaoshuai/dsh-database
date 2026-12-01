import {useFloatingSurface} from '../overlay/floating-surface.tsx'
import {listboxKeyDown} from './listbox.ts'
import React, { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { overlayMenuClass } from '../overlay-menu.ts'
import { useWorkbenchTheme } from '../theme/use-workbench-theme.ts'

export type SearchSelectFieldProps = Pick<React.InputHTMLAttributes<HTMLInputElement>, 'id' | 'aria-describedby' | 'aria-invalid'>

export function SearchSelect({
  value,
  options,
  onPick,
  placeholder,
  ariaLabel,
  className = '',
  emptyLabel,
  loading = false,
  onOpen,
  allowCustom = false,
  onSearch,
  onMore,
  hasMore = false,
  error,
  onRetry,
  id,
  'aria-describedby': ariaDescribedBy,
  'aria-invalid': ariaInvalid,
  leadingIcon,
  trailingIcon,
  menuWidth = 280,
  keysHint,
}: {
  value: string
  options: string[]
  onPick(value: string): void
  placeholder: string
  ariaLabel: string
  className?: string
  emptyLabel?: string
  loading?: boolean
  onOpen?(): void
  allowCustom?: boolean
  onSearch?(query: string): void
  onMore?(): void
  hasMore?: boolean
  error?: string
  onRetry?(): void
  leadingIcon?: React.ReactNode
  trailingIcon?: React.ReactNode
  /** 浮层宽度（px）。默认 280；SQL 命令条按设计 main-v2 L382 传 186。 */
  menuWidth?: number
  /** 浮层底部键盘页脚文案（main-v2 L386 .pm-key）。文案由调用方给，组件不判断选择器类型；
      不传则不渲染，Kafka 命令构造器复用本组件时保持原样。 */
  keysHint?: string
} & SearchSelectFieldProps) {
  const box = useRef<HTMLDivElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const skipOpen = useRef(false)
  const theme = useWorkbenchTheme(box.current)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState(value)
  useEffect(() => { if (!open) setQuery(value) }, [value, open])
  const needle = query.trim().toLocaleLowerCase()
  const filtered = options.filter(name => !needle || name.toLocaleLowerCase().includes(needle))
  const restoreFocus = () => {
    // 关闭后把焦点还给输入框；skipOpen 防止 focus 触发 onFocus 又立刻打开面板。
    skipOpen.current = true
    window.setTimeout(() => {
      const active = document.activeElement
      // 焦点已被用户移到其它控件时不再抢回，避免打断连续操作（例如紧接着聚焦下一个选择器）。
      if (active && active !== document.body && !box.current?.contains(active)) { skipOpen.current = false; return }
      input.current?.focus({preventScroll:true})
      skipOpen.current = false
    }, 0)
  }
  const close = (restore = false) => { setOpen(false); setQuery(value); if (restore) restoreFocus() }
  const openList = () => {
    const wasOpen = open
    setOpen(true)
    if (!wasOpen) onOpen?.()
    if (!wasOpen && query === value && !allowCustom) { setQuery(''); onSearch?.('') }
  }
  // 浮层宽默认 280；SQL 命令条由调用方按设计 main-v2 L382 传 186，且与锚点左对齐。
  // swallowDismissClick：点浮层外只关闭、不把这次 click 传给下层按钮（m04-I3）。
  const {position:pos}=useFloatingSurface({open,anchor:box,surface:menu,width:menuWidth,align:'start',close,swallowDismissClick:true})

  const pick = (name: string) => {
    onPick(name)
    setQuery(name)
    setOpen(false)
    restoreFocus()
  }
  const list = open ? createPortal(
    <div
      ref={menu}
      className={overlayMenuClass(box.current, className)}
      {...theme.attributes}
      role="listbox"
      data-db-parent-dialog={box.current?.closest('[data-db-dialog-id]')?.getAttribute('data-db-dialog-id')}
      style={{...theme.style,position:'fixed',...pos,zIndex:80}}
      onKeyDown={event=>listboxKeyDown(event,menu.current,()=>close(true))}
    >
      {emptyLabel && value ? <button type="button" onClick={() => pick('')}>{emptyLabel}</button> : null}
      {(onMore ? filtered : filtered.slice(0, 40)).map(name => <button key={name} type="button" role="option" aria-selected={name===value} tabIndex={-1} className={name === value ? 'is-active' : ''} title={name} onClick={() => pick(name)}>{name}</button>)}
      {allowCustom && query && !filtered.includes(query) && <button type="button" role="option" tabIndex={-1} onClick={() => pick(query)}>使用输入值：{query}</button>}
      {error && <div className="db-resource-error" role="status">{error}{onRetry && <button type="button" onClick={onRetry}>重试加载</button>}</div>}
      {hasMore && <button type="button" disabled={loading} onClick={onMore}>加载更多候选</button>}
      {loading && !filtered.length && <div className="db-muted" role="status" aria-live="polite">正在加载…</div>}
      {!loading && !filtered.length && !(emptyLabel && value) && <div className="db-muted" role="status">没有匹配项。</div>}
      {keysHint && <div className="db-search-select-keys" aria-hidden="true">{keysHint}</div>}
    </div>,
    document.body,
  ) : null
  return <div className={`db-menu-owner db-search-select ${className}`.trim()} ref={box}>
    {leadingIcon}
    <input
      ref={input}
      id={id}
      aria-describedby={ariaDescribedBy}
      aria-invalid={ariaInvalid}
      className="db-search-select-input"
      aria-label={ariaLabel}
      aria-expanded={open}
      placeholder={placeholder}
      value={open ? query : value}
      onKeyDown={event=>{
        if (allowCustom && event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); pick(query); return }
        listboxKeyDown(event,menu.current,()=>close(true))
      }}
      onBlur={event=>{
        if (allowCustom && !menu.current?.contains(event.relatedTarget as Node)) onPick(query)
      }}
      onChange={e => {
        const wasOpen = open
        setQuery(e.target.value)
        setOpen(true)
        if (!wasOpen) onOpen?.()
        if (allowCustom) onPick(e.target.value)
        onSearch?.(e.target.value)
      }}
      onFocus={() => {
        // 关闭后归还焦点时不再重新打开，否则面板会立刻弹回。
        if (skipOpen.current) { skipOpen.current = false; return }
        openList()
      }}
      // Esc 关闭后焦点仍在输入框，再点一次必须能重新展开。
      onClick={() => { if (!open) openList() }}
    />
    {trailingIcon}
    {list}
  </div>
}
