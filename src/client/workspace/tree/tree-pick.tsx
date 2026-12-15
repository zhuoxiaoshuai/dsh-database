import React from 'react'

/**
 * 行首多选槽：常驻占位（隐藏时不占视觉空间但保留宽度，避免悬停时整行文字左右跳动）。
 * 按下与点击都拦在本槽内，既不进入拖拽，也不触发行的选中/展开。
 */
export function TreePick({ checked, label, onToggle }: {
  checked: boolean
  label: string
  onToggle(): void
}): React.ReactElement {
  return <span
    className="db-tree-pick"
    data-tree-pick
    onPointerDown={event => event.stopPropagation()}
    onClick={event => event.stopPropagation()}
    onDoubleClick={event => event.stopPropagation()}
  >
    <input type="checkbox" checked={checked} aria-label={label} title={label} onChange={onToggle} />
  </span>
}
