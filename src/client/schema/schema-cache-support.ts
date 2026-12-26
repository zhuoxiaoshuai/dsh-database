import { isAbortError } from '../../shared/workbench.ts'

export type LoadTask<T> = { controller: AbortController; promise: Promise<T>; waiters: number; settled: boolean }
export type LoadOptions = { refresh?: boolean; signal?: AbortSignal; background?: boolean; batched?: boolean; quiet?: boolean; detailScope?: 'keys' | 'full' }
export type LoadState<T> = { status: 'loading' | 'ready' | 'error'; value?: T; error?: string; epoch: number; promise?: Promise<void>; failedAt?: number; task?: LoadTask<T>; partial?: boolean; stale?: boolean; refreshing?: boolean }

export function restoreCancelled<T>(map: Map<string, LoadState<T>>): void {
  for (const [key, entry] of map) {
    if (!entry.task) continue
    entry.task.controller.abort()
    // Some bridges do not reject promptly on abort. Restore the visible snapshot now;
    // a late rejection is ignored because the cancelled task is no longer current.
    if (entry.value !== undefined) map.set(key, { ...entry, status: 'ready', task: undefined, refreshing: false })
    else map.delete(key)
  }
}

/** 把目录读取失败分成可操作的三类：超时 / 权限 / 连接中断。UI 直接展示分类后的文案。 */
export function describeCatalogError(error: unknown, fallback: string): string {
  const code = error && typeof error === 'object' && 'code' in error ? String((error as { code?: unknown }).code) : ''
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  // TiDB 的 PD 抖动是瞬时错误（语句未执行），优先于普通超时单独提示，避免用户误以为是库挂了。
  if (/PD server timeout|tikv:9001/i.test(message)) return `TiDB 集群 PD 响应超时（数据库侧短时不可用），已保留读到的表，请稍后重试。${message ? `（${message}）` : ''}`
  if (code === 'connection_timeout' || /超时|timeout|timed out|deadline/i.test(message)) return `读取元数据超时，数据库响应过慢。${message ? `（${message}）` : ''}`
  if (/denied|not allowed|权限|1142|1044|1045/i.test(message)) return `没有读取该库元数据的权限。${message ? `（${message}）` : ''}`
  if (code === 'connection_closed' || code === 'connection_offline' || /连接已(关闭|中断|变化)|Connection lost|gone away|ECONNRESET|ECONNREFUSED|2006|2013/i.test(message)) return `数据库连接已中断，请重新连接。${message ? `（${message}）` : ''}`
  return message || fallback
}

/** Host 元数据回执上限是 1 MiB；整表详情超限时补全退化为纯列读取。 */
const OVERSIZE_DETAIL_ERROR = /超过\s*1\s*MiB/
export function isOversizeDetailError(error: unknown): boolean {
  return error instanceof Error && OVERSIZE_DETAIL_ERROR.test(error.message)
}

export function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  if (typeof timer === 'object' && timer && 'unref' in timer) (timer as NodeJS.Timeout).unref()
}

/** 空闲窗口：浏览器用 requestIdleCallback，其余环境退化为 200ms 定时；返回取消函数。 */
export function idleWindow(run: () => void): () => void {
  const scope = globalThis as { requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number; cancelIdleCallback?: (id: number) => void }
  if (typeof scope.requestIdleCallback === 'function') {
    const id = scope.requestIdleCallback(run, { timeout: 1200 })
    return () => scope.cancelIdleCallback?.(id)
  }
  return delayTimer(run, 200)
}

export function delayTimer(run: () => void, ms: number): () => void {
  const timer = setTimeout(run, ms)
  unrefTimer(timer)
  return () => clearTimeout(timer)
}

export function aborted(error: unknown, signal?: AbortSignal): boolean {
  return isAbortError(error, signal)
}
