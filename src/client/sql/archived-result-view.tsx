import React, { useState } from 'react'
import { QueryResultFrame, type QueryResultPane } from '../workspace/parts/layout/query-result-frame.tsx'
import { QueryResultGrid } from '../query-result-grid.tsx'
import type { OracleValueContext } from '../oracle-value-panel.tsx'
import { SqlReceipts } from './sql-receipts.tsx'
import { resultTabLabel } from '../../shared/sql-batch.ts'
import type { Connection } from '../../shared/workbench.ts'
import type { ResultCatalog } from './result-columns.ts'
import type { ArchivedResultSet } from './result-sets.ts'

/** Read-only view of a result set kept from an earlier run in the same SQL tab. */
export function ArchivedResultView({ set, connection, valueContext, catalog, secondaryHeader, pane, onPaneChange }: {
  set: ArchivedResultSet
  connection: Connection
  valueContext?: OracleValueContext
  catalog?: ResultCatalog
  secondaryHeader?: React.ReactNode
  /** 一级视图（消息/摘要/结果）由父级持有：切换二级结果集不能改动它。 */
  pane: QueryResultPane
  onPaneChange(pane: QueryResultPane): void
}) {
  const [active, setActive] = useState(() => Math.max(0, set.steps.findIndex(step => step.status === 'ok' && (step.result?.columns.length || 0) > 0)))
  const step = set.steps[active]
  const result = step?.result
  return <QueryResultFrame
    pane={pane}
    onPaneChange={onPaneChange}
    secondaryHeader={secondaryHeader}
    resultTabs={set.steps.length > 1 ? set.steps.map((_, index) => ({ key: String(index), label: resultTabLabel(index, set.steps.length) })) : undefined}
    activeResultTab={String(active)}
    onResultTabChange={key => setActive(Number(key))}
    summary={<span className="db-muted">历史结果 · 只读</span>}
    message={<SqlReceipts localSteps={set.steps} catalog={catalog} />}
  >
    {result && result.columns.length
      ? <QueryResultGrid result={result} valueContext={valueContext} retainOracleRefs catalog={catalog} readOnly primaryKeys={[]} changed={{}} draftRows={[]} detailValue={undefined} dialect={connection.dialect}
          onSelect={() => {}} onEditStart={() => {}} onEditCommit={() => {}} onEditCancel={() => {}} onRowSelect={() => {}} />
      : <pre className="db-cell-detail">{step?.error || result?.message || (step?.status === 'skipped' ? '未执行' : '无结果集')}</pre>}
  </QueryResultFrame>
}
