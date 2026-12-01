import { SQL_CATALOG_MAX_OFFSET } from '../../shared/limits.ts'
import { isAbortError, isCatalogView, supportsTableStats, type CatalogResult, type Connection, type TableStatsResult, type WorkspaceBridge } from '../../shared/workbench.ts'
import { resolvePrimaryKeys } from '../../shared/primary-keys.ts'
import { anySignal } from '../../shared/abort-signal.ts'

export type CachedTable = {
  name: string
  kind: 'table' | 'view'
  comment: string
  record: Record<string, unknown>
}

export type CachedDetail = CatalogResult & { primaryKeys: string[] }
export type TableStats = TableStatsResult['items'][number]

type PrefetchJob = { key: string; connection: Connection; work(signal: AbortSignal): Promise<void>; controller: AbortController }

type LoadTask<T> = {controller:AbortController; promise:Promise<T>; waiters:number; settled:boolean}
type LoadOptions = {refresh?:boolean;signal?:AbortSignal;background?:boolean;batched?:boolean;quiet?:boolean;detailScope?:'keys'|'full'}
type LoadState<T> = { status: 'loading' | 'ready' | 'error'; value?: T; error?: string; epoch: number; promise?: Promise<void>; failedAt?: number; task?: LoadTask<T>; partial?: boolean; stale?: boolean; refreshing?: boolean; refreshFailed?: boolean }
type StatsQueue = { connection: Connection; schema: string; pending: string[]; running: boolean; attempts: number }

function restoreCancelled<T>(map: Map<string, LoadState<T>>): void {
  for (const [key, entry] of map) {
    if (!entry.task) continue
    entry.task.controller.abort()
    // Some bridges do not reject promptly on abort. Restore the visible snapshot now;
    // a late rejection is ignored because the cancelled task is no longer current.
    if (entry.value !== undefined) map.set(key, { ...entry, status: 'ready', task: undefined, refreshing: false })
    else map.delete(key)
  }
}

export type SchemaCacheOptions = {
  now?(): number
  errorBackoffMs?: number
  prefetchConcurrency?: number
  emitCoalesceMs?: number
  /** 后台统计通道；缺省时统计层保持 unknown，不影响表名/列链路。 */
  tableStats?: NonNullable<WorkspaceBridge['tableStats']>
}

const DEFAULT_ERROR_BACKOFF_MS = 8000
/** 把目录读取失败分成可操作的三类：超时 / 权限 / 连接中断。UI 直接展示分类后的文案。 */
function describeCatalogError(error: unknown, fallback: string): string {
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
function isOversizeDetailError(error: unknown): boolean {
  return error instanceof Error && OVERSIZE_DETAIL_ERROR.test(error.message)
}
/** 目录预取并发上限；对象搜索复用同一条上限，避免为了快而抬高并发。 */
export const DEFAULT_PREFETCH_CONCURRENCY = 4
const DEFAULT_EMIT_COALESCE_MS = 120
/** 统计批大小按回执字节自适应：超过上限就减半，避免一次性拉回大回执。 */
const STATS_BATCH_SIZE = 100
const STATS_REPLY_LIMIT_BYTES = 256 * 1024
const STATS_YIELD_MS = 200
/** 统计延后：首屏只排可见数量（约一屏），其余按空闲窗口分批补，避免表列表一到就全量排队。 */
const STATS_FIRST_SCREEN = 24
const STATS_CHUNK_SIZE = 96
const STATS_CHUNK_POLL_MS = 200
/** 视口优先：同一合并窗口内的可见行合成一条统计请求，插到空闲批次前面。 */
const VIEWPORT_COALESCE_MS = 60
/** 后台补全重试上限：同一批统计 / 同一张表的列结构最多尝试 3 次，之后把错误留在状态里。 */
const COMPLETION_ATTEMPTS = 3
const STATS_RETRY_MS = 500
const COLUMN_RETRY_MS = 400
const STATS_ENCODER = new TextEncoder()

function statsReplyBytes(reply: unknown): number {
  try { return STATS_ENCODER.encode(JSON.stringify(reply)).byteLength } catch { return 0 }
}

function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  if (typeof timer === 'object' && timer && 'unref' in timer) (timer as NodeJS.Timeout).unref()
}

/** 空闲窗口：浏览器用 requestIdleCallback，其余环境退化为 200ms 定时；返回取消函数。 */
function idleWindow(run: () => void): () => void {
  const scope = globalThis as { requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number; cancelIdleCallback?: (id: number) => void }
  if (typeof scope.requestIdleCallback === 'function') {
    const id = scope.requestIdleCallback(run, { timeout: 1200 })
    return () => scope.cancelIdleCallback?.(id)
  }
  return delayTimer(run, 200)
}

function delayTimer(run: () => void, ms: number): () => void {
  const timer = setTimeout(run, ms)
  unrefTimer(timer)
  return () => clearTimeout(timer)
}

