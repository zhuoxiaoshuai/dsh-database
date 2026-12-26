import {EmptyState} from '../feedback/empty-state.tsx'
import {ChevronRight, X} from 'lucide-react'
import React from 'react'
import {useDockSplit} from '../../../dock-split-context.ts'
import {ResultCopyContext, ResultRowDeleteContext, moveResultTabFocus, type ResultCopyApi, type ResultRowDeleteApi, type ResultRowDeleteState} from '../../../result-head-context.ts'

export type QueryResultPane = 'result' | 'message' | 'summary' | 'chart'
export type QueryResultTab = { key: string; label: string }

export type QueryResultFrameProps = {
  pane?: QueryResultPane
  onPaneChange?(pane: QueryResultPane): void
  resultLabel?: string
  messageLabel?: string
  /** 摘要页签文案；仅在传入 summaryView 时出现，避免给其他结果区硬造空页签。 */
  summaryLabel?: string
  /** 摘要页内容：只放本次执行已有数据（行数/耗时/影响行数）。 */
  summaryView?: React.ReactNode
  /** 图表页签文案；仅在传入 chartView 时出现。 */
  chartLabel?: string
  /** 图表页内容：由调用方按当前结果集渲染，未传则不出现「图表」页签。 */
  chartView?: React.ReactNode
  /** 结果头条状态 chip（如执行成功）。 */
  status?: React.ReactNode
  /** 是否还有结果集可看：为 false 时不渲染「结果」页签。设计 main-v2#L1745 规定结果区不可关尽，
   *  正常路径不可达；多结果页签逐个关闭时才可能出现，故保留这层兜底。 */
  showResult?: boolean
  resultTabs?: QueryResultTab[]
  activeResultTab?: string
  onResultTabChange?(key: string): void
  /** 命令源结果区没有 SQL「消息」页时隐藏默认消息页签，只保留结果集/步骤页签。 */
  hideMessageTab?: boolean
  /** 关闭单个结果页签：由调用方只移除该结果集；不传则不渲染关闭位。 */
  onResultTabClose?(key: string): void
  /** 是否允许关闭结果页签：设计 main-v2#L1745 规定只剩一个结果集时关闭位置灰（不可关尽）。 */
  canCloseResultTab?: boolean
  summary?: React.ReactNode
  /** 结果头右端的导出动作（CSV/JSON）：由调用方按序放入动作组，与复制/收起同一容器渲染。 */
  exportActions?: React.ReactNode
  actions?: React.ReactNode
  /** 页脚左侧常驻动作（编辑态操作组）；传入后 actions 与摘要收进同一行内，编辑组居左。 */
  leadingActions?: React.ReactNode
  footClassName?: string
  secondaryHeader?: React.ReactNode
  children?: React.ReactNode
  message?: React.ReactNode
  empty?: React.ReactNode
  /** 无 summary/actions 时也保留底栏轨道，避免运行开始/结束时结果区内部高度跳变。 */
  keepFoot?: boolean
  /** 底栏上方常驻提示条（例如直接保存失败时原位展示数据库原始报错）。 */
  footNotice?: React.ReactNode
  /** 固定底栏高度：摘要/导出按钮出现前后同一高度，避免底栏轨道伸缩。 */
  footHeight?: number
  /** 切换消息/摘要/图表时不卸载结果主体：保留网格滚动位置、查找条件与列宽，避免切换时滚动条跳动。 */
  keepBody?: boolean
}

