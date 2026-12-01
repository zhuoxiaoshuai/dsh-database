import type { KnowledgeExecutionSnapshot } from './execution-owner.ts'

export function KnowledgeExecutionSnapshotView({ snapshot, text, reserve = false }: {
  snapshot?: KnowledgeExecutionSnapshot
  text: string
  /** 无快照时也占住轨道高度，避免首次运行开始时结果区表体下跳。 */
  reserve?: boolean
}) {
  if (!snapshot) return reserve ? <span aria-hidden="true" style={{ display: 'block', height: 22 }} /> : null
  return <details className="db-info-note" aria-label="本次执行内容">
    <summary>{snapshot.editorText !== text ? '结果来自修改前的内容' : '本次执行内容'} · {snapshot.target}</summary>
    <pre>{snapshot.executedText}</pre>
  </details>
}
