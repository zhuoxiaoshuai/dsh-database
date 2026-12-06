import React, { useEffect, useState } from 'react'
import type { KnowledgeArchiveGuard } from '../../shared/knowledge.ts'
import type { WorkspaceBridge } from '../../shared/workbench.ts'
import { DbTable, type DbColumn } from '../workspace/parts/layout/db-table.tsx'
import { DialogFrame } from '../workspace/parts/overlay/dialog-frame.tsx'
import { TemplateMergePanel } from '../workspace/knowledge/merge-panel.tsx'
import { ResourceError } from '../workspace/parts/feedback/resource-error.tsx'

/** 相似命中：字段与宿主回执同形，列表只做展示，不推断身份信息。 */
export type SimilarHit = {
  id: string
  title: string
  score: number
  reasons: string[]
  version: number
  exact?: boolean
  connectionId?: string
  dialect?: string
  tables?: string[]
  expectedSnapshot?: { text: string; title: string; summary: string; tags: string[] }
}

/** templates('knowledge-template-get') 返回类型，各调用方按需取字段。 */
export type TemplateEntry = {
  id: string
  title: string
  version: number
  originalSql?: string
  archiveGuard?: KnowledgeArchiveGuard
  mergedFrom?: string[]
}

/** 空值统一占位：表格里不出现空白单元格。 */
const EMPTY_CELL = '—'

/** 单元格统一省略：超长标题/表名不撑行，悬停看全文。 */
function similarCell(value: string | undefined): React.ReactElement {
  const text = value && value.trim() ? value : EMPTY_CELL
  return <span className="db-similar-cell" title={text === EMPTY_CELL ? undefined : text}>{text}</span>
}

/** 相似列表：工作区级弹窗，按列摆事实（标题、方言、表、版本、相似度、依据），选中一条才进合并页。 */
export function SimilarPanel({ connectionName, hits, onPick, onClose }: {
  connectionName: string
  hits: SimilarHit[]
  onPick(hit: SimilarHit): void
  onClose(): void
}): React.ReactElement {
  // 相似度降序：最可能同源的条目排最前；列头仍可点开重排。
  const rows = [...hits].sort((left, right) => right.score - left.score)
  const columns: DbColumn<SimilarHit>[] = [
    { key: 'title', title: '标题', width: '26%', render: hit => similarCell(hit.title) },
    { key: 'dialect', title: '方言', width: 76, className: 'db-similar-col-dialect', render: hit => similarCell(hit.dialect) },
    { key: 'tables', title: '表', width: '16%', className: 'db-similar-col-tables', render: hit => similarCell(hit.tables?.length ? hit.tables.join('、') : undefined) },
    { key: 'version', title: '版本', width: 58, render: hit => similarCell(Number.isFinite(hit.version) ? `v${hit.version}` : undefined) },
    {
      key: 'score', title: '相似度', width: 76, align: 'right', className: 'db-similar-col-score', sortable: true,
      compare: (left, right) => Number(left) - Number(right),
      render: hit => <span className="db-similar-score">{Number.isFinite(hit.score) ? hit.score.toFixed(2) : EMPTY_CELL}</span>,
    },
    { key: 'reasons', title: '依据', className: 'db-similar-col-reasons', render: hit => similarCell(hit.reasons.length ? hit.reasons.join(' · ') : undefined) },
    {
      key: 'action', title: '操作', width: 68, align: 'right', className: 'db-similar-col-action',
      render: hit => <button type="button" className="db-text-button" aria-label={`合并《${hit.title || '未命名'}》`}
        onClick={event => { event.stopPropagation(); onPick(hit) }}>合并</button>,
    },
  ]
  return <DialogFrame title={`相似条目 ${hits.length} 条`} ariaLabel="相似条目" close={onClose} size="wide"
    context={`连接：${connectionName}。选中一条进入合并页；相似度与依据均取自现有比对结果。`}
    footer={<button type="button" className="db-sql-toolbar-btn" onClick={onClose}>关闭</button>}>
    <section className="db-similar-panel db-similar-table">
      <DbTable columns={columns} rows={rows} rowKey={hit => hit.id} empty="没有相似条目。"
        onRowClick={hit => onPick(hit)} />
    </section>
  </DialogFrame>
}

