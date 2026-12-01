import { createContext } from 'react'
import type { KeyboardEvent } from 'react'

export type ResultCopyApi = {
  /** 网格注册“复制当前结果”的处理器，返回注销函数。 */
  register(handler: () => void): () => void
}

/** 头部「复制」按钮与网格选区的注册通道（设计：复制结果（Ctrl+C））。 */
export const ResultCopyContext = createContext<ResultCopyApi | null>(null)

const TAB_KEYS: ReadonlySet<string> = new Set(['ArrowLeft', 'ArrowRight', 'Home', 'End'])

/**
 * 结果区页签的键盘约定（验收 I1/I2）：←/→ 循环移动焦点并激活，Home/End 跳首尾。
 * 与工作区页签（workspace-tabs.tsx）同一套按键行为，避免两处页签手感不一致。
 * 只负责移动焦点并触发目标页签自身的 onClick，激活逻辑不下沉到这里。
 */
export function moveResultTabFocus(event: KeyboardEvent<HTMLDivElement>): void {
  if (!TAB_KEYS.has(event.key)) return
  const target = event.target as Element
  if (!target.matches?.('[role=tab]')) return
  const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role=tab]'))
  const current = buttons.indexOf(target as HTMLButtonElement)
  if (current < 0) return
  const next = event.key === 'Home' ? 0
    : event.key === 'End' ? buttons.length - 1
    : (current + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length
  const button = buttons[next]
  if (!button) return
  event.preventDefault()
  button.focus()
  button.click()
}
