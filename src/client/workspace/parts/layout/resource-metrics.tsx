import React from 'react'
/** hint：卡片的悬浮说明。指标值只负责数字，为什么是 -、是 ≥、是不适用，由 hint 解释。 */
export type ResourceMetric = {
  id: string
  label: string
  value: React.ReactNode
  icon?: React.ReactNode
  tone?: 'default' | 'accent' | 'warn' | 'sky' | 'green' | 'indigo'
  emphasis?: boolean
  warning?: boolean
  hint?: string
  onClick?(): void
  pressed?: boolean
}
export function ResourceMetrics({ items, variant = 'default' }: { items: readonly ResourceMetric[]; variant?: 'default' | 'inline' }) {
  return <dl className={`db-resource-metrics${variant === 'inline' ? ' is-inline' : ''}`}>{items.map(item => {
    const className = `db-resource-metric${item.icon ? ' has-icon' : ''}${item.emphasis ? ' is-hero' : ''}${item.warning ? ' is-warn' : ''}${item.tone && item.tone !== 'default' ? ` tone-${item.tone}` : ''}${item.onClick ? ' is-clickable' : ''}`
    const body = <>
      {item.icon && <span className="db-resource-metric-icon" aria-hidden="true">{item.icon}</span>}
      <dt className="db-resource-metric-label">{item.label}</dt>
      <dd className="db-resource-metric-value">{item.value}</dd>
    </>
    return item.onClick
      ? <button type="button" key={item.id} className={className} title={item.hint} aria-pressed={item.pressed} onClick={item.onClick}>{body}</button>
      : <div key={item.id} className={className} title={item.hint}>{body}</div>
  })}</dl>
}