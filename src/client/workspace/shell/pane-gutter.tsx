import React from 'react'
import { ChevronRight } from 'lucide-react'

export { SQL_PANE_GUTTER as PANE_GUTTER } from '../../sql-pane-layout.ts'

/** 折叠后的侧栏图标轨宽：25px 浮卡（描边由 box-shadow 绘制）；只露一个顶部同位的展开图标。 */
export const PANE_RAIL = 25

export function PaneGutter({
  axis,
  collapsed = false,
  hint,
  onToggle,
  onExpand,
  onResize,
  onReset,
}: {
  axis: 'x' | 'y'
  collapsed?: boolean
  /** 收起态恢复条上的可发现提示（如「8 行」）。 */
  hint?: React.ReactNode
  onToggle?(): void
  onExpand?(): void
  onResize?(event: React.PointerEvent): void
  /** 双击分隔条回到设计默认分栏（E §10 I2）；未提供时不响应双击。 */
  onReset?(): void
}): React.ReactElement {
  const vertical = axis === 'x'
  // 横向分隔条收起只有一个形态：设计规定的 24px 整条可点恢复条（spec-v2#L511/#L790），
  // 不是 14px 拖拽缝里的按钮，也不再区分起止边（纵向编辑器收起已无入口）。
  if (!vertical && collapsed) {
    return <button type="button" className="db-result-restore" aria-label="展开结果" title="展开结果" onClick={onExpand || onToggle}>
      {/* 设计 #i-chev 11px、rotate(-90deg)、stroke 1.7：右向箭头转成向上。 */}
      <ChevronRight size={11} strokeWidth={1.7} style={{ transform: 'rotate(-90deg)' }} aria-hidden="true" />
      <span>展开结果</span>
      {hint && <span className="db-result-restore-hint">{hint}</span>}
    </button>
  }
  const onRailDown = (event: React.PointerEvent) => {
    if (!onResize) return
    if ((event.target as HTMLElement).closest('button')) return
    onResize(event)
  }
  return <div
    className={`db-pane-gutter db-pane-gutter-${vertical ? 'x' : 'y'}${collapsed ? ' is-collapsed' : ''}${onResize ? ' is-resizable' : ''}`}
    role="separator"
    aria-orientation={vertical ? 'vertical' : 'horizontal'}
    onPointerDown={onRailDown}
    onDoubleClick={onReset}
  >
    {/* 展开态只留 5px 拖拽线，收起入口在标题行；收起后只留一条极窄轨与顶部同位的展开图标。 */}
    {vertical && collapsed && <div className="db-pane-gutter-btns">
      <button
        type="button"
        className="db-pane-gutter-btn"
        aria-label="展开面板"
        onPointerDown={event => event.stopPropagation()}
        onClick={onExpand || onToggle}
      >
        <ChevronRight size={13} />
      </button>
    </div>}
  </div>
}
