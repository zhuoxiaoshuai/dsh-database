import React from 'react'
import { SelectionCheckbox } from '../parts/controls/selection-checkbox.tsx'

/**
 * 行首多选槽：连接 / 文件夹行常驻 14px 槽（隐藏时保宽，避免悬停时文字左右跳动），
 * 勾选框统一 14px，槽内保留整行高度作为热区。按下与点击都拦在本槽内。
 */
export function TreePick({ checked, label, onToggle, indeterminate = false, disabled = false }: {
  checked: boolean
  label: string
  onToggle(): void
  /** 部分选中（父级三态）；不传时按 checked 显示。 */
  indeterminate?: boolean
  disabled?: boolean
}): React.ReactElement {
  return <label
    className="db-tree-pick"
    data-tree-pick
    onPointerDown={event => event.stopPropagation()}
    onClick={event => event.stopPropagation()}
    onDoubleClick={event => event.stopPropagation()}
  >
    <SelectionCheckbox
      checked={checked}
      indeterminate={indeterminate}
      disabled={disabled}
      aria-label={label}
      title={label}
      onChange={onToggle}
    />
  </label>
}