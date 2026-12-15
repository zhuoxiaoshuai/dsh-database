import { createContext } from 'react'
import type { KeyboardEvent } from 'react'

export type ResultCopyApi = {
  /** 网格注册“复制当前结果”的处理器，返回注销函数。 */
  register(handler: () => void): () => void
  /** 触发网格已注册的复制处理器（导出菜单里的「复制结果」项调用）。 */
  run(): void
}

/** 头部「复制」按钮与网格选区的注册通道（设计：复制结果（Ctrl+C））。 */
export const ResultCopyContext = createContext<ResultCopyApi | null>(null)

/** 网格上报的「可删除选区」：只用于底栏按钮的禁用态与行数文案，不参与写入判定。 */
export type ResultRowDeleteState = { count: number; enabled: boolean }

export type ResultRowDeleteApi = {
  /** 网格注册“删除当前选区行”的处理器，返回注销函数。 */
  register(handler: () => void): () => void
  /** 底栏按钮调用网格已经注册的删除处理器；无选区时为空操作。 */
  run(): void
  /** 网格上报选区状态。 */
  report(state: ResultRowDeleteState): void
  state: ResultRowDeleteState
}

/** 底栏唯一「删除」按钮与网格选区的注册通道：单行与多行共用一条路径。 */
export const ResultRowDeleteContext = createContext<ResultRowDeleteApi | null>(null)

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
