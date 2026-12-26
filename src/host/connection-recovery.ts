import { randomUUID } from 'node:crypto'
import type { Worker } from 'node:worker_threads'
import type { Connection, CatalogResult, ConnectionTest } from '../shared/workbench.ts'
import type { ConnectionAttempt, ConnectionEntry as Entry, ConnectionRuntime } from './connection-runtime.ts'
import type { ConnectionFailureCategory } from '../shared/connection-lifecycle.ts'
import type { StoredDatabaseConnection } from './saved-connections.ts'
import { publicConnection } from './saved-connections.ts'
import { RESOURCE_CLEANUP_GRACE_MS } from './source-runtime.mjs'
import { connectionFailure, recoveryDelay } from './connection-failure.mjs'
import { canReuseSavedLogin } from '../shared/connection-input.ts'
import { workerChannel, resultBytes, type LaneSample } from './worker-lane.ts'
import { HOST_TIMEOUTS, connectTimeoutMessage } from './request-timeouts.mjs'
import { workerExchange } from './worker-exchange.ts'
import { isRequestScopedResource, STABLE_RECOVERY_MS, fail, workerError } from './connection-service-support.ts'
import { CONNECTION_ERROR_CODES } from '../shared/connection-errors.ts'

export interface ConnectionRecoveryHost {
  closed: boolean
  inflight: number
  rows?: Map<string, StoredDatabaseConnection>
  requestDepth(id: string): number
  sharedWorkers: Map<string, { worker: Worker; refs: number }>
  maintaining: Set<string>
  readSlots: { active(id: string): number }
  catalogSlots: { active(id: string): number }
  laneMetrics: { tracing: boolean; record(sample: LaneSample): void }
  runtime: Pick<ConnectionRuntime, 'record' | 'entry' | 'isChanging' | 'clearRetry'>
  bump(): void
  layout(rows: Map<string, StoredDatabaseConnection>): { workbenches: Record<string, unknown> }
  reconnect(id: string, settings: StoredDatabaseConnection['settings']): void
  idleGap(worker: Worker): number | undefined
  markIdle(worker: Worker): void
  busyAdd(entry: Entry): void
  busyDone(entry: Entry): void
  quarantineRequest(entry: Entry, requestId: string): Promise<void>
  assertAttempt(id: string, attempt: ConnectionAttempt, epoch: number): void
}

/** 共享载体末位释放后的空闲保活时长：重连不必重付驱动加载（Redis 约 1.1 秒）。 */
const DEFAULT_SHARED_IDLE_MS = 5 * 60_000

export class ConnectionRecovery {
  readonly carriers = new Map<Worker, boolean>()
  readonly shutdowns = new WeakMap<Worker, Promise<void>>()
  readonly workerReleases = new WeakMap<Worker, Map<string, Promise<void>>>()

  private readonly host: ConnectionRecoveryHost
  private readonly sharedIdleMs: number
  /** 共享载体空闲保活：只销毁桶、保留线程；超时或线程退出后整体回收。 */
  private readonly idleShared = new Map<Worker, { timer: ReturnType<typeof setTimeout>; forget: () => void }>()
  constructor(host: ConnectionRecoveryHost, options: { sharedIdleMs?: number } = {}) {
    this.host = host
    this.sharedIdleMs = Math.max(0, options.sharedIdleMs ?? DEFAULT_SHARED_IDLE_MS)
  }

  /** 有新桶加入空闲载体：撤销保活计时并把线程重新计入进程存活。 */
  clearSharedIdle(worker: Worker): void {
    const held = this.idleShared.get(worker)
    if (!held) return
    this.idleShared.delete(worker)
    clearTimeout(held.timer)
    worker.off('exit', held.forget)
    worker.off('error', held.forget)
    worker.ref?.()
  }

