import { randomUUID } from 'node:crypto'
import type { CatalogRequest, CatalogResult, Connection } from '../shared/workbench.ts'
import type { ConnectionEntry as Entry, ConnectionRuntimeState } from './connection-runtime.ts'
import type { ServiceRequest, TrustedAuthorization } from './connection-service-support.ts'
import type { ExecutionDocument } from '../shared/execution-document.ts'
import type { ExecutionStore } from './execution-store.ts'
import type { CatalogToolInput } from './sql-catalog-operation.ts'
import { prepareCatalogTool } from './sql-catalog-operation.ts'
import type { RedisReadTool } from './data-sources/redis/read-operation.ts'
import { prepareRedisReadOperation } from './data-sources/redis/read-operation.ts'
import { runOperation } from './operation-runtime.ts'
import { sqlOperationBinding } from './sql-operation.ts'
import { TextOperationRunner, type TextExecutionRequest } from './text-operation-runner.ts'
import { assertRedisClusterDatabase, assertRedisDatabaseId, redisPreparedInput } from './redis-request.ts'
import { isSqlDataSourceId } from '../shared/data-sources/registry.ts'
import { getSourceRuntime } from './data-sources/modules.ts'
import { defaultExecutionSchema, catalogSchemaName, connectionOwnsSchema } from '../shared/workbench.ts'
import { authorizeStatement } from './query-policy.mjs'
import { assertDocumentRevision } from '../shared/execution-document.ts'
import { classifyOperationFailure, isUserVisibleQueryType as _unused } from '../shared/execution.ts'
import { CatalogPersistStore, catalogPersistKey } from './catalog-persist.ts'
import { workerChannel, resultBytes, type LaneMetric } from './worker-lane.ts'
import { LaneMetrics } from './worker-lane.ts'
import { workerExchange } from './worker-exchange.ts'
import { hostDeadlineFor, hostTimeoutMessage } from './request-timeouts.mjs'
import { anySignal } from '../shared/abort-signal.ts'
import { isRequestScopedReadOnly, fail, workerError } from './connection-service-support.ts'
import { CONNECTION_ERROR_CODES } from '../shared/connection-errors.ts'
import type { ServiceRequestAction } from '../shared/database-actions.ts'
import type { OracleResourceBudget } from './oracle-resource-budget.ts'

export interface CatalogGatewayHost {
  closed: boolean
  inflight: number
  requests: Map<string, Map<AbortController, { owner?: string; readOnly: boolean }>>
  cache: Map<string, { time: number; value: CatalogResult; stale?: boolean }>
  catalogPersist: CatalogPersistStore
  maintenanceReads: Set<string>
  executions?: ExecutionStore
  laneMetrics: LaneMetrics
  sessionValid(session: string): boolean
  getExecutionDocument(id: string, generation?: unknown): ExecutionDocument
  entry(id: string): Entry | undefined
  record(id: string): ConnectionRuntimeState
  idleGap(worker: import('node:worker_threads').Worker): number | undefined
  markIdle(worker: import('node:worker_threads').Worker): void
  busyAdd(entry: Entry): void
  busyDone(entry: Entry): void
  hasEntry(id: string): boolean
  isChanging(id: string): boolean
  dropCache(id: string, generation?: string, scope?: ServiceRequest): void
  dropEntry(id: string, entry: Entry, reason: 'disconnect' | 'removed' | 'closed', cause?: string): void
  quarantineRequest(entry: Entry, requestId: string): Promise<void>
  acquireRun(connectionId: string): string
  releaseRun(connectionId: string, lease: string): void
  withCatalog<T>(id: string, work: () => Promise<T>, signal?: AbortSignal, background?: boolean): Promise<T>
  withReadonly<T>(id: string, work: () => Promise<T>, lane?: 'manual' | 'ai', signal?: AbortSignal): Promise<T>
  withMaintenance<T>(id: string, work: () => Promise<T>, signal?: AbortSignal): Promise<T>
  recovery: { markStable(id: string): void; clearRevive(id: string): void; releaseWorker(worker: import('node:worker_threads').Worker, id: string, cooperative?: boolean): Promise<void> }
  oracleResourceBudget: OracleResourceBudget
}

/** 同步驱动（SQLite）无法从线程内打断：只有显式声明的数据源才在取消/超时时终止载体，其余保持协作取消。 */
export function shouldTerminateCarrier(entry: Pick<Entry, 'terminateOnCancel'>): boolean {
  return entry.terminateOnCancel === true
}

