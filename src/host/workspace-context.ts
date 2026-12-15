import { AsyncLocalStorage } from 'node:async_hooks'

/**
 * 一次请求/一次工具调用所属的工作台坐标。
 *
 * paneId 是宿主页签 id（`useTabInfo().tab.id`），所有页签私有状态按它落盘；
 * conversationId 只在 AI 请求或 AI 工具调用里出现，只用于 AI 文档与执行记录归属，不写进页签记录。
 */
export type WorkspaceContext = { paneId: string; conversationId: string }

/** 没有明确页签时（启动期、AI 工具、旧调用）使用的页签键。 */
export const DEFAULT_PANE_ID = 'default'

const storage = new AsyncLocalStorage<WorkspaceContext>()

export function currentWorkspaceContext(): WorkspaceContext {
  return storage.getStore() || { paneId: DEFAULT_PANE_ID, conversationId: '' }
}

export function runInWorkspaceContext<T>(context: WorkspaceContext, run: () => T): T {
  return storage.run({ paneId: context.paneId || DEFAULT_PANE_ID, conversationId: context.conversationId || '' }, run)
}

/** HTTP 查询参数里的页签 id：只收单行、限长，非法值退回默认页签。 */
export function normalizePaneId(value: unknown): string {
  if (typeof value !== 'string') return DEFAULT_PANE_ID
  const paneId = value.trim()
  if (!paneId || paneId.length > 200 || /[\0\r\n]/.test(paneId)) return DEFAULT_PANE_ID
  return paneId
}