export class SchemaCache {
  #schemas = new Map<string, LoadState<Record<string, unknown>[]>>()
  #summaries = new Map<string, LoadState<CatalogResult>>()
  #tables = new Map<string, LoadState<CachedTable[]>>()
  #columns = new Map<string, LoadState<CatalogResult>>()
  #details = new Map<string, LoadState<CachedDetail>>()
  #stats = new Map<string, LoadState<TableStats>>()
  #statsQueues = new Map<string, StatsQueue>()
  #visibleLanes = new Map<string, { connection: Connection; schema: string; names: Set<string>; timer?: ReturnType<typeof setTimeout> }>()
  #listeners = new Set<() => void>()
  #catalog: NonNullable<WorkspaceBridge['catalog']>
  #tableStats?: NonNullable<WorkspaceBridge['tableStats']>
  #now: () => number
  #errorBackoffMs: number
  #prefetchConcurrency: number
  #emitCoalesceMs: number
  #active = 0
  #jobs: PrefetchJob[] = []
  #running = new Set<PrefetchJob>()
  #lastPrefetchConnection?: string
  #retired = new Set<string>()
  #currentGeneration = new Map<string, string>()
  /** 代次首次出现顺序：只用于识别“过期闭包拿旧代次调用”，不参与缓存键。 */
  #generationRank = new Map<string, number>()
  #generationRankSeq = 0
  #requests = new Map<string, Set<AbortController>>()
  #emitTimer: ReturnType<typeof setTimeout> | undefined
  #statsActive = false
  /** 统计泵的牌号：cancelPending 换牌后，旧泵迟到的 finally 不得回收新泵的占位。 */
  #statsPumpSeq = 0
  #statsEpoch = 0
  #statsRevision = 0
  #foregroundAt = 0
  constructor(catalog: NonNullable<WorkspaceBridge['catalog']>, options: SchemaCacheOptions = {}) {
    this.#catalog = catalog
    this.#tableStats = options.tableStats
    this.#now = options.now || Date.now
    this.#errorBackoffMs = options.errorBackoffMs ?? DEFAULT_ERROR_BACKOFF_MS
    this.#prefetchConcurrency = Math.max(1, options.prefetchConcurrency ?? DEFAULT_PREFETCH_CONCURRENCY)
    this.#emitCoalesceMs = options.emitCoalesceMs ?? DEFAULT_EMIT_COALESCE_MS
  }
  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }
  #emit(): void { for (const listener of this.#listeners) listener() }
  #emitSoon(): void {
    if (this.#emitCoalesceMs <= 0) { this.#emit(); return }
    if (this.#emitTimer) return
    this.#emitTimer = setTimeout(() => { this.#emitTimer = undefined; this.#emit() }, this.#emitCoalesceMs)
    unrefTimer(this.#emitTimer)
  }
  #generationKey(connection: Connection): string {
    return `${connection.id}\0${connection.generation || ''}`
  }
  #tablesKey(connection: Connection, schema: string): string {
    return `${this.#generationKey(connection)}\0${connection.dialect}\0${schema}`
  }
  #detailKey(connection: Connection, schema: string, table: string): string {
    return `${this.#tablesKey(connection, schema)}\0${table}`
  }
  #summaryKey(connection: Connection, schema: string): string {
    return `${this.#generationKey(connection)}\0${schema}`
  }
  /** 记录代次首次出现的顺序；已登记过的代次沿用旧序号。 */
  #markGeneration(gen: string): number {
    const known = this.#generationRank.get(gen)
    if (known !== undefined) return known
    const rank = ++this.#generationRankSeq
    this.#generationRank.set(gen, rank)
    return rank
  }
  #prune(connection: Connection): void {
    const prefix = `${connection.id}\0`
    const gen = this.#generationKey(connection)
    if (this.#retired.has(gen)) throw Object.assign(new Error('连接已变化，已取消旧目录任务。'), { name: 'AbortError' })
    const previous = this.#currentGeneration.get(connection.id)
    if (previous && previous !== gen) {
      const previousRank = this.#generationRank.get(previous) ?? 0
      const incomingRank = this.#generationRank.get(gen) ?? 0
      // 过期闭包（旧连接对象）调用：只拒绝，绝不把当前代次当作被淘汰代次删除或永久拉黑。
      if (incomingRank > 0 && previousRank > 0 && incomingRank < previousRank) {
        throw Object.assign(new Error('连接已变化，已取消旧目录任务。'), { name: 'AbortError' })
      }
      this.#retireGeneration(previous)
    }
    this.#markGeneration(gen)
    this.#currentGeneration.set(connection.id, gen)
    for (const map of [this.#schemas, this.#summaries, this.#tables, this.#details, this.#columns, this.#stats] as const) {
      for (const key of [...map.keys()]) {
        if (key.startsWith(prefix) && key !== gen && !key.startsWith(gen + '\0')) map.delete(key)
      }
    }
    for (const key of [...this.#statsQueues.keys()]) {
      if (key.startsWith(prefix) && key !== gen && !key.startsWith(gen + '\0')) this.#statsQueues.delete(key)
    }
  }
  #inBackoff(state: LoadState<unknown> | undefined): boolean {
    return state?.status === 'error' && this.#now() - (state.failedAt || 0) < this.#errorBackoffMs
  }
  schemasSnapshot(connection: Connection): Record<string, unknown>[] | undefined {
    return this.#schemas.get(this.#generationKey(connection))?.value
  }
  schemasStatus(connection: Connection): LoadState<Record<string, unknown>[]> | undefined {
    return this.#schemas.get(this.#generationKey(connection))
  }
  schemaInfoSnapshot(connection: Connection, schema: string): CatalogResult | undefined {
    return this.#summaries.get(this.#summaryKey(connection, schema))?.value
  }
  schemaInfoStatus(connection: Connection, schema: string): LoadState<CatalogResult> | undefined {
    return this.#summaries.get(this.#summaryKey(connection, schema))
  }
  tablesSnapshot(connection: Connection, schema: string): CachedTable[] | undefined {
    return this.#tables.get(this.#tablesKey(connection, schema))?.value
  }
  tablesStatus(connection: Connection, schema: string): LoadState<CachedTable[]> | undefined {
    return this.#tables.get(this.#tablesKey(connection, schema))
  }
  detailSnapshot(connection: Connection, schema: string, table: string): CachedDetail | undefined {
    return this.#details.get(this.#detailKey(connection, schema, table))?.value
  }
  detailStatus(connection: Connection, schema: string, table: string): LoadState<CachedDetail> | undefined {
    return this.#details.get(this.#detailKey(connection, schema, table))
  }
  columnsSnapshot(connection: Connection, schema: string, table: string): CatalogResult | undefined {
    const detail = this.detailSnapshot(connection, schema, table)
    return this.#columns.get(this.#detailKey(connection, schema, table))?.value || (detail?.detailScope === 'indexes' ? undefined : detail)
  }
  /** 后台列补全状态：最终失败保留 error，展开时可显示并重试，而不是静默丢弃。 */
  columnsStatus(connection: Connection, schema: string, table: string): LoadState<CatalogResult> | undefined {
    return this.#columns.get(this.#detailKey(connection, schema, table))
  }
  statsSnapshot(connection: Connection, schema: string, table: string): TableStats | undefined {
    return this.#stats.get(this.#detailKey(connection, schema, table))?.value
  }
  /** UI 三态依据：undefined=未知，loading=加载中，ready+value=真实值（0 也是真实值）。 */
  statsStatus(connection: Connection, schema: string, table: string): LoadState<TableStats> | undefined {
    return this.#stats.get(this.#detailKey(connection, schema, table))
  }
  statsRevision(): number { return this.#statsRevision }
  /**
   * 后台表统计：按 schema 排队、每批 100 表、可插队、全局最多 1 批在飞。
   * 不占用 catalog 的 exclusive 通道，也不会让未知统计冒充 0。
   */
  loadTableStats(connection: Connection, schema: string, tables: readonly string[], options: { priority?: boolean; force?: boolean } = {}): void {
    if (!schema || !tables.length || !this.#tableStats || !supportsTableStats(connection.dialect)) return
    try { this.#prune(connection) } catch { return }
    const queueKey = this.#tablesKey(connection, schema)
    let queue = this.#statsQueues.get(queueKey)
    if (!queue) { queue = { connection, schema, pending: [], running: false, attempts: 0 }; this.#statsQueues.set(queueKey, queue) }
    const queued = new Set(queue.pending.map(name => name.toLowerCase()))
    const added: string[] = []
    for (const raw of tables) {
      const name = String(raw || '').trim()
      if (!name) continue
      const lower = name.toLowerCase()
      if (added.some(item => item.toLowerCase() === lower)) continue
      const state = this.#stats.get(this.#detailKey(connection, schema, name))
      // force 用于用户点错误图标重试：绕过 8s 退避，但已成功/在飞的行依旧不动。
      if (state?.status === 'ready' || state?.status === 'loading' || (!options.force && this.#inBackoff(state))) continue
      // 先占位 loading，UI 显示“统计加载中”而不是把未知渲染成 0。
      this.#stats.set(this.#detailKey(connection, schema, name), { status: 'loading', epoch: ++this.#statsEpoch })
      if (!queued.has(lower)) added.push(name)
    }
    if (options.priority) {
      const focused = new Set(tables.map(name => String(name).toLowerCase()))
      queue.pending = [...queue.pending.filter(name => focused.has(name.toLowerCase())), ...queue.pending.filter(name => !focused.has(name.toLowerCase()))]
    }
    queue.pending.push(...added)
    if (added.length || options.priority) {
      this.#statsRevision += 1
      this.#emitSoon()
      void this.#pumpStats(queueKey)
    }
  }
  /**
   * 统计延后调度：表列表到达后不再全量排队。首屏只排约一屏的可见表，其余在空闲窗口按批补，
   * 上一批落定后才排下一批（同一时刻只有少量行显示“统计加载中”）。返回取消函数。
   * 取消只停止后续分批，已入队的批次会继续完成，因此不会留下永远转圈的行。
   */
  deferTableStats(connection: Connection, schema: string, tables: readonly string[], options: { first?: number; chunk?: number; idle?: (run: () => void) => () => void } = {}): () => void {
    if (!schema || !tables.length || !this.#tableStats || !supportsTableStats(connection.dialect)) return () => {}
    const names: string[] = []
    const seen = new Set<string>()
    for (const raw of tables) {
      const name = String(raw || '').trim()
      const lower = name.toLowerCase()
      if (!name || seen.has(lower)) continue
      seen.add(lower)
      names.push(name)
    }
    if (!names.length) return () => {}
    const first = Math.max(0, options.first ?? STATS_FIRST_SCREEN)
    const chunk = Math.max(1, options.chunk ?? STATS_CHUNK_SIZE)
    const idle = options.idle ?? idleWindow
    let cancelled = false
    let cancelWait: (() => void) | undefined
    let cursor = 0
    let size = first > 0 ? first : chunk
    const waitSettled = (batch: string[], next: () => void): void => {
      cancelWait = delayTimer(() => {
        if (cancelled) return
        if (batch.some(name => this.statsStatus(connection, schema, name)?.status === 'loading')) { waitSettled(batch, next); return }
        next()
      }, STATS_CHUNK_POLL_MS)
    }
    const step = (): void => {
      if (cancelled || cursor >= names.length) return
      const batch = names.slice(cursor, cursor + size)
      cursor += batch.length
      size = chunk
      this.loadTableStats(connection, schema, batch)
      waitSettled(batch, step)
    }
    cancelWait = idle(step)
    return () => {
      cancelled = true
      cancelWait?.()
      cancelWait = undefined
    }
  }
  /**
   * 视口优先：行进入视口就补该表统计，并以 priority 插到空闲批次前面。
   * 同一合并窗口（60ms）内的多次可见回调合成一条统计语句，滚动时不会一行一条。
   */
  prioritizeTableStats(connection: Connection, schema: string, tables: readonly string[]): void {
    if (!schema || !tables.length || !this.#tableStats || !supportsTableStats(connection.dialect)) return
    const key = this.#tablesKey(connection, schema)
    let lane = this.#visibleLanes.get(key)
    if (!lane) { lane = { connection, schema, names: new Set() }; this.#visibleLanes.set(key, lane) }
    for (const raw of tables) { const name = String(raw || '').trim(); if (name) lane.names.add(name) }
    if (lane.timer) return
    lane.timer = setTimeout(() => {
      lane.timer = undefined
      const names = [...lane.names]
      lane.names.clear()
      if (names.length) this.loadTableStats(lane.connection, lane.schema, names, { priority: true })
    }, VIEWPORT_COALESCE_MS)
    unrefTimer(lane.timer)
  }
  async #pumpStats(queueKey: string): Promise<void> {
    if (this.#statsActive) return
    const queue = this.#statsQueues.get(queueKey)
    if (!queue || queue.running || !queue.pending.length || !this.#tableStats) return
    this.#statsActive = true
    queue.running = true
    const pump = ++this.#statsPumpSeq
    let batchSize = STATS_BATCH_SIZE
    try {
      while (queue.pending.length) {
        if (this.#statsQueues.get(queueKey) !== queue || this.#retired.has(this.#generationKey(queue.connection))) return
        // 批间让路：前台目录请求静默 200ms 后才发下一批。
        const waitMs = this.#foregroundAt + STATS_YIELD_MS - this.#now()
        if (waitMs > 0) await new Promise<void>(resolve => { const timer = setTimeout(resolve, waitMs); unrefTimer(timer) })
        if (this.#statsQueues.get(queueKey) !== queue) return
        const batch = queue.pending.splice(0, batchSize)
        const epoch = ++this.#statsEpoch
        let reply: TableStatsResult
        try {
          reply = await this.#tableStats(queue.connection, { schema: queue.schema, tables: batch })
        } catch (error) {
          if (this.#statsQueues.get(queueKey) !== queue) return
          queue.attempts += 1
          // 补全最多尝试 3 次：还失败就写错误状态并停止，不静默丢弃、也不无限重试。
          if (queue.attempts < COMPLETION_ATTEMPTS && !this.#retired.has(this.#generationKey(queue.connection))) {
            // 失败后按「已失败批次的一半」重试：同一批整包重发只会把同一个超时再撞三次，拆小才有机会过。
            batchSize = Math.max(1, Math.min(batchSize, Math.ceil(batch.length / 2)))
            queue.pending.unshift(...batch)
            this.#statsRevision += 1
            this.#emitSoon()
            await new Promise<void>(resolve => { const timer = setTimeout(resolve, STATS_RETRY_MS * queue.attempts); unrefTimer(timer) })
            continue
          }
          for (const name of batch) {
            const key = this.#detailKey(queue.connection, queue.schema, name)
            if (this.#stats.get(key)?.status === 'ready') continue
            this.#stats.set(key, { status: 'error', epoch, failedAt: this.#now(), error: error instanceof Error ? error.message : '无法读取表统计' })
          }
          queue.pending = []
          queue.attempts = 0
          this.#statsRevision += 1
          this.#emit()
          return
        }
        if (this.#statsQueues.get(queueKey) !== queue || this.#retired.has(this.#generationKey(queue.connection))) return
        const byName = new Map<string, TableStats>()
        for (const row of reply.items || []) { const name = String(row?.name || '').toLowerCase(); if (name) byName.set(name, row) }
        for (const name of batch) {
          const key = this.#detailKey(queue.connection, queue.schema, name)
          const state = this.#stats.get(key)
          if (state && state.epoch > epoch) continue
          const value = byName.get(name.toLowerCase())
          this.#stats.set(key, { status: 'ready', value, epoch })
        }
        this.#mergeComments(queue.connection, queue.schema, byName)
        queue.attempts = 0
        if (statsReplyBytes(reply) > STATS_REPLY_LIMIT_BYTES && batchSize > 1) batchSize = Math.max(1, Math.floor(batchSize / 2))
        this.#statsRevision += 1
        this.#emitSoon()
        // 批间让出事件循环，避免后台统计挤占前台列补全。
        await new Promise<void>(resolve => { const timer = setTimeout(resolve, 0); unrefTimer(timer) })
      }
    } finally {
      queue.running = false
      // 只有当前这一泵能释放占位：cancelPending 之后旧泵的 await 才返回，
      // 若无条件置 false，就会把新泵的「在飞」清掉，放行第二个、第三个泵同时打统计。
      if (pump === this.#statsPumpSeq) {
        this.#statsActive = false
        if (this.#statsQueues.get(queueKey) === queue && queue.pending.length) void this.#pumpStats(queueKey)
        else this.#drainStats()
      }
    }
  }
  #drainStats(): void {
    if (this.#statsActive) return
    for (const [key, queue] of this.#statsQueues) if (queue.pending.length) { void this.#pumpStats(key); return }
  }
  /** SHOW FULL TABLES 不给注释：统计通道（SHOW TABLE STATUS）补到时就地更新，拿不到就保留原值。 */
  #mergeComments(connection: Connection, schema: string, byName: Map<string, TableStats>): void {
    const key = this.#tablesKey(connection, schema)
    const entry = this.#tables.get(key)
    const rows = entry?.value
    if (!rows?.length || !byName.size) return
    let changed = false
    const next = rows.map(item => {
      const comment = byName.get(item.name.toLowerCase())?.comment
      if (!comment || comment === item.comment) return item
      changed = true
      return { ...item, comment: String(comment) }
    })
    if (!changed) return
    this.#tables.set(key, { ...entry, status: entry?.status ?? 'ready', epoch: entry?.epoch ?? 0, value: next })
    this.#emitSoon()
  }
  warmSchema(connection: Connection, schema: string): void {
    if (!schema) return
    // #prune 对已退役代次/过期闭包直接 throw AbortError；warmSchema 被 React effect 与
    // CodeMirror 补全源裸调，同步异常会一路炸到 ErrorBoundary，把整个工作台的页签状态带走。
    // 预热是纯锦上添花，退役了就安静退出（loadTableStats 同款处理）。
    try { this.#prune(connection) } catch { return }
    if (this.tablesStatus(connection, schema)?.status === 'ready') return
    this.#enqueue(connection, this.#tablesKey(connection, schema), signal => this.loadTables(connection, schema, {signal,background:true}).then(() => {}).catch(() => {}))
  }
  prefetchColumns(connection: Connection, schema: string, tables: string[]): void {
    if (!schema || !tables.length) return
    this.warmSchema(connection, schema)
    const listed = this.tablesSnapshot(connection, schema) || []
    const seen = new Set<string>()
    for (const raw of tables) {
      const name = listed.find(item => item.name.toLowerCase() === raw.toLowerCase())?.name || raw
      if (!name || seen.has(name.toLowerCase())) continue
      seen.add(name.toLowerCase())
      const current = this.#columns.get(this.#detailKey(connection, schema, name))
      if (current?.status === 'ready' || current?.status === 'loading' || this.#inBackoff(current)) continue
      this.#enqueue(connection, this.#detailKey(connection, schema, name), signal => this.#prefetchColumnsOnce(connection, schema, name, signal))
    }
  }
  /** 后台补全列：同表最多尝试 3 次；最终失败留在 #columns 的 error 状态里，展开时可重试。 */
  async #prefetchColumnsOnce(connection: Connection, schema: string, table: string, signal: AbortSignal): Promise<void> {
    for (let attempt = 1; attempt <= COMPLETION_ATTEMPTS; attempt += 1) {
      try {
        await this.#loadColumnsThin(connection, schema, table, { batched: true, signal, background: true, refresh: attempt > 1 })
        return
      } catch (error) {
        if (this.#aborted(error, signal) || attempt >= COMPLETION_ATTEMPTS) throw error
        await new Promise<void>(resolve => { const timer = setTimeout(resolve, COLUMN_RETRY_MS * attempt); unrefTimer(timer) })
      }
    }
  }
  #loadEpoch = 0
  cancelPending(): void {
    this.#jobs = []
    restoreCancelled(this.#schemas)
    restoreCancelled(this.#summaries)
    restoreCancelled(this.#tables)
    restoreCancelled(this.#details)
    restoreCancelled(this.#columns)
    for (const job of this.#running) job.controller.abort()
    for (const requests of this.#requests.values()) for (const controller of requests) controller.abort()
    // 统计批次不强杀在飞请求：清空队列后，回包会因队列身份不匹配被丢弃。
    // 换牌后旧泵的 finally 不再回收占位，新请求可以立刻起一个新泵，不会叠出第三个。
    this.#statsQueues.clear()
    this.#statsPumpSeq++
    this.#statsActive = false
    if (this.#emitTimer) {clearTimeout(this.#emitTimer); this.#emitTimer = undefined}
  }
  readiness(connection: Connection, schema: string): {
    tables: 'unknown' | 'loading' | 'ready' | 'error'
    columnsReady: number
  } {
    const state = this.#tables.get(this.#tablesKey(connection, schema))
    const prefix = this.#tablesKey(connection, schema) + '\0'
    let columnsReady = 0
    for (const [key, entry] of this.#columns) {
      if (key.startsWith(prefix) && entry.status === 'ready') columnsReady += 1
    }
    return {
      tables: state ? state.status : 'unknown',
      columnsReady,
    }
  }
  #enqueue(connection: Connection, key: string, work: (signal: AbortSignal) => Promise<void>): void {
    if (this.#retired.has(this.#generationKey(connection))) return
    const queued = this.#jobs.find(job => job.key === key)
    if (queued) return
    if ([...this.#running].some(job => job.key === key)) return
    this.#jobs.push({ key, connection, work, controller: new AbortController() })
    this.#drainPrefetch()
  }
  #drainPrefetch(): void {
    while (this.#active < this.#prefetchConcurrency) {
      const eligible = (job: PrefetchJob) => ![...this.#running].some(active => active.connection.id === job.connection.id)
      let index = this.#jobs.findIndex(job => job.connection.id !== this.#lastPrefetchConnection && eligible(job))
      if (index < 0) index = this.#jobs.findIndex(eligible)
      if (index < 0) return
      const job = this.#jobs.splice(index, 1)[0]
      this.#active++; this.#running.add(job); this.#lastPrefetchConnection = job.connection.id
      void job.work(job.controller.signal).catch(() => {}).finally(() => { this.#active--; this.#running.delete(job); this.#drainPrefetch() })
    }
  }
  #retireGeneration(key: string): void {
    this.#retired.add(key)
    for (const map of [this.#schemas,this.#summaries,this.#tables,this.#details,this.#columns,this.#stats]) for (const [entryKey,entry] of map) if(entryKey===key||entryKey.startsWith(key+'\0')) entry.task?.controller.abort()
    this.#jobs = this.#jobs.filter(job => this.#generationKey(job.connection) !== key)
    for (const job of this.#running) if (this.#generationKey(job.connection) === key) job.controller.abort()
    for (const controller of this.#requests.get(key) || []) controller.abort()
    // 统计层按 generation 取消：删除队列即可，在飞批次回包会被身份校验丢弃。
    for (const queueKey of [...this.#statsQueues.keys()]) if (queueKey.startsWith(key + '\0')) this.#statsQueues.delete(queueKey)
    this.#statsRevision += 1
    this.#drainPrefetch()
  }
  #aborted(error: unknown, signal?: AbortSignal): boolean {
    return isAbortError(error, signal)
  }
  #throwIfAborted(signal?: AbortSignal): void {
    if (!signal?.aborted) return
    throw Object.assign(new Error('请求已取消。'), { name: 'AbortError' })
  }
  async #fetchCatalog(connection: Connection, input: Parameters<NonNullable<WorkspaceBridge['catalog']>>[1], signal?: AbortSignal): Promise<CatalogResult> {
    this.#foregroundAt = this.#now()
    this.#throwIfAborted(signal)
    const key = this.#generationKey(connection)
    if (this.#retired.has(key)) throw Object.assign(new Error('连接已变化。'), { name: 'AbortError' })
    const controller = new AbortController()
    let requests = this.#requests.get(key)
    if (!requests) { requests = new Set(); this.#requests.set(key, requests) }
    requests.add(controller)
    const bound = anySignal([signal, controller.signal])
    try {
      const result = await this.#catalog(connection, input, bound)
      this.#throwIfAborted(bound)
      return result
    } finally { requests.delete(controller); if (!requests.size) this.#requests.delete(key) }
  }
  /** 逐页发布：只更新正在进行的同名任务，不覆盖更新的 epoch。 */
  #publishPartial<T>(map: Map<string, LoadState<T>>, key: string, epoch: number, value: T): boolean {
    const entry = map.get(key)
    if (!entry || entry.epoch !== epoch || !entry.task || entry.task.settled || entry.task.controller.signal.aborted) return false
    // 已渲染的完整列表禁止被分页中间态替换（刷新从 offset 0 重新收集时，首页会先变短）：
    // 首载（无值）或本身就是分页中间态时才允许逐页发布。
    if (entry.value !== undefined && entry.partial !== true) return false
    map.set(key, { ...entry, status: 'loading', value, partial: true })
    return true
  }
  #revoke<T>(map:Map<string,LoadState<T>>,key:string):void {
    const entry=map.get(key);map.delete(key);entry?.task?.controller.abort()
  }
  /**
   * 落盘快照命中：先按 ready 发布已有内容，再后台刷新一次。
   * 成功换新并停转圈；失败保留旧值并标记 stale，UI 据此显示“可能已过期”和重试入口。
   */
  #refreshStale<T>(map:Map<string,LoadState<T>>,key:string,run:()=>Promise<T>):void {
    const entry=map.get(key)
    // refreshFailed：本代次的一次自动刷新已经失败过，后续自动调用不再重新武装，避免“失败→再刷新”的往复。
    if(!entry?.value||entry.refreshing||entry.refreshFailed)return
    map.set(key,{...entry,stale:true,refreshing:true,error:undefined})
    this.#emit()
    // 让调用方先拿到并渲染旧内容，再开始后台请求，避免同一帧内又退回 loading。
    const timer=setTimeout(()=>{void run().catch(()=>{}).finally(()=>{
      const current=map.get(key)
      if(!current)return
      // 无论成功、失败还是被新任务替换，都必须落定 refreshing，避免转圈永不停止。
      if(current.refreshing)map.set(key,{...current,refreshing:false,stale:current.status!=='ready'||current.stale===true})
      else if(current.status==='error'&&current.value)map.set(key,{...current,stale:true})
      this.#emit()
    })},0)
    unrefTimer(timer)
  }
  async #waitTask<T>(task:LoadTask<T>,signal?:AbortSignal):Promise<T> {
    this.#throwIfAborted(signal);task.waiters++
    let abort:(()=>void)|undefined
    try {
      const cancelled=new Promise<never>((_,reject)=>{
        abort=()=>reject(Object.assign(new Error('请求已取消。'),{name:'AbortError'}))
        signal?.addEventListener('abort',abort,{once:true});task.controller.signal.addEventListener('abort',abort,{once:true})
        if(signal?.aborted||task.controller.signal.aborted)abort()
      })
      return await Promise.race([task.promise,cancelled])
    } finally {
      if(abort){signal?.removeEventListener('abort',abort);task.controller.signal.removeEventListener('abort',abort)}
      if(--task.waiters===0&&!task.settled)task.controller.abort()
    }
  }
  async #load<T>(map:Map<string,LoadState<T>>,key:string,options:LoadOptions,fallback:string,
    work:(signal:AbortSignal,epoch:number)=>Promise<T>,accepts:(value:T)=>boolean=()=>true):Promise<T> {
    this.#throwIfAborted(options.signal)
    const previous=map.get(key)
    if(!options.refresh&&previous?.task&&!previous.task.settled&&!previous.task.controller.signal.aborted){
      const joined=await this.#waitTask(previous.task,options.signal)
      if(accepts(joined))return joined
      return this.#load(map,key,{...options,refresh:true},fallback,work,accepts)
    } else if(!options.refresh&&previous?.value!==undefined&&previous.partial!==true&&accepts(previous.value)) {
      // 已完整渲染的内容：自动调用一律直接返回，绝不因为上一次失败而反复重发请求。
      // 只有显式 refresh 或代次搬迁（stale）才允许再次访问数据库；半截列表（partial）不在此列。
      return previous.value
    }
    if(!options.refresh&&this.#inBackoff(previous))throw new Error(previous?.error||fallback)
    previous?.task?.controller.abort()
    const notify=()=>options.batched?this.#emitSoon():this.#emit()
    const epoch=++this.#loadEpoch,controller=new AbortController()
    const task:LoadTask<T>={controller,waiters:0,settled:false,promise:undefined!}
    map.set(key,{status:'loading',value:previous?.value,epoch,task,stale:previous?.stale,refreshing:previous?.refreshing})
    task.promise=work(controller.signal,epoch).then(value=>{
      this.#throwIfAborted(controller.signal)
      if(map.get(key)?.task!==task)throw Object.assign(new Error('目录请求已失效。'),{name:'AbortError'})
      map.set(key,{status:'ready',value,epoch});notify();return value
    }).catch(error=>{
      if(map.get(key)?.task===task){
        // 失败/中止只能附加错误：永远保留当前已渲染的值，绝不清空或回退成更旧的快照。
        const kept=map.get(key)?.value
        if(this.#aborted(error,controller.signal)){
          if(previous?.value!==undefined){
            const restored={...previous,epoch,task:undefined,refreshing:false}
            if(previous.status==='loading')restored.status='ready'
            map.set(key,restored)
          }else map.delete(key)
        }else map.set(key,{status:'error',value:kept,epoch,failedAt:this.#now(),error:describeCatalogError(error,fallback),
          // 有内容时的失败只加错误标记，同时关闭本轮自动刷新，等待用户显式刷新或下一次换代。
          ...(kept===undefined?{}:{refreshFailed:true})})
        notify()
      }
      throw error
    }).finally(()=>{task.settled=true})
    if(!options.quiet||options.refresh)notify()
    return this.#waitTask(task,options.signal)
  }
  async loadSchemas(connection:Connection,options:LoadOptions={}):Promise<Record<string,unknown>[]> {
    this.#prune(connection)
    const key=this.#generationKey(connection)
    let stale=false
    const value=await this.#load(this.#schemas,key,options,'无法读取数据库列表',async signal=>{
      const items:Record<string,unknown>[]=[]
      for(let offset=0;offset<=SQL_CATALOG_MAX_OFFSET;offset+=100){
        const page=await this.#fetchCatalog(connection,{kind:'schemas',offset,refresh:options.refresh&&offset===0,background:options.background},signal)
        if(offset===0)stale=page.stale===true
        items.push(...(page.items||[]));if(!page.more)break
      }return items
    })
    if((stale||this.#schemas.get(key)?.stale===true)&&!options.refresh)this.#refreshStale(this.#schemas,key,()=>this.loadSchemas(connection,{refresh:true,background:true,quiet:true}))
    return value
  }
  async loadSchemaInfo(connection:Connection,schema:string,options:LoadOptions={}):Promise<CatalogResult>{
    this.#prune(connection)
    return this.#load(this.#summaries,this.#summaryKey(connection,schema),options,'无法读取数据库信息',
      signal=>this.#fetchCatalog(connection,{kind:'schema',schema,refresh:options.refresh,background:options.background},signal))
  }
  async loadTables(connection:Connection,schema:string,options:LoadOptions={}):Promise<CachedTable[]>{
    this.#prune(connection)
    const key=this.#tablesKey(connection,schema)
    let stale=false
    const value=await this.#load(this.#tables,key,options,'无法读取对象',async(signal,epoch)=>{
      const items:CachedTable[]=[]
      let pageIndex=0
      for(let offset=0;offset<=SQL_CATALOG_MAX_OFFSET;offset+=100){
        const page=await this.#fetchCatalog(connection,{kind:'tables',schema,offset,refresh:options.refresh&&offset===0,background:options.background},signal)
        if(offset===0)stale=page.stale===true
        for(const row of page.items||[]){const name=String(row.name||'');if(name)items.push({name,kind:isCatalogView(row.kind)?'view':'table',comment:String(row.comment||''),record:row})}
        // 每页立即发布，表名可用时间只受首页 RTT 影响，不被后续分页拖住。
        if(this.#publishPartial(this.#tables,key,epoch,items.slice())&&(!options.quiet||options.refresh)){
          if(pageIndex===0)this.#emit();else this.#emitSoon()
        }
        pageIndex+=1
        if(!page.more)break
      }return items
    })
    if((stale||this.#tables.get(key)?.stale===true)&&!options.refresh)this.#refreshStale(this.#tables,key,()=>this.loadTables(connection,schema,{refresh:true,background:true,quiet:true}))
    return value
  }
  async loadColumns(connection:Connection,schema:string,table:string,options:LoadOptions={}):Promise<CatalogResult>{
    this.#prune(connection);this.#throwIfAborted(options.signal)
    const key=this.#detailKey(connection,schema,table),detail=this.#details.get(key)
    // 补全、树展开、对象页共用 #details 这一条权威链路：命中整表详情时直接复用列。
    if(!options.refresh&&detail?.status==='ready'&&detail.value&&(!detail.value.detailScope||detail.value.detailScope==='full')&&detail.epoch>=(this.#columns.get(key)?.epoch||0))return detail.value
    const mirrored=this.#columns.get(key)
    if(!options.refresh&&mirrored?.status==='ready'&&mirrored.value)return mirrored.value
    // 后台预取正在拉纯列时，补全直接并入同一任务，避免为同一张表再开一路详情。
    if(!options.refresh&&mirrored?.task&&!mirrored.task.settled&&!mirrored.task.controller.signal.aborted)return this.#waitTask(mirrored.task,options.signal)
    try{
      return await this.loadTable(connection,schema,table,{...options,detailScope:undefined})
    }catch(error){
      if(this.#aborted(error,options.signal)||!isOversizeDetailError(error))throw error
      // 整表详情超过 1 MiB 时退化为纯列读取，保证补全仍可用；该结果只写入列缓存，不冒充整表详情。
      return this.#loadColumnsThin(connection,schema,table,options)
    }
  }
  /** 纯列读取：后台预取与整表详情超限时的退路，不写 #details，避免把半份结构当完整详情。 */
  #loadColumnsThin(connection:Connection,schema:string,table:string,options:LoadOptions={}):Promise<CatalogResult>{
    const key=this.#detailKey(connection,schema,table)
    if(!options.refresh){
      const detail=this.#details.get(key)
      // 整表详情已就绪或已在飞：直接并到同一路，避免同表再发一次纯列请求。
      if(detail?.status==='ready'&&detail.value)return Promise.resolve(detail.value)
      if(detail?.task&&!detail.task.settled&&!detail.task.controller.signal.aborted)return this.#waitTask(detail.task,options.signal)
    }
    return this.#load(this.#columns,key,options,'无法读取结构',
      signal=>this.#fetchCatalog(connection,{kind:'columns',schema,table,refresh:options.refresh,background:options.background},signal))
  }
  async loadTable(connection:Connection,schema:string,table:string,options:LoadOptions={}):Promise<CachedDetail>{
    this.#prune(connection);const key=this.#detailKey(connection,schema,table)
    // 单表同一时刻只允许一个 job：纯列预取在飞时先等它收敛，再决定是否补整表详情。
    const thin=this.#columns.get(key)?.task
    if(!options.refresh&&thin&&!thin.settled&&!thin.controller.signal.aborted){
      try{await this.#waitTask(thin,options.signal)}catch(error){if(options.signal?.aborted)throw error}
    }
    return this.#load<CachedDetail>(this.#details,key,options,'无法读取结构',async(signal,epoch)=>{
      const detail=await this.#fetchCatalog(connection,{kind:'table',schema,table,refresh:options.refresh,detailScope:options.detailScope,background:options.background},signal)
      const primaryKeys=Array.isArray(detail.primaryKeys)?detail.primaryKeys.map(String):resolvePrimaryKeys(connection.dialect,{columns:detail.columns,indexes:detail.indexes as {values?:Record<string,unknown>[]},constraints:detail.constraints as {values?:Record<string,unknown>[]}})
      if(this.#details.get(key)?.epoch===epoch&&!signal.aborted&&(this.#columns.get(key)?.epoch||0)<epoch)
        this.#columns.set(key,{status:'ready',value:{columns:detail.columns,collectedAt:detail.collectedAt,source:detail.source,detailScope:'columns'},epoch})
      return {...detail,primaryKeys}
    },value=>!value.detailScope||value.detailScope==='full'||value.detailScope===options.detailScope)
  }
  async loadIndexes(connection:Connection,schema:string,table:string,options:LoadOptions={}):Promise<CachedDetail>{
    this.#prune(connection);const key=this.#detailKey(connection,schema,table)
    return this.#load<CachedDetail>(this.#details,key,options,'无法读取索引',async signal=>{
      const existing=this.#details.get(key)?.value
      const page=await this.#fetchCatalog(connection,{kind:'indexes',schema,table,refresh:options.refresh,background:options.background},signal)
      const merged:CachedDetail={...(existing||{detailScope:'indexes' as const,collectedAt:page.collectedAt,source:page.source}),indexes:page.indexes,
        collectedAt:page.collectedAt||existing?.collectedAt||'',source:page.source||existing?.source||'',
        primaryKeys:existing?.primaryKeys||resolvePrimaryKeys(connection.dialect,{columns:existing?.columns,indexes:page.indexes as {values?:Record<string,unknown>[]}})}
      // 字段可能只存在于纯列镜像（预取/整表详情超限退化只写 #columns，不写 #details）：
      // 索引回执必须把这份字段带上，否则结构页「字段 + 索引」会把字段表清空。
      if(!merged.columns){const thin=this.#columns.get(key)?.value?.columns;if(thin)merged.columns=thin}
      return merged
    },value=>['actual','partial'].includes((value.indexes as {status?:string}|undefined)?.status||''))
  }
  /**
   * 同一条逻辑连接换了载体代次（worker 崩溃重连、空闲重连）：只中止旧代次在途任务，
   * 把已渲染的目录内容搬到新代次并标记 stale，由上层刷新一次；绝不因为重连清空已加载的数据。
   */
  adoptGeneration(previous: Connection, next: Connection): void {
    if (previous.id !== next.id) return
    const from = this.#generationKey(previous)
    const to = this.#generationKey(next)
    if (from === to) return
    // 迟到的旧快照（代次序号更小）不允许反向换代，否则会把新代次搬回旧键并永久拉黑。
    const fromRank = this.#generationRank.get(from) ?? 0
    const knownToRank = this.#generationRank.get(to)
    if (knownToRank !== undefined && fromRank > 0 && knownToRank < fromRank) return
    this.#retireGeneration(from)
    this.#carryGeneration(from, to)
    this.#markGeneration(to)
    this.#currentGeneration.set(next.id, to)
    this.#emit()
  }
  #carryGeneration(from: string, to: string): void {
    this.#carryMap(this.#schemas, from, to)
    this.#carryMap(this.#summaries, from, to)
    this.#carryMap(this.#tables, from, to)
    this.#carryMap(this.#details, from, to)
    this.#carryMap(this.#columns, from, to)
    this.#carryMap(this.#stats, from, to)
    for (const key of [...this.#statsQueues.keys()]) if (key.startsWith(from + '\0')) this.#statsQueues.delete(key)
    this.#statsRevision += 1
  }
  #carryMap<T>(map: Map<string, LoadState<T>>, from: string, to: string): void {
    for (const [key, entry] of [...map]) {
      if (key !== from && !key.startsWith(from + '\0')) continue
      map.delete(key)
      if (entry.value === undefined) continue
      const target = to + key.slice(from.length)
      if (map.get(target)?.value !== undefined) continue
      map.set(target, { status: 'ready', value: entry.value, epoch: ++this.#loadEpoch, stale: true })
    }
  }
  invalidateConnection(connection: Connection): void {
    const key = this.#generationKey(connection)
    this.#retireGeneration(key)
    const prefix = key + '\0'
    for (const map of [this.#schemas, this.#summaries, this.#tables, this.#details, this.#columns, this.#stats] as const) {
      for (const key of [...map.keys()]) if (key.startsWith(prefix) || key === this.#generationKey(connection)) this.#revoke(map as Map<string,LoadState<unknown>>,key)
    }
    for (const queueKey of [...this.#statsQueues.keys()]) if (queueKey === key || queueKey.startsWith(prefix)) this.#statsQueues.delete(queueKey)
    this.#statsRevision += 1
    this.#emit()
  }
  invalidateTable(connection: Connection, schema: string, table: string): void {
    const key = this.#detailKey(connection,schema,table)
    this.#revoke(this.#details,key)
    this.#revoke(this.#columns,key)
    this.#stats.delete(key)
    for (const queue of this.#statsQueues.values()) queue.pending = queue.pending.filter(name => name.toLowerCase() !== table.toLowerCase())
    this.#statsRevision += 1
    this.#emit()
  }
}
