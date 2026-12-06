import {reusableLogin} from '../shared/connection-login.ts'
import { isSqlDataSourceId } from '../shared/data-sources/registry.ts'
import {OracleResourceBudget} from './oracle-resource-budget.ts'
import {createOracleProcess} from './oracle-process.ts'
import { RESOURCE_CLEANUP_GRACE_MS } from './source-runtime.mjs'
import {workerExchange} from './worker-exchange.ts'
import { workerReplyHeaderValid } from '../shared/worker-protocol.ts'
import { ConnectionRuntime, type ConnectionEntry as Entry, type ConnectionAttempt, type ConnectionRuntimeState, type WorkerEventListener } from './connection-runtime.ts'
import { ConnectionScheduler } from './connection-scheduler.ts'
import { WarmWorkerPool } from './warm-worker-pool.ts'
import { CatalogPersistStore, catalogPersistKey } from './catalog-persist.ts'
import { connectionFailure, recoveryDelay } from './connection-failure.mjs'
import type { ConnectionLifecycle, ConnectionStart, ConnectionFailureCategory } from '../shared/connection-lifecycle.ts'
import { Worker } from 'node:worker_threads'
import { randomUUID, createHash } from 'node:crypto'
import type { Connection, ConnectionFolder, ConnectionStateReceipt, ConnectionTest, CatalogRequest, CatalogResult, ConnectionWorkbench, DatabaseWorkspaceSnapshot, QueryEditSource, Result, SharedQuery, SharedQueryLastRun, SourceConnectionInput, SourceConnectionSettings } from '../shared/workbench.ts'
import { defaultExecutionSchema } from '../shared/workbench.ts'
import { canReuseSavedLogin } from '../shared/connection-input.ts'
import { publicConnection, SavedDatabaseConnections, type StoredDatabaseConnection } from './saved-connections.ts'
import { toConnectionRef, toConnectionView, type ConnectionRef } from './connection-view.ts'
import { ConversationWorkbenchStore, sanitizeConversationWorkbench, type ConversationLayout } from './conversation-workbench-store.ts'
import { sanitizeWorkbenchTabs, type PersistedWorkbenchTab } from '../shared/workbench-tabs.ts'
import { SqlTemplateStore } from './sql-template-store.ts'
import { NavicatSourceStore } from './navicat-sources.ts'
import { scanNavicatConnections } from './navicat-scan.ts'
import { sourceFingerprint, normalizeSourceConnection, reconcileImportConnections, reconcileNavicatScan, reconcileSyncNavicat, reconcileImportQueries, applyOrganize, applyMove, type ImportLookup } from './connection-import.ts'
import type { NavicatScanResult } from '../shared/navicat.ts'
import { KnowledgeService } from './knowledge-service.ts'
import { knowledgeAdmission, legacyTemplateUsage } from './knowledge-admission.ts'
import { ExplorerService } from './explorer-service.ts'
import type { ExplorerListInput, ExplorerReadInput } from '../shared/explorer.ts'
import type { PasswordProtector } from '../password-protector.ts'
import type { ExecutionStore } from './execution-store.ts'
import { authorizeStatement, splitStatements } from './query-policy.mjs'
import { catalogSchemaName, coerceVisibleSchemas, connectionOwnsSchema, legacySharedQueryDocument, sharedQuerySurface } from '../shared/workbench.ts'
import { inferExecutionType, isUserVisibleQueryType } from '../shared/execution.ts'
import { HOST_TIMEOUTS, connectTimeoutMessage, hostDeadlineFor, hostTimeoutMessage } from './request-timeouts.mjs'
import { nativeErrorText } from './connect-error.mjs'
import { CONNECTION_ERROR_CODES, ServiceError, type ConnectionErrorCode } from '../shared/connection-errors.ts'
import { abortable, anySignal } from '../shared/abort-signal.ts'
import type { ServiceRequestAction } from '../shared/database-actions.ts'
import { AI_EXECUTE_MAX_STATEMENTS, DEFAULT_QUERY_PAGE_SIZE, DEFAULT_QUERY_ROW_LIMIT } from '../shared/limits.ts'
import { assertDocumentRevision, isDocumentRevision, sameStringMap, type ExecutionDocument } from '../shared/execution-document.ts'
import { ExecutionDocumentService } from './execution-document-service.ts'
import { runOperation } from './operation-runtime.ts'
import { assertRedisClusterDatabase, assertRedisDatabaseId, redisPreparedInput } from './redis-request.ts'
import { TextOperationRunner, type TextExecutionRequest } from './text-operation-runner.ts'
import type { ExecutionRecord } from '../shared/execution.ts'
import { sqlOperationBinding } from './sql-operation.ts'
import { prepareCatalogTool, type CatalogToolInput } from './sql-catalog-operation.ts'
import { classifyOperationFailure } from '../shared/execution.ts'
import { prepareRedisReadOperation, type RedisReadTool } from './data-sources/redis/read-operation.ts'
import { unwrapExplainSql } from '../shared/sql-text.ts'
import { parseBrowserQueryUpdate, validateBrowserFormat } from './sql-browser-request.ts'
import { hostModules, getSourceRuntime } from './data-sources/modules.ts'
import type { SourceNativePort, SourceNativeTargetRequest } from './data-sources/module-types.ts'
import { LaneMetrics, resultBytes, workerChannel, type LaneMetric } from './worker-lane.ts'
export { connectionFingerprint, validateConnection } from '../shared/connection-input.ts'

const MAX_LIVE = 20
const STABLE_RECOVERY_MS = 60_000
const MAX_AI_STATEMENTS = AI_EXECUTE_MAX_STATEMENTS
const MAX_READONLY = 3
const MAX_GLOBAL_READONLY = 16
const MAX_AI_READONLY = MAX_READONLY - 1
const MAX_GLOBAL_AI_READONLY = MAX_GLOBAL_READONLY - 2
/**
 * 轻源共享 worker 白名单：纯 JS 驱动、无 native 段错误与句柄泄漏风险的方言，
 * 同方言多连接复用一个 worker 线程（按 connectionId 分桶）。kafka/nacos 待同构改造后加入。
 */
const LIGHTWEIGHT_WORKER_ENTRIES = new Set(['redis-worker.mjs'])
const fail = (message: string, code: typeof CONNECTION_ERROR_CODES[keyof typeof CONNECTION_ERROR_CODES]) => new ServiceError(message, code)
/** 失败域分级（host 侧单一事实源）：query:* 前缀为请求级资源，抖动可由下次请求自然重建，不触发全局 revive。 */
const isRequestScopedResource = (resourceId: unknown): boolean => typeof resourceId === 'string' && resourceId.startsWith('query:')
/**
 * 与 worker 侧 resourceFor 对齐的连接级动作：这些请求即使只读，清理是否成功也会影响后续请求，
 * 必须保留隔离与关载体守卫。browse 仅当带 filterSql 时降级为请求级。
 */
const CONNECTION_SCOPED_ACTIONS = new Set(['catalog', 'revive', 'reconnect', 'maintenance'])
const isRequestScopedReadOnly = (action: string, input: ServiceRequest, readOnly: boolean): boolean =>
  readOnly && !CONNECTION_SCOPED_ACTIONS.has(action) && !(action === 'browse' && !Object.hasOwn(input, 'filterSql'))
const publicErrorCodes = new Set<string>(Object.values(CONNECTION_ERROR_CODES))
const workerError = (message: string, code?: string): Error =>
  code && publicErrorCodes.has(code) ? new ServiceError(message, code as ConnectionErrorCode) : new Error(message)

type AuthorizedStatement = Awaited<ReturnType<typeof authorizeStatement>>
type TrustedAuthorization = Pick<AuthorizedStatement, 'kind' | 'sql' | 'tables'> & {
  targets?: { schema: string; name: string }[]
}
function sameLogin(a: StoredDatabaseConnection['settings'], b: SourceConnectionInput): boolean {
  if (a.dialect !== b.dialect) return false
  const connection = hostModules.get(a.dialect).connection
  return connection.sameLogin ? connection.sameLogin(a, b) : sourceFingerprint(a) === sourceFingerprint(b)
}
function keepVisibleSchemas(previous: StoredDatabaseConnection | undefined, next: StoredDatabaseConnection): StoredDatabaseConnection {
  return previous?.visibleSchemas?.length ? { ...next, visibleSchemas: [...previous.visibleSchemas] } : next
}
function sameSavedConnection(current: StoredDatabaseConnection | undefined, original: StoredDatabaseConnection | undefined): boolean {
  return !!current && !!original && current.settings === original.settings && current.desiredState === original.desiredState
    && current.protectedPassword === original.protectedPassword && current.protectedCa === original.protectedCa
}
export type LastRunMatch = { connectionId: string; generation?: string; revision: number; text: string; schema: string; controller: 'ai' | 'user' }
/**
 * lastRun 的唯一算法：按当前执行文档（revision/text/schema/controller）在执行记录里找最近一次用户可见执行，再取结果摘要。
 * getSharedQuery 与快照公共投影都走这里，两处 lastRun 完全同源；只现算，不落盘、不新造来源。
 */
export function lastRunFromExecutions(records: readonly ExecutionRecord[], match: LastRunMatch, readResult: (executionId: string) => Result | undefined): { lastExecutionId: string; lastRun: SharedQueryLastRun } | undefined {
  const record = records.find(r => r.connectionId === match.connectionId && r.generation === match.generation
    && r.queryRevision === match.revision && (r.identity?.documentText ?? r.documentText) === match.text && r.schema === match.schema
    && isUserVisibleQueryType(r.type || '') && !(r.initiator === 'ai' && match.controller === 'user'))
  if (!record) return
  const result = readResult(record.executionId)
  return { lastExecutionId: record.executionId, lastRun: { executionId: record.executionId, columns: result?.columns || [], rowCount: result?.rows.length || 0,
    truncated: result?.truncated || false, elapsedMs: result?.elapsedMs || 0, message: record.message || result?.message, at: record.updatedAt } }
}
type ServiceRequest = {
  background?: boolean
  kind?: string
  schema?: string
  table?: string
  search?: string
  schemas?: string[]
  offset?: number
  page?: number
  refresh?: boolean
  sql?: string
  limit?: number
  executionId?: string
  operation?: Record<string, unknown>
  operations?: unknown[]
  confirmed?: boolean
  enabled?: boolean
  id?: string
  targetName?: string
  command?: string
  text?: string
  args?: string[]
  cursor?: string
  match?: string
  prefix?: string
  key?: string
  value?: string
  seconds?: number
  database?: string
  lane?: 'manual' | 'query'
}

async function waitWhile(blocked: () => boolean, timeoutMs: number, timeoutError: () => Error, started = Date.now()): Promise<number> {
  while (blocked()) {
    if (Date.now() - started > timeoutMs) throw timeoutError()
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  return Date.now() - started
}

function workerInitFailureMessage(error: unknown): string {
  const detail = nativeErrorText(error)
  const base = '数据库驱动初始化失败，请检查插件依赖。'
  return detail && !detail.includes('数据库驱动初始化失败') ? `${base}（${detail}）` : base
}

export interface ConnectionServiceOptions {
  sessionValid?: (session: string) => boolean
  storageDirectory?: string
  workerUrl?: URL
  protector?: PasswordProtector
  executions?: ExecutionStore
  templates?: SqlTemplateStore
  workerFactory?: (url: URL) => Worker
  warmOptions?: { enabled?: boolean; maxIdle?: number; idleMs?: number }
}
const defaultWorkerFactory = (url: URL): Worker => new Worker(url, { resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 32 } })

