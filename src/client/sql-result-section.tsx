import type { ArchivedResultSet } from './sql/result-sets.ts'
import { moveResultTabFocus } from './result-head-context.ts'
import { X } from 'lucide-react'

/**
 * 结果集子页签（m06 结果区）。
 *
 * S1 seam：从 sql-workspace-tab.tsx 抽出，DOM 层级、class、role、文案与抽前逐字一致。
 * 是否渲染由调用方按 `archived.length` 判定：保持 secondaryHeader 在空集时是 undefined
 * 而不是一个空节点，避免多出 `.db-query-result-secondary` 包裹层。
 *
 * 关闭位（D56 + 用户 2026-11-15 裁决）：
 * - 只加在归档结果集上；「当前结果」不加 ×；一级单「结果」页签也不再渲染 ×。
 * - 结构与第一行同构（页签本体是 button，关闭位是嵌套 button，见 m06-03.css L36），
 *   样式直接复用 `.rtab-close`，不新增选择器。
 */
export function ResultSetTabs({ archived, viewing, onView, onRemove, removable }: {
  archived: ArchivedResultSet[]
  viewing?: string
  onView(id?: string): void
  /** 移除该归档结果集；调用方负责把正在查看的视图退回「当前结果」。 */
  onRemove(id: string): void
  /** 结果区剩余结果集 > 1 时才可关（设计 main-v2#L1745「不可关尽」）：归档数 + 当前结果 > 1。 */
  removable: boolean
}) {
  return <div className="db-query-result-tabs" role="tablist" aria-label="结果集" onKeyDown={moveResultTabFocus}>
    {archived.map(set => <span key={set.id} className="rtab-item"><button type="button" role="tab" aria-selected={viewing === set.id} onClick={() => onView(set.id)}>
      <span className="rtab-label">{set.label}</span>
      </button><button type="button" className="rtab-close" aria-label={`关闭${set.label}`} title={`关闭${set.label}`}
        disabled={!removable}
        onClick={event => { event.stopPropagation(); onRemove(set.id) }}>
        <X size={9} strokeWidth={1.7} aria-hidden="true" />
      </button></span>)}
    <button type="button" role="tab" aria-selected={!viewing} onClick={() => onView(undefined)}>当前结果</button>
  </div>
}
