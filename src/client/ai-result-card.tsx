/**
 * 对话内 SQL 执行结果卡片：复用主面板的只读表格。
 *
 * 同时服务两个工具名（见 `ai-result-tools.ts`）：v2 的 `db_execute`，以及回退保留的 v1
 * `database_execute_sql`。两者共用一个组件，所以下面约束对任一 key 都成立。
 *
 * 三条硬约束（踩过就知道）：
 * 1. keyed toolview 命中即替换宿主通用行，**组件不能返回 null**——那等于把这一行删掉；
 * 2. `--db-*` 变量只作用在 `.db-workbench` 下，外层必须带这个类，否则样式全丢；
 * 3. `.db-query-result-grid` 靠 `flex:1` 取高度，容器必须给固定高度且是 flex column。
 */
import React, { useEffect } from 'react'
import { ensureDatabaseStyle } from './style-runtime.ts'
import { ReadonlyResultGrid } from './results.tsx'
import { CARD_ROW_LIMIT, cardDataOf, contentTextOf } from './ai-result-parse.ts'
import { durationText } from '../shared/duration-text.ts'

/** 表格可视高度：够看十来行，又不至于把对话顶满。 */
const GRID_HEIGHT = 320

const CARD: React.CSSProperties = {
  boxSizing: 'border-box',
  border: '1px solid var(--db-line, #d8dee9)',
  borderRadius: 'var(--db-radius-panel)',
  background: 'var(--db-panel, #ffffff)',
  color: 'var(--db-text, #1f2430)',
  overflow: 'hidden',
  fontFamily: 'inherit',
  fontSize: 12,
  lineHeight: '18px',
}

const HEADER: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  padding: '6px 10px',
  borderBottom: '1px solid color-mix(in srgb, var(--db-line) 60%, transparent)',
  minWidth: 0,
}

const TITLE: React.CSSProperties = {
  flex: 1,
  minWidth: 0,
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
  fontSize: 12,
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
}

const META_FONT: React.CSSProperties = {
  color: 'var(--db-muted, #6b7280)',
  fontSize: 11,
  flexShrink: 0,
}

const NOTE: React.CSSProperties = {
  padding: '6px 10px',
  color: 'var(--db-muted, #6b7280)',
  fontSize: 11,
  borderTop: '1px solid color-mix(in srgb, var(--db-line) 60%, transparent)',
}

/** 表格渲染兜底：万一数据形状超出预期，退化成摘要，不让整行消失。 */
class GridBoundary extends React.Component<{ children: React.ReactNode; fallback: React.ReactElement }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError(): { failed: boolean } { return { failed: true } }
  render(): React.ReactNode { return this.state.failed ? this.props.fallback : this.props.children }
}

export function AiResultCard({ block }: { block?: unknown }): React.ReactElement {
  // 样式注入要在首帧前完成：用户可能从未打开过侧栏工作台。
  useEffect(() => { ensureDatabaseStyle() }, [])
  const data = cardDataOf(block)
  const summary = data?.summary
  const title = summary?.sql ?? '执行 SQL'
  const metaParts: string[] = []
  if (summary) {
    if (summary.redacted) metaParts.push(`${summary.rowCount} 行`)
    else if (summary.rowCount > 0) metaParts.push(`${summary.rowCount} 行`)
    if (summary.elapsedMs > 0) metaParts.push(durationText(summary.elapsedMs))
    if (summary.truncated) metaParts.push('已截断')
    if (summary.statements) metaParts.push(`${summary.statements} 条语句`)
  }
  const notes: string[] = []
  if (summary?.redacted) notes.push(`结果已脱敏（非 SIT 连接），共 ${summary.rowCount} 行，内容不展示。`)
  if (summary && summary.shown < summary.rowCount) notes.push(`仅展示前 ${CARD_ROW_LIMIT} 行。`)
  if (!data) notes.push('这条记录没有可展示的结果集。')
  const fallback = <div style={NOTE}>{contentTextOf(block).slice(0, 600) || '结果无法解析。'}</div>
  return (
    <div className="db-workbench" style={CARD}>
      <div style={HEADER}>
        <div style={TITLE} title={title}>{title}</div>
        {metaParts.length > 0 ? <span style={META_FONT}>{metaParts.join(' · ')}</span> : null}
      </div>
      {data?.result && !summary?.redacted ? (
        <div style={{ height: GRID_HEIGHT, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
          <GridBoundary fallback={fallback}>
            <ReadonlyResultGrid result={data.result} />
          </GridBoundary>
        </div>
      ) : null}
      {notes.map(note => <div key={note} style={NOTE}>{note}</div>)}
    </div>
  )
}