/** Owns all vertical tracks inside a SQL result pane. */
export function QueryResultFrame({
  pane = 'result',
  onPaneChange,
  resultLabel = '结果',
  messageLabel = '消息',
  summaryLabel = '摘要',
  summaryView,
  chartLabel = '图表',
  chartView,
  status,
  showResult = true,
  resultTabs,
  activeResultTab,
  onResultTabChange,
  hideMessageTab = false,
  onResultTabClose,
  canCloseResultTab = true,
  summary,
  exportActions,
  actions,
  leadingActions,
  footClassName,
  secondaryHeader,
  children,
  message,
  empty = <EmptyState>运行查询后在此显示结果。</EmptyState>,
  footNotice,
  keepFoot = false,
  footHeight,
  keepBody = false,
}: QueryResultFrameProps): React.ReactElement {
  const body = pane === 'message' ? message : pane === 'summary' ? summaryView : pane === 'chart' ? chartView : children
  const tabs = resultTabs && resultTabs.length > 1 ? resultTabs : undefined
  const hasFoot = !!(summary || actions || leadingActions)
  // 底栏只属于结果网格：切到消息/摘要/图表时整条隐藏，避免留一条空轨道压在页面底部。
  const showFoot = (hasFoot || keepFoot) && pane === 'result'
  // 结果头右侧动作按裁决顺序渲染（2026-11-15）：收起结果 → 复制 → CSV/JSON（调用方传入）。
  // 前三项取设计 spec-v2#L511 的书写顺序；设计 main-v2#L873-880 的动作组不含删除项，
  // 删除单位是「该结果集」，入口只留在结果页签的关闭位上（D47 已作废）。
  // 不再用 portal 追加（portal 只能排在末尾，且会让 Tab 顺序与视觉顺序分离）。
  const copyHandler = React.useRef<(() => void) | null>(null)
  const copyApi = React.useMemo<ResultCopyApi>(() => ({
    register(handler) {
      copyHandler.current = handler
      return () => { if (copyHandler.current === handler) copyHandler.current = null }
    },
    run() { copyHandler.current?.() },
  }), [])
  const dock = useDockSplit()
  // 行删除：网格注册处理器并上报选区，底栏按钮只负责触发——单行与多行共用一条路径，不新增第二个按钮。
  const deleteHandler = React.useRef<(() => void) | null>(null)
  const [deleteState, setDeleteState] = React.useState<ResultRowDeleteState>({ count: 0, enabled: false })
  const deleteApi = React.useMemo<ResultRowDeleteApi>(() => ({
    register(handler) {
      deleteHandler.current = handler
      return () => { if (deleteHandler.current === handler) deleteHandler.current = null }
    },
    run() { deleteHandler.current?.() },
    report(state) {
      setDeleteState(current => current.count === state.count && current.enabled === state.enabled ? current : state)
    },
    state: deleteState,
  }), [deleteState])
  // 结果页签关闭位（设计 main-v2#L231-235）：只挂在一级结果集的第 2 枚起（多结果批次），
  // 单个「结果」页签不渲染 ×（用户 2026-11-15 裁决：一级「结果」页签不需要删除入口）；
  // 二级「归档结果集」的关闭位由 ResultSetTabs 自己维护，保留。
  const closeTab = (label: string, close?: () => void) => {
    if (!close) return null
    // 设计 main-v2#L1745：结果区不可全部关闭，剩最后一个结果页签时关闭位置灰、点击不生效。
    // 置灰/禁用光标复用设计 L206 的 disabled 配方（产品全局规则 style.css:998）。
    const disabled = !canCloseResultTab
    return <button type="button" className="rtab-close" aria-label={`关闭${label}`} title={`关闭${label}`}
        disabled={disabled}
        onClick={(event) => { event.stopPropagation(); close() }}>
        <X size={9} strokeWidth={1.7} aria-hidden="true" />
      </button>
  }
  return <ResultCopyContext.Provider value={copyApi}>
    <ResultRowDeleteContext.Provider value={deleteApi}>
    <section className="db-query-result-frame" aria-label="查询结果">
    <header className="db-query-result-head">
      {/* 动作组视觉在右端，DOM 放在页签之前：页签内 Tab 顺序不被动作组打断。 */}
      <div className="db-query-result-head-actions">
        {dock.collapseResult && <button type="button" className="db-icon-button" aria-label="收起结果" title="收起结果" onClick={dock.collapseResult}>
          {/* 设计三元组：#i-chev 12px、rotate(90deg)、stroke 1.7（右向箭头转成向下 = 收起）。 */}
          <ChevronRight size={12} strokeWidth={1.7} style={{ transform: 'rotate(90deg)' }} aria-hidden="true" />
          {/* 宽档（容器 ≥1024）显示文字，窄档由 CSS 隐藏：裁决 C-06-03。 */}
          <span className="db-result-action-label">收起结果</span>
        </button>}
        {/* 复制已并入右侧「导出」下拉（2026-12-13 裁决）：动作组不再单列复制按钮。 */}
        {exportActions}
      </div>
      {onPaneChange && <div className="db-query-result-tabs" role="tablist" aria-label="结果视图" onKeyDown={moveResultTabFocus}>
        {/* 页签顺序（2026-12-12 裁决）：消息 → 摘要 → 结果 → 图表；图表用得少，压到最右。 */}
        {!hideMessageTab && <button type="button" role="tab" aria-selected={pane === 'message'} onClick={() => onPaneChange('message')}>{messageLabel}</button>}
        {summaryView !== undefined && <button type="button" role="tab" aria-selected={pane === 'summary'} onClick={() => onPaneChange('summary')}>{summaryLabel}</button>}
        {showResult && (tabs
          ? tabs.map(tab => <span className="rtab-item" key={tab.key}>
              <button
                type="button"
                role="tab"
                aria-selected={pane === 'result' && activeResultTab === tab.key}
                onClick={() => { onResultTabChange?.(tab.key); onPaneChange('result') }}
              ><span className="rtab-label">{tab.label}</span></button>
              {closeTab(tab.label, onResultTabClose ? () => onResultTabClose(tab.key) : undefined)}
            </span>)
          : <button type="button" role="tab" aria-selected={pane === 'result'} onClick={() => onPaneChange('result')}>
              <span className="rtab-label">{resultLabel}</span>
            </button>)}
        {chartView !== undefined && <button type="button" role="tab" aria-selected={pane === 'chart'} onClick={() => onPaneChange('chart')}>{chartLabel}</button>}
      </div>}
      {status}
    </header>
    {secondaryHeader && <div className="db-query-result-secondary">{secondaryHeader}</div>}
    <div className="db-query-result-body">
      {keepBody ? <>
        {pane === 'message' && (message ?? empty)}
        {pane === 'summary' && summaryView}
        {pane === 'chart' && chartView}
        {/* 结果主体常驻由本层承载：切走时只隐藏不卸载，回来时滚动位置与查找状态还在。 */}
        <div className="db-query-result-keep" hidden={pane !== 'result'}>{children ?? empty}</div>
      </> : body ?? empty}
    </div>
    {showFoot && footNotice && <div className="db-query-result-foot-notice">{footNotice}</div>}
    {/* 固定底栏高度（含空态占位）：摘要/导出按钮出现前后底栏不伸缩，结果网格不被挤动。 */}
    {showFoot && <footer className={`db-query-result-foot${footClassName ? ' ' + footClassName : ''}`}
      style={footHeight ? { height: footHeight, minHeight: footHeight, ...(hasFoot ? null : { visibility: 'hidden' as const }) } : hasFoot ? undefined : { visibility: 'hidden' }}
      aria-hidden={hasFoot ? undefined : true}>
      <div className="db-query-result-search-slot" />
      {/* 有左侧编辑组时整条底栏收进同一个 actions 容器：编辑组居左，摘要承接中间留白，右侧动作贴右。 */}
      {leadingActions
        ? <div className="db-query-result-actions is-leading">
            {leadingActions}
            {pane === 'result' && summary && <div className="db-query-result-summary">{summary}</div>}
            {pane === 'result' && actions}
          </div>
        : <>
            {pane === 'result' && summary && <div className="db-query-result-summary">{summary}</div>}
            {pane === 'result' && actions && <div className="db-query-result-actions">{actions}</div>}
          </>}
    </footer>}
    </section>
    </ResultRowDeleteContext.Provider>
    </ResultCopyContext.Provider>
}
