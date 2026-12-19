import { randomUUID } from 'node:crypto'
import type { Worker } from 'node:worker_threads'
import type { CatalogResult } from '../shared/workbench.ts'
import type { WorkerReply } from '../shared/worker-protocol.ts'
import { CONNECTION_ERROR_CODES } from '../shared/connection-errors.ts'
import type { ConnectionEntry as Entry } from './connection-runtime.ts'
import { isRequestScopedReadOnly, fail, workerError, type ServiceRequest, type TrustedAuthorization } from './connection-service-support.ts'
import { workerChannel, resultBytes, type LaneMetrics } from './worker-lane.ts'
import { workerExchange } from './worker-exchange.ts'
import { hostDeadlineFor, hostTimeoutMessage } from './request-timeouts.mjs'
import type { OracleResourceBudget } from './oracle-resource-budget.ts'
import { interruptedMaintenanceProgress, preserveSqlWorkerProgress } from './sql-operation.ts'
import { redisWorkerInterruption } from './redis-request.ts'
import { preserveKafkaWorkerProgress } from './data-sources/kafka/worker-progress.ts'

export interface WorkerRequestHost {
  inflight: number
  requests: Map<string, Map<AbortController, { owner?: string; readOnly: boolean }>>
  laneMetrics: LaneMetrics
  sessionValid(session: string): boolean
  entry(id: string): Entry | undefined
  idleGap(worker: Worker): number | undefined
  markIdle(worker: Worker): void
  busyAdd(entry: Entry): void
  busyDone(entry: Entry): void
  hasEntry(id: string): boolean
  dropEntry(id: string, entry: Entry, reason: 'disconnect' | 'removed' | 'closed', cause?: string): void
  quarantineRequest(entry: Entry, requestId: string): Promise<void>
  recovery: { markStable(id: string): void; clearRevive(id: string): void; releaseWorker(worker: Worker, id: string, cooperative?: boolean): Promise<void> }
  oracleResourceBudget: OracleResourceBudget
}

export type DispatchHooks = { beforeDispatch?(): void; onDispatched?(): void }

interface WorkerRequest {
  entry: Entry
  session?: string
  id: string
  generation: unknown
  action: string
  input: ServiceRequest
  signal?: AbortSignal
  authorized?: TrustedAuthorization
  hooks?: DispatchHooks
  readOnly(): boolean
  accept(result: CatalogResult): CatalogResult
}

type Reply = WorkerReply<CatalogResult> & { errno?: unknown; statementsComplete?: boolean }

/** 同步驱动（SQLite）无法从线程内打断：只有显式声明的数据源才在取消/超时时终止载体，其余保持协作取消。 */
export function shouldTerminateCarrier(entry: Pick<Entry, 'terminateOnCancel'>): boolean {
  return entry.terminateOnCancel === true
}

function staleResource(entry: Entry, reply: Reply): boolean {
  const older = (id: string, epoch: number) =>
    (entry.resourceEpochs?.get(id) || entry.connection.resources?.find(item => item.id === id)?.epoch || 0) > epoch
  return !!reply.resources?.some(ref => older(ref.id, ref.epoch))
    || (typeof reply.resourceId === 'string' && typeof reply.resourceEpoch === 'number' && older(reply.resourceId, reply.resourceEpoch))
}

function executionError(reply: Reply, id: string, generation: unknown): Error {
  return Object.assign(workerError(reply.error!, reply.code), {
    stage: reply.stage, ...(reply.stage === 'execution' ? { connectionId: id, generation } : {}),
    effect: reply.effect, phase: reply.phase, category: reply.category || reply.connectionCategory,
    connectionCategory: reply.connectionCategory, databaseCode: reply.databaseCode,
    errno: reply.errno, sqlState: reply.sqlState, vendorCode: reply.vendorCode,
    steps: reply.steps, batch: reply.batch, statementsComplete: reply.statementsComplete,
  })
}

