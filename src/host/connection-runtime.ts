import type { Worker } from 'node:worker_threads'
import type { EventEmitter } from 'node:events'
import type { Connection, ConnectionFault } from '../shared/workbench.ts'
import type { ConnectionLifecycle } from '../shared/connection-lifecycle.ts'

/** 轻源共享 worker 常活：连接挂到 worker 上的监听器登记在此，摘除连接时必须逐个 off，防止累积泄漏。 */
export type WorkerEventListener = [EventEmitter, string, (payload: unknown) => void]
export type ConnectionEntry = {
  worker: Worker
  connection: Connection
  touched: number
  busy: number
  cancelling?: number
  cooperative?: boolean
  /** 同步驱动无法在线程内打断，取消时由宿主终止载体。 */
  terminateOnCancel?: boolean
  resourceEpochs?: Map<string, number>
  unexpectedlyClosed?: boolean
  listeners?: WorkerEventListener[]
}

export type ConnectionAttempt = {
  projection: ConnectionLifecycle
  controller: AbortController
  worker?: Worker
  promise: Promise<Connection>
  signature: string
  reconnectOffline?: boolean
}

export type ConnectionRuntimeState = {
  // 编辑期间，旧 entry 继续服务，候选 Worker 由 attempt 持有。
  entry?: ConnectionEntry
  attempt?: ConnectionAttempt
  epoch: number
  closing?: boolean
  lastConnection?: Connection
  recentFault?: ConnectionFault

  everReady: boolean
  recoveryPaused?: boolean
  recoveryBlocked: boolean
  timer?: NodeJS.Timeout
  stableTimer?: NodeJS.Timeout
  retryAttempts: number
  resourceRetries: Map<string, { epoch: number; attempts: number; next: number }>
  resourceBackoff: Map<string, number>
  recoveryResources?: string[]
}

/** 断开后仍保留逻辑身份供展示和文档绑定。执行请求只能取当前 entry。 */
export function connectionForView(state?: ConnectionRuntimeState): Connection | undefined {
  return state?.entry?.connection ?? state?.lastConnection
}

export function isPendingAttempt(attempt?: ConnectionAttempt): boolean {
  const status = attempt?.projection.status
  return status === 'queued' || status === 'running'
}

/** 按连接 id 隔离生命周期。多个连接可以共享 Worker，单个连接也可以跨对话使用。 */
export class ConnectionRuntime {
  readonly records = new Map<string, ConnectionRuntimeState>()
  readonly operations = new Map<string, { id: string; attempt: ConnectionAttempt }>()

  record(id: string): ConnectionRuntimeState {
    let state = this.records.get(id)
    if (!state) {
      state = {
        epoch: 0, everReady: false, recoveryBlocked: false, retryAttempts: 0,
        resourceRetries: new Map(), resourceBackoff: new Map(),
      }
      this.records.set(id, state)
    }
    return state
  }

  entry(id: string): ConnectionEntry | undefined {
    return this.records.get(id)?.entry
  }

  isChanging(id: string): boolean {
    return isPendingAttempt(this.records.get(id)?.attempt)
  }

  /** 替换自己的 Worker 不重复占位。 */
  reservedExcept(id: string): number {
    let count = 0
    for (const [key, state] of this.records) {
      if (key !== id && (state.entry || isPendingAttempt(state.attempt))) count++
    }
    return count
  }

  clearRetry(id: string): boolean {
    const state = this.records.get(id)
    if (!state) return false
    if (state.timer) clearTimeout(state.timer)
    state.timer = undefined
    if (!state.attempt?.projection.nextRetryAt) return false
    delete state.attempt.projection.nextRetryAt
    return true
  }
  rememberOperation(operationId: string, id: string, attempt: ConnectionAttempt): void {
    this.operations.set(operationId, { id, attempt })
    while (this.operations.size > 1000) {
      const victim = [...this.operations].find(([, value]) => !isPendingAttempt(value.attempt))
      if (!victim) break
      this.operations.delete(victim[0])
    }
  }
  clear(): void {
    for (const id of this.records.keys()) this.clearRetry(id)
    this.records.clear()
    this.operations.clear()
  }
}
