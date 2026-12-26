import React, { useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight, Sparkles, Table2 } from 'lucide-react'
import { DrawerBackdrop } from './workspace/parts/layout/drawer-chrome.tsx'
import { EmptyState } from './workspace/parts/feedback/empty-state.tsx'
import { useDrawerFocus } from './workspace/parts/overlay/use-drawer-focus.ts'
import { useDragResize } from './workspace/parts/hooks/use-drag-resize.ts'
import type { SchemaCache } from './schema/schema-cache.ts'

// 右栏顶层入口只保留「表结构 / AI」；图标轨常驻最右 40px。
export type DetailTab = 'structure' | 'ai'

export const DETAIL_TABS: readonly { id: DetailTab; label: string; icon: typeof Table2 }[] = [
  { id: 'structure', label: '表结构', icon: Table2 },
  { id: 'ai', label: 'AI', icon: Sparkles },
]

// 设计值：对象页展开 264（可拖 200–520）/ 工作区表结构面板默认 470 / 图标轨 40 / 抽屉 280。
const DETAIL_WIDTH = 264
const DETAIL_RAIL_WIDTH = 40
const DETAIL_DRAWER_WIDTH = 280
const DETAIL_RESIZE_MIN = 200
const DETAIL_RESIZE_MAX = 520
// 容器窄于该值时右栏退化为贴右抽屉，不再挤压中栏。
const DETAIL_COMPACT_WIDTH = 760

export type DetailStatsState = ReturnType<SchemaCache['statsStatus']>

// 三态：有值就是真实值（0 也照常显示）；加载中显示 …；完成但缺值显示 —，绝不把未知写成 0。
// 未知/加载中的占位不用 .db-muted：选中行底色更深，需由 muted-strong 保证 ≥4.5。
export function statText(state: DetailStatsState, value: unknown, format: (value: unknown) => string): ReactNode {
  if (value != null && value !== '') return format(value)
  if (state?.status === 'loading') return <span className="db-stat-null" title="统计加载中" aria-label="统计加载中">…</span>
  return <span className="db-stat-null" title={state?.notice || '统计未知'}>—</span>
}

export function formatDate(value: unknown): string {
  if (!value) return ''
  const text = String(value)
  const date = new Date(text)
  return Number.isNaN(date.getTime()) ? text : date.toLocaleString()
}

/**
 * 右栏状态：宽度 / 当前段 / 收起 / 抽屉，两个宿主共用。
 * defaultCollapsed=true（默认收起，对象页与工作区 dock 都通过图标轨或动作显式展开）；
 * 需要默认跟随 ≤1024 断点收窄的宿主才传 false，避免用户手动展开后被窗口尺寸变化重置。
 */
export function useObjectDetailState({ defaultCollapsed, containerWidth, defaultWidth = DETAIL_WIDTH }: {
  defaultCollapsed: boolean
  containerWidth: number
  defaultWidth?: number
}) {
  const [width, setWidth] = useState(defaultWidth)
  const [tab, setTab] = useState<DetailTab>('structure')
  const [collapsed, setCollapsed] = useState(defaultCollapsed)
  const [open, setOpen] = useState(false)
  const detailRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const compact = containerWidth > 0 && containerWidth < DETAIL_COMPACT_WIDTH
  useDrawerFocus(compact && open, detailRef, triggerRef, () => setOpen(false))
  useEffect(() => {
    if (defaultCollapsed || typeof window.matchMedia !== 'function') return
    const query = window.matchMedia('(max-width:1024px)')
    const sync = () => setCollapsed(query.matches)
    sync()
    query.addEventListener('change', sync)
    return () => query.removeEventListener('change', sync)
  }, [defaultCollapsed])
  // 每次 pointermove 的位移都相对按下点计算，必须锁定按下瞬间的宽度，否则逐步累加会放大拖拽距离。
  const widthRef = useRef(width)
  widthRef.current = width
  const dragRef = useRef<{ start: React.PointerEvent; width: number } | null>(null)
  const startResize = useDragResize((start, next) => {
    // 图标轨常驻，给编辑器至少留出与窄栏相称的可用宽度。
    const max = Math.min(DETAIL_RESIZE_MAX, Math.max(280, (containerWidth || 800) * 0.55))
    if (dragRef.current?.start !== start) dragRef.current = { start, width: widthRef.current }
    const origin = dragRef.current.width
    setWidth(Math.round(Math.min(max, Math.max(DETAIL_RESIZE_MIN, origin + (start.clientX - next.clientX)))))
  })
  const reveal = (next: DetailTab) => {
    setTab(next)
    if (compact) setOpen(true)
    else setCollapsed(false)
  }
  const hidePanel = () => {
    if (compact) setOpen(false)
    else setCollapsed(true)
  }
  return {
    width, tab, collapsed, open, compact, detailRef, triggerRef, startResize,
    setTab, setCollapsed, setOpen, reveal, hidePanel,
    togglePanel() {
      if (compact) setOpen(value => !value)
      else setCollapsed(value => !value)
    },
    pick(next: DetailTab) {
      setTab(next)
      if (compact) setOpen(true)
      else setCollapsed(false)
    },
  }
}