/** 获得配额并复核身份后的业务请求。Worker 通信由 workerExchange 管理，清理承诺交回服务结算。 */
export async function dispatchWorkerRequest(host: WorkerRequestHost, request: WorkerRequest): Promise<CatalogResult> {
  const { entry, session, id, generation, action, input, signal, authorized, hooks } = request
  const requestId = randomUUID()
  const channel = workerChannel(action, input)
  const startedAt = performance.now()
  const idleMs = host.idleGap(entry.worker)
  let inflight = 0
  let depth = 0
  let dispatchedAt: number | undefined
  let laneRecorded = false
  const recordLane = (failed: boolean, value?: CatalogResult, error?: Error) => {
    if (laneRecorded) return
    laneRecorded = true
    const endedAt = performance.now()
    const errorCode = (error as unknown as { code?: unknown } | undefined)?.code
    const code = typeof errorCode === 'string' ? errorCode : error?.name
    host.laneMetrics.record({ action, channel, ms: endedAt - startedAt, queueMs: (dispatchedAt ?? endedAt) - startedAt, failed,
      ...(failed ? { code } : {}),
      bytes: resultBytes(host.laneMetrics.tracing, value), idleMs, connection: id, worker: entry.worker.threadId, inflight, depth })
    host.markIdle(entry.worker)
  }
  const oracleBudget=entry.connection.dialect==='oracle'?host.oracleResourceBudget.begin(entry.worker,requestId,action,input):undefined
  host.busyAdd(entry)
  let progress: Record<string, unknown> | undefined
  const preserveReceipt = (error: Error) => {
    preserveSqlWorkerProgress(action, error, progress)
    preserveKafkaWorkerProgress(action, error, progress)
    return error
  }
  const redisInterruption = redisWorkerInterruption(action, input.operation)
  host.inflight += 1
  inflight = host.inflight
  depth = host.requests.get(id)?.size ?? 0
  try {
    const result = await workerExchange<CatalogResult>(entry.worker,requestId,hostDeadlineFor(action),signal, settle => {
      const readOnly = request.readOnly()
      const finish = (error?: Error, value?: CatalogResult) => {
        recordLane(!!error, value, error)
        if(cleanup) {if(error)Object.assign(error,{cleanup});else if(value)Object.defineProperty(value,'cleanup',{value:cleanup})}
        settle(error ? preserveReceipt(error) : undefined,value)
      }
      const terminateWorker = (text: string) => {
        if (progress && (host.entry(id) === entry || (entry.unexpectedlyClosed && !host.hasEntry(id))) && (session === undefined || host.sessionValid(session))) finish(undefined, interruptedMaintenanceProgress(progress, text))
        else finish(new Error(text))
        if (host.entry(id) === entry) { host.dropEntry(id, entry, 'closed') }
        void host.recovery.releaseWorker(entry.worker, id, false).catch(() => {})
      }
      let cleanup: Promise<void> | undefined
      const quarantineCancellation = () => cleanup ||= host.quarantineRequest(entry, requestId)
      // 进程被杀后连接已不可用：先摘除再终止，避免新请求继续打到正在退出的载体。
      const terminateCarrier = () => {
        if (host.entry(id) === entry) host.dropEntry(id, entry, 'closed', 'cancel-terminated')
        try { void Promise.resolve(entry.worker.terminate()).catch(() => {}) } catch { /* 载体已退出 */ }
      }
      const cancel = () => {
        // 同步驱动没有协作取消：终止载体是唯一能证明停止的方式，只读请求无副作用。
        if (shouldTerminateCarrier(entry)) {
          terminateCarrier()
          // 已经 postMessage 的写入无法证明没执行：终止载体后只能按结果未知上报。
          const unknownWrite = authorized?.kind === 'write' && dispatchedAt !== undefined
          finish(Object.assign(fail('读取已取消。', CONNECTION_ERROR_CODES.cancelled), {
            effect: unknownWrite ? 'unknown' : 'none',
            phase: unknownWrite ? 'receipt' : 'check',
          }))
          return
        }
        // 只读且请求级资源不预隔离：若 worker 侧判定需要清理回执会带 cleanupPending 回来补隔离。
        const pending = redisInterruption.sharedRead || isRequestScopedReadOnly(action, input, readOnly) ? undefined : quarantineCancellation()
        try { entry.worker.postMessage({ cancel: true, requestId, connectionId: id }) } catch { /* worker already gone */ }
        if (action === 'maintenance' && input.kind==='execute') finish(Object.assign(new Error('读取已取消；已开始的维护步骤结果可能未知，请核验。'), {effect:'unknown',phase:'receipt',cleanup:pending}))
        else finish(Object.assign(fail(redisInterruption.cancelMessage ?? '读取已取消。', CONNECTION_ERROR_CODES.cancelled),
          {effect:readOnly ? 'none' : 'unknown', phase:readOnly ? 'check' : 'receipt', ...(pending ? {cleanup:pending} : {})}))
      }
      const exited = () => {
        if (action === 'maintenance') terminateWorker('连接已关闭；已开始的维护步骤结果可能未知，请重新连接并核验。')
        else finish(redisInterruption.closedMessage ? new Error(redisInterruption.closedMessage) : fail('连接已关闭。', CONNECTION_ERROR_CODES.closed))
      }
      const message = (reply: Reply) => {
        if(reply.cleanup)return
        if(reply.cleanupPending)quarantineCancellation()
        if (host.entry(id) !== entry || entry.connection.generation !== generation || (session !== undefined && !host.sessionValid(session))) finish(fail('连接已变化，已丢弃迟到结果。', CONNECTION_ERROR_CODES.stale))
        else if (staleResource(entry, reply)) finish(Object.assign(fail('资源已变化，已丢弃迟到结果。', CONNECTION_ERROR_CODES.resourceEpoch), { lateResult: true }))
        else if (reply.progress || reply.sqlProgress) { progress = reply.progress || reply.sqlProgress; return }
        else if (!reply.error && (reply.cancelled || signal?.aborted)) finish(redisInterruption.cancelMessage ? new Error(redisInterruption.cancelMessage) : fail('读取已取消。', CONNECTION_ERROR_CODES.cancelled))
        else if (reply.error) finish(executionError(reply, id, generation))
        else if (reply.result === undefined) finish(Object.assign(new Error('缺少有效执行回执，结果未知。'), { effect: 'unknown', phase: 'receipt' }))
        else finish(undefined, reply.result)
      }
      const timeout = () => {
        const deadline = hostDeadlineFor(action)
        const write = authorized?.kind === 'write'
        // 只有真的没 postMessage（dispatchedAt 为空）才能证明未派发：
        // SQLite 这类同步驱动的写入一旦发出，超时终止载体也无法证明没生效。
        const unknownWrite = write && dispatchedAt !== undefined
        const writeTimeoutMessage = `写入超过 ${Math.round(deadline / 1000)} 秒，结果未知，请核验，勿重复提交。`
        // 同步驱动无法线程内打断：超时即终止载体，只读请求没有副作用，按 none/check 上报。
        if (shouldTerminateCarrier(entry)) {
          terminateCarrier()
          finish(Object.assign(new Error(write ? writeTimeoutMessage : hostTimeoutMessage(action, deadline)),
            {
              stage:'execution', connectionId:id, generation,
              effect: unknownWrite ? 'unknown' : 'none', phase: unknownWrite ? 'receipt' : 'check',
            }))
          return
        }
        // 同 cancel：只读且请求级资源不预隔离，等 worker 回执决定是否补隔离。
        const pending = redisInterruption.sharedRead || isRequestScopedReadOnly(action, input, readOnly) ? undefined : quarantineCancellation()
        // 只读请求超时没有副作用：按 none/check 上报，避免后台统计被当成「结果未知」事故。
        const safeEffect = (readOnly || redisInterruption.sharedRead) && !unknownWrite
        finish(Object.assign(new Error(write ? writeTimeoutMessage : hostTimeoutMessage(action, deadline)),
          { stage:'execution', connectionId:id, generation, effect: safeEffect ? 'none' : 'unknown', phase: safeEffect ? 'check' : 'receipt', ...(pending ? {cleanup:pending} : {}) }))
        try { entry.worker.postMessage({ cancel: true, requestId, connectionId: id }) } catch { /* already closed */ }
      }
      const send = () => {
        try { hooks?.beforeDispatch?.() } catch (error) { finish(error as Error); return }
        if (signal?.aborted) { finish(fail('请求已取消。', CONNECTION_ERROR_CODES.cancelled)); return }
        try {
          dispatchedAt = performance.now()
          const { environment, configRevision, settings } = entry.connection
          entry.worker.postMessage({
            requestId, action, channel, connectionId: id,
            policy: { environment, configRevision: configRevision || 1, readOnly: settings?.readOnly === true },
            deadline: Date.now() + hostDeadlineFor(action), input: { ...input, connectionId: id },
            ...(oracleBudget ? { retainValues: oracleBudget.retention } : {}),
            lane: input.lane === 'manual' ? 'manual' : 'query', ...(authorized ? { authorized } : {}), readOnly,
          })
          hooks?.onDispatched?.()
        } catch (error) { finish(error as Error) }
      }
      return {message,exit:exited,abort:cancel,timeout,send}
    }).catch(error => {
      if ((error as {code?:string}).code === 'PROTOCOL_INVALID') {
        Object.assign(error, {cleanup:host.quarantineRequest(entry,requestId)})
        try {entry.worker.postMessage({cancel:true,requestId,connectionId:id})} catch { /* lifecycle listener handles loss */ }
      }
      oracleBudget?.finish({batch:(error as {batch?:unknown}).batch})
      throw preserveReceipt(error)
    })
    oracleBudget?.finish(result)
    return request.accept(result)
  } finally {
    host.inflight = Math.max(0, host.inflight - 1)
    oracleBudget?.close()
    host.busyDone(entry)
  }
}