  applyResource(entry: Entry, resource: import('../shared/worker-protocol.ts').ResourceState): void {
    const previous = entry.connection.resources || []
    const old = previous.find(item => item.id === resource.id)
    const epochs=entry.resourceEpochs ??= new Map()
    if ((old && old.epoch > resource.epoch) || resource.epoch < (epochs.get(resource.id) ?? -1) || (resource.epoch===epochs.get(resource.id)&&!old)) return
    epochs.set(resource.id,resource.epoch)
    const resources = [...previous.filter(item => item.id !== resource.id), ...(resource.state === 'retired' ? [] : [resource])]
    const damaged = resources.filter(item => item.state !== 'ready')
    const runtime=this.host.runtime.record(entry.connection.id)
    if (resource.state === 'degraded' || resource.state === 'offline') runtime.recentFault = {
      stage:'resource', resource:resource.id, resourceEpoch:resource.epoch, generation:entry.connection.generation,
      reason:connectionFailure({category:resource.category}), at:Date.now(),
    }
    if(resource.state==='ready'||resource.state==='retired'||resource.category!=='network')runtime.resourceRetries.delete(resource.id)
    else if(!runtime.resourceRetries.has(resource.id)||runtime.resourceRetries.get(resource.id)!.epoch!==resource.epoch){const attempts=runtime.resourceBackoff.get(resource.id)??0;runtime.resourceBackoff.set(resource.id,attempts+1);runtime.resourceRetries.set(resource.id,{epoch:resource.epoch,attempts,next:Date.now()+recoveryDelay(attempts)});this.clearRevive(entry.connection.id)}
    entry.connection = { ...entry.connection, resources, live: true, health: damaged.length ? 'degraded' : 'ready' }
    this.host.bump()
    // revive 灵敏度分级：请求级资源（query:*）的 network 抖动不触发全局重建，
    // 由上方 resourceRetries/backoff 机制推进 epoch，下次请求自然重建；连接级资源维持 revive。
    if (damaged.some(item => item.category === 'network' && !isRequestScopedResource(item.id))) this.scheduleRevive(entry.connection.id)
    else if (!damaged.length) { this.markStable(entry.connection.id); this.clearRevive(entry.connection.id) }
  }
  applyHealth(entry: Entry, health: Connection['health'], category?: ConnectionFailureCategory, fromRequest = false): void {
    const id = entry.connection.id, runtime = this.host.runtime.record(id)
    if (!health || runtime.entry !== entry || this.host.rows?.get(id)?.desiredState !== 'online') return
    // A successful query is not proof that the catalog/control transport recovered.
    if (health === 'ready' && fromRequest && entry.connection.health !== 'ready') return
    if (category === 'authentication' || category === 'configuration') { runtime.recoveryBlocked = true; this.clearRevive(id) }
    if (entry.connection.health !== health) { entry.connection = { ...entry.connection, health, live: health === 'ready' || health === 'degraded' }; this.host.bump() }
    if (health === 'ready') { this.clearRevive(id); this.markStable(id) }
    else if (!runtime.recoveryBlocked && (health === 'degraded' || health === 'offline')) this.scheduleRevive(id)
  }
  clearRevive(id: string): void { if (this.host.runtime.clearRetry(id)) this.host.bump() }
  /** Backoff restarts only after the connection has stayed fully ready for STABLE_RECOVERY_MS; a connect that drops at once keeps growing the delay. */
  markStable(id: string): void {
    const runtime = this.host.runtime.record(id)
    if (runtime.stableTimer) return
    runtime.stableTimer = setTimeout(() => {
      runtime.stableTimer = undefined
      runtime.retryAttempts = 0
      runtime.resourceBackoff.clear()
    }, STABLE_RECOVERY_MS)
    runtime.stableTimer.unref()
  }
  clearStable(id: string): void {
    const runtime = this.host.runtime.record(id)
    if (runtime.stableTimer) clearTimeout(runtime.stableTimer)
    runtime.stableTimer = undefined
  }

  // 排队和定时器触发时都要重新核对用户意图，不能沿用排队时的状态。
  private recoveryTarget(id: string) {
    const runtime = this.host.runtime.record(id)
    const row = this.host.rows?.get(id)
    if (this.host.closed || !row || row.desiredState !== 'online') return
    if (runtime.recoveryPaused || runtime.closing || runtime.recoveryBlocked || this.host.runtime.isChanging(id)) return
    return { runtime, row }
  }

