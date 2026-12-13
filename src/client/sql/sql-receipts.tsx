import React from 'react'
import type { Result } from '../../shared/workbench.ts'
import { type SqlStep, stepStatusLabel } from '../../shared/sql-batch.ts'
import { sqlReceiptSteps } from '../../shared/sql-receipts.ts'

/** 消息页按 Navicat 消息页排（2026-12-12）：等宽文本行，一条语句一行；失败行标红并附操作位。 */
export function SqlReceipts({ result, localSteps, actions }: { result?: Result; localSteps?: SqlStep[]; catalog?: unknown; actions?(step: SqlStep, index: number): React.ReactNode }) {
  const steps = localSteps || (result ? sqlReceiptSteps(result) : [])
  return <div className="db-sql-step-log" aria-label="逐项执行回执">{steps.map((step, index) => <div key={step.index} className={`db-sql-step-line db-sql-step-item is-${step.status}`}>
    <span className="db-sql-step-index">#{step.index + 1}</span>
    <span className="db-sql-step-status">{stepStatusLabel(step.status)}</span>
    <code className="db-sql-step-sql" title={step.sql}>{step.sql.replace(/\s+/g, ' ').trim()}</code>
    <span className="db-sql-step-note">{step.error || step.result?.message || (step.result ? `${step.result.rows.length} 行 · ${step.result.elapsedMs}ms${step.result.affectedRows !== undefined ? ` · 影响 ${step.result.affectedRows} 行` : ''}` : step.status === 'ok' ? '结果预览未保留' : '')}</span>
    {step.status === 'unknown' && <span className="db-sql-step-warn">数据库效果未知，请到原目标核验；不要重复提交。</span>}
    {actions?.(step, index)}
  </div>)}</div>
}
