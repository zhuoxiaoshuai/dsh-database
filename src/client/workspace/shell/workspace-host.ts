import type { Connection, WorkspaceBridge } from '../../../shared/workbench.ts'
import { connectionIdOf, errorCodeOf, isAbortError, shouldMarkConnectionOffline } from '../../../shared/connection-errors.ts'

/** 统一把未登录/断连错误上抛给工作区，避免每个目录/执行调用各写一遍。 */
export function createWorkspaceHost(bridge: WorkspaceBridge, onUnavailable?: (message: string, connectionId?: string) => void): WorkspaceBridge {
  const wrap = <T,>(item: Connection, run: () => Promise<T>) => run().catch(error => {
    const message = error instanceof Error ? error.message : '读取失败'
    const code = errorCodeOf(error)
    if (item.live && !isAbortError(error) && shouldMarkConnectionOffline(code, message)) onUnavailable?.(message, connectionIdOf(error) || item.id)
    throw error instanceof Error ? error : new Error(message)
  })
  const explorer = bridge.explorer
  return {
    ...bridge,
    catalog: (item, input, signal) => wrap(item, () => bridge.catalog!(item, input, signal)),
    browse: (item, input, signal) => wrap(item, () => bridge.browse!(item, input, signal)),
    execute: (item, sql, signal) => wrap(item, () => bridge.execute(item, sql, signal)),
    executeManual: (item, sql, signal, options) => wrap(item, () => bridge.executeManual ? bridge.executeManual(item, sql, signal, options) : bridge.execute(item, sql, signal)),
    maintenance: (item, input) => wrap(item, () => bridge.maintenance!(item, input)),
    ...(bridge.executeText ? { executeText: (item, text, context, signal) => wrap(item, () => bridge.executeText!(item, text, context, signal)) } : {}),
    ...(bridge.redis ? { redis: (item, action, input, signal) => wrap(item, () => bridge.redis!(item, action, input, signal)) } : {}),
    ...(explorer ? { explorer: ((item: Connection, action: 'list' | 'read', input: object, signal?: AbortSignal) => wrap(item, () => (explorer as (connection: Connection, action: 'list' | 'read', input: object, signal?: AbortSignal) => Promise<unknown>)(item, action, input, signal))) as NonNullable<WorkspaceBridge['explorer']> } : {}),
  }
}