export type ObjectDetailState = ReturnType<typeof useObjectDetailState>

/** 详情区与中栏之间的拖拽缝（收起/抽屉态不渲染）。 */
export function ObjectDetailResizer({ onPointerDown }: { onPointerDown(event: React.PointerEvent): void }) {
  return <div className="db-object-home-resizer" role="separator" aria-orientation="vertical" aria-label="拖拽调整详情区宽度" onPointerDown={onPointerDown} />
}

function DetailRail({ state, label, expanded }: { state: ObjectDetailState; label: string; expanded: boolean }) {
  const Arrow = expanded ? ChevronRight : ChevronLeft
  return <div className="db-detail-rail" role="toolbar" aria-label={label}>
    <button ref={state.triggerRef} type="button" className="db-detail-rail-btn" aria-label={expanded ? '收起右栏' : '展开右栏'} title={expanded ? '收起右栏' : '展开右栏'} aria-expanded={expanded} onClick={() => state.togglePanel()}><Arrow size={14}/></button>
    <span className="db-detail-rail-sep" aria-hidden="true"/>
    {DETAIL_TABS.map(item => <button key={item.id} type="button" className={`db-detail-rail-btn${state.tab === item.id && expanded ? ' is-active' : ''}`} aria-label={item.label} title={item.label} aria-pressed={state.tab === item.id}
      onClick={() => state.pick(item.id)}><item.icon size={14}/></button>)}
  </div>
}

/**
 * 右栏外壳：40 图标轨常驻最右；展开时左侧拼接面板（对象页 264 / 工作区面板默认 470），
 * 容器 <760 时面板退化为贴右抽屉并保留图标轨入口。宿主只提供各段内容（renderTab）。
 */
export function ObjectDetailSurface({ state, label, topTabs = false, renderTab }: {
  state: ObjectDetailState
  label: string
  /** 窄面板（对象页）额外保留顶层「表结构 / AI」页签；宽面板由常驻图标轨承担切换。 */
  topTabs?: boolean
  renderTab(tab: DetailTab): ReactNode
}) {
  const ref = state.detailRef
  const panelVisible = state.compact ? state.open : !state.collapsed
  const panelWidth = state.compact ? DETAIL_DRAWER_WIDTH : state.width
  const totalWidth = panelVisible ? panelWidth + DETAIL_RAIL_WIDTH : DETAIL_RAIL_WIDTH
  const classes = `db-object-home-detail${state.compact ? ' is-compact' : ''}${panelVisible ? ' is-open' : ' is-rail'}`
  return <>
    {state.compact && state.open && <DrawerBackdrop label={`关闭${label}`} close={() => state.setOpen(false)}/>}
    <div ref={ref} tabIndex={-1} className={classes} style={{ width: totalWidth, flexShrink: 0 }}>
      {panelVisible && <div className="db-detail-panel" style={{ width: panelWidth }}>
        {topTabs && <div className="db-detail-tabs" role="tablist" aria-label={label}>
          {DETAIL_TABS.map(item => <button key={item.id} type="button" role="tab" aria-selected={state.tab === item.id} className={`db-detail-tab${state.tab === item.id ? ' is-active' : ''}`} onClick={() => state.setTab(item.id)}>{item.label}</button>)}
        </div>}
        <div className="db-detail-body">{renderTab(state.tab)}</div>
      </div>}
      <DetailRail state={state} label={`${label}图标轨`} expanded={panelVisible}/>
    </div>
  </>
}

/** 右栏「AI」段：全量执行记录在中栏「AI 查询」工作台，这里不重复承载。 */
export function DetailAiHint(): React.ReactElement {
  return <EmptyState>AI 执行记录在 AI 查询工作台查看。</EmptyState>
}