export class ConnectionCatalogGateway {
  private readonly host: CatalogGatewayHost
  constructor(host: CatalogGatewayHost) { this.host = host }

  async catalog(id: string, generation: unknown, input: CatalogRequest, signal?: AbortSignal, hooks?: { onDispatched?(): void }): Promise<CatalogResult> {
    return this.request(id, generation, 'catalog', input, signal, undefined, hooks)
  }
  async redisRequest(id: string, generation: unknown, action: 'redis-command' | 'redis-scan' | 'redis-key-suggest' | 'redis-key' | 'redis-metadata', raw: unknown, signal?: AbortSignal, initiator: 'user' | 'ai' = 'user', options?: { queryRevision?: number; record?: boolean; context?: Record<string, string>; owner?: string }): Promise<Record<string, unknown>> {
    const entry = this.host.entry(id)
    if (!entry || !getSourceRuntime(entry.connection.dialect).actions.includes(action)) throw fail('请选择有效的 Redis 连接。', CONNECTION_ERROR_CODES.offline)
    const input = raw && typeof raw === 'object' ? raw as ServiceRequest : {}
    let database = input.database === undefined || input.database === '' ? undefined : String(input.database)
    if (database !== undefined) database = assertRedisDatabaseId(database)
    const mode = entry.connection.settings && 'redisMode' in entry.connection.settings ? entry.connection.settings.redisMode : undefined
    assertRedisClusterDatabase(database, mode)
    if (action === 'redis-command') return this.executeText({ owner: options?.owner, connectionId: id, generation, text: input.command, signal, initiator, queryRevision: options?.queryRevision, context: { database: database ?? entry.connection.database } })
    if (initiator === 'ai' && this.host.getExecutionDocument(id, generation).controller !== 'ai') throw new Error('用户已接管 AI Query，无法继续操作 Redis。')
    const prepared = redisPreparedInput(action, input, database)
    return this.host.withReadonly(id, () => this.dispatch(options?.owner, id, generation, action, prepared, signal), 'manual', signal) as Promise<Record<string, unknown>>
  }
  async executeCatalogTool(owner: string, id: string, generation: unknown, input: CatalogToolInput, signal?: AbortSignal, callId?: string, rootCallId?: string): Promise<Record<string, unknown>> {
    const connection = this.host.entry(id)?.connection
    if (!connection || connection.generation !== generation || (!isSqlDataSourceId(connection.dialect))) throw new Error('连接已变化，请刷新。')
    // 表释义只存在于连接设置里；公开 Connection 视图已带 settings，按 in 收窄到 SQL 连接设置分支。
    const settings = connection.settings
    const tableNotes = settings && 'tableNotes' in settings ? settings.tableNotes : undefined
    const prepared = prepareCatalogTool(connection as Connection & {dialect: 'mysql' | 'oracle' | 'oceanbase-oracle'}, input, tableNotes)
    let result
    try { result = await runOperation(this.host.executions, sqlOperationBinding(owner, connection), { ...prepared.metadata, callId, rootCallId },
      async (workSignal, onDispatched, context) => prepared.read(args => this.catalog(id, generation, args, workSignal, { onDispatched }),
        patch => { if (context.executionId) this.host.executions?.annotate(context.executionId, patch) }),
      result => result.conclusion, signal, result => result.status, { classifyInterruption: (error, lifecycle) => classifyOperationFailure(error, lifecycle).status,
        projectCompletion: result => ({ message: result.message, conclusion: result.conclusion }), summarizeFailure: (error, lifecycle, status) => status === 'unknown' ? `目录读取结果未知。${error instanceof Error ? error.message : ''}` : classifyOperationFailure(error, lifecycle).message }) } catch (error) {
      if (error instanceof Error && (error as Error & {executionId?: string}).executionId) error.message = this.host.executions?.get((error as Error & {executionId: string}).executionId)?.message || error.message
      throw error
    }
    return { ...result.value, executionId: result.executionId }
  }
  async executeRedisReadTool(owner: string, id: string, generation: unknown, operation: RedisReadTool, input: Record<string, unknown>, signal?: AbortSignal, callId?: string, rootCallId?: string): Promise<Record<string, unknown>> {
    const connection = this.host.entry(id)?.connection, document = this.host.getExecutionDocument(id, generation)
    if (!connection || connection.dialect !== 'redis' || document.controller !== 'ai') throw new Error('Redis 连接或控制权已变化。')
    const prepared = prepareRedisReadOperation(operation, input, document.context, connection)
    const response = await runOperation(this.host.executions, sqlOperationBinding(owner, connection), { operation, title: prepared.title, initiator: 'ai', callId, rootCallId, type: 'tool' },
      (workSignal, onDispatched) => this.host.withReadonly(id, () => this.dispatch(owner, id, generation, prepared.action, prepared.input as ServiceRequest, workSignal, undefined, {
        beforeDispatch: () => { const current = this.host.getExecutionDocument(id, generation); assertDocumentRevision(current, document.revision, 'AI Query 已变化。'); if (current.controller !== 'ai') throw new Error('AI Query 已变化。') }, onDispatched,
      }), 'ai', workSignal) as Promise<Record<string, unknown>>, prepared.summarize, signal, prepared.classifyResult,
      { classifyInterruption: (_error, lifecycle) => lifecycle.aborted ? 'cancelled' : 'failed', summarizeFailure: prepared.summarizeFailure })
    const { executionStatus: _status, ...result } = response
    return result
  }
  async executeText(request: TextExecutionRequest): Promise<Record<string, unknown>> {
    return new TextOperationRunner({
      executions: this.host.executions, valid: owner => !this.host.closed && (owner === undefined || this.host.sessionValid(owner)),
      connection: key => this.host.entry(key)?.connection,
      document: (key, gen) => this.host.getExecutionDocument(key, gen),
      acquireRun: key => this.host.acquireRun(key), releaseRun: (key, lease) => this.host.releaseRun(key, lease),
      send: (owner, key, gen, authorized, workSignal, hooks) => this.host.withReadonly(key,
        () => this.dispatch(owner, key, gen, authorized.action, authorized.input, workSignal,
          authorized.sourceKind === 'sql' ? authorized.authorized as TrustedAuthorization : undefined, hooks),
        authorized.queue, workSignal) as Promise<Record<string, unknown>>,
    }).run(request)
  }
  async request(id: string, generation: unknown, action: ServiceRequestAction, input: ServiceRequest, signal?: AbortSignal, authorized?: TrustedAuthorization, hooks?: { beforeDispatch?(): void; onDispatched?(): void }): Promise<CatalogResult> {
    if (!input || (action === 'catalog' && !['schemas', 'schema', 'tables', 'columns', 'table', 'indexes'].includes(input.kind || ''))) throw new Error('目录请求无效。')
    if (signal?.aborted) throw fail('请求已取消。', CONNECTION_ERROR_CODES.cancelled)
    const run = () => this.dispatch(undefined, id, generation, action, input, signal, authorized, hooks)
    if ((action === 'query' || action === 'manual-query') && !authorized && !hooks) {
      const entry = this.host.entry(id)
      // 手工 SQL 与 AI 共用同一套预检：整批先授权，任一句不合法就整批不派发，避免前半截写入后才发现错误。
      if (entry) await this.preflightManualDispatch(entry, input)
      return await this.executeText({ owner: undefined, connectionId: id, generation, text: input.sql, signal, initiator: 'user', context: { schema: input.schema ?? (entry ? defaultExecutionSchema(entry.connection) : '') }, options: { sql: { sourceKind: 'sql', entry: action, input: input as Record<string, unknown> } } }) as CatalogResult
    }
    const identifyQueueTimeout = (error: unknown): never => {
      if (error instanceof Error && 'queueMs' in error) Object.assign(error, {connectionId:id, generation})
      throw error
    }
    if (action === 'catalog') {
      const entry = this.validateDispatch(id, generation, action, input, signal)
      const hit = this.cachedCatalog(entry, input)
      // 落盘快照只标 stale 交回调用方；刷新由能看到“刷新中/重试”的上层驱动。
      if (hit) return hit.stale ? { ...hit.value, stale: true } : hit.value
      return await this.host.withCatalog(id, run, signal, input.background === true).catch(identifyQueueTimeout)
    }
    if (action === 'maintenance') return input.kind==='execute' ? this.host.withMaintenance(id, run, signal) : this.host.withCatalog(id,async()=>{this.host.maintenanceReads.add(id);try{return await run()}finally{this.host.maintenanceReads.delete(id)}},signal)
    return this.host.withReadonly(id, run, action === 'query' || action === 'table-stats' ? 'ai' : 'manual', signal).catch(identifyQueueTimeout)
  }
  /** 手工 SQL 的唯一业务预检：整批授权、行锁拦截、库归属；dispatch 只保留代次/能力检查。 */
  async preflightManualDispatch(entry: Entry, input: ServiceRequest): Promise<void> {
    if (typeof input.sql !== 'string' || !input.sql.trim()) { this.assertSchemaOwned(entry, input); return }
    await authorizeStatement(entry.connection.dialect, input.sql, typeof input.schema === 'string' && input.schema.trim() ? input.schema : defaultExecutionSchema(entry.connection))
    // 手工 SQL 的行锁会把连接和事务长时间占住；策略层保持“交给数据库”，这里在派发前拦下。
    if (/\bFOR\s+(?:UPDATE|SHARE)\b/i.test(input.sql)) throw new Error('不支持 FOR UPDATE / FOR SHARE 行锁语句。')
    this.assertSchemaOwned(entry, input)
  }
  assertSchemaOwned(entry: Entry, input: ServiceRequest): void {
    if (typeof input.schema === 'string' && input.schema.trim() && !connectionOwnsSchema(entry.connection, input.schema)) throw new Error('当前连接无权访问此数据库。')
  }
  validateDispatch(id: string, generation: unknown, action: string, input: ServiceRequest, signal?: AbortSignal) {
    if (signal?.aborted) throw fail('请求已取消。', CONNECTION_ERROR_CODES.cancelled)
    const entry = this.host.entry(id)
    // 载体已摘（无条目/宿主关闭）与排水期（closing）语义不同：前者需重连，后者提示刷新即可。
    if (!entry || this.host.closed) throw fail('连接载体已断开，请重试。', CONNECTION_ERROR_CODES.carrierDropped)
    if (this.host.record(id).closing) throw fail('连接已变化，请刷新。', CONNECTION_ERROR_CODES.stale)
    if (entry.connection.health === 'offline' || (!entry.connection.live && entry.connection.health !== 'degraded')) throw fail('请先连接数据库。', CONNECTION_ERROR_CODES.offline)
    if (entry.connection.generation !== generation) throw fail('连接已变化，请刷新。', CONNECTION_ERROR_CODES.stale)
    if (!getSourceRuntime(entry.connection.dialect).actions.includes(action)) throw new Error('请求与数据源类型不匹配。')
    if (this.host.isChanging(id) && this.host.record(id).attempt?.projection.kind !== 'recover') throw fail('连接正在更新，请等待连接保存完成。', CONNECTION_ERROR_CODES.busy)
    // manual-query 已在 request() 的 preflightManualDispatch 做过同一检查；其余入口仍需在这里校验。
    if (action !== 'manual-query') this.assertSchemaOwned(entry, input)
    return entry
  }
  rememberSchemas(entry: Entry, input: ServiceRequest, result: CatalogResult): void {
    if (input.kind !== 'schemas' || !Array.isArray(result.items)) return
    const names = result.items.map(catalogSchemaName).filter(Boolean)
    // 只做并集：catalog 是分页/搜索的局部视图，缓存命中时还会重放单页；
    // 用某一页覆盖会让“已知库”在翻页/重放之间来回缩水（例如把已授权的库从归属表里删掉）。
    entry.connection = { ...entry.connection, databases: [...new Set([...(entry.connection.databases || []), ...names])] }
  }
  catalogCacheKey(id:string, generation:unknown, {background: _background, refresh: _refresh, ...input}:ServiceRequest): string {
    return JSON.stringify([id,generation,input])
  }
  /** 只有列表类目录结果落盘；搜索是局部视图，不参与持久缓存。 */
  persistKey(entry: Entry, input: ServiceRequest): string | undefined {
    const kind = input.kind || ''
    if (kind !== 'tables' && kind !== 'schemas') return
    if (input.search) return
    const { background: _background, refresh: _refresh, ...rest } = input
    const settings = entry.connection.settings as { host?: unknown; port?: unknown; username?: unknown; database?: unknown; tenant?: unknown; cluster?: unknown; protocol?: unknown; contextPath?: unknown; oracleMode?: unknown } | undefined
    const identity = [
      entry.connection.dialect,
      settings?.host ?? '',
      settings?.port ?? 0,
      settings?.username ?? '',
      settings?.database ?? entry.connection.database,
      // 同主机同账号但租户/实例不同的目录不是同一份，必须分开。
      settings?.tenant ?? '',
      settings?.cluster ?? '',
      settings?.protocol ?? '',
      settings?.contextPath ?? '',
      settings?.oracleMode ?? '',
    ]
    return catalogPersistKey(identity, rest)
  }
  cachedCatalog(entry: Entry, input: ServiceRequest): { value: CatalogResult; stale: boolean } | undefined {
    if (input.refresh) return
    const key = this.catalogCacheKey(entry.connection.id, entry.connection.generation, input)
    const cached = this.host.cache.get(key)
    if (cached && Date.now() - cached.time < 60000) {
      this.host.cache.delete(key)
      this.host.cache.set(key, cached)
      this.rememberSchemas(entry, input, cached.value)
      return { value: structuredClone(cached.value), stale: cached.stale === true }
    }
    // 内存未命中再看落盘快照：先返回上次的结果，由调用方安排后台刷新。
    const persistKey = this.persistKey(entry, input)
    const persisted = persistKey ? this.host.catalogPersist.get(persistKey) : undefined
    if (!persisted) return
    this.host.cache.set(key, { time: Date.now(), value: persisted, stale: true })
    this.rememberSchemas(entry, input, persisted)
    return { value: structuredClone(persisted), stale: true }
  }
  /** 落盘只保存列表类快照；不可用/被降级的结果不落盘，避免把失败固化成缓存。 */
  persistCatalog(entry: Entry, input: ServiceRequest, result: CatalogResult): void {
    const persistKey = this.persistKey(entry, input)
    if (!persistKey || result.status === 'unavailable') return
    this.host.catalogPersist.set(persistKey, result, { connectionId: entry.connection.id, kind: input.kind || '', ...(input.schema ? { schema: input.schema } : {}) })
  }
  /** P0 埋点快照：按 action + 通道聚合请求数与耗时；只读诊断，不参与调度。 */
  laneMetrics(): LaneMetric[] { return this.host.laneMetrics.snapshot() }
  readOnlyAction(id:string,action:string,input:ServiceRequest,authorized?:TrustedAuthorization):boolean {
    const entry = this.host.entry(id)
    if (entry) {
      const declared = getSourceRuntime(entry.connection.dialect).readOnly
      if (declared) {
        const verdict = declared(action, input)
        if (verdict !== undefined) return !!verdict
      }
    }
    return authorized?.kind==='select' || action==='maintenance' && input.kind!=='execute'
      || ['catalog','table-stats','browse'].includes(action)
  }
  async dispatch(session:string|undefined,id:string,generation:unknown,action:string,input:ServiceRequest,signal?:AbortSignal,authorized?:TrustedAuthorization,hooks?:{beforeDispatch?():void;onDispatched?():void}):Promise<CatalogResult> {
    const controller=new AbortController()
    let tasks=this.host.requests.get(id)
    if(!tasks){tasks=new Map();this.host.requests.set(id,tasks)}
    tasks.set(controller,{owner:session,readOnly:this.readOnlyAction(id,action,input,authorized)})
    try {
      return await this.dispatchRequest(session,id,generation,action,input,anySignal([signal,controller.signal]),authorized,hooks)
    } finally {
      tasks.delete(controller)
      if(!tasks.size)this.host.requests.delete(id)
    }
  }
  async dispatchRequest(session: string|undefined, id: string, generation: unknown, action: string, input: ServiceRequest, signal?: AbortSignal, authorized?: TrustedAuthorization, hooks?: { beforeDispatch?(): void; onDispatched?(): void }): Promise<CatalogResult> {
    const entry = this.validateDispatch(id, generation, action, input, signal)
    entry.touched = Date.now()
    const key = this.catalogCacheKey(id, generation, input)
    if (action === 'catalog' && input.refresh) this.host.dropCache(id, typeof generation === 'string' ? generation : undefined, input)
    const cached = action === 'catalog' ? this.cachedCatalog(entry, input)?.value : undefined
    if (cached) return cached
    const requestId = randomUUID()
    const channel = workerChannel(action, input)
    const startedAt = performance.now()
    const idleMs = this.host.idleGap(entry.worker)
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
      this.host.laneMetrics.record({ action, channel, ms: endedAt - startedAt, queueMs: (dispatchedAt ?? endedAt) - startedAt, failed,
        ...(failed ? { code } : {}),
        bytes: resultBytes(this.host.laneMetrics.tracing, value), idleMs, connection: id, worker: entry.worker.threadId, inflight, depth })
      this.host.markIdle(entry.worker)
    }
    const oracleBudget=entry.connection.dialect==='oracle'?this.host.oracleResourceBudget.begin(entry.worker,requestId,action,input):undefined
    this.host.busyAdd(entry)
    let progress: Record<string, unknown> | undefined
    const preserveReceipt = (error: Error) => {
      if (progress && (action === 'query' || action === 'manual-query')) Object.assign(error, { effect: (error as {effect?: string}).effect || 'unknown', phase: (error as {phase?: string}).phase || 'receipt', steps: (error as {steps?: unknown}).steps || progress.steps, batch: (error as {batch?: unknown}).batch || progress.batch })
      if (progress?.kind === 'produce-batch' && action === 'kafka-produce-batch') Object.assign(error, { effect: 'unknown', phase: 'receipt', sourceResult: { ...progress, status: 'unknown' } })
      return error
    }
    // Shared Redis reads multiplex on the connection; cancelling one must not quarantine the Worker.
    const redisOperation = (input as { operation?: unknown }).operation
    const sharedRedisRead = action === 'redis-scan' || action === 'redis-key-suggest' || action === 'redis-metadata'
      || (action === 'redis-key' && (redisOperation === undefined || redisOperation === 'read'))
    const redisUnknownOnInterrupt = action === 'redis-command' || (action === 'redis-key' && !sharedRedisRead)
    this.host.inflight += 1
    inflight = this.host.inflight
    depth = this.host.requests.get(id)?.size ?? 0
    try {
      const result = await workerExchange<CatalogResult>(entry.worker,requestId,hostDeadlineFor(action),signal, settle => {
        const readOnly = this.readOnlyAction(id, action, input, authorized)
        const finish = (error?: Error, value?: CatalogResult) => {
          recordLane(!!error, value, error)
          if(cleanup) {if(error)Object.assign(error,{cleanup});else if(value)Object.defineProperty(value,'cleanup',{value:cleanup})}
          settle(error ? preserveReceipt(error) : undefined,value)
        }
        const terminateWorker = (text: string) => {
          if (progress && (this.host.entry(id) === entry || (entry.unexpectedlyClosed && !this.host.hasEntry(id))) && (session === undefined || this.host.sessionValid(session))) finish(undefined, { ...progress, status: 'unknown', message: text, collectedAt: new Date().toISOString(), source: '插件已接收的 DDL 逐步执行回执' })
          else finish(new Error(text))
          if (this.host.entry(id) === entry) { this.host.dropEntry(id, entry, 'closed') }
          void this.host.recovery.releaseWorker(entry.worker, id, false).catch(() => {})
        }
        let cleanup: Promise<void> | undefined
        const quarantineCancellation = () => cleanup ||= this.host.quarantineRequest(entry, requestId)
        // 进程被杀后连接已不可用：先摘除再终止，避免新请求继续打到正在退出的载体。
        const terminateCarrier = () => {
          if (this.host.entry(id) === entry) this.host.dropEntry(id, entry, 'closed', 'cancel-terminated')
          try { void Promise.resolve(entry.worker.terminate()).catch(() => {}) } catch { /* 载体已退出 */ }
        }
        const cancel = () => {
          // 同步驱动没有协作取消：终止载体是唯一能证明停止的方式，只读请求无副作用。
          if (shouldTerminateCarrier(entry)) {
            terminateCarrier()
            finish(Object.assign(fail('读取已取消。', CONNECTION_ERROR_CODES.cancelled), { effect: 'none', phase: 'check' }))
            return
          }
          // 只读且请求级资源不预隔离：若 worker 侧判定需要清理回执会带 cleanupPending 回来补隔离。
          const pending = sharedRedisRead || isRequestScopedReadOnly(action, input, readOnly) ? undefined : quarantineCancellation()
          try { entry.worker.postMessage({ cancel: true, requestId, connectionId: id }) } catch { /* worker already gone */ }
          if (action === 'maintenance' && input.kind==='execute') finish(Object.assign(new Error('读取已取消；已开始的维护步骤结果可能未知，请核验。'), {effect:'unknown',phase:'receipt',cleanup:pending}))
          else finish(Object.assign(fail(redisUnknownOnInterrupt ? 'Redis 操作已取消，执行结果未知，请核验。' : '读取已取消。', CONNECTION_ERROR_CODES.cancelled),
            {effect:readOnly ? 'none' : 'unknown', phase:readOnly ? 'check' : 'receipt', ...(pending ? {cleanup:pending} : {})}))
        }
        const exited = () => {
          if (action === 'maintenance') terminateWorker('连接已关闭；已开始的维护步骤结果可能未知，请重新连接并核验。')
          else finish(redisUnknownOnInterrupt ? new Error('Redis 连接已关闭，执行结果未知，请核验。') : fail('连接已关闭。', CONNECTION_ERROR_CODES.closed))
        }
        const message = (reply: { requestId?: string; error?: string; code?: string; errno?: unknown; sqlState?: unknown; vendorCode?: unknown; stage?: string; result?: CatalogResult; progress?: Record<string, unknown>; sqlProgress?: Record<string, unknown>; effect?: string; phase?: string; category?: string; connectionCategory?: string; databaseCode?: string; steps?: unknown; batch?: unknown; statementsComplete?: boolean; cancelled?: boolean; resources?:import('../shared/worker-protocol.ts').ResourceRef[]; cleanupPending?:boolean; cleanup?:import('../shared/worker-protocol.ts').CleanupResult }) => {
          if(reply.cleanup)return
          if(reply.cleanupPending)quarantineCancellation()
          if (this.host.entry(id) !== entry || entry.connection.generation !== generation || (session !== undefined && !this.host.sessionValid(session))) finish(fail('连接已变化，已丢弃迟到结果。', CONNECTION_ERROR_CODES.stale))
          else if (reply.resources?.some(ref=>(entry.resourceEpochs?.get(ref.id) || entry.connection.resources?.find(item=>item.id===ref.id)?.epoch || 0)>ref.epoch)) finish(fail('资源已变化，已丢弃迟到结果。',CONNECTION_ERROR_CODES.resourceEpoch))
          else if ('resourceId' in reply && typeof reply.resourceId === 'string' && 'resourceEpoch' in reply && typeof reply.resourceEpoch === 'number' && (entry.resourceEpochs?.get(reply.resourceId) || entry.connection.resources?.find(item => item.id === reply.resourceId)?.epoch || 0) > reply.resourceEpoch) finish(fail('资源已变化，已丢弃迟到结果。', CONNECTION_ERROR_CODES.resourceEpoch))
          else if (reply.progress || reply.sqlProgress) { progress = reply.progress || reply.sqlProgress; return }
          else if (!reply.error && (reply.cancelled || signal?.aborted)) finish(redisUnknownOnInterrupt ? new Error('Redis 操作已取消，执行结果未知，请核验。') : fail('读取已取消。', CONNECTION_ERROR_CODES.cancelled))
          else if (reply.error) finish(Object.assign(workerError(reply.error, reply.code), { stage: reply.stage, ...(reply.stage === 'execution' ? {connectionId:id,generation} : {}), effect: reply.effect, phase: reply.phase, category: reply.category || reply.connectionCategory, connectionCategory: reply.connectionCategory, databaseCode: reply.databaseCode, errno: reply.errno, sqlState: reply.sqlState, vendorCode: reply.vendorCode, steps: reply.steps, batch: reply.batch, statementsComplete: reply.statementsComplete }))
          else if (reply.result === undefined) finish(Object.assign(new Error('缺少有效执行回执，结果未知。'), { effect: 'unknown', phase: 'receipt' }))
          else finish(undefined, reply.result)
        }
        const timeout = () => {
          const deadline = hostDeadlineFor(action)
          // 同步驱动无法线程内打断：超时即终止载体，只读请求没有副作用，按 none/check 上报。
          if (shouldTerminateCarrier(entry)) {
            terminateCarrier()
            finish(Object.assign(new Error(authorized?.kind === 'write' ? `写入超过 ${Math.round(deadline / 1000)} 秒，结果未知，请核验，勿重复提交。` : hostTimeoutMessage(action, deadline)),
              { stage:'execution', connectionId:id, generation, effect:'none', phase:'check' }))
            return
          }
          // 同 cancel：只读且请求级资源不预隔离，等 worker 回执决定是否补隔离。
          const pending = sharedRedisRead || isRequestScopedReadOnly(action, input, readOnly) ? undefined : quarantineCancellation()
          // 只读请求超时没有副作用：按 none/check 上报，避免后台统计被当成「结果未知」事故。
          const safeEffect = readOnly || sharedRedisRead
          finish(Object.assign(new Error(authorized?.kind === 'write' ? `写入超过 ${Math.round(deadline / 1000)} 秒，结果未知，请核验，勿重复提交。` : hostTimeoutMessage(action, deadline)),
            { stage:'execution', connectionId:id, generation, effect: safeEffect ? 'none' : 'unknown', phase: safeEffect ? 'check' : 'receipt', ...(pending ? {cleanup:pending} : {}) }))
          try { entry.worker.postMessage({ cancel: true, requestId, connectionId: id }) } catch { /* already closed */ }
        }
        const send = () => {
        try { hooks?.beforeDispatch?.() } catch (error) { finish(error as Error); return }
        if (signal?.aborted) { finish(fail('请求已取消。', CONNECTION_ERROR_CODES.cancelled)); return }
        try {
          dispatchedAt = performance.now()
          // readOnly 透传给 worker 侧失败域分级（单一事实源 readOnlyAction），老协议 worker 忽略该字段。
          entry.worker.postMessage({ requestId, action, channel, connectionId: id, policy:{environment:entry.connection.environment,configRevision:entry.connection.configRevision || 1,readOnly:entry.connection.settings?.readOnly === true}, deadline:Date.now()+hostDeadlineFor(action), input: { ...input, connectionId: id }, ...(oracleBudget?{retainValues:oracleBudget.retention}:{}), lane: input.lane === 'manual' ? 'manual' : 'query', ...(authorized ? { authorized } : {}), readOnly })
          hooks?.onDispatched?.()
        } catch (error) { finish(error as Error) }
        }
        return {message,exit:exited,abort:cancel,timeout,send}
      }).catch(error => {
        if ((error as {code?:string}).code === 'PROTOCOL_INVALID') {
          Object.assign(error, {cleanup:this.host.quarantineRequest(entry,requestId)})
          try {entry.worker.postMessage({cancel:true,requestId,connectionId:id})} catch { /* lifecycle listener handles loss */ }
        }
        oracleBudget?.finish({batch:(error as {batch?:unknown}).batch})
        throw preserveReceipt(error)
      })
      oracleBudget?.finish(result)
      if (action === 'catalog' && this.host.cache.size >= 64) {
        const counts = new Map<string,number>();for(const cachedKey of this.host.cache.keys()){const connectionId=JSON.parse(cachedKey)[0];counts.set(connectionId,(counts.get(connectionId)||0)+1)}
        const largest=[...counts].sort((a,b)=>b[1]-a[1])[0]?.[0]
        const victim=[...this.host.cache.keys()].find(cachedKey=>JSON.parse(cachedKey)[0]===largest);if(victim)this.host.cache.delete(victim)
      }
      if (action === 'catalog') this.host.cache.set(key, { time: Date.now(), value: result })
      if (action === 'catalog') this.rememberSchemas(entry, input, result)
      if (action === 'catalog') this.persistCatalog(entry, input, result)
      if (action === 'maintenance') {
        if(input.kind === 'execute'){this.host.dropCache(id,undefined,input);this.host.catalogPersist.drop({connectionId:id})}
        const executionId = typeof input.executionId === 'string' ? input.executionId : ''
        if (executionId && input.kind === 'execute') this.host.executions?.observeMaintenance(executionId, { status: typeof result.status === 'string' ? result.status : undefined, message: typeof result.message === 'string' ? result.message : undefined })
      }
      if (entry.connection.health === 'ready') {
        this.host.recovery.markStable(id)
        this.host.recovery.clearRevive(id)
      }
      if(action === 'catalog'){const copy=structuredClone(result);if((result as {cleanup?:Promise<void>}).cleanup)Object.defineProperty(copy,'cleanup',{value:(result as {cleanup?:Promise<void>}).cleanup});return copy};return result
    } finally { this.host.inflight = Math.max(0, this.host.inflight - 1); oracleBudget?.close();this.host.busyDone(entry) }
  }
}

