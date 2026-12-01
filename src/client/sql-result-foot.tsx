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
  const summary = result && pane === 'result'
    ? <span>{result.columns.length
        // 自动分页结果只代表当前页，用「本页 N 行 · 第 X 页」避免被误读成总行数。
        ? result.paged
          ? `本页 ${result.rows.length} 行 · 第 ${(result.page ?? 0) + 1} 页 · ${result.elapsedMs} ms`
          : `共 ${result.rows.length} 行 · ${result.elapsedMs} ms${result.truncated ? ' · 已截断' : ''}`
        : (result.message || `${result.elapsedMs} ms`)}</span>
    : busy
      ? <span className="db-muted" role="status">{formatSqlBatchStatus(steps, true) || '正在执行…'}</span>
      : undefined
  return { status, summary }
}
