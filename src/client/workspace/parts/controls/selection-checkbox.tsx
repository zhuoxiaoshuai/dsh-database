import React, { useLayoutEffect, useRef } from 'react'

export type SelectionCheckboxProps = Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type' | 'checked' | 'defaultChecked' | 'onChange'> & {
  checked: boolean
  /** 部分选中（父级三态）；由组件同步到原生 indeterminate 属性。 */
  indeterminate?: boolean
  onChange?(checked: boolean, event: React.ChangeEvent<HTMLInputElement>): void
}

/**
 * 全站统一选择框：视觉由全局 `.db-workbench input[type=checkbox]` 负责，
 * 逻辑侧只用 useLayoutEffect 同步原生 indeterminate，不依赖各页面手写 ref。
 */
export function SelectionCheckbox({ checked, indeterminate = false, onChange, ...inputProps }: SelectionCheckboxProps): React.ReactElement {
  const input = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    if (input.current) input.current.indeterminate = indeterminate && !checked
  }, [indeterminate, checked])
  return <input
    {...inputProps}
    ref={input}
    type="checkbox"
    checked={checked}
    onChange={event => onChange?.(event.target.checked, event)}
  />
}