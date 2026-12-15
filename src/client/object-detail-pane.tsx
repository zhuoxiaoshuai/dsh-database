import React, { useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight, Columns3, Sparkles, Table2 } from 'lucide-react'
import { DrawerBackdrop, DrawerClose } from './workspace/parts/layout/drawer-chrome.tsx'
import { EmptyState } from './workspace/parts/feedback/empty-state.tsx'
import { useDrawerFocus } from './workspace/parts/overlay/use-drawer-focus.ts'
import { useDragResize } from './workspace/parts/hooks/use-drag-resize.ts'
import { formatBytesText, formatCount } from './table-structure.tsx'
import type { SchemaCache } from './schema/schema-cache.ts'

// 右栏三段：设计稿 §20 右栏图标轨（40px）展开后的页签入口。
// 对象页（ObjectHome）与工作区级 dock 共用这一份定义，避免两处文案/图标各写一遍。
export type DetailTab = 'object' | 'field' | 'ai'

export const DETAIL_TABS: readonly { id: DetailTab; label: string; icon: typeof Table2 }[] = [
  { id: 'object', label: '对象', icon: Table2 },
  { id: 'field', label: '字段', icon: Columns3 },
  { id: 'ai', label: 'AI', icon: Sparkles },
]

// 设计值：展开 264（可拖 200–520）/ 收起图标轨 40 / 容器 <760 抽屉 280。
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
  return <span className="db-stat-null" title="统计未知">—</span>
}

export function formatDate(value: unknown): string {
  if (!value) return ''
  const text = String(value)
  const date = new Date(text)
  return Number.isNaN(date.getTime()) ? text : date.toLocaleString()
}

/**
 * 右栏状态：宽度 / 当前段 / 收起 / 抽屉，两个宿主共用。
 * defaultCollapsed=false（对象页）时跟随 ≤1024 断点默认收窄；=true（工作区 dock）本身就默认收起，
 * 不再让断点回写，避免用户手动展开后被窗口尺寸变化重置。
 */
