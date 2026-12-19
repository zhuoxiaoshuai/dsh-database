import React, { useId, useRef } from 'react'
import { ResourceHeading } from './resource-list.tsx'
import { ResourceToolbar } from './resource-toolbar.tsx'
import { ResourceActions, type ResourceAction } from '../controls/resource-actions.tsx'
import { ResourceError } from '../feedback/resource-error.tsx'
import { TabBackButton } from '../../tab-back.tsx'

export type ObjectListShellTab = { id: string; label: string; count?: number | string }

/**
 * 对象列表统一外壳：标题+计数、类型筛选、搜索、刷新/更多共用这一份结构。
 * 取数、列定义、行内容与分页仍归各列表自己，外壳只负责头部与错误反馈位，
 * 避免 SQL 表/视图/查询与 Kafka Topic/消费组各写一套头部。
 */
export function ObjectListShell({
  title, summary, count, trailing, tabs, activeTab, onTab,
  filters, tools, actions, actionsLabel, warning, error, children, paging, className = '',
  twoRow = false, primaryAction, headerActions, showBack = true,
}: {
  title: React.ReactNode
  summary?: React.ReactNode
  /** 标题旁的计数，避免各列表自己拼一段文案。 */
  count?: number | string
  trailing?: React.ReactNode
  tabs?: readonly ObjectListShellTab[]
  activeTab?: string
  onTab?(id: string): void
  /** 类型筛选之外的额外筛选控件（如排序）。 */
  filters?: React.ReactNode
  tools?: React.ReactNode
  actions?: readonly ResourceAction[]
  actionsLabel?: string
  /** 两行页头：第一行标题 + 库 + 计数 + 主操作；第二行搜索等工具 + 右侧图标动作。 */
  twoRow?: boolean
  primaryAction?: ResourceAction
  headerActions?: React.ReactNode
  /** 外层页签已承载返回按钮时关闭内部按钮，避免一页出现两个返回入口。 */
  showBack?: boolean
  warning?: string
  error?: string
  children: React.ReactNode
  paging?: React.ReactNode
  className?: string
}): React.ReactElement {
  // 分类页签按 tablist 语义补齐面板关联与左右键：此前只有 role/aria-selected，
  // 既没有可见选中态（样式在 style.css 里补），也没有键盘切换与 aria-controls。
  const panelId = useId()
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({})
  const onTabKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!tabs?.length || !onTab) return
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
    if (!step) return
    event.preventDefault()
    const index = Math.max(0, tabs.findIndex(tab => tab.id === activeTab))
    const target = tabs[(index + step + tabs.length) % tabs.length]
    onTab(target.id)
    tabRefs.current[target.id]?.focus()
  }
  return <div className={`db-object-list-shell${className ? ` ${className}` : ''}`}>
    {twoRow
      ? <div className="db-object-list-head is-two-row">
          <div className="db-object-list-head-row is-primary">
            {showBack && <TabBackButton />}
            <ResourceHeading title={title} summary={summary}
              trailing={count != null ? <span className="db-object-list-count">{count}</span> : undefined}/>
            {primaryAction && <ResourceActions items={[primaryAction]} label={actionsLabel || '主操作'}/>}
          </div>
          <div className="db-object-list-head-row is-tools">
            <div className="db-object-list-head-tools">
              {filters}
              {tools}
            </div>
            {headerActions && <div className="db-object-list-head-actions">{headerActions}</div>}
          </div>
        </div>
      : <div className="db-object-list-head">
          {showBack && <TabBackButton />}
          <ResourceHeading title={title} summary={summary}
            trailing={count != null || trailing
              ? <>{count != null && <span className="db-object-list-count">{count}</span>}{trailing}</>
              : undefined}/>
          <ResourceToolbar label="列表工具栏" actionsLabel={actionsLabel} actions={actions} tools={<>
            {tabs && <div className="db-object-list-tabs" role="tablist" aria-label="对象分类" onKeyDown={onTabKeyDown}>
              {tabs.map(tab => <button key={tab.id} type="button" role="tab" id={`${panelId}-tab-${tab.id}`}
                aria-selected={activeTab === tab.id} aria-controls={panelId} tabIndex={activeTab === tab.id ? 0 : -1}
                ref={node => { tabRefs.current[tab.id] = node }}
                className={activeTab === tab.id ? 'db-text-button is-active' : 'db-text-button'}
                onClick={() => onTab?.(tab.id)}>{tab.label}{tab.count != null && <span className="db-object-list-tab-count">{tab.count}</span>}</button>)}
            </div>}
            {filters}
            {tools}
          </>}/>
        </div>}
    {warning && <p className="db-warning-note">{warning}</p>}
    {error && <ResourceError message={error}/>}
    <div className="db-object-list-body" id={!twoRow && tabs ? panelId : undefined} role={!twoRow && tabs ? 'tabpanel' : undefined}
      aria-labelledby={!twoRow && tabs && activeTab ? `${panelId}-tab-${activeTab}` : undefined}>{children}</div>
    {paging && <div className="db-object-list-paging">{paging}</div>}
  </div>
}
