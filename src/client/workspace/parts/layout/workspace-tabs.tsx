import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, List, ListX, PanelLeftClose, PanelRightClose, Plus, X } from 'lucide-react'
import { ActionMenu } from '../overlay/action-menu.tsx'
import { MenuSurface } from '../overlay/menu.tsx'
import { allocateTabWidths, type TabWidthMetrics } from './tab-widths.ts'

/** 拖动超过该距离才视为滑页签，避免轻微抖动吞掉点击。 */
const DRAG_THRESHOLD = 4
/**
 * 右侧收起态图标轨占位（与工作区右栏 DETAIL_RAIL_WIDTH 同一设计值 40）。
 * 页签条右侧始终留出这段，切到没有右栏的数据源时页签也不会伸到右栏收起位置之外。
 */
const RIGHT_RAIL_RESERVE = 40

export type WorkspaceTab = { id: string; label: React.ReactNode; /** JSX 标签的纯文本内容：用于无障碍名称，并避免加粗测量副本被读屏重复朗读。 */ labelText?: string; title?: string; closable?: boolean; dirty?: boolean; kind?: string; pinned?: boolean }
export type WorkspaceTaskAction = { id: string; label: string; /** 单动作按钮的可见短文案（如「查询」），缺省用 label。 */ shortLabel?: string; disabled?: boolean; /** 只保留位置不显示（如 Nacos 没有新建入口，切换连接时避免页签条跳动）。 */ hidden?: boolean; onOpen(): void }

/**
 * 工作区页签条。结构固定为「新建入口 + 钉住区 + 服务页签区 + 溢出动作」：
 * - 钉住区（pinned）放对象、AI 这类常驻页签，不参与横向滚动，查询再多也钉在最左；
 * - 服务页签区按文字区宽度做水填分配：固定 chrome 不压缩，短文字保持完整，只压长文字；
 *   只比上限多一个字以内的页签尽量保留原宽，差额由明显更长的页签承担；一屏十个以内不出现滚动，超出才出左右按钮。
 */
