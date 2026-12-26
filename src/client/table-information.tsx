import { Pencil } from 'lucide-react'
import type { ReactNode } from 'react'
import { ResourceError } from './workspace/parts/feedback/resource-error.tsx'
import { formatDate, statText, type DetailStatsState } from './object-detail-pane.tsx'
import { formatBytesText } from './table-structure.tsx'
import {
  charsetFromCollation, summarizeTableStructure, tableStorageSummary, tableStorageTitle,
  type TableInformationStructure,
} from './table-information-summary.ts'

function structureText(loading: boolean, content: string | null): ReactNode {
  if (loading) return <span className="db-stat-null" title="正在读取结构" aria-label="正在读取结构">…</span>
  if (!content) return <span className="db-stat-null" title="结构未知">—</span>
  return content
}

function structureCount(loading: boolean, count: number | null, detailCount: number | null, detailLabel: string): ReactNode {
  if (loading) return <span className="db-stat-null" title="正在读取结构" aria-label="正在读取结构">…</span>
  if (count == null) return <span className="db-stat-null" title="结构未知">—</span>
  return <><strong className="db-selection-count">{count}</strong> 个{detailCount ? ` · ${detailLabel} ${detailCount}` : ''}</>
}

/** 对象列表右栏与表详情右侧浮层共用的「表详情 / 视图详情」内容。 */
export function TableInformation({
  table, kind, schema, record, stats, fieldCount, comment, structure, canEditComment, editDisabled, onEditComment, error,
}: {
  table: string
  kind: 'table' | 'view'
  schema: string
  record: Record<string, unknown>
  stats: DetailStatsState
  fieldCount: string | number
  comment: string
  structure?: TableInformationStructure
  canEditComment?: boolean
  editDisabled?: boolean
  onEditComment?(): void
  error?: string
}) {
  const engine = record.engine ?? record.tablespace
  const rowTitle = record.estimatedRows != null && record.estimatedRows !== '' ? String(record.estimatedRows) : undefined
  const storage = tableStorageSummary(record)
  const dataTitle = storage.dataBytes != null ? formatBytesText(storage.dataBytes) : undefined
  const totalTitle = tableStorageTitle(record, formatBytesText) || undefined
  const autoIncrementTitle = record.autoIncrement != null && record.autoIncrement !== '' ? String(record.autoIncrement) : undefined
  const collation = typeof record.collation === 'string' ? record.collation.trim() : ''
  const charset = charsetFromCollation(collation)
  const tablespace = typeof record.tablespace === 'string' ? record.tablespace.trim() : ''
  const statisticsAt = record.statisticsAt
  const hasStatisticsAt = statisticsAt != null && statisticsAt !== ''
  const structureSummary = summarizeTableStructure(structure)
  const structureLoading = structureSummary.loading
  const commentRow = <div><dt>注释</dt><dd className="db-selection-comment-cell" title={comment || undefined}>
    <span className="db-selection-comment-text">{comment || '—'}</span>
    {canEditComment && <button type="button" className="db-selection-comment-button" title="修改注释" aria-label="修改注释"
      disabled={editDisabled} onClick={onEditComment}>
      <Pencil size={12} strokeWidth={1.8} aria-hidden="true"/><span>修改</span>
    </button>}
  </dd></div>
  return <>
    <div className="db-selection-titleblock">
      <h2 className="db-selection-title">{table}</h2>
      <div className="db-selection-title-meta">
        {engine != null && String(engine) && <span className="db-selection-engine">{statText(stats, engine, String)}</span>}
        <span className="db-selection-schema" title={schema}>{schema}</span>
      </div>
    </div>
    {error && <ResourceError message={error}/>}
    <section className="db-selection-section">
      <h3 className="db-selection-section-label">概览</h3>
      <div className="db-selection-stats">
        {kind === 'view' ? <>
          <div className="db-selection-stat"><span>字段数</span><strong>{fieldCount}</strong></div>
          <div className="db-selection-stat"><span>行数</span><strong title={rowTitle}>{statText(stats, record.estimatedRows, String)}</strong></div>
          <div className="db-selection-stat"><span>数据大小</span><strong title={dataTitle}>{statText(stats, storage.dataBytes, formatBytesText)}</strong></div>
          <div className="db-selection-stat"><span>创建时间</span><strong>{statText(stats, record.createdAt ?? record.updatedAt, formatDate)}</strong></div>
        </> : <>
          <div className="db-selection-stat"><span>行数</span><strong title={rowTitle}>{statText(stats, record.estimatedRows, String)}</strong></div>
          <div className="db-selection-stat"><span>占用空间</span><strong title={totalTitle}>{statText(stats, storage.totalBytes, formatBytesText)}</strong></div>
          <div className="db-selection-stat"><span>数据大小</span><strong title={dataTitle}>{statText(stats, storage.dataBytes, formatBytesText)}</strong></div>
          <div className="db-selection-stat"><span>索引大小</span><strong title={storage.indexBytes != null ? formatBytesText(storage.indexBytes) : undefined}>{statText(stats, storage.indexBytes, formatBytesText)}</strong></div>
          <div className="db-selection-stat"><span>字段数</span><strong>{fieldCount}</strong></div>
          <div className="db-selection-stat"><span>自动递增</span><strong title={autoIncrementTitle}>{statText(stats, record.autoIncrement, String)}</strong></div>
        </>}
      </div>
      {stats?.notice && <p className="db-selection-note">{stats.notice}</p>}
    </section>
    {kind === 'table' && <section className="db-selection-section">
      <h3 className="db-selection-section-label">结构</h3>
      <dl className="db-selection-info">
        <div>
          <dt>主键</dt>
          <dd className="db-selection-mono" title={structureSummary.primaryKeyTitle || undefined}>
            {structureText(structureLoading, structureSummary.primaryKeys.length ? structureSummary.primaryKeyTitle : null)}
          </dd>
        </div>
        <div>
          <dt>索引</dt>
          <dd title={structureSummary.indexTitle || undefined}>
            {structureCount(structureLoading, structureSummary.indexCount, structureSummary.uniqueIndexCount, '唯一')}
          </dd>
        </div>
        <div>
          <dt>约束</dt>
          <dd title={structureSummary.constraintTitle || undefined}>
            {structureCount(structureLoading, structureSummary.constraintCount, structureSummary.foreignKeyCount, '外键')}
          </dd>
        </div>
      </dl>
    </section>}
    <section className="db-selection-section">
      <h3 className="db-selection-section-label">基本信息</h3>
      <dl className="db-selection-info">
        {kind === 'view' ? <>
          <div><dt>创建时间</dt><dd className="db-selection-time">{statText(stats, record.createdAt ?? record.updatedAt, formatDate)}</dd></div>
          {commentRow}
        </> : <>
          <div><dt>字符集</dt><dd className="db-selection-mono">{statText(stats, charset, String)}</dd></div>
          <div><dt>排序规则</dt><dd className="db-selection-mono" title={collation || undefined}>{statText(stats, collation || null, String)}</dd></div>
          {tablespace && <div><dt>表空间</dt><dd className="db-selection-mono" title={tablespace}>{tablespace}</dd></div>}
          <div><dt>创建时间</dt><dd className="db-selection-time">{statText(stats, record.createdAt, formatDate)}</dd></div>
          <div><dt>修改时间</dt><dd className="db-selection-time">{statText(stats, record.updatedAt, formatDate)}</dd></div>
          {hasStatisticsAt && <div><dt>统计时间</dt><dd className="db-selection-time">{formatDate(statisticsAt)}</dd></div>}
          {commentRow}
        </>}
      </dl>
    </section>
  </>
}