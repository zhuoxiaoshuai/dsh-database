import { isSqlDataSourceId } from '../shared/data-sources/registry.ts'
import { randomUUID } from 'node:crypto'
import { existsSync, copyFileSync } from 'node:fs'
import { join } from 'node:path'
import { atomicWriteFileAsync, atomicWriteFileSync, readJsonFileSync } from './json-file.ts'
import { databaseWorkspaceRoot } from './dsh-home.ts'
import type { Result } from '../shared/workbench.ts'
import type { ExecutionResultEnvelope } from '../shared/execution-result.ts'
import {
  canTransition, clipSql, clipResultPreview, clipNarrative, EXECUTION_REASON_MAX, EXECUTION_TITLE_MAX, executionInitiator, inferExecutionType, isTerminalStatus, isUserVisibleQueryType, publicExecution, summarizeParams,
  type ExecutionReceipt, type ExecutionEventKind, type ExecutionRecord, type ExecutionStatus, type ExecutionType, type WorkbenchEvent, type DocumentExecutionIdentity,
} from '../shared/execution.ts'

const CONVERSATION_CAP = 100
const GLOBAL_CAP = 2000
const FILE_BUDGET = 2 * 1024 * 1024

/** A running request may already be at the database, so its result is unknown rather than cancelled. */
const interruptedStatus = (record: ExecutionRecord): 'unknown' | 'cancelled' => record.status === 'running' ? 'unknown' : 'cancelled'