export function useObjectDetailState({ defaultCollapsed, containerWidth }: { defaultCollapsed: boolean; containerWidth: number }) {
  const [width, setWidth] = useState(DETAIL_WIDTH)
  const [tab, setTab] = useState<DetailTab>('field')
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
    const max = Math.min(DETAIL_RESIZE_MAX, Math.max(280, (containerWidth || 800) * 0.55))
    if (dragRef.current?.start !== start) dragRef.current = { start, width: widthRef.current }
    const origin = dragRef.current.width
    setWidth(Math.round(Math.min(max, Math.max(DETAIL_RESIZE_MIN, origin + (start.clientX - next.clientX)))))
  })
  return {
    width, tab, collapsed, open, compact, detailRef, triggerRef, startResize,
    setTab, setCollapsed, setOpen,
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

function DetailRail({ state, label, onExpand }: { state: ObjectDetailState; label: string; onExpand(): void }) {
  return <div className="db-detail-rail" role="toolbar" aria-label={label}>
    <button ref={state.triggerRef} type="button" className="db-detail-rail-btn" aria-label="展开右栏" title="展开右栏" onClick={onExpand}><ChevronLeft size={14}/></button>
    <span className="db-detail-rail-sep" aria-hidden="true"/>
    {DETAIL_TABS.map(item => <button key={item.id} type="button" className={`db-detail-rail-btn${state.tab === item.id ? ' is-active' : ''}`} aria-label={item.label} title={item.label} aria-pressed={state.tab === item.id}
      onClick={() => state.pick(item.id)}><item.icon size={14}/></button>)}
  </div>
}

/**
 * 右栏外壳：40 图标轨 / 264 面板 / 280 抽屉三种形态只在这里定义，
 * 宿主只提供各段内容（renderTab），不复制结构。
 */
export function ObjectDetailSurface({ state, label, railInCompact = false, renderTab }: {
  state: ObjectDetailState
  label: string
  /** 容器 <760 时是否保留 40 轨作为抽屉入口（工作区 dock 需要，对象页由工具栏「详情」按钮承担）。 */
  railInCompact?: boolean
  renderTab(tab: DetailTab): ReactNode
}) {
  const ref = state.detailRef
  if (state.compact) {
    return <>
      {state.open && <DrawerBackdrop label={`关闭${label}`} close={() => state.setOpen(false)}/>}
      {railInCompact && !state.open && <div className="db-object-home-detail is-rail" style={{ width: DETAIL_RAIL_WIDTH, flexShrink: 0 }}><DetailRail state={state} label={`${label}图标轨`} onExpand={() => state.setOpen(true)}/></div>}
      {/* 关闭时宽度归零：absolute 已脱离 flex，宽度为 0 才能保证不占任何布局/测量宽。 */}
      <div ref={ref} tabIndex={-1} className={`db-object-home-detail${state.open ? ' is-open' : ''}`} aria-hidden={!state.open} style={{ width: state.open ? DETAIL_DRAWER_WIDTH : 0, flexShrink: 0 }}>
        {/* 压缩档保留页签条（设计 narrow-v2 L580-586 右栏三段入口）：抽屉内不给入口时，
            对象页（railInCompact=false）的「对象/字段/AI」后两段在 <760 完全不可达。 */}
        {state.open && <>
          <div className="db-detail-tabs" role="tablist" aria-label={label}>
            {DETAIL_TABS.map(item => <button key={item.id} type="button" role="tab" aria-selected={state.tab === item.id} className={`db-detail-tab${state.tab === item.id ? ' is-active' : ''}`} onClick={() => state.setTab(item.id)}>{item.label}</button>)}
            <DrawerClose label={`关闭${label}`} close={() => state.setOpen(false)} className="db-detail-tab-collapse"/>
          </div>
          <div className="db-detail-body">{renderTab(state.tab)}</div>
        </>}
      </div>
    </>
  }
  if (state.collapsed) {
    return <div ref={ref} tabIndex={-1} className="db-object-home-detail is-rail" style={{ width: DETAIL_RAIL_WIDTH, flexShrink: 0 }}>
      <DetailRail state={state} label={`${label}图标轨`} onExpand={() => state.setCollapsed(false)}/>
    </div>
  }
  return <div ref={ref} tabIndex={-1} className="db-object-home-detail" style={{ width: state.width, flexShrink: 0 }}>
    <div className="db-detail-tabs" role="tablist" aria-label={label}>
      {DETAIL_TABS.map(item => <button key={item.id} type="button" role="tab" aria-selected={state.tab === item.id} className={`db-detail-tab${state.tab === item.id ? ' is-active' : ''}`} onClick={() => state.setTab(item.id)}>{item.label}</button>)}
      <button type="button" className="db-detail-rail-btn db-detail-tab-collapse" aria-label="收起右栏" title="收起右栏" onClick={() => state.setCollapsed(true)}><ChevronRight size={14}/></button>
    </div>
    <div className="db-detail-body">{renderTab(state.tab)}</div>
  </div>
}

/** 右栏「AI」段：全量执行记录在中栏「AI 查询」工作台，这里不重复承载。 */
export function DetailAiHint(): React.ReactElement {
  return <EmptyState>AI 执行记录在 AI 查询工作台查看。</EmptyState>
}

/** 右栏「对象」段：选中对象的 7 项元信息；无选中时给一句引导。 */
export function ObjectFacts({ selected, stats, folder, empty }: {
  selected?: Record<string, unknown>
  stats?: DetailStatsState
  folder: 'table' | 'view'
  empty?: string
}): React.ReactElement {
  // 注释可能很长：整行块 + title 全文，由样式做多行截断，避免单行把 250px 窄栏撑破。
  const comment = String(selected?.comment || '')
  return <div className="db-detail-object">
    {selected ? <dl>
      <div><dt>名称</dt><dd>{String(selected.name)}</dd></div>
      <div><dt>类型</dt><dd>{folder === 'view' ? '视图' : '表'}</dd></div>
      <div><dt>引擎</dt><dd>{statText(stats, selected.engine ?? selected.tablespace, String)}</dd></div>
      <div><dt>行数</dt><dd>{statText(stats, selected.estimatedRows, value => formatCount(value)?.value ?? String(value))}</dd></div>
      <div><dt>数据大小</dt><dd>{statText(stats, selected.dataBytes, formatBytesText)}</dd></div>
      <div><dt>修改日期</dt><dd>{statText(stats, selected.updatedAt ?? selected.createdAt, formatDate)}</dd></div>
      <div className="is-block"><dt>注释</dt><dd title={comment || undefined}>{comment || '—'}</dd></div>
    </dl> : <EmptyState>{empty || '在左侧选择一张表查看对象信息。'}</EmptyState>}
  </div>
}
