import type { CatalogRequest, CatalogResult, Connection } from '../shared/workbench.ts'
import type { ConnectionEntry as Entry, ConnectionRuntimeState } from './connection-runtime.ts'
import type { ServiceRequest, TrustedAuthorization } from './connection-service-support.ts'
import type { ExecutionDocument } from '../shared/execution-document.ts'
import type { ExecutionStore } from './execution-store.ts'
import type { CatalogToolInput } from './sql-catalog-operation.ts'
import { prepareCatalogTool } from './sql-catalog-operation.ts'
import { runOperation } from './operation-runtime.ts'
import { sqlOperationBinding } from './sql-operation.ts'
import { TextOperationRunner, type TextExecutionRequest } from './text-operation-runner.ts'
import { isSqlDataSourceId } from '../shared/data-sources/registry.ts'
import { getSourceRuntime } from './data-sources/modules.ts'
import { defaultExecutionSchema, connectionOwnsSchema } from '../shared/workbench.ts'
import { authorizeStatement } from './query-policy.mjs'
import { classifyOperationFailure, isUserVisibleQueryType as _unused } from '../shared/execution.ts'
import { CatalogCache, type CatalogCacheHost } from './catalog-cache.ts'
import type { LaneMetric } from './worker-lane.ts'
import { dispatchWorkerRequest, type DispatchHooks, type WorkerRequestHost } from './worker-request.ts'
import { anySignal } from '../shared/abort-signal.ts'
import { fail } from './connection-service-support.ts'
import { CONNECTION_ERROR_CODES } from '../shared/connection-errors.ts'
import type { ServiceRequestAction } from '../shared/database-actions.ts'
export { shouldTerminateCarrier } from './worker-request.ts'

export interface CatalogGatewayHost extends CatalogCacheHost, WorkerRequestHost {
  closed: boolean
  maintenanceReads: Set<string>
  executions?: ExecutionStore
  getExecutionDocument(id: string, generation?: unknown): ExecutionDocument
  record(id: string): ConnectionRuntimeState
  isChanging(id: string): boolean
  acquireRun(connectionId: string): string
  releaseRun(connectionId: string, lease: string): void
  withCatalog<T>(id: string, work: () => Promise<T>, signal?: AbortSignal, background?: boolean): Promise<T>
  withReadonly<T>(id: string, work: () => Promise<T>, lane?: 'manual' | 'ai', signal?: AbortSignal): Promise<T>
  withMaintenance<T>(id: string, work: () => Promise<T>, signal?: AbortSignal): Promise<T>
}

export class ConnectionCatalogGateway {
  private readonly host: CatalogGatewayHost
  private readonly directory: CatalogCache

  constructor(host: CatalogGatewayHost) {
    this.host = host
    this.directory = new CatalogCache(host)
  }