export class ExecutionStore {
  #records = new Map<string, ExecutionRecord>()
  #results = new Map<string, Result>()
  #nativeResults = new Map<string, ExecutionResultEnvelope>()
  /** 结果字节数缓存：按对象引用判定失效，避免每个事件对全部结果重复 JSON.stringify。 */
  #resultBytes = new Map<string, { result: unknown; native: unknown; bytes: number }>()
  #controllers = new Map<string, AbortController>()
  #waiters = new Map<() => void, string>()
  #clock = new Map<string, number>()
  #eventLog = new Map<string, { seq: number; event: WorkbenchEvent }[]>()
  #liveOwners = new Set<string>()
  /** Released execution ids never accept late worker results or metadata mutations. */
  #releasedExecutions = new Set<string>()
  #path: string
  #closed = false
  readonly #persistMode: 'sync' | 'async'
  /** 异步写链：同刻至多一个写在飞；写前取 #lastText（最新快照），中间态合并不落盘 */
  #flushChain: Promise<void> = Promise.resolve()
  #flushScheduled = false
  #lastText = ''
  #retryTimer?: ReturnType<typeof setTimeout>
  #retryAttempt = 0
  #writing = false
  #manualRetry?: Promise<{ saved: boolean }>
  storageDegraded = false
  get persistenceRetrying(): boolean { return !!this.#retryTimer || !!this.#manualRetry || this.#flushScheduled || this.#writing }

  /** Retries only the latest authoritative memory snapshot, through the original write chain. */
  retryPersistence(): Promise<{ saved: boolean }> {
    if (this.#closed) return Promise.reject(new Error('插件已释放。'))
    if (this.#manualRetry) return this.#manualRetry
    if (this.#retryTimer) clearTimeout(this.#retryTimer)
    this.#retryTimer = undefined; this.#retryAttempt = 0
    this.#lastText = this.#serialize()
    const task = this.#flushChain.then(async () => {
      do { await this.#flushAsync() } while (this.#lastText && !this.storageDegraded)
      return { saved: !this.storageDegraded && !this.#lastText }
    })
    this.#flushChain = task.then(() => {})
    this.#manualRetry = task
    void task.finally(() => { if (this.#manualRetry === task) this.#manualRetry = undefined; this.#notify() }).catch(() => {})
    return task
  }

  constructor(directory?: string, persistMode: 'sync' | 'async' = 'sync') {
    const root = databaseWorkspaceRoot(directory)
    this.#path = join(root, 'ai-executions.json')
    this.#persistMode = persistMode
    this.#load()
  }

  create(input: {
    conversationId?: string
    taskId?: string
    callId?: string
    rootCallId?: string
    connectionId?: string
    generation?: string
    connectionName?: string
    dialect?: string
    environment?: string
    schema?: string
    operation: string
    tables?: string[]
    columns?: string[]
    sql?: string
    params?: unknown
    draft?: Record<string, unknown>
    initiator?: 'ai' | 'user'
    title?: string
    reason?: string
    conclusion?: string
    type?: ExecutionType
    queryRevision?: number
    executedSql?: string
    documentText?: string
    context?: Record<string, string>
    identity?: DocumentExecutionIdentity
    historyVisible?: boolean
  }): ExecutionRecord {
    if (this.#closed) throw new Error('插件已释放。')
    if (input.operation === 'knowledge_sql_execute' && [...this.#records.values()].some(record => input.callId && record.operation === input.operation
      && record.callId === input.callId && record.connectionId === input.connectionId && record.generation === input.generation)) {
      throw new Error('此执行请求已经受理，请读取原执行回执。')
    }
    const now = new Date().toISOString()
    if (input.conversationId) this.#liveOwners.add(input.conversationId)
    const record: ExecutionRecord = {
      executionId: randomUUID(),
      // 只有 AI 执行携带会话归属；人工执行不写这个键，落盘与回读同形。
      ...(input.conversationId ? { conversationId: input.conversationId } : {}),
      ...(input.taskId ? { taskId: input.taskId } : {}),
      callId: typeof input.callId === 'string' ? input.callId : '',
      rootCallId: typeof input.rootCallId === 'string' ? input.rootCallId : (typeof input.callId === 'string' ? input.callId : ''),
      connectionId: input.connectionId,
      generation: input.generation,
      connectionName: input.connectionName,
      dialect: input.dialect,
      environment: input.environment,
      schema: input.schema,
      operation: input.operation,
      tables: (input.tables || []).slice(0, 32),
      columns: input.columns,
      status: 'preparing',
      createdAt: now,
      updatedAt: now,
      sql: clipSql(input.sql),
      paramSummary: summarizeParams(input.params),
      resultPersisted: false,
      events: [{ kind: 'created', at: now, elapsedMs: 0 }],
      draft: input.draft,
      // 写入侧统一给出主体，避免出现无法区分执行来源的记录。
      initiator: executionInitiator({ initiator: input.initiator, operation: input.operation }),
      title: clipNarrative(input.title, EXECUTION_TITLE_MAX),
      reason: clipNarrative(input.reason, EXECUTION_REASON_MAX),
      conclusion: clipNarrative(input.conclusion, 200),
      type: input.type || inferExecutionType(input.operation),
      queryRevision: input.queryRevision,
      executedSql: clipSql(input.executedSql || input.sql),
      // 身份匹配使用权威全文；预览预算由序列化层负责，不能截断匹配键。
      documentText: input.identity?.documentText ?? input.documentText,
      context: input.context ? { ...input.context } : undefined,
      identity: input.identity ? { ...input.identity, context: { ...input.identity.context } } : undefined,
      historyVisible: input.historyVisible === true,
      revision: 1,
    }
    this.#records.set(record.executionId, record)
    this.#trim()
    try { this.#persist() } catch (error) { this.#records.delete(record.executionId); throw error }
    this.#notifyConversation(record.conversationId)
    return this.get(record.executionId)!
  }

  attachAbort(executionId: string, controller: AbortController): void {
    if (this.#releasedExecutions.has(executionId)) return
    this.#controllers.set(executionId, controller)
  }

  releaseAbort(executionId: string, controller: AbortController): void {
    if (this.#controllers.get(executionId) === controller) {
      this.#controllers.delete(executionId)
      const record = this.#records.get(executionId)
      this.#retain()
      this.#persist()
      if (record) this.#notifyConversation(record.conversationId)
    }
  }

  all(): ExecutionRecord[] {
    return [...this.#records.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map(row => publicExecution(row))
  }
  /** Snapshot 热路径：一次遍历建索引，之后逐连接只看自己的记录，不再排序/克隆全表。 */
  recordsByConnection(): Map<string, ExecutionRecord[]> {
    const grouped = new Map<string, ExecutionRecord[]>()
    for (const row of this.#records.values()) {
      const connectionId = row.connectionId
      if (!connectionId) continue
      const list = grouped.get(connectionId)
      if (list) list.push(row)
      else grouped.set(connectionId, [row])
    }
    return grouped
  }
  recordsFor(connectionId: string): ExecutionRecord[] {
    const rows: ExecutionRecord[] = []
    for (const row of this.#records.values()) if (row.connectionId === connectionId) rows.push(row)
    return rows
  }
  list(conversationId: string, taskId?: string): ExecutionRecord[] {
    return [...this.#records.values()]
      .filter(row => (row.conversationId === conversationId || row.conversationId === undefined) && (!taskId || row.taskId === taskId))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map(row => publicExecution(row))
  }

  /** 该会话的执行 id：删记录前先取，用来定位 `.dsh/database-results` 下的结果文件。 */
  executionIds(conversationId: string): string[] {
    return [...this.#records.values()].filter(row => row.conversationId === conversationId).map(row => row.executionId)
  }
  get(executionId: string, includeResult = false): ExecutionReceipt | undefined {
    const record = this.#records.get(executionId)
    if (!record) return undefined
    const result = includeResult ? this.#results.get(executionId) || record.resultPreview : undefined
    const resultEnvelope: ExecutionResultEnvelope | undefined = includeResult ? this.#nativeResults.get(executionId)
      || (result && (isSqlDataSourceId(record.dialect)) ? { sourceId: record.dialect, kind: 'grid', status: record.status,
        elapsedMs: result.elapsedMs, truncated: result.truncated, payload: result } : undefined) : undefined
    return { ...publicExecution({ ...record, resultPersisted: !!(result || record.resultPreview) }, result), receiptPending: this.#controllers.has(executionId), ...(includeResult ? { resultMissing: !result && !resultEnvelope } : {}), ...(resultEnvelope ? { resultEnvelope: structuredClone(resultEnvelope) } : {}) }
  }
  knowledgeRequest(requestId: string, connectionId: string, generation: string, schema: string): ReturnType<ExecutionStore['get']> {
    const record = [...this.#records.values()].find(item => item.operation === 'knowledge_sql_execute'
      && item.callId === requestId && item.connectionId === connectionId && item.generation === generation && item.schema === schema)
    return record ? this.get(record.executionId, true) : undefined
  }

  revision(conversationId: string): number {
    return this.clock(conversationId)
  }

  clock(conversationId: string): number {
    return this.#clock.get(conversationId) || this.list(conversationId).reduce((max, row) => Math.max(max, row.revision), 0)
  }

  emitWorkbench(conversationId: string | undefined, event: WorkbenchEvent): void {
    // 工作区文档是全局的：没有归属会话的事件广播给所有在场对话。
    if (conversationId) this.#liveOwners.add(conversationId)
    this.#notifyConversation(conversationId, event)
  }

  latestDisplay(connectionId: string, conversationId?: string): ReturnType<ExecutionStore['get']> {
    const match = this.all().find(row => {
      const type = row.type || inferExecutionType(row.operation)
      return row.connectionId === connectionId
        // AI 执行记录仍按会话隔离；工作台人工执行没有归属，对所有对话可见。
        && (row.conversationId === undefined || row.conversationId === conversationId)
        && row.operation !== 'knowledge_sql_execute'
        && (isUserVisibleQueryType(type) || this.#nativeResults.has(row.executionId))
        && isTerminalStatus(row.status)
        && (row.resultPersisted || !!row.resultMeta || this.#nativeResults.has(row.executionId))
    })
    return match ? this.get(match.executionId, true) : undefined
  }

  async wait(conversationId: string, revision: number, ms = 10000, signal?: AbortSignal): Promise<{ revision: number; items: ExecutionRecord[]; events: WorkbenchEvent[]; gap: boolean }> {
    this.#liveOwners.add(conversationId)
    const current = this.clock(conversationId)
    if (current !== revision) return this.#page(conversationId, revision)
    await new Promise<void>(resolve => {
      let timer: ReturnType<typeof setTimeout>
      const finish = () => { clearTimeout(timer); signal?.removeEventListener('abort', finish); this.#waiters.delete(finish); resolve() }
      timer = setTimeout(finish, Math.min(Math.max(ms, 0), 10000))
      this.#waiters.set(finish, conversationId)
      signal?.addEventListener('abort', finish, { once: true })
      if (signal?.aborted) finish()
    })
    return this.#page(conversationId, revision)
  }

  event(executionId: string, kind: ExecutionEventKind, message?: string): void {
    const record = this.#records.get(executionId)
    if (!record || this.#releasedExecutions.has(executionId)) return
    const at = new Date().toISOString()
    record.events.push({ kind, at, elapsedMs: Date.parse(at) - Date.parse(record.createdAt), message })
    record.updatedAt = at
    record.revision += 1
    this.#retain()
    this.#persist()
    this.#notifyConversation(record.conversationId)
  }

  transition(executionId: string, status: ExecutionStatus, message?: string): ExecutionRecord | undefined {
    const record = this.#records.get(executionId)
    if (!record || this.#releasedExecutions.has(executionId) || !canTransition(record.status, status)) return record
    record.status = status
    if (message) record.message = message.slice(0, 500)
    record.updatedAt = new Date().toISOString()
    record.revision += 1
    this.#retain()
    this.#persist()
    this.#notifyConversation(record.conversationId)
    return record
  }

  annotate(executionId: string, patch: { identity?: DocumentExecutionIdentity; sql?: string; params?: unknown; draft?: Record<string, unknown>; tables?: string[]; title?: string; reason?: string; conclusion?: string; type?: ExecutionType; executedSql?: string; verdict?: ExecutionRecord['verdict']; checks?: ExecutionRecord['checks'] }): void {
    const record = this.#records.get(executionId)
    if (!record || this.#releasedExecutions.has(executionId)) return
    if (patch.sql !== undefined) record.sql = clipSql(patch.sql)
    if (patch.executedSql !== undefined) record.executedSql = clipSql(patch.executedSql)
    if (patch.identity !== undefined) record.identity = { ...patch.identity, context: { ...patch.identity.context } }
    if (patch.params !== undefined) record.paramSummary = summarizeParams(patch.params)
    if (patch.draft !== undefined) record.draft = patch.draft
    if (patch.tables !== undefined) record.tables = patch.tables.slice(0, 32)
    if (patch.title !== undefined) record.title = clipNarrative(patch.title, EXECUTION_TITLE_MAX)
    if (patch.reason !== undefined) record.reason = clipNarrative(patch.reason, EXECUTION_REASON_MAX)
    if (patch.conclusion !== undefined) record.conclusion = clipNarrative(patch.conclusion, 200)
    if (patch.type !== undefined) record.type = patch.type
    if (patch.verdict !== undefined) record.verdict = patch.verdict
    if (patch.checks !== undefined) record.checks = patch.checks
    record.updatedAt = new Date().toISOString()
    record.revision += 1
    this.#persist()
    this.#notifyConversation(record.conversationId)
  }

  complete(executionId: string, status: ExecutionStatus, message?: string, result?: Result, conclusion?: string, envelope?: ExecutionResultEnvelope): void {
    const record = this.#records.get(executionId)
    if (!record || this.#releasedExecutions.has(executionId)) return
    if (isTerminalStatus(record.status)) {
      // Cancellation may settle before the Worker returns the already committed batch prefix.
      // Preserve that receipt without changing the unknown terminal fact.
      const nativePartial = record.status === 'unknown' && status === 'unknown' && envelope?.status === 'unknown'
        && envelope.sourceId === record.dialect && !this.#nativeResults.has(executionId)
      const enriched = record.status === 'unknown' && (result?.steps?.some(step => step.status === 'unknown')
        || record.operation === 'knowledge_sql_execute' && status === 'unknown' && !!result?.steps?.length) || nativePartial
      if (enriched) {
        const preview = result && clipResultPreview(result)
        if (preview) { this.#results.set(executionId, preview); record.resultPreview = preview; record.resultPersisted = true }
        if (nativePartial) this.#cacheNativeResult(executionId, envelope)
      }
      this.event(executionId, 'late-result', enriched ? '迟到回执已补充，未知终态保持不变。' : '迟到结果已丢弃，未改写终态。')
      return
    }
    if (envelope && envelope.sourceId === record.dialect) {
      this.#cacheNativeResult(executionId, { ...envelope, status })
    }
    if (result) {
      const preview = clipResultPreview(result)
      if (preview) this.#results.set(executionId, {...preview,...(result.cellStates?{cellStates:result.cellStates.filter(state=>state.row<preview.rows.length&&state.column<preview.columns.length)}:{})})
      record.resultPreview = preview
      record.resultMeta = { columns: result.columns, rowCount: result.rows.length, truncated: result.truncated, elapsedMs: result.elapsedMs }
      record.resultPersisted = !!preview
    }
    const nextConclusion = clipNarrative(conclusion, 200) || record.conclusion || clipNarrative(
      status === 'succeeded' && result ? `返回 ${result.rows.length} 行${result.truncated ? '（已截断）' : ''}` : message, 200,
    )
    if (nextConclusion) record.conclusion = nextConclusion
    this.event(executionId, 'result', message)
    this.transition(executionId, status, message)
  }

  #cacheNativeResult(executionId: string, envelope: ExecutionResultEnvelope): void {
    const bounded = Buffer.byteLength(JSON.stringify(envelope), 'utf8') <= 65536
      ? structuredClone(envelope) : { ...envelope, truncated: true, payload: { kind: 'truncated', message: '结果超过恢复缓存上限。' } }
    this.#nativeResults.set(executionId, bounded)
  }

  cancel(executionId: string, dispatched: boolean): ExecutionRecord | undefined {
    const record = this.#records.get(executionId)
    if (!record || this.#releasedExecutions.has(executionId)) return undefined
    if (isTerminalStatus(record.status)) return record
    this.#controllers.get(executionId)?.abort()
    this.event(executionId, 'cancel', dispatched ? '取消时请求已发往数据库。' : '请求尚未发往数据库。')
    const status = dispatched && record.status === 'running' ? 'unknown' : 'cancelled'
    record.conclusion = clipNarrative(status === 'unknown' ? '已请求取消，结果未知。' : '已取消', 200)
    this.transition(executionId, status, dispatched ? '已请求取消，无法确认数据库是否已中止，结果未知。' : '已取消。')
    return this.get(executionId)
  }

  observeMaintenance(executionId: string, result: { status?: string; message?: string }): void {
    const record = this.#records.get(executionId)
    if (!record) return
    if (record.status === 'awaiting_confirmation') this.transition(executionId, 'running')
    const status = result.status === 'success' ? 'succeeded' : result.status === 'unknown' ? 'unknown' : 'failed'
    this.complete(executionId, status, result.message)
  }

  invalidateGeneration(connectionId: string, generation: string, reason: string): void {
    for (const record of this.#records.values()) {
      if (record.connectionId !== connectionId || record.generation !== generation || isTerminalStatus(record.status) || this.#releasedExecutions.has(record.executionId)) continue
      this.#controllers.get(record.executionId)?.abort()
      this.event(record.executionId, 'disconnect', reason)
      record.conclusion = clipNarrative('连接已失效，结果未知。', 200)
      this.transition(record.executionId, interruptedStatus(record), '连接代次已失效，迟到结果不会进入新连接。')
    }
  }

  invalidateConnection(connectionId: string, reason: string): void {
    for (const record of this.#records.values()) {
      if (record.connectionId !== connectionId || isTerminalStatus(record.status)) continue
      this.invalidateGeneration(connectionId, record.generation || '', reason)
    }
  }

  cancelConversation(conversationId: string, reason: string): void {
    for (const record of this.#records.values()) {
      if (record.conversationId !== conversationId || isTerminalStatus(record.status)) continue
      this.#controllers.get(record.executionId)?.abort()
      this.event(record.executionId, 'cancel', reason)
      this.transition(record.executionId, interruptedStatus(record), reason)
    }
  }

  releaseConversation(conversationId: string): void {
    this.#liveOwners.delete(conversationId)
    this.cancelConversation(conversationId, '对话已删除。')
    for (const [id, record] of this.#records) if (record.conversationId === conversationId) {
      this.#releasedExecutions.add(id)
      this.#controllers.delete(id)
      this.#results.delete(id); this.#nativeResults.delete(id); this.#resultBytes.delete(id)
      record.resultPreview = undefined; record.resultMeta = undefined; record.resultPersisted = false
    }
    for (const [finish, owner] of this.#waiters) if (owner === conversationId) finish()
    this.#clock.delete(conversationId)
    this.#eventLog.delete(conversationId)
    this.#persist()
  }

  /**
   * 会话删除后的物理清理：只删该会话的执行记录与内存结果，不碰页签布局与连接。
   * 返回删除条数；落盘失败由 #persist 置 storageDegraded 并抛出，记录已在内存里删掉。
   */
  purgeConversation(conversationId: string): number {
    if (this.#closed) throw new Error('插件已释放。')
    this.cancelConversation(conversationId, '对话已删除。')
    let removed = 0
    for (const [id, record] of [...this.#records]) {
      if (record.conversationId !== conversationId) continue
      this.#controllers.get(id)?.abort()
      this.#controllers.delete(id)
      this.#results.delete(id); this.#nativeResults.delete(id); this.#resultBytes.delete(id)
      this.#releasedExecutions.delete(id)
      this.#records.delete(id)
      removed += 1
    }
    this.#liveOwners.delete(conversationId)
    for (const [finish, owner] of this.#waiters) if (owner === conversationId) finish()
    this.#clock.delete(conversationId)
    this.#eventLog.delete(conversationId)
    if (removed) this.#persist()
    return removed
  }

  dispatched(executionId: string): boolean {
    const record = this.#records.get(executionId)
    return !!record?.events.some(event => event.kind === 'dispatched')
  }

  async dispose(): Promise<void> {
    this.#closed = true
    if (this.#retryTimer) { clearTimeout(this.#retryTimer); this.#retryTimer = undefined }
    for (const record of this.#records.values()) {
      if (isTerminalStatus(record.status)) continue
      this.#controllers.get(record.executionId)?.abort()
      this.transition(record.executionId, interruptedStatus(record), '插件已释放。')
    }
    this.#controllers.clear()
    this.#results.clear()
    this.#nativeResults.clear()
    this.#clock.clear(); this.#eventLog.clear(); this.#liveOwners.clear()
    this.#persist()
    for (const fn of this.#waiters.keys()) fn()
    this.#waiters.clear()
    // 异步模式下等待最后一次落盘收敛，保证 dispose 后磁盘即最新
    await this.#flushChain
  }

  #notifyConversation(conversationId: string | undefined, event?: WorkbenchEvent): void {
    if (conversationId === undefined) { for (const owner of this.#liveOwners) this.#notifyConversation(owner, event); return }
    if (!this.#liveOwners.has(conversationId)) return
    const next = this.clock(conversationId) + 1
    this.#clock.set(conversationId, next)
    if (event) {
      const log = this.#eventLog.get(conversationId) || []
      log.push({ seq: next, event })
      this.#eventLog.set(conversationId, log.slice(-80))
    }
    this.#notify()
  }

  #page(conversationId: string, seen: number): { revision: number; items: ExecutionRecord[]; events: WorkbenchEvent[]; gap: boolean } {
    const revision = this.clock(conversationId)
    const log = this.#eventLog.get(conversationId) || []
    const events = log.filter(item => item.seq > seen).map(item => item.event)
    const oldest = log[0]?.seq
    const gap = seen > 0 && (
      (log.length === 0 && revision > seen)
      || (oldest != null && oldest > seen + 1 && !log.some(item => item.seq === seen + 1))
    )
    return { revision, items: this.list(conversationId), events, gap }
  }

  #notify(): void {
    for (const fn of [...this.#waiters.keys()]) fn()
  }

  #bucketKey(row: ExecutionRecord): string {
    return `${row.conversationId || ''}\x00${row.connectionId || ''}`
  }

  #trimBucket(rows: ExecutionRecord[]): string[] {
    if (rows.length <= CONVERSATION_CAP) return rows.map(row => row.executionId)
    const sorted = [...rows].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    const keep = sorted.slice(0, CONVERSATION_CAP)
    const drop = sorted.slice(CONVERSATION_CAP)
    for (const active of drop.filter(row => !isTerminalStatus(row.status) || this.#controllers.has(row.executionId))) {
      let victimIdx = -1
      let victimTime = ''
      for (let i = 0; i < keep.length; i++) {
        if (!isTerminalStatus(keep[i].status) || this.#controllers.has(keep[i].executionId)) continue
        if (victimIdx < 0 || keep[i].updatedAt.localeCompare(victimTime) < 0) {
          victimIdx = i
          victimTime = keep[i].updatedAt
        }
      }
      if (victimIdx < 0) { keep.push(active); continue }
      keep[victimIdx] = active
    }
    return keep.map(row => row.executionId)
  }

  /** Explicit live retention; serializing/retrying disk state never evicts memory. */
  #retain(): void {
    this.#trim()
    const ordered = [...this.#records.values()].sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))
    const size = (id: string): number => {
      const result = this.#results.get(id), native = this.#nativeResults.get(id)
      const cached = this.#resultBytes.get(id)
      if (cached && cached.result === result && cached.native === native) return cached.bytes
      const bytes = Buffer.byteLength(JSON.stringify([result, native]))
      this.#resultBytes.set(id, { result, native, bytes })
      return bytes
    }
    let bytes = ordered.reduce((sum, row) => sum + size(row.executionId), 0)
    for (const row of ordered) {
      if (bytes <= FILE_BUDGET) break
      if (!isTerminalStatus(row.status) || this.#controllers.has(row.executionId)) continue
      bytes -= size(row.executionId)
      this.#results.delete(row.executionId); this.#nativeResults.delete(row.executionId)
      this.#resultBytes.delete(row.executionId)
      row.resultPreview = undefined; row.resultPersisted = false
    }
    for (const id of this.#resultBytes.keys()) if (!this.#records.has(id)) this.#resultBytes.delete(id)
  }
  #trim(): void {
    const buckets = new Map<string, ExecutionRecord[]>()
    for (const row of this.#records.values()) {
      const key = this.#bucketKey(row)
      const list = buckets.get(key) || []
      list.push(row)
      buckets.set(key, list)
    }
    const keep = new Set<string>()
    for (const rows of buckets.values()) {
      for (const id of this.#trimBucket(rows)) keep.add(id)
    }
    if (keep.size > GLOBAL_CAP) {
      const victims = [...keep]
        .map(id => this.#records.get(id))
        .filter((row): row is ExecutionRecord => !!row && isTerminalStatus(row.status) && !this.#controllers.has(row.executionId))
        .sort((a, b) => {
          const terminal = Number(isTerminalStatus(b.status)) - Number(isTerminalStatus(a.status))
          return terminal || a.updatedAt.localeCompare(b.updatedAt)
        })
        .slice(0, keep.size - GLOBAL_CAP)
      for (const row of victims) keep.delete(row.executionId)
    }
    for (const id of [...this.#records.keys()]) {
      if (keep.has(id)) continue
      this.#records.delete(id)
      this.#releasedExecutions.delete(id)
      this.#results.delete(id); this.#nativeResults.delete(id)
    }
  }

  #load(): void {
    if (!existsSync(this.#path)) return
    try {
      const parsed = readJsonFileSync(this.#path, 8 * 1024 * 1024) as {records:ExecutionRecord[]}
      if (!Array.isArray(parsed.records)) return
      for (const row of parsed.records) {
        if (!row || typeof row.executionId !== 'string' || (row.conversationId !== undefined && typeof row.conversationId !== 'string')) continue
        this.#records.set(row.executionId, {
          ...row,
          documentText: row.identity?.documentText ?? row.documentText,
          ...(!isTerminalStatus(row.status) ? {
            status: row.events?.some((event: ExecutionEventKind | { kind?: string }) => typeof event === 'object' && event.kind === 'dispatched') || row.status === 'running' ? 'unknown' : 'cancelled',
            message: '进程重启，原操作已中断；已派发操作请核验实际结果。',
            conclusion: '启动恢复：未自动重放。',
          } : {}),
          sql: clipSql(row.sql),
          events: Array.isArray(row.events) ? row.events.slice(-50) : [],
          resultPreview: clipResultPreview(row.resultPreview),
          resultPersisted: !!row.resultPreview,
          historyVisible: row.historyVisible === true,
          // 历史记录缺少主体时按操作语义回填，随后由 #persist 写回磁盘。
          initiator: executionInitiator({ initiator: row.initiator, operation: row.operation }),
          title: clipNarrative(row.title, EXECUTION_TITLE_MAX),
          reason: clipNarrative(row.reason, EXECUTION_REASON_MAX),
          conclusion: !isTerminalStatus(row.status) ? '启动恢复：未自动重放。' : clipNarrative(row.conclusion, 200),
        })
        if (row.resultPreview) this.#results.set(row.executionId, clipResultPreview(row.resultPreview)!)
      }
      this.#trim()
      if (parsed.records.some((row: ExecutionRecord) => !isTerminalStatus(row.status) || executionInitiator(row) !== row.initiator)) this.#persist()
    } catch {
      this.storageDegraded = true
      if (!existsSync(`${this.#path}.corrupt.bak`)) { try { copyFileSync(this.#path, `${this.#path}.corrupt.bak`) } catch { /* preserve original file */ } }
    }
  }

  #persist(): void {
    // 序列化（含预算裁剪）在调用线程完成；实际写盘按 persistMode 同步执行或排队异步执行
    const text = this.#serialize()
    if (this.#persistMode === 'sync') {
      try { this.#writeTempSync(text); this.storageDegraded = false }
      catch (error) { this.storageDegraded = true; throw error }
      return
    }
    // 循环写：写前取最新 text，同刻高频调用只落盘最终状态
    this.#lastText = text
    if (this.#flushScheduled || this.#retryTimer) return
    this.#flushScheduled = true
    this.#flushChain = this.#flushChain.then(() => this.#flushAsync())
  }

  /** 单条记录的可落盘形态；undefined 字段由 JSON.stringify 自动省略，与原整表序列化同形。 */
  #recordText(row: ExecutionRecord, mode: 'full' | 'noPreview' | 'minimal'): string {
    const minimal = mode === 'minimal'
    const dropPreview = mode !== 'full'
    return JSON.stringify({
      executionId: row.executionId,
      conversationId: row.conversationId,
      taskId: row.taskId,
      callId: row.callId,
      rootCallId: row.rootCallId,
      connectionId: row.connectionId,
      generation: row.generation,
      connectionName: row.connectionName,
      dialect: row.dialect,
      environment: row.environment,
      schema: row.schema,
      operation: row.operation,
      tables: row.tables,
      columns: row.columns,
      status: row.status,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      sql: minimal ? undefined : row.sql,
      paramSummary: row.paramSummary,
      message: row.message,
      resultMeta: row.resultMeta,
      resultPersisted: !dropPreview && !!row.resultPreview,
      events: minimal ? row.events.filter(event => event.kind === 'dispatched').concat(row.events.slice(-1)) : row.events,
      draft: !minimal && row.draft ? { kind: row.draft.kind, schema: row.draft.schema, table: row.draft.table, sql: clipSql(row.draft.sql) } : undefined,
      revision: row.revision,
      initiator: row.initiator,
      type: row.type,
      historyVisible: row.historyVisible === true,
      queryRevision: row.queryRevision,
      executedSql: minimal || row.dialect === 'redis' || row.dialect === 'kafka' ? undefined : row.executedSql,
      documentText: minimal || row.dialect === 'redis' || row.dialect === 'kafka' ? undefined : row.documentText,
      context: row.context,
      // Never retain Redis/Kafka command bodies through the identity envelope.
      identity: minimal || (!isSqlDataSourceId(row.dialect)) ? undefined : row.identity,
      title: row.title,
      reason: row.reason,
      conclusion: row.conclusion,
      verdict: row.verdict,
      checks: row.checks,
      resultPreview: dropPreview ? undefined : row.resultPreview,
    })
  }

  /**
   * 预算裁剪：每条记录只序列化一次，按字节数决定丢哪些预览 / 整条 / 最小字段。
   * 旧实现每丢一条就重跑整表 JSON.stringify，2000 条 2.4MB 时会退化成 O(n²) 的秒级阻塞。
   */
  #serialize(): string {
    const HEAD = '{"version":2,"records":['
    const TAIL = ']}'
    const ordered = [...this.#records.values()].sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))
    const pieces: (string | undefined)[] = ordered.map(row => this.#recordText(row, 'full'))
    const sizes = pieces.map(text => Buffer.byteLength(text!))
    let count = ordered.length
    let total = Buffer.byteLength(HEAD) + Buffer.byteLength(TAIL)
      + sizes.reduce((sum, size) => sum + size, 0) + Math.max(0, count - 1)
    if (total > FILE_BUDGET) {
      // 1) 从最旧开始丢结果预览，直到落回预算。
      for (let index = 0; index < ordered.length && total > FILE_BUDGET; index++) {
        if (!ordered[index].resultPreview) continue
        const text = this.#recordText(ordered[index], 'noPreview')
        const size = Buffer.byteLength(text)
        total -= sizes[index] - size
        pieces[index] = text
        sizes[index] = size
      }
    }
    if (total > FILE_BUDGET) {
      // 2) 仍超预算：整条移除最旧的终态记录（只影响落盘，不驱逐内存事实）。
      for (let index = 0; index < ordered.length && total > FILE_BUDGET; index++) {
        const row = ordered[index]
        if (!pieces[index] || !isTerminalStatus(row.status) || this.#controllers.has(row.executionId)) continue
        total -= sizes[index] + (count > 1 ? 1 : 0)
        pieces[index] = undefined
        count -= 1
      }
    }
    if (total > FILE_BUDGET) {
      // 3) 仍超预算：活跃记录只保留判定与身份所需的最小字段。
      for (let index = 0; index < ordered.length && total > FILE_BUDGET; index++) {
        const row = ordered[index]
        if (!pieces[index] || (isTerminalStatus(row.status) && !this.#controllers.has(row.executionId))) continue
        const text = this.#recordText(row, 'minimal')
        const size = Buffer.byteLength(text)
        total -= sizes[index] - size
        pieces[index] = text
        sizes[index] = size
      }
    }
    return HEAD + pieces.filter((text): text is string => text !== undefined).join(',') + TAIL
  }

  #writeTempSync(text: string): void {
    atomicWriteFileSync(this.#path, text)
  }

  /** 异步落盘：失败不阻塞工具链路（内存仍是权威状态），下轮 flush 会重试 */
  async #flushAsync(): Promise<void> {
    this.#flushScheduled = false
    const text = this.#lastText
    if (!text) return
    this.#writing = true
    try {
      await atomicWriteFileAsync(this.#path, text)
      if (this.#lastText === text) this.#lastText = ''
      this.storageDegraded = false
      this.#retryAttempt = 0
      if (this.#retryTimer) clearTimeout(this.#retryTimer)
      this.#retryTimer = undefined
      this.#notify()
    } catch {
      this.storageDegraded = true
      this.#notify()
      const delay = [1000, 5000, 30000][this.#retryAttempt++]
      if (!this.#closed && delay !== undefined && !this.#retryTimer) {
        this.#retryTimer = setTimeout(() => { this.#retryTimer = undefined; this.#flushChain = this.#flushChain.then(() => this.#flushAsync()) }, delay)
        this.#retryTimer.unref()
      }
    } finally { this.#writing = false; this.#notify() }
  }
}
