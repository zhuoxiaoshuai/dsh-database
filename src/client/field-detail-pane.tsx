import {ResourceHeading,ResourceMetadata} from './workspace/parts/layout/resource-list.tsx'
import React, { useEffect, useState } from 'react'
import { KeyRound, Table2, Type } from 'lucide-react'
import { indexRowsFromCatalog } from './catalog-indexes.ts'
import { catalogLabels, catalogValue, formatBytes, formatCount } from './table-structure.tsx'
import type { FormattedQuantity } from './table-structure.tsx'
import type { SchemaCache } from './schema/schema-cache.ts'
import type { Connection } from '../shared/workbench.ts'
import { dialectCapabilities } from '../shared/dialect-capabilities.ts'
import type { TreeFocus } from './tree-focus.ts'

function isMissing(value: React.ReactNode): boolean {
  return value === null || value === undefined
    || (typeof value === 'string' && value.trim() === '')
    || (typeof value === 'number' && !Number.isFinite(value))
}

function DetailRow({ label, value, scroll }: { label: string; value: React.ReactNode; scroll?: boolean }) {
  const content = isMissing(value) ? <span className="db-detail-unknown" title="未采集">—</span> : value
  const meta = <ResourceMetadata orientation="stacked" items={[{ label, value: content }]}/>
  return scroll ? <div className="db-detail-scroll">{meta}</div> : meta
}

function DetailSection({ title }: { title: string }) {
  return <p className="db-detail-section">{title}</p>
}

function formatQuantity(quantity: FormattedQuantity | null): React.ReactNode {
  if (!quantity) return null
  return <>{quantity.value}{quantity.unit && <span className="db-detail-unit">{quantity.unit}</span>}</>
}

function focusTable(focus: TreeFocus | undefined): { schema: string; table: string } | undefined {
  if (!focus) return undefined
  if (focus.kind === 'table' || focus.kind === 'column' || focus.kind === 'index') return { schema: focus.schema, table: focus.table }
  return undefined
}

const STAT_KEYS = ['objects', 'dataBytes', 'indexBytes'] as const

