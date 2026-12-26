import { flushSync } from 'react-dom'
import type { KeyboardEvent } from 'react'

export type NativeInputAssistOptions = {
  /** 可触发成对输入的开符号/引号；默认与 CodeMirror closeBrackets 一致。 */
  brackets?: readonly string[]
  /** 后一个字符属于这些符号时仍自动补全闭合符。 */
  before?: string
}

export type NativeInputKeyEvent = {
  key: string
  selectionStart: number
  selectionEnd: number
  ctrlKey?: boolean
  metaKey?: boolean
  altKey?: boolean
  isComposing?: boolean
  keyCode?: number
}

export type NativeInputEdit = {
  value: string
  selectionStart: number
  selectionEnd: number
}

const DEFAULT_BRACKETS = ['(', '[', '{', "'", '"'] as const
const DEFAULT_BEFORE = ')]}:;>'
const CLOSING: Record<string, string> = {
  '(': ')',
  '[': ']',
  '{': '}',
  '<': '>',
}

function closingOf(token: string): string {
  return CLOSING[token] ?? token
}

function clampSelection(value: string, start: number, end: number): [number, number] {
  const left = Math.max(0, Math.min(value.length, start))
  const right = Math.max(0, Math.min(value.length, end))
  return left <= right ? [left, right] : [right, left]
}

/**
 * 原生 input/textarea 的成对输入规则：自动闭合、选区包裹、跳过闭合符、Backspace 成对删除。
 * 纯函数便于单测；返回 null 表示交回浏览器默认行为。
 */
export function assistNativeInputKey(value: string, event: NativeInputKeyEvent, options: NativeInputAssistOptions = {}): NativeInputEdit | null {
  if (event.ctrlKey || event.metaKey || event.altKey) return null
  if (event.isComposing || event.key === 'Process' || event.keyCode === 229) return null
  const [start, end] = clampSelection(value, event.selectionStart, event.selectionEnd)
  const brackets = options.brackets ?? DEFAULT_BRACKETS
  const before = options.before ?? DEFAULT_BEFORE
  const closingChars = new Set(brackets.map(closingOf))

  if (event.key === 'Backspace') {
    if (start !== end || start === 0 || end >= value.length) return null
    const previous = value[start - 1] ?? ''
    const next = value[end] ?? ''
    if (!brackets.some(token => token === previous && closingOf(token) === next)) return null
    return {
      value: value.slice(0, start - 1) + value.slice(end + 1),
      selectionStart: start - 1,
      selectionEnd: start - 1,
    }
  }

  const key = event.key
  if (key.length !== 1) return null
  const opener = brackets.find(token => token === key)
  if (opener) {
    const close = closingOf(opener)
    if (start !== end) {
      return {
        value: value.slice(0, start) + opener + value.slice(start, end) + close + value.slice(end),
        selectionStart: start + opener.length,
        selectionEnd: end + opener.length,
      }
    }
    const next = value[start] ?? ''
    // 对称引号：光标后已经是同一个引号时直接越过，避免重复插入。
    if (opener === close && next === close) {
      return { value, selectionStart: start + 1, selectionEnd: start + 1 }
    }
    if (next === '' || /\s/.test(next) || before.includes(next)) {
      return {
        value: value.slice(0, start) + opener + close + value.slice(end),
        selectionStart: start + opener.length,
        selectionEnd: start + opener.length,
      }
    }
    return null
  }

  if (closingChars.has(key) && start === end && value[start] === key) {
    return { value, selectionStart: start + 1, selectionEnd: start + 1 }
  }
  return null
}

/**
 * 将输入辅助接到 React 受控 input/textarea 的 onKeyDown 上。
 * 命中时同步提交新值并恢复选区，返回 true；未命中返回 false，调用方继续原有按键逻辑。
 */
export function assistNativeInputKeyDown(
  event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>,
  value: string,
  onChange: (value: string) => void,
  options: NativeInputAssistOptions = {},
): boolean {
  const target = event.currentTarget
  if (target.disabled || target.readOnly) return false
  const edit = assistNativeInputKey(value, {
    key: event.key,
    selectionStart: target.selectionStart ?? value.length,
    selectionEnd: target.selectionEnd ?? value.length,
    ctrlKey: event.ctrlKey,
    metaKey: event.metaKey,
    altKey: event.altKey,
    isComposing: event.nativeEvent.isComposing,
    keyCode: event.keyCode,
  }, options)
  if (!edit) return false
  if (target.maxLength >= 0 && edit.value.length > target.maxLength) return false
  event.preventDefault()
  event.stopPropagation()
  flushSync(() => onChange(edit.value))
  if (target.value === edit.value) target.setSelectionRange(edit.selectionStart, edit.selectionEnd)
  return true
}