  scheduleRevive(id: string): void {
    this.clearStable(id)
    const target = this.recoveryTarget(id)
    if (!target) return
    const { runtime, row } = target
    if (!runtime.everReady || runtime.timer || runtime.entry?.connection.health === 'ready') return
    if (!runtime.entry && !canReuseSavedLogin({ dialect: row.settings.dialect, hasPassword: !!row.protectedPassword })) {
      if (runtime.attempt) {
        runtime.attempt.projection.category = 'authentication'
        runtime.attempt.projection.message = '连接已关闭，请重新输入密码连接。'
        this.host.bump()
      }
      runtime.recoveryBlocked = true
      return
    }
    const resources = runtime.entry?.connection.resources
    if (resources && !resources.some(item => item.state !== 'ready' && item.category === 'network')) {
      this.clearRevive(id)
      return
    }
    const retryTimes = [...runtime.resourceRetries.values()].map(item => item.next)
    const delay = resources && retryTimes.length
      ? Math.max(0, Math.min(...retryTimes) - Date.now())
      : recoveryDelay(runtime.retryAttempts)
    if (runtime.attempt) runtime.attempt.projection.nextRetryAt = Date.now() + delay
    runtime.timer = setTimeout(() => {
      runtime.timer = undefined
      this.runRevive(id)
    }, delay)
    runtime.timer.unref()
    this.host.bump()
  }

  runRevive(id: string): void {
    const target = this.recoveryTarget(id)
    if (!target) return
    const { runtime, row } = target
    const entry = runtime.entry
    // 只有整条连接恢复才等待空闲，局部恢复允许健康通道继续工作。
    if (!entry?.connection.resources && (entry?.busy || this.host.maintaining.has(id)
      || this.host.readSlots.active(id) || this.host.catalogSlots.active(id))) {
      this.scheduleRevive(id)
      return
    }
    if (entry?.cancelling && runtime.attempt?.projection.kind === 'recover') {
      this.scheduleRevive(id)
      return
    }
    runtime.retryAttempts++
    if (entry?.connection.resources) {
      runtime.recoveryResources = [...runtime.resourceRetries]
        .filter(([, retry]) => retry.next <= Date.now())
        .map(([resource, retry]) => {
          retry.attempts++
          retry.next = Date.now() + recoveryDelay(retry.attempts)
          return resource
        })
      if (!runtime.recoveryResources.length) {
        this.scheduleRevive(id)
        return
      }
    }
    try {
      this.host.reconnect(id, row.settings)
    } catch (error) {
      runtime.recoveryBlocked = ['authentication', 'configuration'].includes(connectionFailure(error))
      this.scheduleRevive(id)
    }
  }

