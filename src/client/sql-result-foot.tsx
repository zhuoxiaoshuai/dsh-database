import type { ReactNode } from 'react'
import { Check } from 'lucide-react'
import { formatSqlBatchStatus, type SqlStep } from '../shared/sql-batch.ts'
import type { Result } from '../shared/workbench.ts'
import type { QueryResultPane } from './workspace/parts/layout/query-result-frame.tsx'

/**
 * 结果底栏（m08）。
 *
 * S3 seam：从 sql-workspace-tab.tsx 抽出底栏的状态 chip、摘要节点与两个底栏常量。
 * 这里只做「已有数据的呈现」：`result`/`pane`/`busy`/`steps` 全由调用方传入，
 * 不发起取数、不改状态；空态一律返回 `undefined`，由调用方决定是否渲染底栏。
 */
export const RESULT_FOOT_KEEP = true
export const RESULT_FOOT_CLASS = 'db-sql-result-foot'

export function resultFoot({ result, pane, busy, steps, activeStep }: {
  result?: Result
  pane: QueryResultPane
  busy: boolean
  steps: SqlStep[]
  activeStep: number
}): { status?: ReactNode; summary?: ReactNode } {
  const status = steps[activeStep]?.status === 'ok'
    ? <span className="db-query-result-status"><Check size={11} aria-hidden="true" />成功</span>
    : undefined
  const elapsed = result && Number.isFinite(result.elapsedMs) ? `${Math.max(0, Math.round(result.elapsedMs))} ms` : ''
  const summary = result && pane === 'result'
    ? <span className="db-foot-summary">{result.columns.length
        // v1.3 最小底栏：左侧只留行数、截断说明与耗时，其余操作收进右侧文本操作。
        ? result.paged
          ? <><span>本页 <b>{result.rows.length}</b> 行</span>{elapsed && <><i>·</i><span>{elapsed}</span></>}</>
          : <><span>共 <b>{result.rows.length}</b> 行{result.truncated && <span> · 已截断</span>}</span>{elapsed && <><i>·</i><span>{elapsed}</span></>}</>
        : (result.message || '')}</span>
    : busy
      ? <span className="db-muted" role="status">{formatSqlBatchStatus(steps, true) || '正在执行…'}</span>
      : undefined
  return { status, summary }
}
