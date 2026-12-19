import React, { useEffect, useRef } from 'react'

/**
 * 行首多选槽：连接 / 文件夹行常驻 14px 槽（隐藏时保宽，避免悬停时文字左右跳动），
 * 原生 input 可视 13px，槽内用外扩热区保证 24×24 可点。按下与点击都拦在本槽内。
 */
export function TreePick({ checked, label, onToggle, indeterminate = false }: {
  checked: boolean
  label: string
  onToggle(): void
  /** 部分选中（父级三态）；不传时按 checked 显示。 */
  indeterminate?: boolean
}): React.ReactElement {
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => { if (input.current) input.current.indeterminate = indeterminate && !checked }, [indeterminate, checked])
  return <label
    className="db-tree-pick"
    data-tree-pick
    onPointerDown={event => event.stopPropagation()}
    onClick={event => event.stopPropagation()}
    onDoubleClick={event => event.stopPropagation()}
  >
    <input ref={input} type="checkbox" checked={checked} aria-label={label} title={label} onChange={onToggle} />
  </label>
}