  async catalog(id: string, generation: unknown, input: CatalogRequest, signal?: AbortSignal, hooks?: DispatchHooks): Promise<CatalogResult> {
    return this.request(id, generation, 'catalog', input, signal, undefined, hooks)
  }
  async executeCatalogTool(owner: string, id: string, generation: unknown, input: CatalogToolInput, signal?: AbortSignal, callId?: string, rootCallId?: string, hooks?: DispatchHooks): Promise<Record<string, unknown>> {
    const connection = this.host.entry(id)?.connection
    if (!connection || connection.generation !== generation || (!isSqlDataSourceId(connection.dialect))) throw new Error('连接已变化，请刷新。')
    // 表释义只存在于连接设置里；公开 Connection 视图已带 settings，按 in 收窄到 SQL 连接设置分支。
    const settings = connection.settings
    const tableNotes = settings && 'tableNotes' in settings ? settings.tableNotes : undefined
    const prepared = prepareCatalogTool(connection as Connection & {dialect: 'mysql' | 'oracle' | 'oceanbase-oracle'}, input, tableNotes)
    let result
    try { result = await runOperation(this.host.executions, sqlOperationBinding(owner, connection), { ...prepared.metadata, callId, rootCallId },
      async (workSignal, onDispatched, context) => prepared.read(args => this.catalog(id, generation, args, workSignal, { ...hooks, onDispatched }),
        patch => { if (context.executionId) this.host.executions?.annotate(context.executionId, patch) }),
      result => result.conclusion, signal, result => result.status, { classifyInterruption: (error, lifecycle) => classifyOperationFailure(error, lifecycle).status,
        projectCompletion: result => ({ message: result.message, conclusion: result.conclusion }), summarizeFailure: (error, lifecycle, status) => status === 'unknown' ? `目录读取结果未知。${error instanceof Error ? error.message : ''}` : classifyOperationFailure(error, lifecycle).message }) } catch (error) {
      if (error instanceof Error && (error as Error & {executionId?: string}).executionId) error.message = this.host.executions?.get((error as Error & {executionId: string}).executionId)?.message || error.message
      throw error
    }
    return { ...result.value, executionId: result.executionId }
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
  async request(id: string, generation: unknown, action: ServiceRequestAction, input: ServiceRequest, signal?: AbortSignal, authorized?: TrustedAuthorization, hooks?: DispatchHooks): Promise<CatalogResult> {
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
      if (input.refresh) this.directory.invalidateRefresh(id, generation, input)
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
    if (Array.isArray(input.schemas)) {
      for (const schema of input.schemas) {
        if (typeof schema === 'string' && schema.trim() && !connectionOwnsSchema(entry.connection, schema)) throw new Error('当前连接无权访问此数据库。')
      }
    }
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
    this.directory.rememberSchemas(entry, input, result)
  }
  catalogCacheKey(id: string, generation: unknown, input: ServiceRequest): string {
    return this.directory.catalogCacheKey(id, generation, input)
  }
  persistKey(entry: Entry, input: ServiceRequest): string | undefined {
    return this.directory.persistKey(entry, input)
  }
  cachedCatalog(entry: Entry, input: ServiceRequest): { value: CatalogResult; stale: boolean } | undefined {
    return this.directory.cachedCatalog(entry, input)
  }
  persistCatalog(entry: Entry, input: ServiceRequest, result: CatalogResult): void {
    this.directory.persistCatalog(entry, input, result)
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
  async dispatch(session:string|undefined,id:string,generation:unknown,action:string,input:ServiceRequest,signal?:AbortSignal,authorized?:TrustedAuthorization,hooks?:DispatchHooks):Promise<CatalogResult> {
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
  async dispatchRequest(session: string|undefined, id: string, generation: unknown, action: string, input: ServiceRequest, signal?: AbortSignal, authorized?: TrustedAuthorization, hooks?: DispatchHooks): Promise<CatalogResult> {
    const entry = this.validateDispatch(id, generation, action, input, signal)
    entry.touched = Date.now()
    const catalog = action === 'catalog' ? this.directory.prepare(id, generation, entry, input) : undefined
    if (catalog?.hit) return catalog.hit
    return dispatchWorkerRequest(this.host, {
      entry, session, id, generation, action, input, signal, authorized, hooks,
      readOnly: () => this.readOnlyAction(id, action, input, authorized),
      accept: result => {
        if (catalog) this.directory.publish(catalog.key, entry, input, result)
        if (action === 'maintenance' && input.kind === 'execute') {
          this.directory.invalidateMaintenance(id, input)
          if (typeof input.executionId === 'string' && input.executionId) {
            this.host.executions?.observeMaintenance(input.executionId, {
              status: typeof result.status === 'string' ? result.status : undefined,
              message: typeof result.message === 'string' ? result.message : undefined,
            })
          }
        }
        if (entry.connection.health === 'ready') {
          this.host.recovery.markStable(id)
          this.host.recovery.clearRevive(id)
        }
        return catalog ? this.directory.copyResult(result) : result
      },
    })
  }
}
