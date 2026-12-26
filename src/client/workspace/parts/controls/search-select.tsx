import {useFloatingSurface} from '../overlay/floating-surface.tsx'
import {listboxKeyDown} from './listbox.ts'
import React, { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { overlayMenuClass } from '../overlay-menu.ts'
import { useWorkbenchTheme } from '../theme/use-workbench-theme.ts'
import { dismissWorkbenchTooltip } from '../overlay/tooltip.tsx'

export type SearchSelectFieldProps = Pick<React.InputHTMLAttributes<HTMLInputElement>, 'id' | 'aria-describedby' | 'aria-invalid'>

/** 候选项：字符串按「值 = 文案」处理；对象用于值≠文案的场景（如连接按 id 选中、按名称显示）。 */
export type SearchOption = string | { value: string; label: string }

const optionOf = (item: SearchOption) => (typeof item === 'string' ? { value: item, label: item } : item)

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
  disabled = false,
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
  inputWidth,
  menuWidth = 280,
  keysHint,
  openOnHover = false,
  selectedKey,
  onClear,
  clearLabel = '清除选择',
}: {
  value: string
  options: readonly SearchOption[]
  onPick(value: string): void
  placeholder: string
  ariaLabel: string
  className?: string
  emptyLabel?: string
  /** 提供后选中值非空时在框内显示清除按钮（如 SQL 命令条的表结构选择器）。 */
  onClear?(): void
  clearLabel?: string
  loading?: boolean
  onOpen?(): void
  allowCustom?: boolean
  /** 禁用态：保留显示但不可展开、输入或选择。 */
  disabled?: boolean
  onSearch?(query: string): void
  onMore?(): void
  hasMore?: boolean
  error?: string
  onRetry?(): void
  leadingIcon?: React.ReactNode
  trailingIcon?: React.ReactNode
  /** 输入框目标宽度（px）。仅挂到根节点的 CSS 变量 --db-search-select-input-width，
      由消费方样式决定是否采用（SQL 作用域胶囊按当前选中值自适应，窄档/紧凑档仍走 CSS 分档）。 */
  inputWidth?: number
  /** 浮层宽度（px）。默认 280；SQL 命令条按设计 main-v2 L382 传 186。 */
  menuWidth?: number
  /** 浮层底部键盘页脚文案（main-v2 L386 .pm-key）。文案由调用方给，组件不判断选择器类型；
      不传则不渲染，Kafka 命令构造器复用本组件时保持原样。 */
  keysHint?: string
  /** 悬停即展开候选（SQL 命令条作用域胶囊用）：桌面端不给焦点，只把名单摊开供直接点选。
      默认 false——其它场景仍需点击，避免鼠标扫过工具栏时连环弹层。 */
  openOnHover?: boolean
  /** 选中判据的键：默认等于 value。候选项用对象时，value 是显示文案、这里给真实 id，
      否则同名的两条候选会同时呈现选中态。 */
  selectedKey?: string
} & SearchSelectFieldProps) {
  const box = useRef<HTMLDivElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const skipOpen = useRef(false)
  const hoverTimer = useRef(0)
  useEffect(() => () => { if (hoverTimer.current) window.clearTimeout(hoverTimer.current) }, [])
  const theme = useWorkbenchTheme(box.current)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState(value)
  useEffect(() => {
    if (!disabled) return
    if (hoverTimer.current) { window.clearTimeout(hoverTimer.current); hoverTimer.current = 0 }
    setOpen(false)
  }, [disabled])
  useEffect(() => { if (!open) setQuery(value) }, [value, open])
  const needle = query.trim().toLocaleLowerCase()
  const items = options.map(optionOf)
  const currentKey = selectedKey ?? value
  const filtered = items.filter(item => !needle || item.label.toLocaleLowerCase().includes(needle))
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
    if (disabled) return
    const wasOpen = open
    // 打开下拉立即收起整段文本提示：输入框 title 随 open 移除，但提示宿主需主动 hide 才不残留。
    if (input.current) {
      dismissWorkbenchTooltip(input.current)
      input.current.removeAttribute('title')
    }
    setOpen(true)
    if (!wasOpen) onOpen?.()
    if (!wasOpen && query === value && !allowCustom) { setQuery(''); onSearch?.('') }
  }
  // 浮层宽默认 280；SQL 命令条由调用方按设计 main-v2 L382 传 186，且与锚点左对齐。
  // swallowDismissClick：点浮层外只关闭、不把这次 click 传给下层按钮（m04-I3）。
  const {position:pos}=useFloatingSurface({open,anchor:box,surface:menu,width:menuWidth,align:'start',close,swallowDismissClick:true})

  const pick = (next: string) => {
    onPick(next)
    // 输入框始终回显文案，不回显 value（连接是 id，回显 id 会露出内部标识）。
    setQuery(items.find(item => item.value === next)?.label ?? next)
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
      {(onMore ? filtered : filtered.slice(0, 40)).map(item => <button key={item.value} type="button" role="option" aria-selected={item.value===currentKey} tabIndex={-1} className={item.value === currentKey ? 'is-active' : ''} title={item.label} onClick={() => pick(item.value)}>{item.label}</button>)}
      {allowCustom && query && !items.some(item => item.value === query) && <button type="button" role="option" tabIndex={-1} onClick={() => pick(query)}>使用输入值：{query}</button>}
      {error && <div className="db-resource-error" role="status">{error}{onRetry && <button type="button" onClick={onRetry}>重试加载</button>}</div>}
      {hasMore && <button type="button" disabled={loading} onClick={onMore}>加载更多候选</button>}
      {loading && !filtered.length && <div className="db-muted" role="status" aria-live="polite">正在加载…</div>}
      {!loading && !filtered.length && !(emptyLabel && value) && <div className="db-muted" role="status">没有匹配项。</div>}
      {keysHint && <div className="db-search-select-keys" aria-hidden="true">{keysHint}</div>}
    </div>,
    document.body,
  ) : null
  const inputWidthStyle = inputWidth ? ({'--db-search-select-input-width': `${inputWidth}px`} as React.CSSProperties) : undefined
  return <div className={`db-menu-owner db-search-select ${onClear && value ? 'has-clear' : ''} ${disabled ? 'is-disabled' : ''} ${className}`.trim()} ref={box} style={inputWidthStyle}
    onMouseEnter={openOnHover && !disabled ? () => {
      if (open || hoverTimer.current) return
      // 停留 260ms 才摊开：鼠标横向扫过工具条时不会连环弹层。
      hoverTimer.current = window.setTimeout(() => { hoverTimer.current = 0; openList() }, 260)
    } : undefined}
    onMouseLeave={openOnHover ? () => { if (hoverTimer.current) { window.clearTimeout(hoverTimer.current); hoverTimer.current = 0 } } : undefined}
  >
    {leadingIcon}
    <input
      ref={input}
      id={id}
      aria-describedby={ariaDescribedBy}
      aria-invalid={ariaInvalid}
      className="db-search-select-input"
      aria-label={ariaLabel}
      aria-expanded={disabled ? false : open}
      disabled={disabled}
      placeholder={placeholder}
      title={open || !value ? undefined : value}
      data-db-tooltip-delay="0"
      value={open ? query : value}
      onKeyDown={event=>{
        if (allowCustom && event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); pick(query); return }
        listboxKeyDown(event,menu.current,()=>close(true))
      }}
      onBlur={event=>{
        if (allowCustom && !menu.current?.contains(event.relatedTarget as Node)) onPick(query)
      }}
      onChange={e => {
        if (disabled) return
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
    {onClear && value && !disabled && <button
      type="button"
      className="db-search-select-clear"
      aria-label={clearLabel}
      onMouseDown={event => { event.preventDefault(); event.stopPropagation() }}
      onClick={event => { event.stopPropagation(); onClear(); setOpen(false); setQuery(''); restoreFocus() }}
    ><X size={11} strokeWidth={2} aria-hidden="true"/></button>}
    {trailingIcon}
    {list}
  </div>
}
