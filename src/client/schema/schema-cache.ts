import { SQL_CATALOG_MAX_OFFSET } from '../../shared/limits.ts'
import { catalogObjectKind, supportsTableStats, type CatalogResult, type Connection, type WorkspaceBridge } from '../../shared/workbench.ts'
import { resolvePrimaryKeys } from '../../shared/primary-keys.ts'
import { anySignal } from '../../shared/abort-signal.ts'
import { aborted, describeCatalogError, isOversizeDetailError, restoreCancelled, unrefTimer, type LoadOptions, type LoadState, type LoadTask } from './schema-cache-support.ts'
import { SchemaStats, type TableStats, type TableStatsLoadState } from './schema-stats.ts'

export type CachedTable = {
  name: string
  kind: 'table' | 'view'
  comment: string
  record: Record<string, unknown>
}

export type CachedDetail = CatalogResult & { primaryKeys: string[] }
export type { TableStats } from './schema-stats.ts'

type PrefetchJob = { key: string; connection: Connection; work(signal: AbortSignal): Promise<void>; controller: AbortController }

export type SchemaCacheOptions = {
  now?(): number
  errorBackoffMs?: number
  prefetchConcurrency?: number
  emitCoalesceMs?: number
  /** 表级元数据（列/详情/建表语句）每类最多保留最近使用的表数，超出后按 LRU 淘汰。 */
  metadataCacheLimit?: number
  /** 后台统计通道；缺省时统计层保持 unknown，不影响表名/列链路。 */
  tableStats?: NonNullable<WorkspaceBridge['tableStats']>
}

const DEFAULT_ERROR_BACKOFF_MS = 8000
/** 目录预取并发上限；对象搜索复用同一条上限，避免为了快而抬高并发。 */
export const DEFAULT_PREFETCH_CONCURRENCY = 4
const DEFAULT_EMIT_COALESCE_MS = 120
const DEFAULT_METADATA_CACHE_LIMIT = 512
/** 后台补全重试上限：同一批统计 / 同一张表的列结构最多尝试 3 次，之后把错误留在状态里。 */
const COMPLETION_ATTEMPTS = 3
const COLUMN_RETRY_MS = 400
/** 数组结果没有 stale 字段：用不可枚举标记把服务端快照身份带到 LoadState。 */
const STALE_MARK = Symbol('catalog-stale')

function markStale<T>(value: T): T {
  if (value && typeof value === 'object') Object.defineProperty(value, STALE_MARK, { value: true, configurable: true })
  return value
}

function isStaleValue(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  if ((value as Record<symbol, unknown>)[STALE_MARK] === true) return true
  return (value as { stale?: unknown }).stale === true
}

function sectionReady(section: unknown): boolean {
  const status = (section as { status?: string } | undefined)?.status
  return status === 'actual' || status === 'partial'
}

function sectionSettled(section: unknown): boolean {
  const status = (section as { status?: string } | undefined)?.status
  return status === 'actual' || status === 'partial' || status === 'unavailable' || status === 'ok'
}

/**
 * 判断已缓存的整表详情能否直接满足本次 detailScope 请求。
 * 关键约束：MySQL 等方言的整表详情只带字段（索引/约束为 omitted），不能当作 keys 命中；
 * 反过来 keys 结果也不能冒充整表详情，否则字段/索引/约束会在页面间互相污染。
 */
function detailSatisfiesScope(value: CachedDetail, requested?: string): boolean {
  const scope = value.detailScope
  if (!requested || requested === 'full') return !scope || scope === 'full'
  if (requested === 'keys') {
    if (scope === 'keys') return true
    if (scope && scope !== 'full') return false
    const constraints = value.constraints as { status?: string } | undefined
    return !value.columnsUnavailable && sectionSettled(value.indexes) && (!constraints || constraints.status === 'omitted' || sectionSettled(constraints))
  }
  if (scope === requested) return true
  if (scope && scope !== 'full') return false
  if (requested === 'indexes') return sectionReady(value.indexes)
  return false
}

