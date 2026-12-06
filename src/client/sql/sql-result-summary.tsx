import type { Result } from '../../shared/workbench.ts'

export function SqlResultSummary({ result }: { result?: Result }): React.ReactElement {
  return <div className="db-result-summary-pane">
    <dl>
      <div><dt>返回行数</dt><dd>{result ? result.rows.length : '—'}</dd></div>
      <div><dt>执行耗时</dt><dd>{result ? `${result.elapsedMs} ms` : '—'}</dd></div>
      <div><dt>影响行数</dt><dd>{result?.affectedRows ?? '—'}</dd></div>
    </dl>
    <p className="db-result-summary-note">统计来自本次执行结果，为工作台增强（非 Navicat 功能）。</p>
  </div>
}
