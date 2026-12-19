import type {ConnectionFault} from '../shared/workbench.ts'
import type { Worker } from 'node:worker_threads'
import type { EventEmitter } from 'node:events'
import type { Connection } from '../shared/workbench.ts'
import type { ConnectionLifecycle } from '../shared/connection-lifecycle.ts'

/** 轻源共享 worker 常活：连接挂到 worker 上的监听器登记在此，摘除连接时必须逐个 off，防止累积泄漏。 */
export type WorkerEventListener = [EventEmitter, string, (payload: unknown) => void]
export type ConnectionEntry = { worker: Worker; connection: Connection; touched: number; busy: number; cancelling?: number; cooperative?: boolean; /** 同步驱动无法线程内打断：取消/超时由宿主终止载体（SQLite）。 */ terminateOnCancel?: boolean; resourceEpochs?:Map<string,number>; unexpectedlyClosed?: boolean; listeners?: WorkerEventListener[] }
export type ConnectionAttempt = { projection: ConnectionLifecycle; controller: AbortController; worker?: Worker; promise: Promise<Connection>; signature: string; reconnectOffline?: boolean }
export type ConnectionRuntimeState = { recoveryPaused?: boolean; closing?: boolean; recentFault?: ConnectionFault; entry?: ConnectionEntry; attempt?: ConnectionAttempt; timer?: NodeJS.Timeout; stableTimer?: NodeJS.Timeout; retryAttempts: number; everReady: boolean; recoveryBlocked: boolean; epoch: number; resourceRetries:Map<string,{epoch:number;attempts:number;next:number}>; resourceBackoff:Map<string,number>; recoveryResources?:string[]; /** 载体断开后保留的上一条逻辑连接投影：代次/配置版本不因崩溃或空闲回收而跳变。 */ lastConnection?: Connection }

/** Shared physical connections outlive an individual conversation. */
export class ConnectionRuntime {
  readonly records = new Map<string, ConnectionRuntimeState>()
  readonly operations = new Map<string, { id: string; attempt: ConnectionAttempt }>()
  record(id: string): ConnectionRuntimeState {
    let state = this.records.get(id)
    if (!state) { state = { retryAttempts: 0, everReady: false, recoveryBlocked: false, epoch: 0, resourceRetries:new Map(), resourceBackoff:new Map() }; this.records.set(id, state) }
    return state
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
      const victim = [...this.operations].find(([, value]) => !['queued', 'running'].includes(value.attempt.projection.status))
      if (!victim) break
      this.operations.delete(victim[0])
    }
  }
  clear(): void {
    for (const id of this.records.keys()) this.clearRetry(id)
    this.records.clear(); this.operations.clear()
  }
}
