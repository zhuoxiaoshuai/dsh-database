import React, { useState } from 'react'
import { type SqlStep, stepStatusLabel } from '../../shared/sql-batch.ts'

/** 摘要按 Navicat 摘要页排（2026-12-12）：左上执行计数、右上时间窗、下方逐条明细表。 */
export type SqlRunWindow = { startedAt: number; finishedAt?: number }

function clock(at: number): string {
  const date = new Date(at)
  const two = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`
}

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(3)}s`
}

function oneLine(sql: string): string {
  return sql.replace(/\s+/g, ' ').trim()
}

export function SqlResultSummary({ steps, window }: { steps: SqlStep[]; window?: SqlRunWindow }): React.ReactElement {
  const [onlyErrors, setOnlyErrors] = useState(false)
  const failed = steps.filter(step => step.status === 'failed' || step.status === 'unknown' || step.status === 'cancelled')
  const affected = steps.reduce((sum, step) => sum + (step.result?.affectedRows ?? 0), 0)
  const runMs = window
    ? (window.finishedAt ?? window.startedAt) - window.startedAt
    : steps.reduce((sum, step) => sum + (step.result?.elapsedMs ?? 0), 0)
  const rows = onlyErrors ? failed : steps
  return <div className="db-result-summary-pane">
    <div className="db-summary-meta">
      <dl className="db-summary-counts">
        <div><dt>已处理的查询</dt><dd>{steps.length}</dd></div>
        <div><dt>成功</dt><dd>{steps.filter(step => step.status === 'ok').length}</dd></div>
        <div><dt>错误</dt><dd className={failed.length ? 'is-error' : undefined}>{failed.length}</dd></div>
        <div><dt>影响行数</dt><dd>{affected}</dd></div>
      </dl>
      <dl className="db-summary-timing">
        <div><dt>开始时间</dt><dd>{window ? clock(window.startedAt) : '—'}</dd></div>
        <div><dt>结束时间</dt><dd>{window?.finishedAt ? clock(window.finishedAt) : '—'}</dd></div>
        <div><dt>运行时间</dt><dd>{seconds(runMs)}</dd></div>
      </dl>
      <label className="db-summary-filter"><input type="checkbox" checked={onlyErrors} onChange={event => setOnlyErrors(event.target.checked)} />仅显示错误</label>
    </div>
    <div className="db-summary-table" role="table" aria-label="逐条查询摘要">
      <div className="db-summary-table-head" role="row">
        <span role="columnheader">查询</span>
        <span role="columnheader">消息</span>
        <span role="columnheader">查询时间</span>
        <span role="columnheader">获取时间</span>
      </div>
      <div className="db-summary-table-body">
        {rows.map(step => <div key={step.index} className={`db-summary-table-row is-${step.status}`} role="row">
          <span role="cell" title={step.sql}>{oneLine(step.sql)}</span>
          <span role="cell">{step.error || step.result?.message || stepStatusLabel(step.status)}</span>
          <span role="cell">{step.result?.elapsedMs !== undefined ? seconds(step.result.elapsedMs) : '—'}</span>
          {/* 当前执行链没有单独的取数耗时，留占位而不是编造数值。 */}
          <span role="cell">—</span>
        </div>)}
        {!rows.length && <div className="db-summary-table-empty" role="row">没有可显示的记录。</div>}
      </div>
    </div>
  </div>
}
