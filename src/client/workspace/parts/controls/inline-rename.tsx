import React, { useEffect, useRef, useState } from 'react'

/**
 * 查询名称内联编辑：Enter / 失焦提交，Esc 取消；提交失败时保留输入并重新聚焦，
 * 由调用方展示错误。双击进入时全选旧名，避免只改中一个词。
 */
export function InlineRenameInput({ initialValue, ariaLabel, maxLength, onCommit, onCancel }: {
  initialValue: string
  ariaLabel: string
  maxLength?: number
  onCommit(next: string): Promise<boolean | void> | boolean | void
  onCancel(): void
}): React.ReactElement {
  const [value, setValue] = useState(initialValue)
  const [busy, setBusy] = useState(false)
  const settled = useRef(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const valueRef = useRef(value)
  valueRef.current = value

  useEffect(() => {
    const input = inputRef.current
    if (!input) return
    input.focus()
    input.select()
  }, [])

  const finish = async (commit: boolean) => {
    if (settled.current) return
    const next = valueRef.current.replace(/\s+/g, ' ').trim()
    if (!commit || !next || next === initialValue.replace(/\s+/g, ' ').trim()) {
      settled.current = true
      onCancel()
      return
    }
    settled.current = true
    setBusy(true)
    let accepted: boolean | void
    try {
      accepted = await onCommit(next)
    } catch {
      accepted = false
    }
    if (accepted === false) {
      settled.current = false
      setBusy(false)
      window.requestAnimationFrame(() => {
        const input = inputRef.current
        if (!input) return
        input.focus()
        input.select()
      })
    }
  }

  return <input
    ref={inputRef}
    className="db-inline-rename"
    value={value}
    aria-label={ariaLabel}
    aria-busy={busy || undefined}
    maxLength={maxLength}
    readOnly={busy}
    spellCheck={false}
    autoComplete="off"
    onChange={event => setValue(event.target.value)}
    onClick={event => event.stopPropagation()}
    onDoubleClick={event => event.stopPropagation()}
    onMouseDown={event => event.stopPropagation()}
    onBlur={() => { void finish(true) }}
    onKeyDown={event => {
      event.stopPropagation()
      if (event.key === 'Enter') { event.preventDefault(); void finish(true) }
      else if (event.key === 'Escape') { event.preventDefault(); void finish(false) }
    }}
  />
}