export function FieldDetailPane({
  connection, cache, schema, treeFocus, tableRecord,
}: {
  connection: Connection
  cache: SchemaCache
  schema: string
  treeFocus?: TreeFocus
  tableRecord?: Record<string, unknown>
}) {
  const [rev, setRev] = useState(0)
  const focused = focusTable(treeFocus)
  const metaSchema = focused?.schema || (treeFocus && 'schema' in treeFocus ? treeFocus.schema : schema)
  const metaTable = focused?.table || ''
  useEffect(() => cache.subscribe(() => setRev(n => n + 1)), [cache])
  useEffect(() => {
    if (!connection.live || !metaSchema) return
    if (treeFocus?.kind === 'schema' || treeFocus?.kind === 'folder') void cache.loadSchemaInfo(connection, metaSchema).catch(() => {})
  }, [cache, connection, metaSchema, treeFocus?.kind])
  useEffect(() => {
    if (!metaTable || !connection.live) return
    // 当前关注的表插队读取统计，避免被整库分批顺序拖住。
    cache.loadTableStats(connection, metaSchema, [metaTable], { priority: true })
    if (treeFocus?.kind === 'column') void cache.loadTable(connection, metaSchema, metaTable).catch(() => {})
    if (treeFocus?.kind === 'index') void cache.loadIndexes(connection, metaSchema, metaTable).catch(() => {})
  }, [cache, connection, metaSchema, metaTable, treeFocus?.kind])
  void rev
  const detailSnap = metaTable ? cache.detailSnapshot(connection, metaSchema, metaTable) : undefined
  const schemaInfo = metaSchema ? cache.schemaInfoSnapshot(connection, metaSchema) : undefined
  const schemaState = metaSchema ? cache.schemaInfoStatus(connection, metaSchema) : undefined
  const summary = schemaInfo?.summary && typeof schemaInfo.summary === 'object' && !Array.isArray(schemaInfo.summary)
    ? Object.entries(schemaInfo.summary as Record<string, unknown>)
    : []

  if (!treeFocus) {
    return <div className="db-field-detail-pane"><p className="db-muted">在左侧树中选择数据库、表、字段或索引查看详情。</p></div>
  }

  if (treeFocus.kind === 'schema' || treeFocus.kind === 'folder') {
    const summaryMap = new Map(summary)
    const stats = STAT_KEYS.filter(key => summaryMap.has(key))
    const attrs = summary.filter(([key]) => !STAT_KEYS.includes(key as typeof STAT_KEYS[number]))
    return <div className="db-field-detail-pane">
      <ResourceHeading icon={<CylinderIcon/>} title={treeFocus.kind==='folder'?(treeFocus.folder==='view'?'视图':'表'):treeFocus.schema} summary={treeFocus.kind==='folder'?treeFocus.schema:dialectCapabilities(connection.dialect).namespaceLabel}/>

      {schemaState?.status === 'loading' && !schemaInfo && <p className="db-muted">正在读取数据库信息…</p>}
      {stats.length > 0 && <DetailSection title="库统计"/>}
      {stats.map(key => <DetailRow key={key} label={catalogLabels[key]} value={formatQuantity(key === 'objects' ? formatCount(summaryMap.get(key)) : formatBytes(summaryMap.get(key)))}/>)}
      {attrs.length > 0 && <DetailSection title="库属性"/>}
      {attrs.map(([key, value]) => <DetailRow key={key} label={catalogLabels[key] || key} value={value == null ? null : catalogValue(value)}/>)}
    </div>
  }

  if (treeFocus.kind === 'table') {
    const rec = tableRecord
    const comment = String(rec?.comment || detailSnap?.comment || '')
    const stats = cache.statsStatus(connection, metaSchema, metaTable)
    const statsValue = stats?.value
    const pending = stats?.status === 'loading' && statsValue == null
    const loadingMark = <span className="db-muted" title="统计加载中" aria-label="统计加载中">…</span>
    const engineValue = rec?.engine ?? rec?.tablespace ?? statsValue?.engine ?? statsValue?.tablespace
    const rowCount = formatCount(rec?.estimatedRows ?? statsValue?.estimatedRows)
    return <div className="db-field-detail-pane">
      <ResourceHeading icon={<Table2 size={24} className="db-tree-icon db-tree-icon-table"/>} title={treeFocus.table} summary={treeFocus.objectKind==='view'?'视图':'表'}/>
      {/* 概览与说明合并为同一组，避免窄栏下多占两行节标题高度。 */}
      <DetailRow label="引擎" value={engineValue == null || engineValue === '' ? (pending ? loadingMark : '—') : String(engineValue)} />
      <DetailRow label="行数" value={rowCount ? <>≈ {formatQuantity(rowCount)}</> : pending ? loadingMark : '—'} />
      <DetailRow label="注释" value={comment} scroll />
    </div>
  }

  if (treeFocus.kind === 'column') {
    const column = ((detailSnap?.columns || []) as Record<string, unknown>[]).find(item => String(item.name) === treeFocus.column)
    const nullable = column?.nullable
    const nullLabel = nullable === true || String(nullable).toUpperCase() === 'YES' ? '是' : nullable === false || String(nullable).toUpperCase() === 'NO' ? '否' : String(nullable ?? '')
    const comment = String(column?.comment || '')
    return <div className="db-field-detail-pane">
      <ResourceHeading icon={<Type size={24} className="db-tree-icon db-tree-icon-col"/>} title={treeFocus.column} summary={`字段 · ${treeFocus.table}`}/>
      {/* 属性与说明合并为同一组，避免窄栏下多占两行节标题高度。 */}
      <DetailRow label="类型" value={String(column?.type || '')} />
      <DetailRow label="可空" value={nullLabel} />
      <DetailRow label="注释" value={comment} scroll />
    </div>
  }

  if (treeFocus.kind === 'index') {
    const index = indexRowsFromCatalog(detailSnap).find(item => item.name === treeFocus.index)
    return <div className="db-field-detail-pane">
      <ResourceHeading icon={<KeyRound size={24} className="db-tree-icon db-tree-icon-index"/>} title={treeFocus.index} summary={`索引 · ${treeFocus.table}`}/>
      <DetailSection title="属性"/>
      <DetailRow label="类型" value={index?.type || ''} />
      <DetailRow label="唯一" value={index?.unique === 'YES' ? '是' : index ? '否' : null} />
      <DetailRow label="字段" value={index?.columns || ''} />
    </div>
  }

  return null
}

function CylinderIcon(): React.ReactElement {
  return <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="db-tree-icon db-tree-icon-schema is-current" aria-hidden="true"><ellipse cx="12" cy="5" rx="7" ry="3" /><path d="M5 5v14c0 1.7 3.1 3 7 3s7-1.3 7-3V5" /></svg>
}
