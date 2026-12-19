import React from 'react'

/**
 * Kafka 详情页里「表格前置的那一行」：所有页签共用同一个容器与高度。
 * 结构固定为「标题 · 摘要 · 工具 …… 右侧尾注（计数 / 采集时间 / 刷新）」，
 * 这样切页签、切对象时表格的起点永远是同一个 y，不会因为某个表多一行小节标题而上下浮动。
 * 窄屏允许换行（高度随之变高），宽屏保持单行。
 */
export function KafkaTableToolbar({ title, summary, tail, children }: {
  /** 小节名（如「成员」「分区消费」）。省略则不占位。 */
  title?: React.ReactNode
  /** 标题右侧的摘要文本/徽章。 */
  summary?: React.ReactNode
  /** 右侧尾注：计数、采集时间、刷新按钮。 */
  tail?: React.ReactNode
  /** 中段工具：筛选输入框、复选开关等。 */
  children?: React.ReactNode
}): React.ReactElement {
  return <div className="db-kafka-table-toolbar">
    {title && <span className="db-kafka-toolbar-title">{title}</span>}
    {summary && <span className="db-kafka-toolbar-summary">{summary}</span>}
    {children}
    {tail && <span className="db-kafka-toolbar-tail">{tail}</span>}
  </div>
}