/**
 * 合并弹窗宿主：只接收 id，自己取两侧条目；合并/撤销完成后把结果交给调用方。
 * 不依赖列表选中项，因此从树、列表、绑定页签打开时目标始终明确。
 */
export function KnowledgeMergeDialog({ bridge, connectionId, dialect, schema, targetId, sourceId, onClose, onMerged, onUnmerged }: {
  bridge: WorkspaceBridge
  connectionId: string
  dialect: string
  /** 当前库：合并面板另存为新条目时沿用该归属。 */
  schema?: string
  targetId: string
  /** 指定被并入的来源；缺省时若目标是合并结果，则用 mergedFrom 作为来源（撤销合并场景）。 */
  sourceId?: string
  onClose(): void
  onMerged(id: string): void
  onUnmerged(restored: string[]): void
}): React.ReactElement {
  const [target, setTarget] = useState<TemplateEntry>()
  const [error, setError] = useState('')
  useEffect(() => {
    let alive = true
    setTarget(undefined)
    setError('')
    const load = async () => {
      if (!bridge.templates) throw new Error('当前工作台不支持查询操作。')
      const raw = await bridge.templates('knowledge-template-get', { id: targetId, connectionId })
      const item = raw as TemplateEntry | undefined
      if (!item || !item.id) throw new Error('条目不存在')
      if (alive) setTarget(item)
    }
    void load().catch(caught => { if (alive) setError(caught instanceof Error ? caught.message : '无法读取条目') })
    return () => { alive = false }
  }, [bridge, connectionId, targetId])

  if (error) return <DialogFrame title="合并查询" ariaLabel="合并查询" close={onClose} size="wide"
    footer={<button type="button" className="db-sql-toolbar-btn" onClick={onClose}>关闭</button>}>
    <ResourceError message={error} />
  </DialogFrame>
  if (!target) return <DialogFrame title="合并查询" ariaLabel="合并查询" close={onClose} size="wide"
    footer={<button type="button" className="db-sql-toolbar-btn" onClick={onClose}>关闭</button>}>
    <p className="db-muted" role="status">正在读取条目…</p>
  </DialogFrame>

  const sourceIds = sourceId ? [sourceId] : target.mergedFrom || []
  return <TemplateMergePanel
    bridge={bridge}
    connectionId={connectionId}
    dialect={dialect}
    schema={schema}
    target={target}
    sources={sourceIds.map(id => ({ id, title: '' }))}
    onClose={onClose}
    onMerged={id => onMerged(id)}
    onUnmerged={restored => onUnmerged(restored)}
  />
}

/** 归档合并结果：默认恢复来源，只有显式勾选并二次确认才允许留孤儿。 */
export function KnowledgeArchiveDialog({ title, count, busy = false, onCancel, onConfirm }: {
  title: string
  count: number
  busy?: boolean
  onCancel(): void
  onConfirm(orphan: boolean): void
}): React.ReactElement {
  const [orphan, setOrphan] = useState(false)
  const [ack, setAck] = useState(false)
  return <DialogFrame title="删除合并结果" close={onCancel} busy={busy} footer={<>
    <button type="button" className="db-text-button" disabled={busy} onClick={onCancel}>取消</button>
    <button type="button" className="db-sql-toolbar-btn db-primary" disabled={busy || (orphan && !ack)} onClick={() => onConfirm(orphan)}>
      {orphan ? '不恢复来源并删除' : '删除并恢复来源'}
    </button>
  </>}>
    <p>《{title}》是合并结果，删除后会恢复它的 {count} 个来源（正文不变）。</p>
    <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
      <input type="checkbox" checked={orphan} onChange={event => { setOrphan(event.target.checked); setAck(false) }} />
      不恢复来源（来源保持归档）
    </label>
    {orphan && <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
      <input type="checkbox" checked={ack} onChange={event => setAck(event.target.checked)} />
      我确认这些来源不会回到列表
    </label>}
  </DialogFrame>
}
