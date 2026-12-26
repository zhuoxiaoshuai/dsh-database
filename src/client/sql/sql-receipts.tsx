import React from 'react'
import { AlertCircle } from 'lucide-react'
import type { Result } from '../../shared/workbench.ts'
import { type SqlStep, stepStatusLabel } from '../../shared/sql-batch.ts'
import { sqlReceiptSteps } from '../../shared/sql-receipts.ts'

/** 消息页按 Navicat 消息页排（2026-12-12）：等宽文本行，一条语句一行；失败 / 未知只展示真实错误文本。 */
export function SqlReceipts({ result, localSteps, actions, preview }: { result?: Result; preview?(value: Result): React.ReactNode; localSteps?: SqlStep[]; catalog?: unknown; actions?(step: SqlStep, index: number): React.ReactNode }) {
  const steps = localSteps || (result ? sqlReceiptSteps(result) : [])
  return <div className="db-sql-step-log" aria-label="逐项执行回执">{steps.map((step, index) => {
    const failed = step.status === 'failed'
    const hasError = failed || step.status === 'unknown'
    const errorText = hasError ? step.error || step.result?.message || '未收到该步骤的执行结果。' : ''
    const note = hasError ? '' : step.error || step.result?.message || (step.result ? `${step.result.rows.length} 行 · ${step.result.elapsedMs}ms${step.result.affectedRows !== undefined ? ` · 影响 ${step.result.affectedRows} 行` : ''}` : step.status === 'ok' ? '结果预览未保留' : '')
    return <div key={step.index} className={`db-sql-step-item is-${step.status}`}>
      <div className="db-sql-step-row">
        <span className="db-sql-step-index">#{step.index + 1}</span>
        <span className="db-sql-step-status">{stepStatusLabel(step.status)}</span>
        <code className="db-sql-step-sql" title={step.sql}>{step.sql.replace(/\s+/g, ' ').trim()}</code>
        <span className="db-sql-step-note">{note}</span>
        {actions?.(step, index)}
      </div>
      {step.status === 'ok' && step.result?.columns.length ? preview?.(step.result) : null}
      {hasError && <div className="db-sql-step-error" role="alert"><AlertCircle size={14} aria-hidden="true" /><span>{errorText}</span></div>}
    </div>
  })}</div>
}