export class ConnectionService {
  private readonly connectionRuntime = new ConnectionRuntime()
  #runtime = this.connectionRuntime.records
  #operations = this.connectionRuntime.operations
  #tests = new Map<Worker, { controller: AbortController; token: string }>()
  #closed = false
  #connectSlots = new ConnectionScheduler(1, 6, 1, 4, HOST_TIMEOUTS.queue, undefined, true)
  #readSlots = new ConnectionScheduler(MAX_READONLY, MAX_GLOBAL_READONLY, MAX_AI_READONLY, MAX_GLOBAL_AI_READONLY, HOST_TIMEOUTS.queue, id => this.#maintaining.has(id), false, 'data')
  #catalogSlots = new ConnectionScheduler(1, MAX_LIVE, 1, 4, HOST_TIMEOUTS.queue, undefined, true, 'catalog')
  #cache = new Map<string, { time: number; value: CatalogResult; stale?: boolean }>()
  /** P0 埋点：轻/重通道请求数与耗时，只在内存中聚合。 */
  #laneMetrics = new LaneMetrics({ trace: process.env.DSH_WORKER_LANE_TRACE === '1' ? line => process.stderr.write(`${line}\n`) : undefined })
  /** P0 埋点：worker 上一次请求结束时刻，用于观察空闲间隔；不参与调度。 */
  #workerIdleSince = new WeakMap<Worker, number>()
  /** P0 埋点：宿主在飞请求数（含连接探测），只用于观测并发度。 */
  #inflight = 0
  #catalogPersist: CatalogPersistStore
  #revision = 0
  #structureRevision = 0
  #connectionRunning = new Map<string, string>()
  #executions?: ExecutionStore
  #rows?: Map<string, StoredDatabaseConnection>
  #folders: ConnectionFolder[] = []
  #lastActiveId?: string
  #legacyDrafts = new Map<string, ConnectionWorkbench>()
  #legacyTemplates = new Map<string, string[]>()
  #maintaining = new Set<string>()
  #maintenanceReads = new Set<string>()
  readonly templates: SqlTemplateStore
  private readonly knowledge: KnowledgeService
  private readonly navicatSources: NavicatSourceStore
  private readonly explorer = new ExplorerService()
  private sessionValid: (session: string) => boolean
  private readonly store: SavedDatabaseConnections
  private readonly conversations: ConversationWorkbenchStore
  private readonly documents: ExecutionDocumentService
  private readonly workerUrl: URL
  #cleanups = new WeakMap<Worker, Map<string, Promise<void>>>()
  private readonly oracleResourceBudget=new OracleResourceBudget()
  readonly #warmWorkers: WarmWorkerPool
  /** 轻源共享 worker 注册表：同方言连接共用一个线程，引用计数决定销毁时机。 */
  readonly #sharedWorkers = new Map<string, { worker: Worker; refs: number }>()
  constructor(options?: ConnectionServiceOptions)
  constructor(sessionValid?: (session: string) => boolean, storageDirectory?: string, workerUrl?: URL, protector?: PasswordProtector, executions?: ExecutionStore, templates?: SqlTemplateStore, workerFactory?: (url: URL) => Worker, warmOptions?: { enabled?: boolean; maxIdle?: number; idleMs?: number })
  constructor(first?: ConnectionServiceOptions | ((session: string) => boolean), storageDirectory?: string, workerUrl?: URL, protector?: PasswordProtector, executions?: ExecutionStore, templates?: SqlTemplateStore, workerFactory?: (url: URL) => Worker, warmOptions?: { enabled?: boolean; maxIdle?: number; idleMs?: number }) {
    // 首参为对象时走具名 options（生产入口）；为函数/缺省时兼容既有位置参数（测试与旧调用）。
    const options: ConnectionServiceOptions = first !== null && typeof first === 'object'
      ? first
      : { sessionValid: first, storageDirectory, workerUrl, protector, executions, templates, workerFactory, warmOptions }
    const sessionValid = options.sessionValid ?? (() => true)
    const resolvedWorkerUrl = options.workerUrl ?? new URL('./connection-worker.mjs', import.meta.url)
    const resolvedWorkerFactory = options.workerFactory ?? defaultWorkerFactory
    const resolvedWarmOptions = options.warmOptions ?? {}
    // 预热池只复用未初始化的 worker：连接内的会话状态不能跨连接串用。
    this.#warmWorkers = new WarmWorkerPool(resolvedWorkerFactory, resolvedWarmOptions)
    this.#executions = options.executions
    this.sessionValid = sessionValid
    this.store = new SavedDatabaseConnections(options.storageDirectory, options.protector)
    this.#catalogPersist = new CatalogPersistStore({ root: this.store.root })
    this.conversations = new ConversationWorkbenchStore(this.store.root)
    this.templates = options.templates || new SqlTemplateStore(this.store.root)
    this.knowledge = new KnowledgeService(this.templates)
    this.navicatSources = new NavicatSourceStore(this.store.root)
    this.documents = new ExecutionDocumentService({
      binding: (id, generation) => {
        if (this.#closed) throw new Error('插件已关闭。')
        const saved = this.ensure().get(id)
        if (!saved) throw new Error('连接不存在。')
        // 载体暂时断开时沿用上一条投影：代次不应因一次崩溃/空闲回收而变成“连接已变化”。
        const live = this.#entry(id)?.connection ?? this.#record(id).lastConnection
        if (generation !== undefined && live?.generation !== generation) throw new Error('连接已变化，请刷新。')
        return publicConnection(saved, live)
      },
      layout: () => this.#layout(this.ensure()),
      save: layout => this.conversations.save(layout, new Set(this.ensure().keys())),
      // 工作区文档只有一份：变更必须广播给所有在场对话，否则其他对话看不到 AI 写入。
      changed: (id, document) => this.#executions?.emitWorkbench(undefined, { type: 'EXECUTION_DOCUMENT_CHANGED', connectionId: id, generation: this.#entry(id)?.connection.generation, document }),
    })
    this.workerUrl = resolvedWorkerUrl
  }
  list(): Connection[] {
    if (this.#closed) throw new Error('插件已关闭。')
    const rows = this.ensure()
    const layout = this.#layout(rows)
    // 二层读模型：一次建索引，逐连接只看自己的记录；不带 sharedQuery.sql，供 AI 状态/编辑器视图使用。
    const byConnection = this.#executions?.recordsByConnection() || new Map()
    return [...rows.values()].map(row => this.#projectConnection(row, layout, byConnection.get(row.id) || [], false))
  }
  /** 一层读模型：身份与运行态，不碰 layout、不碰执行记录。AI 路由只需要这些字段。 */
  refs(): ConnectionRef[] {
    if (this.#closed) throw new Error('插件已关闭。')
    const rows = this.ensure()
    const lastActiveId = this.conversations.peekLastActiveId() ?? this.#lastActiveId
    return [...rows.values()].map(row => toConnectionRef(row, this.#entry(row.id)?.connection ?? this.#runtime.get(row.id)?.lastConnection, row.id === lastActiveId))
  }
  connectionSettings(id:string) {
    if(this.#closed)throw new Error('插件已关闭。')
    const row=this.ensure().get(id)
    if(!row)throw new Error('连接不存在。')
    return row.settings
  }
  async ensureAiConnection(id:string,signal?:AbortSignal) {
    const settings=this.connectionSettings(id)
    if(this.#entry(id)?.connection.live)return
    if(!canReuseSavedLogin({dialect:settings.dialect,hasPassword:!!this.ensure().get(id)?.protectedPassword}))throw new Error('请先在数据库工作台输入密码登录。')
    const runtime=this.#record(id)
    const row=this.ensure().get(id)!
    // 已断开或暂停自动恢复时，AI 仍按默认放行直接用保存的凭据重连，不再要求单独审批。
    const reconnectOffline=row.desiredState==='offline'||runtime.recoveryPaused
    signal?.throwIfAborted()
    if(!reconnectOffline && runtime.attempt&&['queued','running'].includes(runtime.attempt.projection.status)){
      await abortable(runtime.attempt.promise,signal)
      signal?.throwIfAborted()
      return
    }
    await this.#beginConnection({...settings,password:'',useSavedPassword:true,rememberPassword:true},randomUUID(),id,'recover',reconnectOffline,signal).promise
    signal?.throwIfAborted()
  }
  #projectConnection(row: StoredDatabaseConnection, layout: ConversationLayout, records: readonly ExecutionRecord[], includeSharedQuerySql = true): Connection {
    const runtime = this.#runtime.get(row.id)
    const projection = runtime?.attempt?.projection
    const live = this.#entry(row.id)?.connection ?? runtime?.lastConnection
    return { ...toConnectionView(row, live, layout.workbenches[row.id], this.#lastRunForView(row.id, records), { includeSharedQuerySql }), lifecycle: projection ? { ...projection } : undefined, recoveryPaused: runtime?.recoveryPaused, closing: runtime?.closing, recentFault: runtime?.recentFault ? {...runtime.recentFault} : undefined }
  }
  snapshot(includeSharedQuery = true): DatabaseWorkspaceSnapshot {
    if (this.#closed) throw new Error('插件已关闭。')
    const rows = this.ensure()
    const layout = this.#layout(rows)
    // lastRun 由执行记录现算后补进公共投影：与 getSharedQuery 同源，一次快照只建一次按连接索引。
    const byConnection = this.#executions?.recordsByConnection() || new Map()
    return {
      connections: [...rows.values()].map(row => this.#projectConnection(row, layout, byConnection.get(row.id) || [], includeSharedQuery)),
      ...(this.#folders.length ? { folders: this.#folders.map(folder => ({ ...folder })) } : {}),
      lastActiveId: layout.lastActiveId && rows.has(layout.lastActiveId) ? layout.lastActiveId : undefined,
      ...(layout.tabs?.length ? { tabs: layout.tabs } : {}),
      ...(layout.activeTabId ? { activeTabId: layout.activeTabId } : {}),
      passwordStorage: this.store.passwordStorage,
      revision: this.#revision,
      structureRevision: this.#structureRevision,
    }
  }
  state(id: string): ConnectionStateReceipt {
    if (this.#closed) throw new Error('插件已关闭。')
    const rows = this.ensure()
    const row = rows.get(id)
    const connection = row ? this.#projectConnection(row, this.#layout(rows), this.#executions?.recordsFor(id) || []) : undefined
    return { ...(connection ? { connection } : {}), revision:this.#revision, structureRevision:this.#structureRevision }
  }
  importConnections(items: unknown): {
    created: ReturnType<typeof publicConnection>[]
    skipped: { name: string; host: string; port?: number; username: string; database: string; reason: 'duplicate' | 'invalid'; message?: string }[]
  } {
    if (this.#closed) throw new Error('插件已关闭。')
    const rows = new Map(structuredClone([...this.ensure()]))
    const result = reconcileImportConnections(items, rows)
    if (result.created.length) { this.commitConnections(result.nextRows, this.#folders, true) }
    return { created: result.created.map(row => publicConnection(row)), skipped: result.skipped }
  }
  /** 扫描 Navicat 并对账：标注新增/更新/未变化/冲突，以及源已移除的条目。 */
  async navicatScan(): Promise<NavicatScanResult> {
    const scan = await scanNavicatConnections()
    if (!scan.supported || (!scan.items.length && !scan.queries.length)) return scan
    return reconcileNavicatScan(scan, [...this.ensure().values()], this.#folders, this.navicatSources.load(), this.#importLookup())
  }
  /** 重复导入的对账落盘：新增、原地更新；冲突与源已移除只提示。 */
  async syncNavicat(items: unknown): Promise<{
    created: ReturnType<typeof publicConnection>[]
    updated: ReturnType<typeof publicConnection>[]
    unchanged: number
    foldersCreated: number
    skipped: { name: string; host: string; port?: number; username: string; database: string; reason: 'duplicate' | 'conflict' | 'invalid'; message?: string }[]
  }> {
    if (this.#closed) throw new Error('插件已关闭。')
    const rows = new Map(structuredClone([...this.ensure()]))
    const result = reconcileSyncNavicat(items, rows, structuredClone(this.#folders), this.navicatSources.load())
    if (result.created.length || result.updated.length || result.foldersCreated) this.commitConnections(result.nextRows, result.nextFolders, result.created.length > 0 || result.foldersCreated > 0)
    this.navicatSources.save(result.nextMapping)
    // 登录要素变化后断掉旧会话，避免界面显示新配置却仍用旧主机。
    for (const id of result.loginChangedIds) {
      if (!this.#entry(id)?.connection.live) continue
      try { await this.disconnect(id) } catch { /* 已离线 */ }
    }
    return { created: result.created.map(row => publicConnection(row)), updated: result.updated.map(row => publicConnection(row)), unchanged: result.unchanged, foldersCreated: result.foldersCreated, skipped: result.skipped }
  }
  /** 导入/扫描共用的模板查找端口：只读模板存储，不写。 */
  #importLookup(): ImportLookup {
    return {
      templateGet: id => this.templates.get(id, true),
      queryEntry: (connectionId, dialect, title, schema) => {
        const summary = this.templates.search(title, dialect, connectionId).find(item => item.title === title && (item.schema || '') === schema)
        return summary ? this.templates.get(summary.id, true) : undefined
      },
    }
  }
  /** 把 Navicat 查询写入当前连接的「查询」列表；内容变化时新增版本而不是覆盖。 */
  async importQueries(items: unknown): Promise<{
    imported: { name: string; connectionName: string; merged: boolean; version: number }[]
    unchanged: { name: string; connectionName: string; version: number }[]
    skipped: { name: string; connectionName: string; message: string }[]
  }> {
    if (this.#closed) throw new Error('插件已关闭。')
    const result = await reconcileImportQueries(items, [...this.ensure().values()], this.navicatSources.load(),
      (dialect, connectionId, body) => this.knowledge.dispatch(dialect, connectionId, body) as Promise<{ id?: unknown; title?: unknown; merged?: unknown; version?: unknown }>,
      this.#importLookup())
    if (result.mappingChanged) this.navicatSources.save(result.nextMapping)
    return { imported: result.imported, unchanged: result.unchanged, skipped: result.skipped }
  }
  /** 整理文件夹结构与连接顺序：先完整校验，再一次性落盘。 */
  organizeWorkspace(input: unknown): DatabaseWorkspaceSnapshot {
    if (this.#closed) throw new Error('插件已关闭。')
    const result = applyOrganize(input, this.ensure())
    this.commitConnections(result.nextRows, result.nextFolders, true)
    return this.snapshot()
  }
  /** 单连接移动：校验操作前修订，只替换目标行，其他连接与文件夹原样保留。 */
  moveConnection(input: unknown): ConnectionStateReceipt {
    if (this.#closed) throw new Error('插件已关闭。')
    const result = applyMove(input, this.ensure(), this.#folders, this.#structureRevision)
    if (!result.unchanged) this.commitConnections(result.nextRows, this.#folders, true)
    return this.state(result.id)
  }
  activate(id?: string): void {
    if (this.#closed) throw new Error('插件已关闭。')
    const rows = this.ensure()
    if (id && !rows.has(id)) throw new Error('连接不存在。')
    const layout = this.#layout(rows)
    layout.lastActiveId = id || null
    this.conversations.save(layout, new Set(rows.keys()))
    this.#bump()
  }
  /** 工作台级页签：与连接无关，整份替换。指向已删除连接的页签不在这里清理。 */
  saveWorkbenchTabs(input: unknown): { tabs: PersistedWorkbenchTab[]; activeTabId?: string } {
    if (this.#closed) throw new Error('插件已关闭。')
    const rows = this.ensure()
    const layout = this.#layout(rows)
    const source = input && typeof input === 'object' ? input as { tabs?: unknown; activeTabId?: unknown } : {}
    const tabs = sanitizeWorkbenchTabs(source.tabs)
    const activeTabId = typeof source.activeTabId === 'string' && tabs.some(tab => tab.id === source.activeTabId) ? source.activeTabId : undefined
    layout.tabs = tabs
    layout.activeTabId = activeTabId
    this.conversations.save(layout, new Set(rows.keys()))
    this.#bump()
    return { tabs, ...(activeTabId ? { activeTabId } : {}) }
  }
  saveWorkbench(id: string, patch: unknown): ConnectionWorkbench {
    if (this.#closed || !this.ensure().has(id)) throw new Error('连接不存在。')
    const rows = this.#rows!
    const incoming = patch && typeof patch === 'object' ? patch as ConnectionWorkbench : {}
    if (Object.hasOwn(incoming, 'visibleSchemas')) throw new Error('请单独保存共享过滤设置。')
    const { sharedQuery: _ignored, aiDocument: _document, aiCollab: _legacy, ...rest } = incoming
    const current = this.#layout(rows)
    // 浏览器不能覆盖文档与旧模型字段；旧字段随 spread 原样保留。
    const workbench = sanitizeConversationWorkbench({ ...current.workbenches[id], ...rest })
    current.workbenches[id] = workbench
    this.conversations.save(current, new Set(rows.keys()))
    return publicConnection(this.#rows!.get(id)!, undefined, workbench).workbench || workbench
  }
  saveVisibleSchemas(id: string, value: unknown): ConnectionWorkbench {
    if (this.#closed || !this.ensure().has(id)) throw new Error('连接不存在。')
    const candidate = new Map(this.ensure())
    const next = { ...candidate.get(id)! }
    const visible = coerceVisibleSchemas(value)
    if (visible.length) next.visibleSchemas = visible
    else delete next.visibleSchemas
    candidate.set(id, next)
    this.commitConnections(candidate)
    return publicConnection(next, undefined, this.#layout(candidate).workbenches[id]).workbench || {}
  }
  get storageDegraded(): boolean { return this.conversations.storageDegraded }
  getSharedQuery(id: string): SharedQuery {
    const d = this.getExecutionDocument(id)
    const run = this.#lastRun(id, d, this.#executions?.recordsFor(id) || [])
    return { sql: d.text, schema: d.context.schema || '', revision: d.revision, controller: d.controller, controllerReason: d.controllerReason,
      ...(run ? { lastExecutionId: run.lastExecutionId, lastRun: run.lastRun } : {}) }
  }
  /** 与 getSharedQuery 同源的 lastRun 现算：同一套执行记录匹配规则，快照投影用它补数据。 */
  #lastRun(id: string, document: ExecutionDocument, records: readonly ExecutionRecord[]): { lastExecutionId: string; lastRun: SharedQueryLastRun } | undefined {
    return lastRunFromExecutions(records, { connectionId: id, generation: this.#entry(id)?.connection.generation,
      revision: document.revision, text: document.text, schema: document.context.schema || '', controller: document.controller },
      executionId => this.#executions?.get(executionId, true)?.result)
  }
  /** 编辑器视图的 lastRun 数据源：没有文档能力的连接读不到文档，也就没有 lastRun。 */
  #lastRunForView(id: string, records: readonly ExecutionRecord[]): SharedQueryLastRun | undefined {
    try { return this.#lastRun(id, this.getExecutionDocument(id), records)?.lastRun } catch { return undefined }
  }
  getExecutionDocument(id: string, generation?: unknown): ExecutionDocument {
    return this.documents.read(id, generation)
  }
  updateExecutionDocument(id: string, text: string, source: 'ai' | 'user' | 'system', expectedRevision?: number, generation?: unknown, context?: unknown): ExecutionDocument {
    return this.documents.update(id, text, source, expectedRevision, generation, context)
  }
  assertBrowserDocumentRequest(id: string, generation: unknown, revision: unknown): void {
    if (!isDocumentRevision(revision)) throw new Error('缺少有效文档修订，请刷新。')
    const document = this.getExecutionDocument(id, generation)
    assertDocumentRevision(document, revision, 'AI Query 已变化，请刷新后再试。')
    if (this.#hasEntry(id) && typeof generation !== 'string') throw new Error('缺少连接代次，请刷新。')
  }
  updateExecutionDocumentFromBrowser(id: string, input: Record<string, unknown>): ExecutionDocument {
    this.assertBrowserDocumentRequest(id, input.generation, input.revision)
    if (typeof input.text !== 'string' || !['user', 'format'].includes(String(input.source ?? 'user'))) throw new Error('浏览器不能使用此文档更新来源。')
    const previous = this.getExecutionDocument(id)
    let source: 'system' | 'user' = 'user'
    if (input.source === 'format') {
      if (getSourceRuntime(previous.sourceId).documentKind !== 'sql') throw new Error('此数据源不支持 SQL 格式化。')
      if (input.context !== undefined) {
        const binding = this.#entry(id)?.connection || this.list().find(item => item.id === id)!
        const context = hostModules.get(previous.sourceId).execution!.normalizeContext(input.context, binding)
        if (!sameStringMap(context, previous.context)) throw new Error('格式化不能改变执行目标。')
      }
      const kind = validateBrowserFormat(this.getSharedQuery(id), { sql: input.text }, previous.sourceId, input.revision as number, input.formatRange)
      source = kind === 'values' ? 'user' : 'system'
    } else if (input.formatRange !== undefined) throw new Error('选区只能用于格式化请求。')
    return this.updateExecutionDocument(id, input.text, source, input.revision as number, input.generation, input.context)
  }
  updateSharedQueryFromBrowser(id: string, input: Record<string, unknown>): SharedQuery {
    const update = parseBrowserQueryUpdate(input)
    const current = this.getSharedQuery(id)
    // Old offline callers carry a revision without a live generation.
    if (this.#hasEntry(id)) this.assertBrowserDocumentRequest(id, input.generation, update.revision)
    const kind = update.source === 'format' ? validateBrowserFormat(current, update.patch, this.getExecutionDocument(id).sourceId, update.revision, update.formatRange) : undefined
    return this.updateSharedQuery(id, update.patch, update.source === 'format' && kind !== 'values' ? 'system' : 'user', update.revision)
  }
  patchExecutionDocumentContext(id: string, context: string | Record<string, unknown>, generation?: unknown, expectedRevision?: number): ExecutionDocument {
    return this.documents.context(id, typeof context === 'string' ? { database: context } : context, expectedRevision, generation)
  }
  controlExecutionDocument(id: string, controller: 'ai' | 'user', reason = 'user-takeover', generation?: unknown, revision?: number): ExecutionDocument {
    return this.documents.control(id, controller, reason, generation, revision)
  }
  async runExecutionDocument(id: string, generation: unknown, revision: number, signal?: AbortSignal, text?: string): Promise<Record<string, unknown>> {
    this.assertBrowserDocumentRequest(id, generation, revision)
    const document = this.getExecutionDocument(id, generation)
    if (document.controller !== 'user') throw new Error('请先接管 AI Query。')
    if (getSourceRuntime(document.sourceId).documentKind === 'sql' && text !== undefined && !document.text.includes(unwrapExplainSql(text))) throw new Error('执行文本不属于当前文档。')
    if (getSourceRuntime(document.sourceId).documentKind === 'sql') return this.runSharedQuery({
      connectionId: id, generation, schema: document.context.schema || '', sql: text ?? document.text, revision, initiator: 'user', purpose: 'result',
    }, signal)
    return this.executeText({ connectionId: id, generation, text: text ?? document.text, signal, initiator: 'user', queryRevision: revision, context: document.context })
  }
  updateSharedQuery(id: string, patch: Partial<SharedQuery>, source: QueryEditSource, revision?: number): SharedQuery {
    const previous = this.getExecutionDocument(id)
    this.updateExecutionDocument(id, patch.sql ?? previous.text, source === 'format' ? 'system' : source, revision, undefined,
      patch.schema === undefined ? undefined : { schema: patch.schema })
    return this.getSharedQuery(id)
  }
  async runSharedQuery(input: { connectionId: string; generation: unknown; schema: string; sql: string; revision?: number; initiator: 'ai' | 'user'; taskId?: string; callId?: string; rootCallId?: string; limit?: number; purpose?: string; owner?: string; confirmWrite?: (intent: { action: string; target: string; detail?: string }) => Promise<void> }, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const id = input.connectionId, document = this.getExecutionDocument(id, input.generation)
    const connection = this.#entry(id)?.connection
    if (!connection?.live || getSourceRuntime(document.sourceId).documentKind !== 'sql') throw new Error('请先连接数据库。')
    assertDocumentRevision(document, input.revision, 'AI Query 已变化，请重新读取后再试。')
    if (document.controller !== input.initiator) throw new Error(input.initiator === 'ai' ? '用户已接管 AI Query。' : '请先接管 AI Query。')
    const sql = input.sql || document.text, schema = input.schema || document.context.schema || defaultExecutionSchema(connection)
    if (input.initiator === 'user' && !document.text.includes(unwrapExplainSql(sql))) throw new Error('执行文本不属于当前文档。')
    if (input.initiator === 'ai' && splitStatements(sql, connection.dialect).length > MAX_AI_STATEMENTS) throw new Error(`一次最多执行 ${MAX_AI_STATEMENTS} 条 SQL。`)
    const surface = input.initiator === 'user' ? 'result' : sharedQuerySurface(sql, input.purpose)
    if (input.initiator === 'ai' && surface === 'result') this.updateExecutionDocument(id, sql, 'ai', document.revision, input.generation, { schema })
    else if (input.initiator === 'user' && schema !== document.context.schema) throw new Error('AI Query 执行目标已变化。')
    const published = this.getExecutionDocument(id)
    return this.executeText({ owner: input.owner, taskId: input.taskId, connectionId: id, generation: input.generation, text: sql, signal, initiator: input.initiator, callId: input.callId, queryRevision: published.revision, rootCallId: input.rootCallId, context: { schema }, options: { type: inferExecutionType(input.initiator === 'ai' ? 'database_execute_sql' : 'workbench_shared_query', surface),
        sql: { sourceKind: 'sql', entry: 'shared-query', input: { sql, schema, limit: input.limit ?? DEFAULT_QUERY_ROW_LIMIT }, ...(input.confirmWrite ? { confirmWrite: input.confirmWrite } : {}) } } })
  }
  async explainPlan(id: string, generation: unknown, input: { schema: string; sql: string; revision?: number; initiator?: 'ai' | 'user'; callId?: string; rootCallId?: string; owner?: string }, signal?: AbortSignal): Promise<Result & { executionId?: string }> {
    const d = this.getExecutionDocument(id, generation)
    assertDocumentRevision(d, input.revision, 'AI Query 已变化，请刷新。')
    const result = await this.executeText({ owner: input.owner, connectionId: id, generation, text: input.sql, signal, initiator: input.initiator || 'ai', callId: input.callId, queryRevision: d.revision, rootCallId: input.rootCallId, context: { schema: input.schema }, options: { type: 'explain', sql: { sourceKind: 'sql', entry: 'explain', input: { sql: input.sql, schema: input.schema, limit: DEFAULT_QUERY_PAGE_SIZE } } } })
    return { ...(result.result as Result), executionId: result.executionId as string }
  }
  #acquireRun(connectionId: string): string {
    if (this.#connectionRunning.has(connectionId)) throw new Error('此连接已有查询正在执行。')
    const lease = randomUUID()
    this.#connectionRunning.set(connectionId, lease)
    return lease
  }
  #releaseRun(connectionId: string, lease: string): void {
    const current = this.#connectionRunning.get(connectionId)
    if (!current) return
    if (current === lease) this.#connectionRunning.delete(connectionId)
  }
  async handleTemplate(body: Record<string, unknown>): Promise<unknown> {
    return this.handleKnowledge(body)
  }

  handleKnowledge(body: Record<string, unknown>): unknown {
    if (this.#closed) throw new Error('插件已关闭。')
    if (typeof body.action === 'string' && body.action.startsWith('template-')) legacyTemplateUsage.calls++
    const admission = knowledgeAdmission(body.action)
    const connectionId = typeof body.connectionId === 'string' ? body.connectionId : ''
    const saved = connectionId ? this.ensure().get(connectionId) : undefined
    if (!saved) {
      if (connectionId) throw new Error('请提供当前数据源连接。')
      if (admission.allowWithoutConnection) return admission.canonical.endsWith('-search') ? { items: [] } : { groups: [] }
      throw new Error('请提供当前数据源连接。')
    }
    if (admission.requireGeneration) {
      const entry = this.#entry(connectionId)
      if (typeof body.generation !== 'string' || entry?.connection.generation !== body.generation) throw new Error('连接已变化，请刷新。')
    }
    return this.knowledge.dispatch(saved.settings.dialect, connectionId, { ...body, action: admission.canonical })
  }
  private readonly nativePorts = new Map<string, SourceNativePort>()
  /** 结构化专属请求的统一入口：按连接方言找到源端口，公共层只做准入与记录。 */
  sourceNative(request: SourceNativeTargetRequest) {
    const { owner, connectionId: id, generation, action, input, actor, signal, callId, rootCallId } = request
    const validate = () => { this.explorerTarget(id, generation) }
    validate()
    const connection = this.#entry(id)!.connection
    const module = hostModules.get(connection.dialect)
    if (!module?.native) throw new Error('当前连接不支持该操作。')
    let port = this.nativePorts.get(module.id)
    if (!port) { port = module.native({ executions: this.#executions }); this.nativePorts.set(module.id, port) }
    return port.request({
      owner, connection, generation, action, input, actor, signal, callId, rootCallId, validate,
      dispatch: (operation, body, workSignal, hooks) => this.#withReadonly(id,
        () => this.#dispatch(owner, id, generation, operation, body as ServiceRequest, workSignal, undefined, { beforeDispatch: validate, onDispatched: hooks?.onDispatched }),
        actor === 'ai' ? 'ai' : 'manual', workSignal) as Promise<Record<string, unknown>>,
    })
  }
  private explorerTarget(id: string, generation: unknown) {
    if (this.#closed) throw new Error('插件已关闭。')
    const entry = this.#entry(id)
    if (!entry || entry.connection.generation !== generation) throw new Error('连接已变化，请刷新。')
    return entry.connection.dialect
  }
  private explorerTransport(id: string, generation: unknown) {
    return { request: (action: string, request: Record<string, unknown>, requestSignal?: AbortSignal) => {
      if (action === 'catalog') return this.catalog(id, generation, request as unknown as CatalogRequest, requestSignal) as Promise<Record<string, any>>
      if (action === 'redis-scan' || action === 'redis-key') return this.redisRequest(id, generation, action, request, requestSignal)
      return this.sourceRead(id, generation, action, request, requestSignal)
    } }
  }
  explorerList(id: string, generation: unknown, input: ExplorerListInput, signal?: AbortSignal) {
    const sourceId = this.explorerTarget(id, generation)
    return this.explorer.list(sourceId, this.explorerTransport(id, generation), input, signal)
  }
  explorerRead(id: string, generation: unknown, input: ExplorerReadInput, signal?: AbortSignal) {
    const sourceId = this.explorerTarget(id, generation)
    return this.explorer.read(sourceId, this.explorerTransport(id, generation), input, signal)
  }
  private sourceRead(id: string, generation: unknown, action: string, input: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const entry = this.#entry(id)
    if (!entry || !hostModules.get(entry.connection.dialect).explorer?.readonlyActions?.includes(action)
      || !getSourceRuntime(entry.connection.dialect).actions.includes(action)) throw new Error('对象请求与数据源不匹配。')
    return this.#withReadonly(id, () => this.#dispatch(undefined, id, generation, action, input, signal), 'manual', signal) as Promise<Record<string, unknown>>
  }
  private ensure(): Map<string, StoredDatabaseConnection> {
    if (!this.#rows) {
      const loaded = this.store.load()
      this.#lastActiveId = loaded.lastActiveId
      this.#folders = loaded.folders || []
      this.#rows = new Map()
      for (const row of loaded.connections) {
        if (row.workbench?.queryTabs?.length || row.workbench?.history?.length) this.#legacyDrafts.set(row.id, sanitizeConversationWorkbench(row.workbench))
        if (row.workbench?.templates?.length) this.#legacyTemplates.set(row.id, row.workbench.templates)
        this.#rows.set(row.id, {
          id: row.id,
          settings: row.settings,
          ...(row.folderId ? { folderId: row.folderId } : {}),
          desiredState: row.desiredState ?? (canReuseSavedLogin({ dialect: row.settings.dialect, hasPassword: !!row.protectedPassword }) ? 'online' : 'offline'),
          ...(row.protectedPassword ? { protectedPassword: row.protectedPassword } : {}),
          ...(row.protectedCa ? { protectedCa: row.protectedCa } : {}),
          ...(row.visibleSchemas?.length ? { visibleSchemas: row.visibleSchemas } : {}),
        })
      }
      if (this.#legacyDrafts.size || this.#legacyTemplates.size) this.persist()
      for (const [id, sqls] of this.#legacyTemplates) {
        const dialect = this.#rows.get(id)?.settings.dialect
        if (isSqlDataSourceId(dialect)) void this.templates.ingestUnpublished(sqls, dialect).catch(error => { console.warn('[database] 迁移未发布的 SQL 模板失败。', error instanceof Error ? error.message : 'unknown') })
      }
      this.#legacyTemplates.clear()
      // 启动后在后台一次性解开全部已保存凭据：首次双击不必再等外部进程冷启动。
      // primeSecrets 自带在途去重，与用户发起的连接并发时也只会有一个解密批次。
      void this.store.primeSecrets(this.#rows.values()).catch(() => {})
    }
    return this.#rows
  }
  private persist(): void {
    const lastActiveId = this.#lastActiveId && this.#rows!.has(this.#lastActiveId) ? this.#lastActiveId : undefined
    this.#lastActiveId = lastActiveId
    this.store.save({ connections: [...this.#rows!.values()], folders: this.#folders, lastActiveId })
  }
  private commitConnections(rows: Map<string, StoredDatabaseConnection>, folders: ConnectionFolder[] = this.#folders, structural = false): void {
    const lastActiveId = this.#lastActiveId && rows.has(this.#lastActiveId) ? this.#lastActiveId : undefined
    this.store.save({ connections: [...rows.values()], folders, lastActiveId })
    this.#rows = rows
    this.#folders = folders
    this.#lastActiveId = lastActiveId
    if (structural) this.#structureRevision += 1
    this.#bump()
  }
  private setDesiredState(id: string, desiredState: 'online' | 'offline'): void {
    const candidate = new Map(this.ensure())
    const row = candidate.get(id)
    if (!row) return
    candidate.set(id, { ...row, desiredState })
    this.commitConnections(candidate)
  }
  #layout(rows: Map<string, StoredDatabaseConnection>): ConversationLayout {
    const layout = this.conversations.load()
    let changed = false
    if (layout.lastActiveId === undefined) {
      layout.lastActiveId = this.#lastActiveId && rows.has(this.#lastActiveId) ? this.#lastActiveId : null
      changed = true
    }
    for (const [id, draft] of this.#legacyDrafts) {
      if (!layout.workbenches[id]) { layout.workbenches[id] = draft; changed = true }
    }
    for (const [id, workbench] of Object.entries(layout.workbenches)) {
      const saved = rows.get(id)
      if (!saved || workbench.aiDocument) continue
      // 旧持久化 SharedQuery 只是迁移输入：没有权威文档时才推导，lastRun 等旧字段随迁移丢弃。
      const settings = saved.settings
      const legacy = legacySharedQueryDocument(workbench, settings.dialect, defaultExecutionSchema({ dialect: settings.dialect, database: 'database' in settings ? settings.database : '', settings }))
      if (!legacy) continue
      layout.workbenches[id] = sanitizeConversationWorkbench({ ...workbench, aiDocument: { ...legacy, revision: Math.max(1, legacy.revision) } })
      changed = true
    }
    if (changed) this.conversations.save(layout, new Set(rows.keys()))
    return layout
  }
  #bump(): void { this.#revision += 1 }
  #record(id: string): ConnectionRuntimeState { return this.connectionRuntime.record(id) }
  #entry(id: string): Entry | undefined { return this.#runtime.get(id)?.entry }
  #hasEntry(id: string): boolean { return !!this.#entry(id) }
  #isChanging(id: string): boolean { const state = this.#runtime.get(id)?.attempt?.projection.status; return state === 'queued' || state === 'running' }
  // 轻源共享 worker 后，busy 必须按连接自身的 entry 记账：按 worker 反查会错记到共享链上的第一个连接。
  #busyAdd(entry: Entry): void { entry.busy++ }
  #busyDone(entry: Entry): void { entry.busy = Math.max(0, entry.busy - 1) }
  /** P0 埋点：距该 worker 上次请求结束的空闲毫秒数；首个请求返回 undefined。 */
  #idleGap(worker: Worker): number | undefined { const since = this.#workerIdleSince.get(worker); return since === undefined ? undefined : performance.now() - since }
  #markIdle(worker: Worker): void { this.#workerIdleSince.set(worker, performance.now()) }
  /** P0 埋点：连接探测（首消息）不走 #dispatch/#rpc，单独计时；行为不变。 */
  async #probe<T>(worker: Worker, action: 'connect' | 'connectTest', replaceId: string | undefined, run: (onSent: () => void) => Promise<T>): Promise<T> {
    const startedAt = performance.now()
    let dispatchedAt: number | undefined
    this.#inflight += 1
    const inflight = this.#inflight
    const record = (failed: boolean, value?: unknown, error?: unknown) => {
      const endedAt = performance.now()
      const code = (error as { code?: unknown })?.code
      this.#laneMetrics.record({ action, channel: workerChannel(action), ms: endedAt - startedAt, queueMs: (dispatchedAt ?? endedAt) - startedAt,
        failed, ...(failed ? { code: typeof code === 'string' ? code : (error as Error)?.name } : {}),
        bytes: resultBytes(this.#laneMetrics.tracing, value), connection: replaceId ?? 'new', worker: worker.threadId, inflight, depth: 0 })
    }
    try {
      const result = await run(() => { dispatchedAt = performance.now() })
      record(false, result)
      return result
    } catch (error) {
      record(true, undefined, error)
      throw error
    } finally { this.#inflight = Math.max(0, this.#inflight - 1) }
  }
  #dropCache(id: string, generation?: string, scope?: ServiceRequest): void {
    for (const key of [...this.#cache.keys()]) {
      try {
        const parsed = JSON.parse(key) as unknown[]
        if (parsed[0] !== id) continue
        if (generation !== undefined && parsed[1] !== generation) continue
        const target = parsed[2] as ServiceRequest
        if (scope?.schema && target.schema !== scope.schema) continue
        if (scope?.table && target.table !== scope.table) continue
        this.#cache.delete(key)
      } catch { /* keep */ }
    }
  }
  #dropEntry(id: string, entry: Entry, reason: 'disconnect' | 'removed' | 'closed', cause = 'worker-exit'): void {
    if (this.#entry(id) !== entry) return
    // 共享 worker 长活：连接摘除时摘掉本连接挂在其上的全部监听器。
    if (entry.listeners) for (const [target, event, listener] of entry.listeners) target.off(event, listener)
    this.#clearRevive(id)
    this.#clearStable(id)
    if (reason === 'closed') this.#record(id).recentFault = {stage:'carrier', generation:entry.connection.generation, reason:cause, at:Date.now()}
    // 连接被删除才清掉跨会话快照；普通断开/崩溃保留，下次重连才有的先用。
    if (reason === 'removed') this.#catalogPersist.drop({ connectionId: id })
    // 载体断开不等于换了一条连接：保留上一条投影（代次/配置版本），客户端才不会把重连当成新连接清空目录。
    if (reason === 'removed') delete this.#record(id).lastConnection
    else this.#record(id).lastConnection = { ...entry.connection, live: false, health: 'offline' }
    this.#record(id).entry = undefined
    this.#catalogSlots.cancel(id)
    this.#dropCache(id, entry.connection.generation)
    this.#connectionRunning.delete(id)
    this.#bump()
    if (entry.connection.generation) this.#executions?.invalidateGeneration(id, entry.connection.generation, reason === 'removed' ? 'removed' : 'disconnect')
    this.#readSlots.cancel(id)
    if (reason === 'closed' && this.#record(id).everReady) this.#scheduleRevive(id)
  }
  async #waitLifecycle(id: string, op: 'disconnect' | 'remove' | 'update', signal?: AbortSignal): Promise<void> {
    if (op === 'update' && (this.#maintaining.has(id) || this.#maintenanceReads.has(id))) throw fail('维护操作正在执行，请等待结果后再编辑连接。', CONNECTION_ERROR_CODES.busy)
    await waitWhile(
      () => { if (signal?.aborted) throw fail('连接操作已取消。', CONNECTION_ERROR_CODES.cancelled); return (
        (this.#readSlots.active(id)) > 0
        || !!this.#entry(id)?.cancelling
        || this.#connectionRunning.has(id)
        || this.#catalogSlots.active(id) > 0
        || (op !== 'update' && (this.#maintaining.has(id) || this.#maintenanceReads.has(id)))
        || (op !== 'update' && this.#isChanging(id))
      ) },
      HOST_TIMEOUTS.queue,
      () => fail('连接正在处理请求，请稍后再试。', CONNECTION_ERROR_CODES.busy),
    )
  }
  /** 响应结束不等于原生资源已释放；结果和异常走同一结算点。 */
  async #withPermit<T>(id: string, version: number | undefined, permit: { release(): void }, work: () => Promise<T>): Promise<T> {
    let settlement: unknown
    try {
      if (version !== this.#entry(id)?.connection.configRevision) throw Object.assign(fail('连接配置已变化，请重新发起。',CONNECTION_ERROR_CODES.stale),{effect:'none',phase:'check'})
      settlement = await work()
      return settlement as T
    } catch (error) { settlement = error; throw error }
    finally {
      const cleanup = (settlement as {cleanup?:Promise<void>} | undefined)?.cleanup
      if (cleanup) void cleanup.then(() => permit.release(), () => permit.release())
      else permit.release()
    }
  }
  async #withCatalog<T>(id: string, work: () => Promise<T>, signal?: AbortSignal, background = false): Promise<T> {
    const version = this.#entry(id)?.connection.configRevision
    const permit = await this.#catalogSlots.acquire(id, background ? 'background' : 'manual', signal)
    return this.#withPermit(id, version, permit, work)
  }
  async #withReadonly<T>(id: string, work: () => Promise<T>, lane: 'manual' | 'ai' = 'ai', signal?: AbortSignal): Promise<T> {
    const version = this.#entry(id)?.connection.configRevision
    const permit = await this.#readSlots.acquire(id, lane === 'ai' ? 'background' : 'manual', signal)
    return this.#withPermit(id, version, permit, async () => {
      const result = await work()
      if (result && typeof result === 'object' && 'elapsedMs' in result) {
        const timings = { ...('timings' in result && result.timings && typeof result.timings === 'object' ? result.timings : {}), queueMs: permit.queueMs }
        Object.assign(result, { timings })
      }
      return result
    })
  }
  async #withMaintenance<T>(id: string, work: () => Promise<T>, signal?:AbortSignal): Promise<T> {
    return this.#withCatalog(id, async () => {
      this.#maintaining.add(id)
      try {
        await waitWhile(() => {if(signal?.aborted)throw fail('请求已取消。',CONNECTION_ERROR_CODES.cancelled);return this.#readSlots.active(id) > 0}, HOST_TIMEOUTS.queue, () => new Error('连接排队已满，请稍后再试。'))
        return await work()
      } finally { this.#maintaining.delete(id); this.#readSlots.drain() }
    },signal)
  }
  startConnection(raw: unknown, operationId: string, id?: string): ConnectionStart {
    return this.#beginConnection(raw, operationId, id).started
  }
  /**
   * 受理后可选阻塞一小段等待结果：本地库常在几百毫秒内完成，等到了直接回最终连接，
   * 客户端省掉「受理回执 + 轮询快照」的额外往返（双击到亮灯压进一个 HTTP 往返）。
   * 超过 waitMs 未落定则退回普通受理回执，客户端继续按快照轮询；
   * 确定性失败也作为结果返回，界面不必等下一拍才发现。
   */
  async startConnectionWait(raw: unknown, operationId: string, id: string | undefined, waitMs: number): Promise<ConnectionStart & { connection?: Connection; failure?: string; revision: number; structureRevision: number }> {
    const { started, promise } = this.#beginConnection(raw, operationId, id)
    const metadata = () => ({ revision:this.#revision, structureRevision:this.#structureRevision })
    if (!(waitMs > 0)) return { ...started, ...metadata() }
    const settled = promise.then(
      connection => ({ connection: connection as Connection }),
      error => ({ failure: error instanceof Error ? error.message : '连接失败。' }),
    )
    const expired = new Promise<undefined>(resolve => {
      const timer = setTimeout(() => resolve(undefined), waitMs)
      if (typeof (timer as { unref?: () => void }).unref === 'function') (timer as { unref(): void }).unref()
    })
    const result = await Promise.race([settled, expired])
    return { ...started, ...result, ...metadata() }
  }
  async cancelConnection(id: string, operationId: string): Promise<void> {
    if (this.#closed || !this.ensure().has(id)) throw fail('连接不存在。', CONNECTION_ERROR_CODES.stale)
    const runtime = this.#record(id)
    if (runtime.attempt?.projection.operationId !== operationId) throw fail('连接操作已变化，请刷新。', CONNECTION_ERROR_CODES.stale)
    if (runtime.timer || runtime.attempt.projection.kind === 'recover') { await this.stopRecovery(id); return }
    if (!this.#isChanging(id)) return
    await this.#cancelAttempt(id)
    if (!runtime.entry?.connection.live) this.setDesiredState(id, 'offline')
  }
  async stopRecovery(id:string):Promise<void> {
    this.connectionSettings(id)
    const runtime=this.#record(id)
    if(this.#isChanging(id) && runtime.attempt?.projection.kind!=='recover')
      throw fail('连接正在更新。',CONNECTION_ERROR_CODES.busy)
    if (!runtime.recoveryPaused) { runtime.recoveryPaused=true; runtime.epoch++; this.#bump() }
    this.#clearRevive(id)
    if(runtime.attempt?.projection.kind==='recover') await this.#cancelAttempt(id)
  }
  resumeRecovery(id:string):void {
    this.connectionSettings(id)
    const runtime=this.#record(id)
    if (!runtime.recoveryPaused) return
    runtime.recoveryPaused=false
    this.#bump()
    this.#scheduleRevive(id)
  }
  async #cancelAttempt(id: string): Promise<void> {
    const runtime = this.#runtime.get(id), attempt = runtime?.attempt
    if (!runtime || !attempt) return
    if (attempt.projection.status === 'queued' || attempt.projection.status === 'running') {
      attempt.projection.status = 'cancelled'; attempt.projection.category = 'cancelled'; attempt.projection.message = '连接操作已取消。'
      runtime.epoch++
      attempt.controller.abort()
      this.#connectSlots.cancel(id)
      this.#bump()
      if (attempt.worker && attempt.worker !== runtime.entry?.worker) await this.#releaseWorker(attempt.worker, id)
    }
  }
  #assertAttempt(id: string, attempt: ConnectionAttempt, epoch: number): void {
    if (this.#closed || attempt.controller.signal.aborted || this.#runtime.get(id)?.attempt !== attempt || this.#record(id).epoch !== epoch
      || !this.#rows?.has(id) || (this.#rows.get(id)?.desiredState === 'offline' && !attempt.reconnectOffline)) throw fail('连接操作已取消或连接已变化。', CONNECTION_ERROR_CODES.cancelled)
  }
  #beginConnection(raw: unknown, operationId: string, replaceId?: string, kind?: ConnectionLifecycle['kind'], reconnectOffline = false, signal?: AbortSignal): { started: ConnectionStart; promise: Promise<Connection> } {
    if (this.#closed) throw fail('插件已关闭。', CONNECTION_ERROR_CODES.session)
    if (typeof operationId !== 'string' || !operationId.trim() || operationId.length > 160) throw new Error('连接操作标识无效。')
    const input = normalizeSourceConnection(raw)
    const signature = createHash('sha256').update(JSON.stringify([input, replaceId || ''])).digest('hex')
    const known = this.#operations.get(operationId)
    if (known) {
      if (known.attempt.signature !== signature) throw fail('连接操作标识已被使用。', CONNECTION_ERROR_CODES.stale)
      return { started: { connectionId: known.id, operationId }, promise: known.attempt.promise }
    }
    const rows = this.ensure(), originalSaved = replaceId ? rows.get(replaceId) : undefined
    if (replaceId && !originalSaved) throw fail('原连接已失效。', CONNECTION_ERROR_CODES.offline)
    const id = replaceId || randomUUID(), runtime = this.#record(id)
    if (runtime.closing || this.#isChanging(id)) throw fail('此连接正在处理连接请求，请等待或取消后再试。', CONNECTION_ERROR_CODES.busy)
    if ((this.#maintaining.has(id) || this.#maintenanceReads.has(id))) throw fail('维护操作正在执行，请等待结果后再编辑连接。', CONNECTION_ERROR_CODES.busy)
    const reserved = [...this.#runtime.entries()].filter(([key, value]) => key !== id && (value.entry || ['queued', 'running'].includes(value.attempt?.projection.status || ''))).length
    if (reserved >= MAX_LIVE || (!replaceId && rows.size >= 100)) throw fail('连接数量已达上限，请先断开不用的连接。', CONNECTION_ERROR_CODES.busy)
    const previousDesired = originalSaved?.desiredState
    this.#clearRevive(id)
    runtime.recoveryBlocked = false
    const epoch = ++runtime.epoch
    const projection: ConnectionLifecycle = { operationId, kind: kind || (replaceId ? 'update' : 'connect'), status: 'queued' }
    const attempt: ConnectionAttempt = { projection, controller: new AbortController(), signature, reconnectOffline, promise: undefined! }
    runtime.attempt = attempt
    // Store coordinates before accepting a detached start, never transient credentials.
    const candidate = new Map(rows)
    if (!originalSaved) {
      const { password: _password, caPem: _ca, rememberPassword: _remember, useSavedPassword: _reuse, ...base } = input
      const settings = hostModules.get(input.dialect).connection.toSavedSettings?.(input, input.caPem || '') || base
      candidate.set(id, { id, settings, desiredState: 'online' })
    } else if (originalSaved) candidate.set(id, { ...originalSaved, desiredState: 'online' })
    try { if (kind !== 'recover') this.commitConnections(candidate, this.#folders, !originalSaved) }
    catch (error) { runtime.attempt = undefined; throw error }
    this.#bump()
    if (kind !== 'recover') runtime.recoveryPaused=false
    const abortCaller = () => { if(runtime.attempt===attempt) void this.#cancelAttempt(id).catch(()=>{}) }
    signal?.addEventListener('abort',abortCaller,{once:true})
    const perform = async () => {
      let permit: Awaited<ReturnType<ConnectionScheduler['acquire']>> | undefined
      let cleanup:Promise<void>|undefined
      try {
        permit = await this.#connectSlots.acquire(id, kind === 'recover' ? 'background' : 'manual', attempt.controller.signal)
        this.#assertAttempt(id, attempt, epoch)
        projection.status = 'running'; this.#bump()
        if (kind !== 'recover') await this.#waitLifecycle(id, 'update', attempt.controller.signal)
        this.#assertAttempt(id, attempt, epoch)
        const result = kind==='recover' && runtime.entry
          ? await this.#recover(id,attempt,epoch)
          : await this.#openCandidate(input, false, id, attempt, epoch) as Connection
        this.#assertAttempt(id, attempt, epoch)
        if (reconnectOffline) runtime.recoveryPaused=false
        projection.status = 'succeeded'; projection.message = result.passwordWarning
        runtime.everReady = true; this.#clearRevive(id); this.#markStable(id); this.#bump()
        if (runtime.entry?.connection.health === 'degraded') this.#scheduleRevive(id)
        // 已保存连接的 folderId 属于工作区归类：最终结果里带上，避免客户端本地合并时把连接闪回根级。
        return { ...result, ...(originalSaved?.folderId ? { folderId: originalSaved.folderId } : {}), lifecycle: { ...projection }, desiredState: 'online' as const }
      } catch(error){cleanup=(error as {cleanup?:Promise<void>}).cleanup;throw error}
      // finally 之后仍需接住 rejection：cleanup 拒绝时派生 Promise 会变成宿主未处理 rejection
      finally {signal?.removeEventListener('abort',abortCaller);if(cleanup)void cleanup.finally(()=>permit?.release()).catch(()=>{});else permit?.release(); input.password = ''; input.caPem = '' }
    }
    attempt.promise = Promise.resolve().then(perform).catch(error => {
      if (projection.status !== 'cancelled') {
        projection.status = 'failed'; projection.category = connectionFailure(error) as ConnectionFailureCategory
        projection.message = error instanceof Error ? error.message : '连接失败。'
        if (runtime.entry && projection.kind === 'recover') runtime.entry.connection = { ...runtime.entry.connection, live: !!runtime.entry.connection.resources, health: runtime.entry.connection.resources ? 'degraded' : 'offline' }
        if (!replaceId && this.#rows!.has(id)) this.setDesiredState(id, 'offline')
        // Editing an existing online login must not damage its persisted configuration.
        if (originalSaved && runtime.entry?.connection.live && this.#rows!.has(id)) this.setDesiredState(id, previousDesired || 'online')
        runtime.recoveryBlocked = !runtime.entry?.connection.resources && projection.category !== 'network'
        this.#bump()
        if ((projection.category === 'network' || runtime.entry?.connection.resources?.some(item => item.state !== 'ready' && item.category === 'network' && !isRequestScopedResource(item.id))) && runtime.everReady) this.#scheduleRevive(id)
      }
      throw error
    })
    void attempt.promise.catch(() => {})
    this.connectionRuntime.rememberOperation(operationId, id, attempt)
    return { started: { connectionId: id, operationId }, promise: attempt.promise }
  }
  async update(id: string, raw: unknown): Promise<Connection> {
    return this.#beginConnection(raw, randomUUID(), id).promise
  }
  async open(raw: unknown, testOnly: boolean, replaceId?: string, signal?: AbortSignal): Promise<Connection | ConnectionTest> {
    if (!testOnly) return this.#beginConnection(raw, randomUUID(), replaceId).promise
    const permit = await this.#connectSlots.acquire(`test:${randomUUID()}`, 'manual', signal)
    try { return await this.#openCandidate(raw, true, replaceId, undefined, undefined, signal) }
    finally { permit.release() }
  }
  async #openCandidate(raw: unknown, testOnly: boolean, replaceId?: string, attempt?: ConnectionAttempt, epoch?: number, testSignal?: AbortSignal): Promise<Connection | ConnectionTest> {
    if (this.#closed) throw fail('插件已关闭。', CONNECTION_ERROR_CODES.session)
    const original = replaceId ? this.#entry(replaceId) : undefined
    const originalSaved = replaceId ? this.ensure().get(replaceId) : undefined
    if (replaceId && !originalSaved && !attempt) throw fail('原连接已失效。', CONNECTION_ERROR_CODES.offline)
    if (original && attempt?.projection.kind !== 'recover' && this.#maintaining.has(replaceId!)) throw fail('维护操作正在执行，请等待结果后再编辑连接。', CONNECTION_ERROR_CODES.busy)
    const input = normalizeSourceConnection(raw)
    const runtime = getSourceRuntime(input.dialect)
    const savedLogin = !testOnly && original && originalSaved && sameLogin(originalSaved.settings, input)
    if (savedLogin && !input.password && !input.caPem && !input.resetSavedCa && input.useSavedPassword) {
      if (original.connection.health !== 'ready') await this.#recover(replaceId!, attempt, epoch)
      if (attempt) this.#assertAttempt(replaceId!, attempt, epoch!)
      if (this.#closed || this.#entry(replaceId!) !== original || !sameSavedConnection(this.#rows!.get(replaceId!), originalSaved)) throw fail('原连接已变化或被删除，请刷新后重试。', CONNECTION_ERROR_CODES.stale)
      const latest = this.#rows!.get(replaceId!)
      if (!latest) throw fail('原连接已变化或被删除，请刷新后重试。', CONNECTION_ERROR_CODES.stale)
      const updated = { ...latest, settings: { ...latest.settings, name: input.name, environment: input.environment } }
      const candidate = new Map(this.#rows!); candidate.set(replaceId!, updated)
      this.commitConnections(candidate)
      original.connection = { ...original.connection, name: input.name, environment: input.environment, settings:updated.settings, configRevision:(original.connection.configRevision || 1)+(original.connection.environment === input.environment ? 0 : 1) }
      this.#bump()
      return structuredClone(publicConnection(updated, original.connection, this.#layout(this.#rows!).workbenches[replaceId!]))
    }
    let secret = input.password
    // 握手回执会清空 input.password，先记下凭据来源，供后面判断是否复用原密文。
    const enteredPassword = !!input.password
    const enteredCa = !!input.caPem
    if(!input.password && input.useSavedPassword && originalSaved && (!sameLogin(originalSaved.settings,input)||!reusableLogin(originalSaved.settings,input)||(input.resetSavedCa&&!!originalSaved.protectedCa)))throw new Error('登录身份已修改，请重新输入密码。')
    if (!secret && input.useSavedPassword && originalSaved?.protectedPassword) {
      await this.store.primeSecrets(this.ensure().values())
      secret = await this.store.resolvePassword(originalSaved)
    }
    if (!secret && (hostModules.get(input.dialect).connection.requiresPassword?.(input) ?? runtime.requiresPassword)) throw new Error('请输入密码。')
    const usesCustomCa = runtime.usesCustomCa(input)
    let caPem = usesCustomCa ? input.caPem || '' : ''
    if (usesCustomCa && !caPem && !input.resetSavedCa && originalSaved?.protectedCa && sameLogin(originalSaved.settings,input)) {
      await this.store.primeSecrets(this.ensure().values())
      caPem = await this.store.resolveCa(originalSaved)
    }
    if (this.#closed || testSignal?.aborted) throw fail('连接操作已取消。',CONNECTION_ERROR_CODES.cancelled)
    if(attempt) this.#assertAttempt(replaceId!,attempt,epoch!)
    const workerUrl = runtime.workerEntry === 'connection-worker.mjs' ? this.workerUrl : new URL(`./${runtime.workerEntry}`, import.meta.url)
    const processTransport = runtime.transport?.(input) === 'process'
    // 轻源共享：同方言连接复用一个 worker 线程（当前接入 Redis）。
    // 只有确认支持归属标（runtimeProtocol 2）的载体才登记共享，旧协议 worker 仍按独占处理。
    const sharedWorkerKey = !processTransport && LIGHTWEIGHT_WORKER_ENTRIES.has(runtime.workerEntry) ? workerUrl.href : undefined
    const shared = sharedWorkerKey ? this.#sharedWorkers.get(sharedWorkerKey) : undefined
    const worker = processTransport ? createOracleProcess(workerUrl) : shared?.worker ?? this.#warmWorkers.acquire(workerUrl)
    if (sharedWorkerKey && !shared) { this.#sharedWorkers.set(sharedWorkerKey, { worker, refs: 1 }); worker.setMaxListeners(0) }
    // 加入既有共享载体时，回程归属标必须匹配：未打标的消息无法判定属于哪个连接。
    const joinShared = !!shared
    // 共享握手使用独立候选 ID，成功后才原子接管正式 ID，避免失败或替换误关旧桶。
    const connectionToken = sharedWorkerKey ? randomUUID() : replaceId || randomUUID()
    const id = replaceId || connectionToken
    // 引用计数与获取成对：加入即 +1，释放即 -1，连接失败也能正确归还。
    if (joinShared) {
      worker.setMaxListeners(0)
      const active = this.#sharedWorkers.get(sharedWorkerKey!)
      if (active?.worker === worker) active.refs += 1
    }
    const controller = attempt?.controller || new AbortController()
    if (testOnly) this.#tests.set(worker, { controller, token: connectionToken })
    if (attempt) attempt.worker = worker
    if (!shared) this.#carriers.set(worker,false)
    let dead = false
    const dropped = (cause?: unknown) => {
      dead = true
      this.oracleResourceBudget.drop(worker)
      const current = replaceId ? this.#entry(replaceId) : undefined
      if (current?.worker === worker) { current.unexpectedlyClosed = true; this.#dropEntry(replaceId!, current, this.#record(replaceId!).closing ? (this.#rows?.has(replaceId!) ? 'disconnect' : 'removed') : 'closed', typeof cause === 'string' && /^[a-z-]{1,64}$/.test(cause) ? cause : undefined) }
    }
    worker.on('error', dropped)
    worker.on('exit', dropped)
    const retire = () => {
      this.#carriers.delete(worker)
      // 只摘掉登记在本载体上的共享项，避免误删后续建立的新共享载体。
      if (sharedWorkerKey && this.#sharedWorkers.get(sharedWorkerKey)?.worker === worker) this.#sharedWorkers.delete(sharedWorkerKey)
    }
    worker.once('exit', retire)
    const abortTest = () => controller.abort()
    testSignal?.addEventListener('abort', abortTest, { once: true })
    if (testSignal?.aborted) controller.abort()
    let retained = false
    let resourceListener: ((message: unknown) => void) | undefined
    try {
      const initialResources: import('../shared/worker-protocol.ts').ResourceState[] = []
      const collect = (resource: import('../shared/worker-protocol.ts').ResourceState) => { const old = initialResources.findIndex(row => row.id === resource.id); if (old < 0) initialResources.push(resource); else if (initialResources[old].epoch <= resource.epoch) initialResources[old] = resource }
      // 共享 worker 上其他连接的回程一律按 connectionToken 过滤，只收集本连接握手期的资源消息。
      const listener=(message:unknown)=>{if(workerReplyHeaderValid(message)&&joinShared&&message.connectionId!==connectionToken)return;if(workerReplyHeaderValid(message)&&(message.closed||message.health==='closed'))dead=true;if(workerReplyHeaderValid(message)&&message.resource)collect(message.resource)}
      resourceListener = listener
      worker.on('message',listener)
      controller.signal.addEventListener('abort',()=>worker.off('message',listener),{once:true})
      const payload = { ...input, password: secret, caPem }
      const result = await this.#probe(worker, testOnly ? 'connectTest' : 'connect', replaceId, onSent => workerExchange<ConnectionTest & {databases:string[];resources?:import('../shared/worker-protocol.ts').ResourceState[];runtimeProtocol?:number;databaseKeyCounts?:Record<string,number>}>(worker,undefined,testOnly?HOST_TIMEOUTS.connectTest:HOST_TIMEOUTS.connect,controller.signal,finish=>({
        message:message=>{if(joinShared&&message.connectionId!==connectionToken)return;if(message.resource){return};if(message.ready||message.ok)finish(undefined,message.result);else if(message.error || message.ready===false || message.ok===false)finish(Object.assign(new Error(message.error || '连接已中断。'),{category:message.category || connectionFailure(message.error),databaseCode:message.databaseCode,stage:message.stage,operation:message.operation,vendorCode:message.vendorCode,sqlState:message.sqlState}))},
        error:err=>{console.warn('[database] connection worker failed during init',err);finish(new Error(workerInitFailureMessage(err)))},
        exit:()=>finish(fail('连接已关闭。',CONNECTION_ERROR_CODES.closed)),
        timeout:()=>{finish(fail(connectTimeoutMessage(testOnly),CONNECTION_ERROR_CODES.timeout));void this.#releaseWorker(worker,connectionToken).catch(()=>{})},
        abort:()=>{finish(fail('连接操作已取消。',CONNECTION_ERROR_CODES.cancelled));void this.#releaseWorker(worker,connectionToken).catch(()=>{})},
        send:()=>{onSent();worker.postMessage({input:payload,testOnly,connectionId:connectionToken});payload.password='';payload.caPem='';input.password=''},
      })))
      if (result.resources) {if (!Array.isArray(result.resources) || result.resources.length > 32 || result.resources.some(resource => !workerReplyHeaderValid({resource}))) throw new Error('连接资源回执无效。');for(const resource of result.resources)collect(resource)}
      if (this.#closed || dead) throw fail('连接已关闭。', CONNECTION_ERROR_CODES.session)
      if (attempt) this.#assertAttempt(replaceId!, attempt, epoch!)
      if (testOnly) { secret = ''; return { version: result.version, database: result.database, elapsedMs: result.elapsedMs } }
      if (replaceId && (this.#entry(replaceId) !== original || !sameSavedConnection(this.#rows!.get(replaceId), originalSaved))) throw fail('原连接已变化或被删除，请刷新后重试。', CONNECTION_ERROR_CODES.stale)
      const { password: _password, caPem: _caPem, rememberPassword, useSavedPassword: _use, resetSavedCa: _resetCa, ...baseSettings } = input
      const settings: SourceConnectionSettings = hostModules.get(input.dialect).connection.toSavedSettings?.(input, caPem) || baseSettings
      let protectedPassword = originalSaved?.protectedPassword
      let protectedCa: string | undefined
      let passwordWarning: string | undefined
      // 凭据没变就沿用原密文：重新加密一份相同内容既无意义，又要再起一次外部进程。
      const reusePassword = !enteredPassword && !!originalSaved?.protectedPassword
      if (rememberPassword && secret) {
        if (!reusePassword) {
          try { protectedPassword = await this.store.protectPassword(id, secret) }
          catch { passwordWarning = '连接已成功，但密码无法加密保存；已只保存连接信息'; protectedPassword = undefined }
        }
      } else {
        protectedPassword = undefined
      }
      if (usesCustomCa && caPem) {
        if (!enteredCa && originalSaved?.protectedCa) protectedCa = originalSaved.protectedCa
        else {
          try { protectedCa = await this.store.protectCa(id, caPem) }
          catch { passwordWarning = '连接已成功，但自定义 CA 无法加密保存；重启后需重新输入 CA。' }
        }
      }
      secret = ''
      if (this.#closed || dead) throw fail('连接已关闭。', CONNECTION_ERROR_CODES.closed)
      const latestSaved = replaceId ? this.#rows!.get(replaceId) : undefined
      if (replaceId && (this.#entry(replaceId) !== original || !sameSavedConnection(latestSaved, originalSaved))) throw fail('原连接已变化或被删除，请刷新后重试。', CONNECTION_ERROR_CODES.stale)
      // 恢复同一条已保存连接时沿用原配置版本号：客户端手里的绑定/请求不应因为一次重连被判成“配置已变化”。
      const recovered = attempt?.projection.kind === 'recover'
      const previousConnection = original?.connection ?? this.#record(id).lastConnection
      const connection: Connection = { id, configRevision: recovered ? (previousConnection?.configRevision ?? 1) : (original?.connection.configRevision || 0)+1, generation: randomUUID(), name: input.name, dialect: input.dialect, environment: input.environment, database: result.database, version: result.version, live: true, health: 'ready', databases: result.databases?.length ? result.databases : [], ...(result.databaseKeyCounts && typeof result.databaseKeyCounts === 'object' ? { databaseKeyCounts: result.databaseKeyCounts as Record<string, number> } : {}), settings }
      const stored = keepVisibleSchemas(latestSaved ?? originalSaved, { ...(latestSaved ?? originalSaved), id, settings, protectedPassword:undefined, protectedCa:undefined, ...(protectedPassword ? { protectedPassword } : {}), ...(protectedCa ? { protectedCa } : {}) })
      if(result.resources && !(runtime.requiredResources || []).every(id=>initialResources.some(resource=>resource.id===id&&resource.state==='ready')))throw new Error('连接尚未完成必要资源初始化。')
      if(dead) throw fail('连接在保存期间已关闭。',CONNECTION_ERROR_CODES.closed)
      if (attempt) this.#assertAttempt(id, attempt, epoch!)
      if (!testOnly && sharedWorkerKey && (joinShared || result.runtimeProtocol === 2)) {
        const adoptRequestId = randomUUID()
        await workerExchange<{ adopted: true }>(worker, adoptRequestId, RESOURCE_CLEANUP_GRACE_MS, controller.signal, finish => ({
          message: reply => { const result = reply.result; if (reply.requestId === adoptRequestId && result && typeof result === 'object' && 'adopted' in result && result.adopted === true) finish(undefined, result); else if (reply.requestId === adoptRequestId && reply.error) finish(new Error(reply.error)) },
          error: error => finish(error), exit: () => finish(fail('连接已关闭。', CONNECTION_ERROR_CODES.closed)),
          timeout: () => finish(fail('连接接管超时。', CONNECTION_ERROR_CODES.timeout)),
          send: () => worker.postMessage({ requestId: adoptRequestId, action: 'adopt', connectionId: connectionToken, targetConnectionId: id }),
        }))
      }
      stored.desiredState = 'online'
      const candidate = new Map(this.#rows!); candidate.set(id, stored)
      if (attempt?.projection.kind !== 'recover' || originalSaved?.desiredState !== 'online') this.commitConnections(candidate)
      connection.resources = initialResources.length ? initialResources : undefined
      // 共享登记只在载体确认支持归属标（runtimeProtocol 2）后生效；旧协议 worker 保持独占与预热行为。
      const shareable = !!sharedWorkerKey && result.runtimeProtocol === 2
      if (!joinShared && !shareable && this.#sharedWorkers.get(sharedWorkerKey!)?.worker === worker) this.#sharedWorkers.delete(sharedWorkerKey!)
      if (!joinShared) this.#carriers.set(worker,result.runtimeProtocol===2)
      this.#record(id).entry = { worker, connection, touched: Date.now(), busy: 0, cooperative:result.runtimeProtocol===2 }; retained = true
      // 连接已稳定建立：后台补一个干净 worker，让下一次连接省掉启动与驱动加载成本；共享载体常驻，无需预热。
      if (!processTransport && !joinShared && !shareable) this.#warmWorkers.warm(workerUrl)
      if(resourceListener)worker.off('message',resourceListener)
      this.#bump()
      const lifecycle = (message: unknown) => {
        try {
          if (!workerReplyHeaderValid(message)) return
          // 共享载体：本连接的桶回程都带归属标，未打标的消息不能确定归属，直接忽略。
          if ((joinShared || shareable) ? message.connectionId !== id : (message.connectionId !== undefined && message.connectionId !== id)) return
          const current = this.#entry(id)
          if (current?.worker !== worker || this.#rows?.get(id)?.desiredState !== 'online') return
          if (message.closed || message.health === 'closed') { dropped(message.reason); void this.#releaseWorker(worker, id, false).catch(()=>{}); return }
          if (message.resource) { this.#applyResource(current, message.resource); return }
          if (!message.resourceId && ((message.connectionCategory || message.category) === 'authentication' || (message.connectionCategory || message.category) === 'configuration')) {
            this.#record(id).recoveryBlocked = true; this.#clearRevive(id)
          }
          if (message.health && !message.resourceId) this.#applyHealth(current, message.health,
            message.connectionCategory || message.category ? connectionFailure({ category: message.connectionCategory || message.category }) : undefined, message.requestId !== undefined)
        } catch (error) {
          // 事件回调内抛错会成为宿主 uncaughtException；此处只记录并丢弃该条事件
          console.warn('[database] 连接状态事件处理失败。', error instanceof Error ? error.message : 'unknown')
        }
      }
      worker.on('message', lifecycle)
      // 共享 worker 长活：登记本连接挂的监听器，连接摘除时必须 off，防止累积泄漏。
      const registered = this.#record(id).entry
      if (registered) registered.listeners = [
        [worker, 'error', dropped], [worker, 'exit', dropped], [worker, 'exit', retire], [worker, 'message', lifecycle],
      ] as WorkerEventListener[]
      if (original) {
        const previous = original.connection.generation
        // 重连后旧 worker 若为共享载体，先摘旧连接的监听器再引用计数释放。
        if (original.listeners) for (const [target, event, listener] of original.listeners) target.off(event, listener)
        if (original.worker === worker) this.#releaseSharedReference(worker)
        else void this.#releaseWorker(original.worker, id, original.cooperative).catch(() => {})
        if (previous) this.#executions?.invalidateGeneration(id, previous, 'reconnect')
      }
      return structuredClone({ ...publicConnection(stored, connection, this.#layout(this.#rows!).workbenches[id]), passwordWarning })
    } finally { input.password = ''; input.caPem = ''; secret = ''; caPem = ''; testSignal?.removeEventListener('abort', abortTest); if (resourceListener) worker.off('message', resourceListener); this.#tests.delete(worker); if (!retained) { worker.off('error', dropped); worker.off('exit', dropped); worker.off('exit', retire); await this.#releaseWorker(worker, connectionToken) } }
  }
  async remove(id:string):Promise<void> { await this.#closeConnection(id,true) }
  async disconnect(id:string):Promise<void> { await this.#closeConnection(id,false) }

  async #closeConnection(id:string,remove:boolean):Promise<void> {
    const row=this.ensure().get(id)
    if(this.#closed || !row) throw fail('连接不存在。',CONNECTION_ERROR_CODES.session)
    const runtime=this.#record(id)
    if(runtime.closing) throw fail('连接正在关闭。',CONNECTION_ERROR_CODES.busy)
    const candidate=new Map(this.#rows!)
    if(remove) candidate.delete(id)
    else candidate.set(id,{...row,desiredState:'offline'})
    this.commitConnections(candidate, this.#folders, remove)
    runtime.closing=true
    runtime.epoch++
    runtime.recoveryBlocked=true
    this.#clearRevive(id)
    this.#readSlots.cancel(id)
    this.#catalogSlots.cancel(id)
    const entry=this.#entry(id)
    for(const [task,request] of this.#requests.get(id)||[]) if(request.readOnly) task.abort()
    this.#bump()
    try {
      await this.#cancelAttempt(id)
      try { await this.#waitLifecycle(id,remove?'remove':'disconnect') } catch { /* deadline escalates to carrier shutdown */ }
      if(entry) {
        await this.#releaseWorker(entry.worker,id,entry.cooperative)
        if(this.#entry(id)===entry) this.#dropEntry(id,entry,remove?'removed':'disconnect')
      }
      if(remove) this.#executions?.invalidateConnection(id,'removed')
    } finally {runtime.closing=false;this.#bump()}
  }
  async releaseOwner(session: string): Promise<void> {
    for(const tasks of this.#requests.values()) for(const [controller,request] of tasks)
      if(request.owner===session) controller.abort()
    // Accepted connection lifecycles belong to the Host; conversation removal only releases its documents.
    this.#executions?.releaseConversation(session)
  }
  async catalog(id: string, generation: unknown, input: CatalogRequest, signal?: AbortSignal, hooks?: { onDispatched?(): void }): Promise<CatalogResult> {
    return this.request(id, generation, 'catalog', input, signal, undefined, hooks)
  }
  async redisRequest(id: string, generation: unknown, action: 'redis-command' | 'redis-scan' | 'redis-key-suggest' | 'redis-key' | 'redis-metadata', raw: unknown, signal?: AbortSignal, initiator: 'user' | 'ai' = 'user', options?: { queryRevision?: number; record?: boolean; context?: Record<string, string>; owner?: string }): Promise<Record<string, unknown>> {
    const entry = this.#entry(id)
    if (!entry || !getSourceRuntime(entry.connection.dialect).actions.includes(action)) throw fail('请选择有效的 Redis 连接。', CONNECTION_ERROR_CODES.offline)
    const input = raw && typeof raw === 'object' ? raw as ServiceRequest : {}
    let database = input.database === undefined || input.database === '' ? undefined : String(input.database)
    if (database !== undefined) database = assertRedisDatabaseId(database)
    const mode = entry.connection.settings && 'redisMode' in entry.connection.settings ? entry.connection.settings.redisMode : undefined
    assertRedisClusterDatabase(database, mode)
    if (action === 'redis-command') return this.executeText({ owner: options?.owner, connectionId: id, generation, text: input.command, signal, initiator, queryRevision: options?.queryRevision, context: { database: database ?? entry.connection.database } })
    if (initiator === 'ai' && this.getExecutionDocument(id, generation).controller !== 'ai') throw new Error('用户已接管 AI Query，无法继续操作 Redis。')
    const prepared = redisPreparedInput(action, input, database)
    return this.#withReadonly(id, () => this.#dispatch(options?.owner, id, generation, action, prepared, signal), 'manual', signal) as Promise<Record<string, unknown>>
  }
  async executeCatalogTool(owner: string, id: string, generation: unknown, input: CatalogToolInput, signal?: AbortSignal, callId?: string, rootCallId?: string): Promise<Record<string, unknown>> {
    const connection = this.#entry(id)?.connection
    if (!connection || connection.generation !== generation || (!isSqlDataSourceId(connection.dialect))) throw new Error('连接已变化，请刷新。')
    const prepared = prepareCatalogTool(connection as Connection & {dialect: 'mysql' | 'oracle' | 'oceanbase-oracle'}, input)
    let result
    try { result = await runOperation(this.#executions, sqlOperationBinding(owner, connection), { ...prepared.metadata, callId, rootCallId },
      async (workSignal, onDispatched, context) => prepared.read(args => this.catalog(id, generation, args, workSignal, { onDispatched }),
        patch => { if (context.executionId) this.#executions?.annotate(context.executionId, patch) }),
      result => result.conclusion, signal, result => result.status, { classifyInterruption: (error, lifecycle) => classifyOperationFailure(error, lifecycle).status,
        projectCompletion: result => ({ message: result.message, conclusion: result.conclusion }), summarizeFailure: (error, lifecycle, status) => status === 'unknown' ? `目录读取结果未知。${error instanceof Error ? error.message : ''}` : classifyOperationFailure(error, lifecycle).message }) } catch (error) {
      if (error instanceof Error && (error as Error & {executionId?: string}).executionId) error.message = this.#executions?.get((error as Error & {executionId: string}).executionId)?.message || error.message
      throw error
    }
    return { ...result.value, executionId: result.executionId }
  }
  async executeRedisReadTool(owner: string, id: string, generation: unknown, operation: RedisReadTool, input: Record<string, unknown>, signal?: AbortSignal, callId?: string, rootCallId?: string): Promise<Record<string, unknown>> {
    const connection = this.#entry(id)?.connection, document = this.getExecutionDocument(id, generation)
    if (!connection || connection.dialect !== 'redis' || document.controller !== 'ai') throw new Error('Redis 连接或控制权已变化。')
    const prepared = prepareRedisReadOperation(operation, input, document.context, connection)
    const response = await runOperation(this.#executions, sqlOperationBinding(owner, connection), { operation, title: prepared.title, initiator: 'ai', callId, rootCallId, type: 'tool' },
      (workSignal, onDispatched) => this.#withReadonly(id, () => this.#dispatch(owner, id, generation, prepared.action, prepared.input as ServiceRequest, workSignal, undefined, {
        beforeDispatch: () => { const current = this.getExecutionDocument(id, generation); assertDocumentRevision(current, document.revision, 'AI Query 已变化。'); if (current.controller !== 'ai') throw new Error('AI Query 已变化。') }, onDispatched,
      }), 'ai', workSignal) as Promise<Record<string, unknown>>, prepared.summarize, signal, prepared.classifyResult,
      { classifyInterruption: (_error, lifecycle) => lifecycle.aborted ? 'cancelled' : 'failed', summarizeFailure: prepared.summarizeFailure })
    const { executionStatus: _status, ...result } = response
    return result
  }
  async executeText(request: TextExecutionRequest): Promise<Record<string, unknown>> {
    return new TextOperationRunner({
      executions: this.#executions, valid: owner => !this.#closed && (owner === undefined || this.sessionValid(owner)),
      connection: key => this.#entry(key)?.connection,
      document: (key, gen) => this.getExecutionDocument(key, gen),
      acquireRun: key => this.#acquireRun(key), releaseRun: (key, lease) => this.#releaseRun(key, lease),
      send: (owner, key, gen, authorized, workSignal, hooks) => this.#withReadonly(key,
        () => this.#dispatch(owner, key, gen, authorized.action, authorized.input, workSignal,
          authorized.sourceKind === 'sql' ? authorized.authorized as TrustedAuthorization : undefined, hooks),
        authorized.queue, workSignal) as Promise<Record<string, unknown>>,
    }).run(request)
  }
  async request(id: string, generation: unknown, action: ServiceRequestAction, input: ServiceRequest, signal?: AbortSignal, authorized?: TrustedAuthorization, hooks?: { beforeDispatch?(): void; onDispatched?(): void }): Promise<CatalogResult> {
    if (!input || (action === 'catalog' && !['schemas', 'schema', 'tables', 'columns', 'table', 'indexes'].includes(input.kind || ''))) throw new Error('目录请求无效。')
    if (signal?.aborted) throw fail('请求已取消。', CONNECTION_ERROR_CODES.cancelled)
    const run = () => this.#dispatch(undefined, id, generation, action, input, signal, authorized, hooks)
    if ((action === 'query' || action === 'manual-query') && !authorized && !hooks) {
      const entry = this.#entry(id)
      // 手工 SQL 与 AI 共用同一套预检：整批先授权，任一句不合法就整批不派发，避免前半截写入后才发现错误。
      if (entry) await this.#preflightManualDispatch(entry, input)
      return await this.executeText({ owner: undefined, connectionId: id, generation, text: input.sql, signal, initiator: 'user', context: { schema: input.schema ?? (entry ? defaultExecutionSchema(entry.connection) : '') }, options: { sql: { sourceKind: 'sql', entry: action, input: input as Record<string, unknown> } } }) as CatalogResult
    }
    const identifyQueueTimeout = (error: unknown): never => {
      if (error instanceof Error && 'queueMs' in error) Object.assign(error, {connectionId:id, generation})
      throw error
    }
    if (action === 'catalog') {
      const entry = this.#validateDispatch(id, generation, action, input, signal)
      const hit = this.#cachedCatalog(entry, input)
      // 落盘快照只标 stale 交回调用方；刷新由能看到“刷新中/重试”的上层驱动。
      if (hit) return hit.stale ? { ...hit.value, stale: true } : hit.value
      return await this.#withCatalog(id, run, signal, input.background === true).catch(identifyQueueTimeout)
    }
    if (action === 'maintenance') return input.kind==='execute' ? this.#withMaintenance(id, run, signal) : this.#withCatalog(id,async()=>{this.#maintenanceReads.add(id);try{return await run()}finally{this.#maintenanceReads.delete(id)}},signal)
    return this.#withReadonly(id, run, action === 'query' || action === 'table-stats' ? 'ai' : 'manual', signal).catch(identifyQueueTimeout)
  }
  /** 手工 SQL 的唯一业务预检：整批授权、行锁拦截、库归属；#dispatch 只保留代次/能力检查。 */
  async #preflightManualDispatch(entry: Entry, input: ServiceRequest): Promise<void> {
    if (typeof input.sql !== 'string' || !input.sql.trim()) { this.#assertSchemaOwned(entry, input); return }
    await authorizeStatement(entry.connection.dialect, input.sql, typeof input.schema === 'string' && input.schema.trim() ? input.schema : defaultExecutionSchema(entry.connection))
    // 手工 SQL 的行锁会把连接和事务长时间占住；策略层保持“交给数据库”，这里在派发前拦下。
    if (/\bFOR\s+(?:UPDATE|SHARE)\b/i.test(input.sql)) throw new Error('不支持 FOR UPDATE / FOR SHARE 行锁语句。')
    this.#assertSchemaOwned(entry, input)
  }
  #assertSchemaOwned(entry: Entry, input: ServiceRequest): void {
    if (typeof input.schema === 'string' && input.schema.trim() && !connectionOwnsSchema(entry.connection, input.schema)) throw new Error('当前连接无权访问此数据库。')
  }
  #validateDispatch(id: string, generation: unknown, action: string, input: ServiceRequest, signal?: AbortSignal) {
    if (signal?.aborted) throw fail('请求已取消。', CONNECTION_ERROR_CODES.cancelled)
    const entry = this.#entry(id)
    // 载体已摘（无条目/宿主关闭）与排水期（closing）语义不同：前者需重连，后者提示刷新即可。
    if (!entry || this.#closed) throw fail('连接载体已断开，请重试。', CONNECTION_ERROR_CODES.carrierDropped)
    if (this.#record(id).closing) throw fail('连接已变化，请刷新。', CONNECTION_ERROR_CODES.stale)
    if (entry.connection.health === 'offline' || (!entry.connection.live && entry.connection.health !== 'degraded')) throw fail('请先连接数据库。', CONNECTION_ERROR_CODES.offline)
    if (entry.connection.generation !== generation) throw fail('连接已变化，请刷新。', CONNECTION_ERROR_CODES.stale)
    if (!getSourceRuntime(entry.connection.dialect).actions.includes(action)) throw new Error('请求与数据源类型不匹配。')
    if (this.#isChanging(id) && this.#record(id).attempt?.projection.kind !== 'recover') throw fail('连接正在更新，请等待连接保存完成。', CONNECTION_ERROR_CODES.busy)
    // manual-query 已在 request() 的 preflightManualDispatch 做过同一检查；其余入口仍需在这里校验。
    if (action !== 'manual-query') this.#assertSchemaOwned(entry, input)
    return entry
  }
  #rememberSchemas(entry: Entry, input: ServiceRequest, result: CatalogResult): void {
    if (input.kind !== 'schemas' || !Array.isArray(result.items)) return
    const names = result.items.map(catalogSchemaName).filter(Boolean)
    entry.connection = { ...entry.connection, databases: [...new Set([...(entry.connection.databases || []), ...names])] }
  }
  #catalogCacheKey(id:string, generation:unknown, {background: _background, refresh: _refresh, ...input}:ServiceRequest): string {
    return JSON.stringify([id,generation,input])
  }
  /** 只有列表类目录结果落盘；搜索是局部视图，不参与持久缓存。 */
  #persistKey(entry: Entry, input: ServiceRequest): string | undefined {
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
  #cachedCatalog(entry: Entry, input: ServiceRequest): { value: CatalogResult; stale: boolean } | undefined {
    if (input.refresh) return
    const key = this.#catalogCacheKey(entry.connection.id, entry.connection.generation, input)
    const cached = this.#cache.get(key)
    if (cached && Date.now() - cached.time < 60000) {
      this.#cache.delete(key)
      this.#cache.set(key, cached)
      this.#rememberSchemas(entry, input, cached.value)
      return { value: structuredClone(cached.value), stale: cached.stale === true }
    }
    // 内存未命中再看落盘快照：先返回上次的结果，由调用方安排后台刷新。
    const persistKey = this.#persistKey(entry, input)
    const persisted = persistKey ? this.#catalogPersist.get(persistKey) : undefined
    if (!persisted) return
    this.#cache.set(key, { time: Date.now(), value: persisted, stale: true })
    this.#rememberSchemas(entry, input, persisted)
    return { value: structuredClone(persisted), stale: true }
  }
  /** 落盘只保存列表类快照；不可用/被降级的结果不落盘，避免把失败固化成缓存。 */
  #persistCatalog(entry: Entry, input: ServiceRequest, result: CatalogResult): void {
    const persistKey = this.#persistKey(entry, input)
    if (!persistKey || result.status === 'unavailable') return
    this.#catalogPersist.set(persistKey, result, { connectionId: entry.connection.id, kind: input.kind || '', ...(input.schema ? { schema: input.schema } : {}) })
  }
  /** P0 埋点快照：按 action + 通道聚合请求数与耗时；只读诊断，不参与调度。 */
  laneMetrics(): LaneMetric[] { return this.#laneMetrics.snapshot() }
  #readOnlyAction(id:string,action:string,input:ServiceRequest,authorized?:TrustedAuthorization):boolean {
    const entry = this.#entry(id)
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
  #requests = new Map<string,Map<AbortController,{owner?:string;readOnly:boolean}>>()
  async #dispatch(session:string|undefined,id:string,generation:unknown,action:string,input:ServiceRequest,signal?:AbortSignal,authorized?:TrustedAuthorization,hooks?:{beforeDispatch?():void;onDispatched?():void}):Promise<CatalogResult> {
    const controller=new AbortController()
    let tasks=this.#requests.get(id)
    if(!tasks){tasks=new Map();this.#requests.set(id,tasks)}
    tasks.set(controller,{owner:session,readOnly:this.#readOnlyAction(id,action,input,authorized)})
    try {
      return await this.#dispatchRequest(session,id,generation,action,input,anySignal([signal,controller.signal]),authorized,hooks)
    } finally {
      tasks.delete(controller)
      if(!tasks.size)this.#requests.delete(id)
    }
  }
  async #dispatchRequest(session: string|undefined, id: string, generation: unknown, action: string, input: ServiceRequest, signal?: AbortSignal, authorized?: TrustedAuthorization, hooks?: { beforeDispatch?(): void; onDispatched?(): void }): Promise<CatalogResult> {
    const entry = this.#validateDispatch(id, generation, action, input, signal)
    entry.touched = Date.now()
    const key = this.#catalogCacheKey(id, generation, input)
    if (action === 'catalog' && input.refresh) this.#dropCache(id, typeof generation === 'string' ? generation : undefined, input)
    const cached = action === 'catalog' ? this.#cachedCatalog(entry, input)?.value : undefined
    if (cached) return cached
    const requestId = randomUUID()
    const channel = workerChannel(action, input)
    const startedAt = performance.now()
    const idleMs = this.#idleGap(entry.worker)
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
      this.#laneMetrics.record({ action, channel, ms: endedAt - startedAt, queueMs: (dispatchedAt ?? endedAt) - startedAt, failed,
        ...(failed ? { code } : {}),
        bytes: resultBytes(this.#laneMetrics.tracing, value), idleMs, connection: id, worker: entry.worker.threadId, inflight, depth })
      this.#markIdle(entry.worker)
    }
    const oracleBudget=entry.connection.dialect==='oracle'?this.oracleResourceBudget.begin(entry.worker,requestId,action,input):undefined
    this.#busyAdd(entry)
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
    this.#inflight += 1
    inflight = this.#inflight
    depth = this.#requests.get(id)?.size ?? 0
    try {
      const result = await workerExchange<CatalogResult>(entry.worker,requestId,hostDeadlineFor(action),signal, settle => {
        const readOnly = this.#readOnlyAction(id, action, input, authorized)
        const finish = (error?: Error, value?: CatalogResult) => {
          recordLane(!!error, value, error)
          if(cleanup) {if(error)Object.assign(error,{cleanup});else if(value)Object.defineProperty(value,'cleanup',{value:cleanup})}
          settle(error ? preserveReceipt(error) : undefined,value)
        }
        const terminateWorker = (text: string) => {
          if (progress && (this.#entry(id) === entry || (entry.unexpectedlyClosed && !this.#hasEntry(id))) && (session === undefined || this.sessionValid(session))) finish(undefined, { ...progress, status: 'unknown', message: text, collectedAt: new Date().toISOString(), source: '插件已接收的 DDL 逐步执行回执' })
          else finish(new Error(text))
          if (this.#entry(id) === entry) { this.#dropEntry(id, entry, 'closed') }
          void this.#releaseWorker(entry.worker, id, false).catch(() => {})
        }
        let cleanup: Promise<void> | undefined
        const quarantineCancellation = () => cleanup ||= this.#quarantineRequest(entry, requestId)
        const cancel = () => {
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
        const message = (reply: { requestId?: string; error?: string; code?: string; errno?: unknown; sqlState?: unknown; vendorCode?: unknown; stage?: string; result?: CatalogResult; progress?: Record<string, unknown>; sqlProgress?: Record<string, unknown>; effect?: string; phase?: string; category?: string; connectionCategory?: string; databaseCode?: string; steps?: unknown; batch?: unknown; cancelled?: boolean; resources?:import('../shared/worker-protocol.ts').ResourceRef[]; cleanupPending?:boolean; cleanup?:import('../shared/worker-protocol.ts').CleanupResult }) => {
          if(reply.cleanup)return
          if(reply.cleanupPending)quarantineCancellation()
          if (this.#entry(id) !== entry || entry.connection.generation !== generation || (session !== undefined && !this.sessionValid(session))) finish(fail('连接已变化，已丢弃迟到结果。', CONNECTION_ERROR_CODES.stale))
          else if (reply.resources?.some(ref=>(entry.resourceEpochs?.get(ref.id) || entry.connection.resources?.find(item=>item.id===ref.id)?.epoch || 0)>ref.epoch)) finish(fail('资源已变化，已丢弃迟到结果。',CONNECTION_ERROR_CODES.resourceEpoch))
          else if ('resourceId' in reply && typeof reply.resourceId === 'string' && 'resourceEpoch' in reply && typeof reply.resourceEpoch === 'number' && (entry.resourceEpochs?.get(reply.resourceId) || entry.connection.resources?.find(item => item.id === reply.resourceId)?.epoch || 0) > reply.resourceEpoch) finish(fail('资源已变化，已丢弃迟到结果。', CONNECTION_ERROR_CODES.resourceEpoch))
          else if (reply.progress || reply.sqlProgress) { progress = reply.progress || reply.sqlProgress; return }
          else if (!reply.error && (reply.cancelled || signal?.aborted)) finish(redisUnknownOnInterrupt ? new Error('Redis 操作已取消，执行结果未知，请核验。') : fail('读取已取消。', CONNECTION_ERROR_CODES.cancelled))
          else if (reply.error) finish(Object.assign(workerError(reply.error, reply.code), { stage: reply.stage, ...(reply.stage === 'execution' ? {connectionId:id,generation} : {}), effect: reply.effect, phase: reply.phase, category: reply.category || reply.connectionCategory, connectionCategory: reply.connectionCategory, databaseCode: reply.databaseCode, errno: reply.errno, sqlState: reply.sqlState, vendorCode: reply.vendorCode, steps: reply.steps, batch: reply.batch }))
          else if (reply.result === undefined) finish(Object.assign(new Error('缺少有效执行回执，结果未知。'), { effect: 'unknown', phase: 'receipt' }))
          else finish(undefined, reply.result)
        }
        const timeout = () => {
          // 同 cancel：只读且请求级资源不预隔离，等 worker 回执决定是否补隔离。
          const pending = sharedRedisRead || isRequestScopedReadOnly(action, input, readOnly) ? undefined : quarantineCancellation()
          const deadline = hostDeadlineFor(action)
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
          // readOnly 透传给 worker 侧失败域分级（单一事实源 #readOnlyAction），老协议 worker 忽略该字段。
          entry.worker.postMessage({ requestId, action, channel, connectionId: id, policy:{environment:entry.connection.environment,configRevision:entry.connection.configRevision || 1}, deadline:Date.now()+hostDeadlineFor(action), input: { ...input, connectionId: id }, ...(oracleBudget?{retainValues:oracleBudget.retention}:{}), lane: input.lane === 'manual' ? 'manual' : 'query', ...(authorized ? { authorized } : {}), readOnly })
          hooks?.onDispatched?.()
        } catch (error) { finish(error as Error) }
        }
        return {message,exit:exited,abort:cancel,timeout,send}
      }).catch(error => {
        if ((error as {code?:string}).code === 'PROTOCOL_INVALID') {
          Object.assign(error, {cleanup:this.#quarantineRequest(entry,requestId)})
          try {entry.worker.postMessage({cancel:true,requestId,connectionId:id})} catch { /* lifecycle listener handles loss */ }
        }
        oracleBudget?.finish({batch:(error as {batch?:unknown}).batch})
        throw preserveReceipt(error)
      })
      oracleBudget?.finish(result)
      if (action === 'catalog' && this.#cache.size >= 64) {
        const counts = new Map<string,number>();for(const cachedKey of this.#cache.keys()){const connectionId=JSON.parse(cachedKey)[0];counts.set(connectionId,(counts.get(connectionId)||0)+1)}
        const largest=[...counts].sort((a,b)=>b[1]-a[1])[0]?.[0]
        const victim=[...this.#cache.keys()].find(cachedKey=>JSON.parse(cachedKey)[0]===largest);if(victim)this.#cache.delete(victim)
      }
      if (action === 'catalog') this.#cache.set(key, { time: Date.now(), value: result })
      if (action === 'catalog') this.#rememberSchemas(entry, input, result)
      if (action === 'catalog') this.#persistCatalog(entry, input, result)
      if (action === 'maintenance') {
        if(input.kind === 'execute'){this.#dropCache(id,undefined,input);this.#catalogPersist.drop({connectionId:id})}
        const executionId = typeof input.executionId === 'string' ? input.executionId : ''
        if (executionId && input.kind === 'execute') this.#executions?.observeMaintenance(executionId, { status: typeof result.status === 'string' ? result.status : undefined, message: typeof result.message === 'string' ? result.message : undefined })
      }
      if (entry.connection.health === 'ready') {
        this.#markStable(id)
        this.#clearRevive(id)
      }
      if(action === 'catalog'){const copy=structuredClone(result);if((result as {cleanup?:Promise<void>}).cleanup)Object.defineProperty(copy,'cleanup',{value:(result as {cleanup?:Promise<void>}).cleanup});return copy};return result
    } finally { this.#inflight = Math.max(0, this.#inflight - 1); oracleBudget?.close();this.#busyDone(entry) }
  }
  #quarantineRequest(entry: Entry, requestId: string): Promise<void> {
    let owned=this.#cleanups.get(entry.worker);if(!owned){owned=new Map();this.#cleanups.set(entry.worker,owned)}
    if(owned.has(requestId))return owned.get(requestId)!
    entry.cancelling = (entry.cancelling || 0) + 1
    this.#busyAdd(entry)
    const promise = new Promise<void>(resolve => {
      let cleared = false
      const clear = () => { if (cleared) return; cleared = true; clearTimeout(timer); entry.worker.off('message', receipt); entry.worker.off('exit', clear); entry.worker.off('error', stopCarrier); owned!.delete(requestId); entry.cancelling = Math.max(0, (entry.cancelling || 0) - 1); this.#busyDone(entry); resolve(); this.#readSlots.drain(); this.#catalogSlots.drain() }
      const receipt = (reply: unknown) => { if (workerReplyHeaderValid(reply) && reply.requestId === requestId && !reply.progress && !reply.sqlProgress && !reply.cleanupPending && (!reply.cleanup || reply.cleanup.status === 'released')) clear() }
      const stopCarrier = () => { if (this.#entry(entry.connection.id) === entry) this.#dropEntry(entry.connection.id, entry, 'closed', 'resource-cleanup-timeout'); void this.#releaseWorker(entry.worker, entry.connection.id, false).then(clear,()=>{}) }
      const timer = setTimeout(stopCarrier, RESOURCE_CLEANUP_GRACE_MS)
      timer.unref()
      entry.worker.on('message', receipt); entry.worker.once('exit', clear); entry.worker.once('error', stopCarrier)
    });owned.set(requestId,promise);return promise
  }
  #applyResource(entry: Entry, resource: import('../shared/worker-protocol.ts').ResourceState): void {
    const previous = entry.connection.resources || []
    const old = previous.find(item => item.id === resource.id)
    const epochs=entry.resourceEpochs ??= new Map()
    if ((old && old.epoch > resource.epoch) || resource.epoch < (epochs.get(resource.id) ?? -1) || (resource.epoch===epochs.get(resource.id)&&!old)) return
    epochs.set(resource.id,resource.epoch)
    const resources = [...previous.filter(item => item.id !== resource.id), ...(resource.state === 'retired' ? [] : [resource])]
    const damaged = resources.filter(item => item.state !== 'ready')
    const runtime=this.#record(entry.connection.id)
    if (resource.state === 'degraded' || resource.state === 'offline') runtime.recentFault = {
      stage:'resource', resource:resource.id, resourceEpoch:resource.epoch, generation:entry.connection.generation,
      reason:connectionFailure({category:resource.category}), at:Date.now(),
    }
    if(resource.state==='ready'||resource.state==='retired'||resource.category!=='network')runtime.resourceRetries.delete(resource.id)
    else if(!runtime.resourceRetries.has(resource.id)||runtime.resourceRetries.get(resource.id)!.epoch!==resource.epoch){const attempts=runtime.resourceBackoff.get(resource.id)??0;runtime.resourceBackoff.set(resource.id,attempts+1);runtime.resourceRetries.set(resource.id,{epoch:resource.epoch,attempts,next:Date.now()+recoveryDelay(attempts)});this.#clearRevive(entry.connection.id)}
    entry.connection = { ...entry.connection, resources, live: true, health: damaged.length ? 'degraded' : 'ready' }
    this.#bump()
    // revive 灵敏度分级：请求级资源（query:*）的 network 抖动不触发全局重建，
    // 由上方 resourceRetries/backoff 机制推进 epoch，下次请求自然重建；连接级资源维持 revive。
    if (damaged.some(item => item.category === 'network' && !isRequestScopedResource(item.id))) this.#scheduleRevive(entry.connection.id)
    else if (!damaged.length) { this.#markStable(entry.connection.id); this.#clearRevive(entry.connection.id) }
  }
  #applyHealth(entry: Entry, health: Connection['health'], category?: ConnectionFailureCategory, fromRequest = false): void {
    const id = entry.connection.id, runtime = this.#record(id)
    if (!health || runtime.entry !== entry || this.#rows?.get(id)?.desiredState !== 'online') return
    // A successful query is not proof that the catalog/control transport recovered.
    if (health === 'ready' && fromRequest && entry.connection.health !== 'ready') return
    if (category === 'authentication' || category === 'configuration') { runtime.recoveryBlocked = true; this.#clearRevive(id) }
    if (entry.connection.health !== health) { entry.connection = { ...entry.connection, health, live: health === 'ready' || health === 'degraded' }; this.#bump() }
    if (health === 'ready') { this.#clearRevive(id); this.#markStable(id) }
    else if (!runtime.recoveryBlocked && (health === 'degraded' || health === 'offline')) this.#scheduleRevive(id)
  }
  #clearRevive(id: string): void { if (this.connectionRuntime.clearRetry(id)) this.#bump() }
  /** Backoff restarts only after the connection has stayed fully ready for STABLE_RECOVERY_MS; a connect that drops at once keeps growing the delay. */
  #markStable(id: string): void {
    const runtime = this.#record(id)
    if (runtime.stableTimer) return
    runtime.stableTimer = setTimeout(() => {
      runtime.stableTimer = undefined
      runtime.retryAttempts = 0
      runtime.resourceBackoff.clear()
    }, STABLE_RECOVERY_MS)
    runtime.stableTimer.unref()
  }
  #clearStable(id: string): void {
    const runtime = this.#record(id)
    if (runtime.stableTimer) clearTimeout(runtime.stableTimer)
    runtime.stableTimer = undefined
  }
  #scheduleRevive(id: string): void {
    this.#clearStable(id)
    const runtime = this.#record(id), row = this.#rows?.get(id)
    if (this.#closed || !row || row.desiredState !== 'online' || !runtime.everReady || runtime.recoveryPaused || runtime.closing || runtime.recoveryBlocked || runtime.timer || this.#isChanging(id) || runtime.entry?.connection.health === 'ready') return
    if (!runtime.entry && !canReuseSavedLogin({ dialect: row.settings.dialect, hasPassword: !!row.protectedPassword })) {
      if (runtime.attempt) { runtime.attempt.projection.category = 'authentication'; runtime.attempt.projection.message = '连接已关闭，请重新输入密码连接。'; this.#bump() }
      runtime.recoveryBlocked = true
      return
    }
    if (runtime.entry?.connection.resources && !runtime.entry.connection.resources.some(item => item.state !== 'ready' && item.category === 'network')) {this.#clearRevive(id); return}
    const retryTimes=[...runtime.resourceRetries.values()].map(item=>item.next)
    const delay = runtime.entry?.connection.resources && retryTimes.length ? Math.max(0,Math.min(...retryTimes)-Date.now()) : recoveryDelay(runtime.retryAttempts)
    if (runtime.attempt) runtime.attempt.projection.nextRetryAt = Date.now() + delay
    runtime.timer = setTimeout(() => { runtime.timer = undefined; this.#runRevive(id) }, delay)
    runtime.timer.unref(); this.#bump()
  }
  #runRevive(id: string): void {
    const runtime = this.#record(id), row = this.#rows?.get(id)
    if (this.#closed || !row || row.desiredState !== 'online' || runtime.recoveryPaused || runtime.closing || runtime.recoveryBlocked || this.#isChanging(id)) return
    if (!runtime.entry?.connection.resources && (runtime.entry?.busy || this.#maintaining.has(id) || this.#readSlots.active(id) || this.#catalogSlots.active(id))) { this.#scheduleRevive(id); return }
    if (runtime.entry?.cancelling && runtime.attempt?.projection.kind === 'recover') {this.#scheduleRevive(id);return}
    runtime.retryAttempts++
    if(runtime.entry?.connection.resources){runtime.recoveryResources=[...runtime.resourceRetries].filter(([,retry])=>retry.next<=Date.now()).map(([resource,retry])=>{retry.attempts++;retry.next=Date.now()+recoveryDelay(retry.attempts);return resource});if(!runtime.recoveryResources.length){this.#scheduleRevive(id);return}}
    try { this.#beginConnection({ ...row.settings, password: '', useSavedPassword: true, rememberPassword: true }, randomUUID(), id, 'recover') }
    catch (error) { runtime.recoveryBlocked = ['authentication','configuration'].includes(connectionFailure(error)); this.#scheduleRevive(id) }
  }
  async #rpc(entry: Entry, action: string, input: Record<string, unknown>, timeout: number, signal?: AbortSignal): Promise<CatalogResult & ConnectionTest & { health?: string; databaseKeyCounts?: Record<string, number> }> {
    const requestId = randomUUID()
    const channel = workerChannel(action, input)
    const startedAt = performance.now()
    const idleMs = this.#idleGap(entry.worker)
    let dispatchedAt: number | undefined
    this.#inflight += 1
    const inflight = this.#inflight
    const depth = this.#requests.get(entry.connection.id)?.size ?? 0
    const record = (failed: boolean, value?: unknown, error?: unknown) => {
      const endedAt = performance.now()
      const code = (error as { code?: unknown })?.code
      this.#laneMetrics.record({ action, channel, ms: endedAt - startedAt, queueMs: (dispatchedAt ?? endedAt) - startedAt, failed,
        ...(failed ? { code: typeof code === 'string' ? code : (error as Error)?.name } : {}),
        bytes: resultBytes(this.#laneMetrics.tracing, value), idleMs, connection: entry.connection.id, worker: entry.worker.threadId, inflight, depth })
    }
    this.#busyAdd(entry)
    try {
      const result = await workerExchange<CatalogResult & ConnectionTest & {health?:string;databaseKeyCounts?:Record<string,number>}>(entry.worker,requestId,timeout,signal,finish=>({
        exit:()=>finish(fail('连接已关闭。',CONNECTION_ERROR_CODES.closed)),
        message:reply=>{
          if(reply.cleanup)return
          if (this.#entry(entry.connection.id) !== entry || signal?.aborted) { finish(fail('连接载体已断开，请重试。', CONNECTION_ERROR_CODES.carrierDropped)); return }
          if(reply.health && !reply.resourceId)this.#applyHealth(entry,reply.health === 'closed' ? 'offline' : reply.health,
            reply.connectionCategory || reply.category ? connectionFailure({ category: reply.connectionCategory || reply.category }) : undefined)
          const cleanup=reply.cleanupPending?this.#quarantineRequest(entry,requestId):undefined
          if(reply.error)finish(Object.assign(workerError(reply.error,reply.code),{category:reply.connectionCategory || reply.category || connectionFailure(reply.error),...(cleanup?{cleanup}:{})}))
          else{if(cleanup && reply.result && typeof reply.result==='object')Object.defineProperty(reply.result,'cleanup',{value:cleanup});finish(undefined,reply.result)}
        },
        timeout:()=>{const cleanup=this.#quarantineRequest(entry,requestId);entry.worker.postMessage({cancel:true,requestId,connectionId:entry.connection.id});finish(Object.assign(fail(connectTimeoutMessage(false),CONNECTION_ERROR_CODES.timeout),{cleanup}))},
        abort:()=>{
          const error=fail('连接操作已取消。',CONNECTION_ERROR_CODES.cancelled)
          if(this.#record(entry.connection.id).recoveryPaused){finish(error);return}
          const cleanup=this.#quarantineRequest(entry,requestId)
          entry.worker.postMessage({cancel:true,requestId,connectionId:entry.connection.id})
          finish(Object.assign(error,{cleanup}))
        },
        send:()=>{ dispatchedAt = performance.now(); entry.worker.postMessage({requestId,action,channel,connectionId:entry.connection.id,input:{...input,resources:this.#record(entry.connection.id).attempt?.projection.kind==='recover' ? this.#record(entry.connection.id).recoveryResources : entry.connection.resources?.filter(item=>item.state!=='ready' && item.category==='network').map(item=>item.id)}}) },
      }))
      record(false, result)
      return result
    } catch (error) {
      record(true, undefined, error)
      throw error
    } finally { this.#markIdle(entry.worker); this.#busyDone(entry); this.#inflight = Math.max(0, this.#inflight - 1) }
  }
  async #recover(id: string, attempt?: ConnectionAttempt, epoch?: number): Promise<Connection> {
    const entry = this.#entry(id)
    const stored = this.#rows!.get(id)
    if (!entry || !stored) throw fail('连接不存在或当前对话已失效。', CONNECTION_ERROR_CODES.offline)
    if (attempt) { attempt.worker = entry.worker; this.#assertAttempt(id, attempt, epoch!) }
    try {
      const result = await this.#rpc(entry, 'revive', {}, HOST_TIMEOUTS.connect, attempt?.controller.signal)
      await (result as {cleanup?:Promise<void>}).cleanup
      if(this.#entry(id)!==entry || entry.unexpectedlyClosed)throw fail('恢复期间连接已关闭。',CONNECTION_ERROR_CODES.closed)
      if (attempt) this.#assertAttempt(id, attempt, epoch!)
      entry.connection = {
        ...entry.connection,
        live: true,
        health: entry.connection.resources?.some(item => item.state !== 'ready') ? 'degraded' : 'ready',
        version: result.version || entry.connection.version,
        database: result.database || entry.connection.database,
        ...(result.databaseKeyCounts ? { databaseKeyCounts: result.databaseKeyCounts } : {}),
      }
      this.#markStable(id)
      this.#clearRevive(id)
      this.#bump()
      return structuredClone(publicConnection(stored, entry.connection, this.#layout(this.#rows!).workbenches[id]))
    } catch (error) {
      if (!attempt?.controller.signal.aborted && this.#entry(id)===entry) entry.connection = { ...entry.connection, live: !!entry.connection.resources, health: entry.connection.resources ? 'degraded' : 'offline' }
      this.#clearRevive(id)
      this.#bump()
      throw error
    }
  }
  #carriers = new Map<Worker,boolean>()
  #shutdowns = new WeakMap<Worker,Promise<void>>()
  #workerReleases = new WeakMap<Worker,Map<string,Promise<void>>>()
  #releaseSharedReference(worker: Worker): void {
    const key = [...this.#sharedWorkers].find(([, shared]) => shared.worker === worker)?.[0]
    const shared = key === undefined ? undefined : this.#sharedWorkers.get(key)
    if (shared) shared.refs = Math.max(0, shared.refs - 1)
    if (shared?.refs === 0) {
      this.#sharedWorkers.delete(key!)
      void this.#shutdown(worker).catch(() => {})
    }
  }
  /** 按连接释放载体：轻源共享 worker 走引用计数（末位销毁线程），独占 worker 原样关闭。 */
  async #releaseWorker(worker: Worker, connectionId: string, cooperative?: boolean): Promise<void> {
    let releases = this.#workerReleases.get(worker)
    if (!releases) { releases = new Map(); this.#workerReleases.set(worker, releases) }
    const existing = releases.get(connectionId)
    if (existing) return existing
    const task = (async () => {
      let sharedKey: string | undefined
      for (const [key, shared] of this.#sharedWorkers) if (shared.worker === worker) { sharedKey = key; break }
      if (sharedKey === undefined) { await this.#shutdown(worker, cooperative); return }
      const shared = this.#sharedWorkers.get(sharedKey)!
      shared.refs = Math.max(0, shared.refs - 1)
      if (shared.refs > 0 && !this.#closed) {
        // 还有其他连接在用：只发桶级协作关闭，线程保留复用。
        worker.postMessage({ requestId: `release-${connectionId}`, action: 'shutdown', connectionId })
        return
      }
      this.#sharedWorkers.delete(sharedKey)
      await this.#shutdown(worker, cooperative ?? this.#carriers.get(worker))
    })()
    releases.set(connectionId, task)
    task.catch(() => { if (releases!.get(connectionId) === task) releases!.delete(connectionId) })
    return task
  }
  #shutdown(worker:Worker, cooperative = this.#carriers.get(worker)):Promise<void> {
    const existing=this.#shutdowns.get(worker)
    if(existing)return existing
    const task=Promise.resolve().then(async()=>{
      try {
        if(cooperative){const requestId=randomUUID();await workerExchange(worker,requestId,RESOURCE_CLEANUP_GRACE_MS,undefined,finish=>({message:reply=>{if(reply.result)finish(undefined,reply.result)},exit:()=>finish(),timeout:()=>finish(new Error('资源关闭未完成。')),send:()=>worker.postMessage({requestId,action:'shutdown'})}))}
      } finally {await worker.terminate()}
    }).finally(()=>{this.#carriers.delete(worker)})
    this.#shutdowns.set(worker,task)
    // 关闭失败（协作关闭超时等）不留在缓存里：否则后续调用会反复拿到已 reject 的 Promise，
    // 再叠加一处未接 catch 的调用就会升级为宿主进程的未处理 rejection。
    task.catch(()=>{ if(this.#shutdowns.get(worker)===task) this.#shutdowns.delete(worker) })
    return task
  }
  #disposeTask?: Promise<void>
  dispose(): Promise<void> { return this.#disposeTask ??= this.#dispose() }
  async #dispose(): Promise<void> {
    this.#closed = true
    this.#catalogPersist.dispose()
    for(const tasks of this.#requests.values()) for(const [task,request] of tasks) if(request.readOnly) task.abort()
    this.#connectSlots.close(); this.#readSlots.close(); this.#catalogSlots.close()
    const workers = new Set<Worker>(this.#carriers.keys())
    for (const [id, runtime] of this.#runtime) {
      this.#clearRevive(id)
      this.#clearStable(id)
      runtime.attempt?.controller.abort()
      if (runtime.entry) workers.add(runtime.entry.worker)
      if (runtime.attempt?.worker) workers.add(runtime.attempt.worker)
    }
    for (const [worker, test] of this.#tests) { test.controller.abort(); workers.add(worker) }
    await Promise.allSettled([...workers].map(async worker=>{
      const active=[...this.#runtime.entries()].find(([,runtime])=>runtime.entry?.worker===worker)
      if(active) {
        const [id,runtime]=active
        runtime.closing=true
        try { await this.#waitLifecycle(id,'disconnect') } catch { /* bounded drain */ }
      }
      await this.#shutdown(worker)
    }))
    await Promise.allSettled([...this.#runtime.values()].flatMap(runtime => runtime.attempt ? [runtime.attempt.promise] : []))
    await this.#warmWorkers.dispose()
    this.connectionRuntime.clear(); this.#tests.clear(); this.#cache.clear(); this.#rows = undefined
    await this.#executions?.dispose()
  }
}