  async rpc(entry: Entry, action: string, input: Record<string, unknown>, timeout: number, signal?: AbortSignal): Promise<CatalogResult & ConnectionTest & { health?: string; databaseKeyCounts?: Record<string, number> }> {
    const requestId = randomUUID()
    const channel = workerChannel(action, input)
    const startedAt = performance.now()
    const idleMs = this.host.idleGap(entry.worker)
    let dispatchedAt: number | undefined
    this.host.inflight += 1
    const inflight = this.host.inflight
    const depth = this.host.requestDepth(entry.connection.id)
    const record = (failed: boolean, value?: unknown, error?: unknown) => {
      const endedAt = performance.now()
      const code = (error as { code?: unknown })?.code
      this.host.laneMetrics.record({ action, channel, ms: endedAt - startedAt, queueMs: (dispatchedAt ?? endedAt) - startedAt, failed,
        ...(failed ? { code: typeof code === 'string' ? code : (error as Error)?.name } : {}),
        bytes: resultBytes(this.host.laneMetrics.tracing, value), idleMs, connection: entry.connection.id, worker: entry.worker.threadId, inflight, depth })
    }
    this.host.busyAdd(entry)
    try {
      const result = await workerExchange<CatalogResult & ConnectionTest & {health?:string;databaseKeyCounts?:Record<string,number>}>(entry.worker,requestId,timeout,signal,finish=>({
        exit:()=>finish(fail('连接已关闭。',CONNECTION_ERROR_CODES.closed)),
        message:reply=>{
          if(reply.cleanup)return
          if (this.host.runtime.entry(entry.connection.id) !== entry || signal?.aborted) { finish(fail('连接载体已断开，请重试。', CONNECTION_ERROR_CODES.carrierDropped)); return }
          if(reply.health && !reply.resourceId)this.applyHealth(entry,reply.health === 'closed' ? 'offline' : reply.health,
            reply.connectionCategory || reply.category ? connectionFailure({ category: reply.connectionCategory || reply.category }) : undefined)
          const cleanup=reply.cleanupPending?this.host.quarantineRequest(entry,requestId):undefined
          if(reply.error)finish(Object.assign(workerError(reply.error,reply.code),{category:reply.connectionCategory || reply.category || connectionFailure(reply.error),...(cleanup?{cleanup}:{})}))
          else{if(cleanup && reply.result && typeof reply.result==='object')Object.defineProperty(reply.result,'cleanup',{value:cleanup});finish(undefined,reply.result)}
        },
        timeout:()=>{const cleanup=this.host.quarantineRequest(entry,requestId);entry.worker.postMessage({cancel:true,requestId,connectionId:entry.connection.id});finish(Object.assign(fail(connectTimeoutMessage(false),CONNECTION_ERROR_CODES.timeout),{cleanup}))},
        abort:()=>{
          const error=fail('连接操作已取消。',CONNECTION_ERROR_CODES.cancelled)
          if(this.host.runtime.record(entry.connection.id).recoveryPaused){finish(error);return}
          const cleanup=this.host.quarantineRequest(entry,requestId)
          entry.worker.postMessage({cancel:true,requestId,connectionId:entry.connection.id})
          finish(Object.assign(error,{cleanup}))
        },
        send:()=>{ dispatchedAt = performance.now(); entry.worker.postMessage({requestId,action,channel,connectionId:entry.connection.id,input:{...input,resources:this.host.runtime.record(entry.connection.id).attempt?.projection.kind==='recover' ? this.host.runtime.record(entry.connection.id).recoveryResources : entry.connection.resources?.filter(item=>item.state!=='ready' && item.category==='network').map(item=>item.id)}}) },
      }))
      record(false, result)
      return result
    } catch (error) {
      record(true, undefined, error)
      throw error
    } finally { this.host.markIdle(entry.worker); this.host.busyDone(entry); this.host.inflight = Math.max(0, this.host.inflight - 1) }
  }
  async recover(id: string, attempt?: ConnectionAttempt, epoch?: number): Promise<Connection> {
    const entry = this.host.runtime.entry(id)
    const stored = this.host.rows!.get(id)
    if (!entry || !stored) throw fail('连接不存在或当前对话已失效。', CONNECTION_ERROR_CODES.offline)
    if (attempt) { attempt.worker = entry.worker; this.host.assertAttempt(id, attempt, epoch!) }
    try {
      const result = await this.rpc(entry, 'revive', {}, HOST_TIMEOUTS.connect, attempt?.controller.signal)
      await (result as {cleanup?:Promise<void>}).cleanup
      if(this.host.runtime.entry(id)!==entry || entry.unexpectedlyClosed)throw fail('恢复期间连接已关闭。',CONNECTION_ERROR_CODES.closed)
      if (attempt) this.host.assertAttempt(id, attempt, epoch!)
      entry.connection = {
        ...entry.connection,
        live: true,
        health: entry.connection.resources?.some(item => item.state !== 'ready') ? 'degraded' : 'ready',
        version: result.version || entry.connection.version,
        database: result.database || entry.connection.database,
        ...(result.databaseKeyCounts ? { databaseKeyCounts: result.databaseKeyCounts } : {}),
      }
      this.markStable(id)
      this.clearRevive(id)
      this.host.bump()
      return structuredClone(publicConnection(stored, entry.connection, this.host.layout(this.host.rows!).workbenches[id] as never))
    } catch (error) {
      if (!attempt?.controller.signal.aborted && this.host.runtime.entry(id)===entry) entry.connection = { ...entry.connection, live: !!entry.connection.resources, health: entry.connection.resources ? 'degraded' : 'offline' }
      this.clearRevive(id)
      this.host.bump()
      throw error
    }
  }
  releaseSharedReference(worker: Worker): void {
    const key = [...this.host.sharedWorkers].find(([, shared]) => shared.worker === worker)?.[0]
    const shared = key === undefined ? undefined : this.host.sharedWorkers.get(key)
    if (shared) shared.refs = Math.max(0, shared.refs - 1)
    if (shared?.refs === 0) {
      this.host.sharedWorkers.delete(key!)
      void this.shutdown(worker).catch(() => {})
    }
  }
  /** 按连接释放载体：轻源共享 worker 走引用计数（末位销毁线程），独占 worker 原样关闭。 */
  async releaseWorker(worker: Worker, connectionId: string, cooperative?: boolean): Promise<void> {
    let releases = this.workerReleases.get(worker)
    if (!releases) { releases = new Map(); this.workerReleases.set(worker, releases) }
    const existing = releases.get(connectionId)
    if (existing) return existing
    const task = (async () => {
      let sharedKey: string | undefined
      for (const [key, shared] of this.host.sharedWorkers) if (shared.worker === worker) { sharedKey = key; break }
      if (sharedKey === undefined) { await this.shutdown(worker, cooperative); return }
      const shared = this.host.sharedWorkers.get(sharedKey)!
      shared.refs = Math.max(0, shared.refs - 1)
      if (shared.refs > 0 && !this.host.closed) {
        // 还有其他连接在用：只发桶级协作关闭，线程保留复用。
        worker.postMessage({ requestId: `release-${connectionId}`, action: 'shutdown', connectionId })
        return
      }
      // 末位释放：只销毁本连接桶，线程进入空闲保活，下一次连接直接复用。
      this.#holdSharedIdle(sharedKey, worker, connectionId, cooperative ?? this.carriers.get(worker))
    })()
    releases.set(connectionId, task)
    task.catch(() => { if (releases!.get(connectionId) === task) releases!.delete(connectionId) })
    return task
  }
  /**
   * 末位连接释放后的共享载体处理：先关本连接的桶（凭据与物理连接必须释放），线程留作空闲复用。
   * 超过保活时长或线程自行退出即整体回收；保活期间线程 unref，不阻塞宿主退出。
   */
  #holdSharedIdle(sharedKey: string, worker: Worker, connectionId: string, cooperative?: boolean): void {
    if (this.host.closed) {
      this.host.sharedWorkers.delete(sharedKey)
      void this.shutdown(worker, cooperative)
      return
    }
    this.clearSharedIdle(worker)
    let forget: () => void
    const timer = setTimeout(() => { this.#forgetIdleShared(sharedKey, worker); void this.shutdown(worker, cooperative) }, this.sharedIdleMs)
    timer.unref?.()
    forget = () => this.#forgetIdleShared(sharedKey, worker)
    this.idleShared.set(worker, { timer, forget })
    worker.once('exit', forget)
    worker.once('error', forget)
    worker.unref?.()
    try {
      worker.postMessage({ requestId: `release-${connectionId}`, action: 'shutdown', connectionId })
    } catch {
      // 载体已不可用：不留死条目，避免下一次连接接手一个已退出的线程。
      this.#forgetIdleShared(sharedKey, worker)
      void this.shutdown(worker, cooperative)
    }
  }
  #forgetIdleShared(sharedKey: string, worker: Worker): void {
    const held = this.idleShared.get(worker)
    if (held) {
      this.idleShared.delete(worker)
      clearTimeout(held.timer)
      worker.off('exit', held.forget)
      worker.off('error', held.forget)
    }
    const shared = this.host.sharedWorkers.get(sharedKey)
    if (shared?.worker === worker) this.host.sharedWorkers.delete(sharedKey)
  }
  shutdown(worker:Worker, cooperative = this.carriers.get(worker)):Promise<void> {
    const existing=this.shutdowns.get(worker)
    if(existing)return existing
    const task=Promise.resolve().then(async()=>{
      try {
        if(cooperative){const requestId=randomUUID();await workerExchange(worker,requestId,RESOURCE_CLEANUP_GRACE_MS,undefined,finish=>({message:reply=>{if(reply.result)finish(undefined,reply.result)},exit:()=>finish(),timeout:()=>finish(new Error('资源关闭未完成。')),send:()=>worker.postMessage({requestId,action:'shutdown'})}))}
      } finally {await worker.terminate()}
    }).finally(()=>{this.carriers.delete(worker)})
    this.shutdowns.set(worker,task)
    // 关闭失败（协作关闭超时等）不留在缓存里：否则后续调用会反复拿到已 reject 的 Promise，
    // 再叠加一处未接 catch 的调用就会升级为宿主进程的未处理 rejection。
    task.catch(()=>{ if(this.shutdowns.get(worker)===task) this.shutdowns.delete(worker) })
    return task
  }
}
