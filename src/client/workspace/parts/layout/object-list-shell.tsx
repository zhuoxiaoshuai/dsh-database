import React from 'react'
import { ResourceHeading } from './resource-list.tsx'
import { ResourceToolbar } from './resource-toolbar.tsx'
import type { ResourceAction } from '../controls/resource-actions.tsx'
import { ResourceError } from '../feedback/resource-error.tsx'

export type ObjectListShellTab = { id: string; label: string; count?: number | string }

/**
 * 对象列表统一外壳：标题+计数、类型筛选、搜索、刷新/更多共用这一份结构。
 * 取数、列定义、行内容与分页仍归各列表自己，外壳只负责头部与错误反馈位，
 * 避免 SQL 表/视图/查询与 Kafka Topic/消费组各写一套头部。
 */
export function ObjectListShell({
  title, summary, count, trailing, tabs, activeTab, onTab,
  filters, tools, actions, actionsLabel, warning, error, children, paging, className = '',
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
  warning?: string
  error?: string
  children: React.ReactNode
  paging?: React.ReactNode
  className?: string
}): React.ReactElement {
  return <div className={`db-object-list-shell${className ? ` ${className}` : ''}`}>
    <div className="db-object-list-head">
      <ResourceHeading title={title} summary={summary}
        trailing={count != null || trailing
          ? <>{count != null && <span className="db-object-list-count">{count}</span>}{trailing}</>
          : undefined}/>
      <ResourceToolbar label="列表工具栏" actionsLabel={actionsLabel} actions={actions} tools={<>
        {tabs && <div className="db-object-list-tabs" role="tablist" aria-label="对象分类">
          {tabs.map(tab => <button key={tab.id} type="button" role="tab" aria-selected={activeTab === tab.id}
            className={activeTab === tab.id ? 'db-text-button is-active' : 'db-text-button'}
            onClick={() => onTab?.(tab.id)}>{tab.label}{tab.count != null && <span className="db-object-list-tab-count">{tab.count}</span>}</button>)}
        </div>}
        {filters}
        {tools}
      </>}/>
    </div>
    {warning && <p className="db-warning-note">{warning}</p>}
    {error && <ResourceError message={error}/>}
    <div className="db-object-list-body">{children}</div>
    {paging && <div className="db-object-list-paging">{paging}</div>}
  </div>
}