export class SchemaCache {
  #schemas = new Map<string, LoadState<Record<string, unknown>[]>>()
  #summaries = new Map<string, LoadState<CatalogResult>>()
  #tables = new Map<string, LoadState<CachedTable[]>>()
  #columns = new Map<string, LoadState<CatalogResult>>()
  #details = new Map<string, LoadState<CachedDetail>>()
  #definitions = new Map<string, LoadState<CatalogResult>>()
  #statsModel: SchemaStats
  #listeners = new Set<() => void>()
  #catalog: NonNullable<WorkspaceBridge['catalog']>
  #now: () => number
  #errorBackoffMs: number
  #prefetchConcurrency: number
  #emitCoalesceMs: number
  #metadataCacheLimit: number
  #boundedMaps = new WeakSet<object>()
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
  #loadEpoch = 0
  constructor(catalog: NonNullable<WorkspaceBridge['catalog']>, options: SchemaCacheOptions = {}) {
    this.#catalog = catalog
    this.#now = options.now || Date.now
    this.#errorBackoffMs = options.errorBackoffMs ?? DEFAULT_ERROR_BACKOFF_MS
    this.#prefetchConcurrency = Math.max(1, options.prefetchConcurrency ?? DEFAULT_PREFETCH_CONCURRENCY)
    this.#emitCoalesceMs = options.emitCoalesceMs ?? DEFAULT_EMIT_COALESCE_MS
    this.#metadataCacheLimit = Math.max(1, options.metadataCacheLimit ?? DEFAULT_METADATA_CACHE_LIMIT)
    this.#boundedMaps.add(this.#columns)
    this.#boundedMaps.add(this.#details)
    this.#boundedMaps.add(this.#definitions)
    this.#statsModel = new SchemaStats({
      tableStats: options.tableStats,
      now: () => this.#now(),
      generationKey: connection => this.#generationKey(connection),
      tablesKey: (connection, schema) => this.#tablesKey(connection, schema),
      detailKey: (connection, schema, table) => this.#detailKey(connection, schema, table),
      isRetired: generation => this.#retired.has(generation),
      inBackoff: state => this.#inBackoff(state),
      emit: () => this.#emit(),
      emitSoon: () => this.#emitSoon(),
      mergeComments: (connection, schema, byName) => this.#mergeComments(connection, schema, byName),
      nextEpoch: () => ++this.#loadEpoch,
    })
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
    for (const map of [this.#schemas, this.#summaries, this.#tables, this.#details, this.#columns, this.#definitions] as const) {
      for (const key of [...map.keys()]) {
        if (key.startsWith(prefix) && key !== gen && !key.startsWith(gen + '\0')) map.delete(key)
      }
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
    return this.#touch(this.#details, this.#detailKey(connection, schema, table))?.value
  }
  detailStatus(connection: Connection, schema: string, table: string): LoadState<CachedDetail> | undefined {
    return this.#touch(this.#details, this.#detailKey(connection, schema, table))
  }
  definitionSnapshot(connection: Connection, schema: string, table: string): CatalogResult | undefined {
    return this.#touch(this.#definitions, this.#detailKey(connection, schema, table))?.value
  }
  columnsSnapshot(connection: Connection, schema: string, table: string): CatalogResult | undefined {
    const key = this.#detailKey(connection, schema, table)
    const detail = this.#touch(this.#details, key)?.value
    return this.#touch(this.#columns, key)?.value || (detail?.detailScope === 'indexes' ? undefined : detail)
  }
  /** 后台列补全状态：最终失败保留 error，展开时可显示并重试，而不是静默丢弃。 */
  columnsStatus(connection: Connection, schema: string, table: string): LoadState<CatalogResult> | undefined {
    return this.#touch(this.#columns, this.#detailKey(connection, schema, table))
  }
  statsSnapshot(connection: Connection, schema: string, table: string): TableStats | undefined {
    return this.#statsModel.statsSnapshot(connection, schema, table)
  }
  /** UI 三态依据：undefined=未知，loading=加载中，ready+value=真实值（0 也是真实值）。 */
  statsStatus(connection: Connection, schema: string, table: string): TableStatsLoadState | undefined {
    return this.#statsModel.statsStatus(connection, schema, table)
  }
  statsRevision(): number { return this.#statsModel.statsRevision() }
  /**
   * 后台表统计：按 schema 排队、每批 100 表、可插队、全局最多 1 批在飞。
   * 不占用 catalog 的 exclusive 通道，也不会让未知统计冒充 0。
   */
  loadTableStats(connection: Connection, schema: string, tables: readonly string[], options: { priority?: boolean; force?: boolean } = {}): void {
    if (!schema || !tables.length || !supportsTableStats(connection.dialect)) return
    try { this.#prune(connection) } catch { return }
    this.#statsModel.loadTableStats(connection, schema, tables, options)
  }
  /**
   * 统计延后调度：表列表到达后不再全量排队。首屏只排约一屏的可见表，其余在空闲窗口按批补，
   * 上一批落定后才排下一批（同一时刻只有少量行显示“统计加载中”）。返回取消函数。
   * 取消只停止后续分批，已入队的批次会继续完成，因此不会留下永远转圈的行。
   */
  deferTableStats(connection: Connection, schema: string, tables: readonly string[], options: { first?: number; chunk?: number; idle?: (run: () => void) => () => void } = {}): () => void {
    return this.#statsModel.deferTableStats(connection, schema, tables, options)
  }
  /** 注释搜索等表目录分页完成后再排批，取消只停止本次搜索的后续调度。 */
  deferTableComments(connection: Connection, schema: string): (() => void) | undefined {
    if (!schema || !supportsTableStats(connection.dialect)) return
    const schedule = (tables: CachedTable[]) => {
      // 连续输入时上一轮的请求可能还在飞。保留这些表的等待状态，统计队列会跳过重复派发。
      const names = tables.filter(item => {
        if (item.comment) return false
        const state = this.statsStatus(connection, schema, item.name)
        return !state || state.status === 'loading'
      }).map(item => item.name)
      return names.length ? this.deferTableStats(connection, schema, names) : undefined
    }
    const state = this.tablesStatus(connection, schema)
    if (state?.status === 'ready' && state.value) return schedule(state.value)
    let cancelled = false
    let stop: (() => void) | undefined
    void this.loadTables(connection, schema, { background: true, batched: true }).then(tables => {
      if (!cancelled && !this.#retired.has(this.#generationKey(connection))) stop = schedule(tables)
    }, () => { /* 目录加载状态由 loadTables 维护，补全不自行重试。 */ })
    return () => { cancelled = true; stop?.() }
  }
  /**
   * 视口优先：行进入视口就补该表统计，并以 priority 插到空闲批次前面。
   * 同一合并窗口（60ms）内的多次可见回调合成一条统计语句，滚动时不会一行一条。
   */
  prioritizeTableStats(connection: Connection, schema: string, tables: readonly string[]): void {
    this.#statsModel.prioritizeTableStats(connection, schema, tables)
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
    this.#statsModel.cancelPending()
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
  /** 已有内容的库：刷新目录时按这些库逐层刷新；首载在飞的库不打断，未展开的库不额外发请求。 */
  loadedSchemas(connection: Connection): string[] {
    const prefix = this.#tablesKey(connection, '')
    const names: string[] = []
    for (const [key, entry] of this.#tables) if (key.startsWith(prefix) && entry.value !== undefined) names.push(key.slice(prefix.length))
    return names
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
    for (const map of [this.#schemas,this.#summaries,this.#tables,this.#details,this.#columns,this.#definitions]) for (const [entryKey,entry] of map) if(entryKey===key||entryKey.startsWith(key+'\0')) entry.task?.controller.abort()
    this.#jobs = this.#jobs.filter(job => this.#generationKey(job.connection) !== key)
    for (const job of this.#running) if (this.#generationKey(job.connection) === key) job.controller.abort()
    for (const controller of this.#requests.get(key) || []) controller.abort()
    // 统计层按 generation 取消：删除队列即可，在飞批次回包会被身份校验丢弃。
    this.#statsModel.retireGeneration(key)
    this.#drainPrefetch()
  }
  #aborted(error: unknown, signal?: AbortSignal): boolean {
    return aborted(error, signal)
  }
  #throwIfAborted(signal?: AbortSignal): void {
    if (!signal?.aborted) return
    throw Object.assign(new Error('请求已取消。'), { name: 'AbortError' })
  }
  async #fetchCatalog(connection: Connection, input: Parameters<NonNullable<WorkspaceBridge['catalog']>>[1], signal?: AbortSignal): Promise<CatalogResult> {
    this.#statsModel.markForeground()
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
  #touch<T>(map: Map<string, LoadState<T>>, key: string): LoadState<T> | undefined {
    const entry = map.get(key)
    if (!entry) return undefined
    map.delete(key)
    map.set(key, entry)
    return entry
  }
  #store<T>(map: Map<string, LoadState<T>>, key: string, entry: LoadState<T>): void {
    map.delete(key)
    map.set(key, entry)
    if (this.#boundedMaps.has(map) && map.size > this.#metadataCacheLimit) this.#trimMetadata(map as Map<string, LoadState<unknown>>)
  }
  #trimMetadata(map: Map<string, LoadState<unknown>>): void {
    for (const [key, entry] of map) {
      if (map.size <= this.#metadataCacheLimit) break
      if (entry.task || entry.status === 'loading') continue
      map.delete(key)
    }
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
    if(previous && this.#boundedMaps.has(map)) this.#touch(map,key)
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
    this.#store(map,key,{status:'loading',value:previous?.value,epoch,task,stale:previous?.stale,refreshing:previous?.refreshing})
    task.promise=work(controller.signal,epoch).then(value=>{
      this.#throwIfAborted(controller.signal)
      if(map.get(key)?.task!==task)throw Object.assign(new Error('目录请求已失效。'),{name:'AbortError'})
      this.#store(map,key,{status:'ready',value,epoch,...(isStaleValue(value)?{stale:true}:{})});notify();return value
    }).catch(error=>{
      if(map.get(key)?.task===task){
        // 失败/中止只能附加错误：永远保留当前已渲染的值，绝不清空或回退成更旧的快照。
        const kept=map.get(key)?.value
        if(this.#aborted(error,controller.signal)){
          if(previous?.value!==undefined){
            const restored={...previous,epoch,task:undefined,refreshing:false}
            if(previous.status==='loading')restored.status='ready'
            this.#store(map,key,restored)
          }else map.delete(key)
        }else this.#store(map,key,{status:'error',value:kept,epoch,failedAt:this.#now(),error:describeCatalogError(error,fallback)})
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
    return this.#load(this.#schemas,key,options,'无法读取数据库列表',async signal=>{
      const items:Record<string,unknown>[]=[]
      let stale=false
      for(let offset=0;offset<=SQL_CATALOG_MAX_OFFSET;offset+=100){
        const page=await this.#fetchCatalog(connection,{kind:'schemas',offset,refresh:options.refresh&&offset===0,background:options.background},signal)
        if(page.stale===true)stale=true
        items.push(...(page.items||[]));if(!page.more)break
      }return stale?markStale(items):items
    })
  }
  async loadSchemaInfo(connection:Connection,schema:string,options:LoadOptions={}):Promise<CatalogResult>{
    this.#prune(connection)
    return this.#load(this.#summaries,this.#summaryKey(connection,schema),options,'无法读取数据库信息',
      signal=>this.#fetchCatalog(connection,{kind:'schema',schema,refresh:options.refresh,background:options.background},signal))
  }
  async loadTables(connection:Connection,schema:string,options:LoadOptions={}):Promise<CachedTable[]>{
    this.#prune(connection)
    const key=this.#tablesKey(connection,schema)
    return this.#load(this.#tables,key,options,'无法读取对象',async(signal,epoch)=>{
      const items:CachedTable[]=[]
      let stale=false
      let pageIndex=0
      for(let offset=0;offset<=SQL_CATALOG_MAX_OFFSET;offset+=100){
        const page=await this.#fetchCatalog(connection,{kind:'tables',schema,offset,refresh:options.refresh&&offset===0,background:options.background},signal)
        if(page.stale===true)stale=true
        for(const row of page.items||[]){const name=String(row.name||'');if(name)items.push({name,kind:catalogObjectKind(row.kind),comment:String(row.comment||''),record:row})}
        // 每页立即发布，表名可用时间只受首页 RTT 影响，不被后续分页拖住。
        if(this.#publishPartial(this.#tables,key,epoch,items.slice())&&(!options.quiet||options.refresh)){
          if(pageIndex===0)this.#emit();else this.#emitSoon()
        }
        pageIndex+=1
        if(!page.more)break
      }return stale?markStale(items):items
    })
  }
  async loadColumns(connection:Connection,schema:string,table:string,options:LoadOptions={}):Promise<CatalogResult>{
    this.#prune(connection);this.#throwIfAborted(options.signal)
    const key=this.#detailKey(connection,schema,table),detail=this.#touch(this.#details,key)
    // 补全、树展开、对象页共用 #details 这一条权威链路：命中整表详情时直接复用列。
    if(!options.refresh&&detail?.status==='ready'&&detail.value&&(!detail.value.detailScope||detail.value.detailScope==='full')&&detail.epoch>=(this.#touch(this.#columns,key)?.epoch||0))return detail.value
    const mirrored=this.#touch(this.#columns,key)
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
      const detail=this.#touch(this.#details,key)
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
    const thin=this.#touch(this.#columns,key)?.task
    if(!options.refresh&&thin&&!thin.settled&&!thin.controller.signal.aborted){
      try{await this.#waitTask(thin,options.signal)}catch(error){if(options.signal?.aborted)throw error}
    }
    return this.#load<CachedDetail>(this.#details,key,options,'无法读取结构',async(signal,epoch)=>{
      // OB Oracle：首载先用 DESC（路径独立于字典虚表）发布字段骨架，再让完整字典详情异步覆盖。
      if(connection.dialect==='oceanbase-oracle'&&(!options.detailScope||options.detailScope==='full')&&this.#details.get(key)?.value===undefined){
        try{
          const preview=await this.#fetchCatalog(connection,{kind:'table',schema,table,refresh:options.refresh,detailScope:'preview',background:options.background},signal)
          if(!signal.aborted&&Array.isArray(preview.columns)&&preview.columns.length){
            const value:CachedDetail={...preview,columns:preview.columns,detailScope:'preview',preview:true,primaryKeys:Array.isArray(preview.primaryKeys)?preview.primaryKeys.map(String):[]}
            if(this.#publishPartial(this.#details,key,epoch,value)&&(!options.quiet||options.refresh))this.#emit()
          }
        }catch(error){
          if(this.#aborted(error,signal))throw error
          // 预览失败不阻塞完整字典详情。
        }
      }
      const detail=await this.#fetchCatalog(connection,{kind:'table',schema,table,refresh:options.refresh,detailScope:options.detailScope,background:options.background},signal)
      const primaryKeys=Array.isArray(detail.primaryKeys)?detail.primaryKeys.map(String):resolvePrimaryKeys(connection.dialect,{columns:detail.columns,indexes:detail.indexes as {values?:Record<string,unknown>[]},constraints:detail.constraints as {values?:Record<string,unknown>[]}})
      if(this.#details.get(key)?.epoch===epoch&&!signal.aborted&&(this.#columns.get(key)?.epoch||0)<epoch)
        this.#store(this.#columns,key,{status:'ready',value:{columns:detail.columns,collectedAt:detail.collectedAt,source:detail.source,detailScope:'columns'},epoch})
      return {...detail,primaryKeys}
    },value=>detailSatisfiesScope(value,options.detailScope))
  }
  /** 建表语句单独缓存，不能复用 #details 键：definition 只是单类详情，会覆盖整表结构快照。 */
  async loadTableDefinition(connection: Connection, schema: string, table: string, options: LoadOptions = {}): Promise<CatalogResult> {
    this.#prune(connection)
    const key = this.#detailKey(connection, schema, table)
    return this.#load(this.#definitions, key, options, '无法读取建表语句',
      signal => this.#fetchCatalog(connection, { kind: 'table', schema, table, detailScope: 'definition', refresh: options.refresh, background: options.background }, signal))
  }
  async loadIndexes(connection:Connection,schema:string,table:string,options:LoadOptions={}):Promise<CachedDetail>{
    this.#prune(connection);const key=this.#detailKey(connection,schema,table)
    return this.#load<CachedDetail>(this.#details,key,options,'无法读取索引',async signal=>{
      const existing=this.#touch(this.#details,key)?.value
      const page=await this.#fetchCatalog(connection,{kind:'indexes',schema,table,refresh:options.refresh,background:options.background},signal)
      const merged:CachedDetail={...(existing||{detailScope:'indexes' as const,collectedAt:page.collectedAt,source:page.source}),indexes:page.indexes,
        collectedAt:page.collectedAt||existing?.collectedAt||'',source:page.source||existing?.source||'',
        primaryKeys:existing?.primaryKeys||resolvePrimaryKeys(connection.dialect,{columns:existing?.columns,indexes:page.indexes as {values?:Record<string,unknown>[]}})}
      // 字段可能只存在于纯列镜像（预取/整表详情超限退化只写 #columns，不写 #details）：
      // 索引回执必须把这份字段带上，否则结构页「字段 + 索引」会把字段表清空。
      if(!merged.columns){const thin=this.#touch(this.#columns,key)?.value?.columns;if(thin)merged.columns=thin}
      return merged
    },value=>['actual','partial'].includes((value.indexes as {status?:string}|undefined)?.status||''))
  }
  /**
   * 同一条逻辑连接换了载体代次（worker 崩溃重连、空闲重连）：只中止旧代次在途任务，
   * 把已渲染的目录内容搬到新代次并标记 stale；自动挂载/展开只复用内容，刷新由用户手动触发，
   * 绝不因为重连清空已加载的数据。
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
    this.#carryMap(this.#definitions, from, to)
    this.#statsModel.carryGeneration(from)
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
    if (this.#currentGeneration.get(connection.id) === key) this.#currentGeneration.delete(connection.id)
    const prefix = key + '\0'
    for (const map of [this.#schemas, this.#summaries, this.#tables, this.#details, this.#columns, this.#definitions] as const) {
      for (const key of [...map.keys()]) if (key.startsWith(prefix) || key === this.#generationKey(connection)) this.#revoke(map as Map<string,LoadState<unknown>>,key)
    }
    this.#statsModel.invalidateGeneration(key)
    this.#emit()
  }
  invalidateTable(connection: Connection, schema: string, table: string): void {
    const key = this.#detailKey(connection,schema,table)
    this.#revoke(this.#details,key)
    this.#revoke(this.#columns,key)
    this.#revoke(this.#definitions,key)
    this.#statsModel.invalidateTable(connection,schema,table)
    this.#emit()
  }
}