export function WorkspaceTabs({ tabs, active, onActivate, onClose, onCloseMany, actions = [], label = '工作区页签', reorderable = false, onReorder }: {
  tabs: readonly WorkspaceTab[]
  active: string
  onActivate(id: string): void
  onClose?(id: string): void
  /** 批量关闭：由工作台顺序执行单个关闭，任一页签取消时停止，保证脏页签确认不丢失。 */
  onCloseMany?(ids: readonly string[]): void
  label?: string
  actions?: readonly WorkspaceTaskAction[]
  /** 可滚动区允许鼠标拖拽排序；钉住区始终不参与。 */
  reorderable?: boolean
  /** 松手提交：只含可见（非钉住）页签 id 的新顺序，顺序未变时不调用。 */
  onReorder?(orderedIds: string[]): void
}): React.ReactElement {
  // list 承载 tablist 语义与键盘导航；scroll 承载服务页签区的宽度分配与溢出测量。
  const list = useRef<HTMLDivElement>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const [overflow, setOverflow] = useState(false)
  const [edges, setEdges] = useState({ start: true, end: true })
  const [dragging, setDragging] = useState(false)
  // 排序态：sourceId 用于标记拖拽源，lineX 是插入指示线的内容坐标。
  const [sorting, setSorting] = useState<{ sourceId: string; lineX: number }>()
  const [tabMenu, setTabMenu] = useState<{ id: string; x: number; y: number }>()
  const suppressClick = useRef(false)
  const dragAbort = useRef<AbortController | null>(null)
  const pinned = tabs.filter(tab => tab.pinned)
  const scrolling = tabs.filter(tab => !tab.pinned)
  const naturalCache = useRef<{ key: string; metrics: TabWidthMetrics[]; gap: number; grace: number }>({ key: '', metrics: [], gap: 0, grace: 0 })
  const layoutKey = scrolling.map(tab => `${tab.id}\u0000${tab.labelText ?? (typeof tab.label === 'string' ? tab.label : '')}\u0000${tab.closable ? 1 : 0}${tab.dirty ? 1 : 0}`).join('\u0001')
  useEffect(() => () => { dragAbort.current?.abort() }, [])

  /** 溢出与两端边界：值没变就保持原 state，避免滚动事件引发无谓重渲染。 */
  const measure = useCallback(() => {
    const node = scroll.current
    if (!node) return
    const max = node.scrollWidth - node.clientWidth
    const nextOverflow = max > 1
    setOverflow(current => current === nextOverflow ? current : nextOverflow)
    const start = node.scrollLeft <= 1
    const end = max <= 1 || node.scrollLeft >= max - 1
    setEdges(current => current.start === start && current.end === end ? current : { start, end })
  }, [])

  /** 量一次自然宽度并缓存；窗口缩放只重算分配，不重复强制排版。 */
  const layoutTabs = useCallback(() => {
    const node = scroll.current
    const available = node?.clientWidth ?? 0
    if (!node || available <= 0) return
    const items = Array.from(node.querySelectorAll<HTMLElement>(':scope > .db-query-tab[data-tab-id]'))
    if (!items.length) return
    let cache = naturalCache.current
    if (cache.key !== layoutKey || cache.metrics.length !== items.length) {
      node.classList.add('is-measuring')
      const metrics = items.map(item => {
        const width = item.getBoundingClientRect().width
        const label = item.querySelector<HTMLElement>('.db-task-fit')
        return { width, textWidth: label ? label.getBoundingClientRect().width : width }
      })
      const sample = items[0].querySelector<HTMLElement>('.db-task-fit-text') ?? items[0]
      const gap = Number.parseFloat(getComputedStyle(node).columnGap) || 0
      const grace = Number.parseFloat(getComputedStyle(sample).fontSize) || 12
      node.classList.remove('is-measuring')
      cache = { key: layoutKey, metrics, gap, grace }
      naturalCache.current = cache
    }
    const widths = allocateTabWidths(cache.metrics, available, cache.gap, { grace: cache.grace })
    items.forEach((item, index) => {
      const width = `${widths[index]}px`
      if (item.style.width !== width) item.style.width = width
    })
  }, [layoutKey])

  useLayoutEffect(() => { layoutTabs(); measure() }, [layoutTabs, measure])

  useEffect(() => {
    const node = scroll.current
    if (!node) return
    const onResize = () => { layoutTabs(); measure() }
    const observer = new ResizeObserver(onResize)
    observer.observe(node)
    node.addEventListener('scroll', measure, { passive: true })
    layoutTabs()
    measure()
    return () => { observer.disconnect(); node.removeEventListener('scroll', measure) }
  }, [layoutTabs, measure])

  // 激活页签滚进视口：只改滚动区自己的 scrollLeft。scrollIntoView 会连带滚动祖先容器。
  useEffect(() => {
    const node = scroll.current
    const target = node?.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(active)}"]`)
    if (!node || !target) return
    const box = node.getBoundingClientRect()
    const item = target.getBoundingClientRect()
    if (item.left < box.left) node.scrollLeft -= box.left - item.left
    else if (item.right > box.right) node.scrollLeft += item.right - box.right
  }, [active])

  /**
   * 页签拖拽排序：仅可滚动区、鼠标左键参与，位移达到 DRAG_THRESHOLD 才进入排序态，
   * 未超阈值松手仍是一次普通点击。指针监听统一挂 window 并用 AbortController 收尾。
   */
  const beginSort = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!reorderable || !onReorder || event.pointerType !== 'mouse' || event.button !== 0) return
    const node = scroll.current
    const source = (event.target as Element).closest?.('.db-query-tab') as HTMLElement | null
    const sourceId = source?.dataset.tabId
    if (!node || !source || !sourceId || !node.contains(source)) return
    const ids = Array.from(node.querySelectorAll<HTMLElement>('.db-query-tab[data-tab-id]')).map(tab => tab.dataset.tabId || '')
    const from = ids.indexOf(sourceId)
    if (from < 0 || ids.length < 2) return
    dragAbort.current?.abort()
    const controller = new AbortController()
    dragAbort.current = controller
    const state = { pointerId: event.pointerId, startX: event.clientX, sourceId, active: false, dropIndex: from }
    /** 插入位置按指针落在其他页签中点判断；返回指示线在滚动内容坐标系里的 left。 */
    const measureLine = (clientX: number) => {
      const box = node.getBoundingClientRect()
      const others = Array.from(node.querySelectorAll<HTMLElement>('.db-query-tab[data-tab-id]')).filter(tab => tab.dataset.tabId !== state.sourceId)
      let dropIndex = 0
      for (const tab of others) {
        const rect = tab.getBoundingClientRect()
        if (clientX > rect.left + rect.width / 2) dropIndex += 1
      }
      state.dropIndex = dropIndex
      const anchor = others[dropIndex]
      if (anchor) return anchor.getBoundingClientRect().left - box.left + node.scrollLeft
      const last = others[others.length - 1]
      return last ? last.getBoundingClientRect().right - box.left + node.scrollLeft : 0
    }
    const stop = () => {
      controller.abort()
      if (dragAbort.current === controller) dragAbort.current = null
      setSorting(undefined)
    }
    const move = (moving: PointerEvent) => {
      if (moving.pointerId !== state.pointerId) return
      if (!state.active) {
        if (Math.abs(moving.clientX - state.startX) < DRAG_THRESHOLD) return
        state.active = true
        moving.preventDefault()
      }
      const lineX = measureLine(moving.clientX)
      setSorting(current => current && current.sourceId === state.sourceId && current.lineX === lineX ? current : { sourceId: state.sourceId, lineX })
    }
    const finish = (ending: PointerEvent) => {
      if (ending.pointerId !== state.pointerId) return
      const active = state.active
      stop()
      if (!active) return
      // 松手后浏览器仍会补发一次 click：吞掉它，避免拖动被误判成点页签。
      suppressClick.current = true
      setTimeout(() => { suppressClick.current = false }, 0)
      const box = node.getBoundingClientRect()
      // 松手时已脱离页签条区域：按取消处理，不提交顺序。
      if (ending.clientX < box.left || ending.clientX > box.right || ending.clientY < box.top || ending.clientY > box.bottom) return
      const remaining = ids.filter(id => id !== state.sourceId)
      // 先移除再插入，天然处理 from < target 的索引偏移，且不触发滚动。
      const next = [...remaining.slice(0, state.dropIndex), state.sourceId, ...remaining.slice(state.dropIndex)]
      if (next.every((id, index) => id === ids[index])) return
      onReorder(next)
    }
    const cancel = (ending: PointerEvent) => {
      if (ending.pointerId === state.pointerId) stop()
    }
    const key = (pressing: KeyboardEvent) => {
      if (pressing.key !== 'Escape') return
      pressing.preventDefault()
      stop()
    }
    window.addEventListener('pointermove', move, { signal: controller.signal })
    window.addEventListener('pointerup', finish, { signal: controller.signal })
    window.addEventListener('pointercancel', cancel, { signal: controller.signal })
    window.addEventListener('keydown', key, { signal: controller.signal })
  }
  /**
   * 溢出后支持按住页签条左右拖动切换。
   * 用窗口级 pointermove 跟手而不是指针捕获：捕获会把松手后的 click 重定向到滚动区，普通点页签就失效了。
   */
  const beginDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    // 页签上的指针操作归排序/点击，只有空白区域的拖动才滚动页签条。
    if ((event.target as Element).closest?.('.db-query-tab')) return
    if (!overflow || event.pointerType !== 'mouse' || event.button !== 0) return
    const node = scroll.current
    if (!node) return
    dragAbort.current?.abort()
    const controller = new AbortController()
    dragAbort.current = controller
    const state = { pointerId: event.pointerId, startX: event.clientX, startScroll: node.scrollLeft, moved: false }
    const move = (moving: PointerEvent) => {
      if (moving.pointerId !== state.pointerId) return
      const delta = moving.clientX - state.startX
      if (!state.moved && Math.abs(delta) < DRAG_THRESHOLD) return
      if (!state.moved) { state.moved = true; setDragging(true) }
      node.scrollLeft = state.startScroll - delta
      moving.preventDefault()
    }
    const finish = (ending: PointerEvent) => {
      if (ending.pointerId !== state.pointerId) return
      controller.abort()
      if (dragAbort.current === controller) dragAbort.current = null
      if (!state.moved) return
      setDragging(false)
      // 松手后浏览器仍会补发一次 click：吞掉它，避免拖动被误判成点页签。
      suppressClick.current = true
      setTimeout(() => { suppressClick.current = false }, 0)
    }
    window.addEventListener('pointermove', move, { signal: controller.signal })
    window.addEventListener('pointerup', finish, { signal: controller.signal })
    window.addEventListener('pointercancel', finish, { signal: controller.signal })
  }
  const scrollByPage = (direction: -1 | 1) => {
    const node = scroll.current
    if (!node) return
    node.scrollBy({ left: direction * Math.max(120, node.clientWidth * 0.8), behavior: 'smooth' })
  }
  const close = (tab: WorkspaceTab) => {
    onClose?.(tab.id)
  }
  // DOM 按钉住区、滚动区排列，跨连接保留的活动 AI 可能位于输入数组尾部。
  const activateButton = (button?: HTMLButtonElement) => {
    const id = button?.closest<HTMLElement>('[data-tab-id]')?.dataset.tabId
    if (!button || !id) return
    button.focus()
    onActivate(id)
  }
  // Ctrl+Tab / Ctrl+Shift+Tab 循环切换页签（E 段 I3）；焦点不在页签上时从首/末个开始。
  const cycle = (step: 1 | -1) => {
    const buttons = Array.from(list.current?.querySelectorAll<HTMLButtonElement>('[role=tab]') || [])
    if (!buttons.length) return
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement)
    const next = current < 0 ? (step > 0 ? 0 : buttons.length - 1) : (current + step + buttons.length) % buttons.length
    activateButton(buttons[next])
  }
  const canCloseTab = (tab: WorkspaceTab) => tab.closable === true && !tab.pinned
  const renderTab = (tab: WorkspaceTab) => {
    const label = typeof tab.label === 'string'
      ? <span className="db-task-fit" data-label={tab.label}><span className="db-task-fit-text">{tab.label}</span></span>
      : tab.label
    // 宽度测量用 ::after 在视觉上复制一份加粗文本，需显式 aria-label 避免读屏重复朗读。
    const accessibleLabel = tab.labelText ?? (typeof tab.label === 'string' ? tab.label : undefined)
    return <div key={tab.id} data-tab-id={tab.id} data-tab-kind={tab.kind} role="presentation" className={`db-query-tab ${active === tab.id ? 'is-active' : ''} ${sorting?.sourceId === tab.id ? 'is-drag-source' : ''}`}
      onContextMenu={canCloseTab(tab) ? event => { event.preventDefault(); event.stopPropagation(); setTabMenu({ id: tab.id, x: event.clientX, y: event.clientY }) } : undefined}>
      <button type="button" role="tab" tabIndex={active === tab.id ? 0 : -1} aria-selected={active === tab.id} aria-description={tab.dirty ? '未保存' : undefined} aria-label={accessibleLabel} title={tab.title || (typeof tab.label === 'string' ? tab.label : undefined)} onClick={() => onActivate(tab.id)}><span className="db-task-label">{label}</span>{tab.dirty && <span className="db-unsaved-dot" aria-hidden="true" title="未保存" />}</button>
      {tab.closable && <button type="button" className="db-icon-button" aria-label="关闭页签" title={`关闭 ${tab.title || (typeof tab.label === 'string' ? tab.label : '页签')}`} onClick={() => close(tab)}><X size={14} /></button>}
    </div>
  }
  // 新建入口只剩一个动作时直接执行：只有一个选项的菜单没有意义。
  const single = actions.length === 1 ? actions[0] : undefined
  // 右键菜单只作用于可关闭的非钉住页签；批量关闭按当前可见顺序收集，钉住页签永不参与。
  const menuTarget = tabMenu ? scrolling.find(tab => tab.id === tabMenu.id) : undefined
  const menuIndex = menuTarget ? scrolling.indexOf(menuTarget) : -1
  const closeIds = {
    single: menuTarget && canCloseTab(menuTarget) ? [menuTarget.id] : [],
    others: scrolling.filter((tab, index) => index !== menuIndex && canCloseTab(tab)).map(tab => tab.id),
    left: scrolling.slice(0, Math.max(0, menuIndex)).filter(canCloseTab).map(tab => tab.id),
    right: menuIndex >= 0 ? scrolling.slice(menuIndex + 1).filter(canCloseTab).map(tab => tab.id) : [],
    all: scrolling.filter(canCloseTab).map(tab => tab.id),
  }
  const runClose = (ids: readonly string[]) => {
    setTabMenu(undefined)
    if (!ids.length) return
    if (onCloseMany) { onCloseMany(ids); return }
    for (const id of ids) onClose?.(id)
  }
  return <div className="db-task-strip" style={{ paddingRight: RIGHT_RAIL_RESERVE }}>{actions.length > 0 && <div className="db-task-actions is-new">
    {single
      ? <button type="button" aria-label={single.hidden ? undefined : '新建任务'} title={single.hidden ? undefined : single.label} disabled={single.disabled || single.hidden}
        aria-hidden={single.hidden || undefined} tabIndex={single.hidden ? -1 : undefined} style={single.hidden ? { visibility: 'hidden' } : undefined} onClick={single.onOpen}><Plus size={14} aria-hidden="true"/><span>{single.shortLabel ?? single.label}</span></button>
      : <ActionMenu label="新建任务" icon={<Plus size={15}/>}><>{actions.map(action => <button key={action.id} role="menuitem" disabled={action.disabled} onClick={action.onOpen}>{action.label}</button>)}</></ActionMenu>}
  </div>}<div ref={list} className="db-query-tabs" role="tablist" aria-label={label} onKeyDown={event => {
    if (event.ctrlKey && !event.altKey && !event.metaKey && event.key === 'Tab') {
      event.preventDefault(); cycle(event.shiftKey ? -1 : 1); return
    }
    if (event.key === 'Delete' && (event.target as Element).matches('[role=tab]')) {
      const id = (event.target as HTMLElement).closest<HTMLElement>('[data-tab-id]')?.dataset.tabId
      const tab = tabs.find(item => item.id === id)
      if (tab && canCloseTab(tab)) { event.preventDefault(); close(tab) }
      return
    }
    if (!['ArrowLeft','ArrowRight','Home','End'].includes(event.key) || !(event.target as Element).matches('[role=tab]')) return
    const buttons = Array.from(list.current?.querySelectorAll<HTMLButtonElement>('[role=tab]') || [])
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement)
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (current + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length
    event.preventDefault(); activateButton(buttons[next])
  }}>
    <div className="db-tab-pinned" role="presentation">{pinned.map(renderTab)}</div>
    <div ref={scroll} className={`db-tab-scroller ${sorting ? 'is-reordering' : ''}`} role="presentation" onPointerDown={event => { beginSort(event); beginDrag(event) }}
      onClickCapture={event => {
        if (!suppressClick.current) return
        suppressClick.current = false
        event.preventDefault(); event.stopPropagation()
      }}
      style={overflow ? { cursor: dragging || sorting ? 'grabbing' : 'grab', userSelect: dragging || sorting ? 'none' : undefined } : undefined}>{scrolling.map(renderTab)}
      {sorting && <div className="db-tab-drop-line" style={{ left: sorting.lineX }} aria-hidden="true" />}</div>
  </div>{overflow && <div className="db-task-actions is-scroll">
    <button type="button" className="db-icon-button" aria-label="向左滚动页签" title="向左滚动页签" disabled={edges.start} onClick={() => scrollByPage(-1)}><ChevronLeft size={14}/></button>
    <button type="button" className="db-icon-button" aria-label="向右滚动页签" title="向右滚动页签" disabled={edges.end} onClick={() => scrollByPage(1)}><ChevronRight size={14}/></button>
  </div>}{overflow && <div className="db-task-actions">
    <ActionMenu label="任务列表" icon={<List size={15}/>}><>{tabs.map(tab => <button key={tab.id} role="menuitem" aria-current={tab.id === active ? 'page' : undefined} onClick={() => onActivate(tab.id)}>{tab.label}</button>)}</></ActionMenu>
  </div>}
  {tabMenu && menuTarget && <MenuSurface anchor={{ element: null, x: tabMenu.x, y: tabMenu.y }} close={() => setTabMenu(undefined)} label="页签操作">
    <button type="button" role="menuitem" onClick={() => runClose(closeIds.single)}><X size={14} aria-hidden="true" />关闭</button>
    <div role="separator" />
    <button type="button" role="menuitem" disabled={!closeIds.others.length} onClick={() => runClose(closeIds.others)}><ListX size={14} aria-hidden="true" />关闭其他</button>
    <button type="button" role="menuitem" disabled={!closeIds.left.length} onClick={() => runClose(closeIds.left)}><PanelLeftClose size={14} aria-hidden="true" />关闭左侧</button>
    <button type="button" role="menuitem" disabled={!closeIds.right.length} onClick={() => runClose(closeIds.right)}><PanelRightClose size={14} aria-hidden="true" />关闭右侧</button>
    <button type="button" role="menuitem" disabled={!closeIds.all.length} onClick={() => runClose(closeIds.all)}><X size={14} aria-hidden="true" />关闭全部</button>
  </MenuSurface>}
  </div>
}
