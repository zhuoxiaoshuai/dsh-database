import {CopyButton} from '../workspace/parts/feedback/copy-button.tsx'
import type { ExecutionRecord } from '../../shared/execution.ts'
import type { ExecutionResultEnvelope } from '../../shared/execution-result.ts'
import type { ResultCatalog } from '../sql/result-columns.ts'
import type { Result } from '../../shared/workbench.ts'
import { SqlReceipts } from '../sql/sql-receipts.tsx'
import { ReadonlyResultGrid } from '../results.tsx'
import type { HistoryDetailSource } from './types.ts'
import type { SqlDataSourceId } from '../../shared/data-sources/types.ts'
import { previewJson } from '../workspace/parts/preview-json.tsx'

const renderText = (record: ExecutionRecord, onUse?: (text: string, schema?: string) => void) => {
  const text = record.executedSql || record.sql || (typeof record.draft?.sql === 'string' ? record.draft.sql : '')
  return <section className="db-ai-record-section db-ai-record-sql">
    <div className="db-ai-record-sql-head"><strong>SQL</strong>{text.trim() && <button disabled={!onUse || record.status === 'unknown'} title={record.status === 'unknown' ? '结果未知，请先核验原操作；不能套用整批作为重试。' : undefined} type="button" className="db-primary db-ai-write-btn" onClick={() => onUse?.(text, record.schema)}>写入</button>}</div>
    <CopyButton text={text}>复制 SQL</CopyButton>
    <pre className="db-cell-detail">{text || '无 SQL'}</pre>
  </section>
}
const resultEnvelope = (record: ExecutionRecord, payload: unknown): ExecutionResultEnvelope => ({
  sourceId: record.dialect as SqlDataSourceId, kind: 'grid', status: record.status,
  elapsedMs: (payload as Partial<Result> | undefined)?.elapsedMs, truncated: (payload as Partial<Result> | undefined)?.truncated === true, payload,
})
const renderResult = (envelope: ExecutionResultEnvelope, catalog?: ResultCatalog) => {
  const result = envelope.payload as Partial<Result> | undefined
  if (result?.steps?.length) return <SqlReceipts result={result as Result} catalog={catalog} />
  return Array.isArray(result?.columns) && Array.isArray(result?.rows)
    ? <ReadonlyResultGrid result={result as Result} catalog={catalog} />
    : previewJson(envelope.payload)
}

export const sqlHistory = (id: SqlDataSourceId): HistoryDetailSource => ({ id, renderText, resultEnvelope, renderResult })
