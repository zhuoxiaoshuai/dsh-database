import { supportsTableStats, type Connection, type TableStatsResult, type WorkspaceBridge } from '../../shared/workbench.ts'
import { delayTimer, idleWindow, unrefTimer } from './schema-cache-support.ts'

export type TableStats = TableStatsResult['items'][number]
export type TableStatsLoadState = { status: 'loading' | 'ready' | 'error'; value?: TableStats; error?: string; notice?: string; epoch: number; failedAt?: number }
type StatsQueue = { connection: Connection; schema: string; pending: string[]; running: boolean; attempts: number }
type VisibleLane = { connection: Connection; schema: string; names: Set<string>; timer?: ReturnType<typeof setTimeout> }

export type SchemaStatsHost = {
  tableStats?: NonNullable<WorkspaceBridge['tableStats']>
  now(): number
  generationKey(connection: Connection): string
  tablesKey(connection: Connection, schema: string): string
  detailKey(connection: Connection, schema: string, table: string): string
  isRetired(generation: string): boolean
  inBackoff(state: TableStatsLoadState | undefined): boolean
  emit(): void
  emitSoon(): void
  mergeComments(connection: Connection, schema: string, byName: Map<string, TableStats>): void
  nextEpoch(): number
}

const STATS_BATCH_SIZE = 100
const STATS_REPLY_LIMIT_BYTES = 256 * 1024
const STATS_YIELD_MS = 200
const STATS_FIRST_SCREEN = 24
const STATS_CHUNK_SIZE = 96
const STATS_CHUNK_POLL_MS = 200
const VIEWPORT_COALESCE_MS = 60
const COMPLETION_ATTEMPTS = 3
const STATS_RETRY_MS = 500
const STATS_ENCODER = new TextEncoder()

function statsReplyBytes(reply: unknown): number {
  try { return STATS_ENCODER.encode(JSON.stringify(reply)).byteLength } catch { return 0 }
}

export class SchemaStats {
  #stats = new Map<string, TableStatsLoadState>()
  #queues = new Map<string, StatsQueue>()
  #visibleLanes = new Map<string, VisibleLane>()
  #host: SchemaStatsHost
  #tableStats?: NonNullable<WorkspaceBridge['tableStats']>
  #active = false
  #pumpSeq = 0
  #epoch = 0
  #revision = 0
  #foregroundAt = 0
  constructor(host: SchemaStatsHost) {
    this.#host = host
    this.#tableStats = host.tableStats
  }
  statsSnapshot(connection: Connection, schema: string, table: string): TableStats | undefined {
    return this.#stats.get(this.#host.detailKey(connection, schema, table))?.value
  }
  statsStatus(connection: Connection, schema: string, table: string): TableStatsLoadState | undefined {
    return this.#stats.get(this.#host.detailKey(connection, schema, table))
  }
  statsRevision(): number { return this.#revision }
  markForeground(): void { this.#foregroundAt = this.#host.now() }
  /**
   * 后台表统计：按 schema 排队、每批 100 表、可插队、全局最多 1 批在飞。
   * 不占用 catalog 的 exclusive 通道，也不会让未知统计冒充 0。
   */
  loadTableStats(connection: Connection, schema: string, tables: readonly string[], options: { priority?: boolean; force?: boolean } = {}): void {
    if (!schema || !tables.length || !this.#tableStats || !supportsTableStats(connection.dialect)) return
    if (this.#host.isRetired(this.#host.generationKey(connection))) return
    const queueKey = this.#host.tablesKey(connection, schema)
    const existing = this.#queues.get(queueKey)
    const queue: StatsQueue = existing ?? { connection, schema, pending: [], running: false, attempts: 0 }
    const queued = new Set(queue.pending.map(name => name.toLowerCase()))
    const added: string[] = []
    const seen = new Set<string>()
    for (const raw of tables) {
      const name = String(raw || '').trim()
      if (!name) continue
      const lower = name.toLowerCase()
      if (seen.has(lower)) continue
      seen.add(lower)
      const key = this.#host.detailKey(connection, schema, name)
      const state = this.#stats.get(key)
      // force 用于用户点错误图标重试：绕过 8s 退避，但已成功/在飞的行依旧不动。
      if (state?.status === 'ready' || state?.status === 'loading' || (!options.force && this.#host.inBackoff(state))) continue
      // 先占位 loading，UI 显示“统计加载中”而不是把未知渲染成 0。
      this.#stats.set(key, { status: 'loading', epoch: ++this.#epoch })
      if (!queued.has(lower)) added.push(name)
    }
    if (options.priority) {
      const focused = new Set(tables.map(name => String(name).toLowerCase()))
      queue.pending = [...queue.pending.filter(name => focused.has(name.toLowerCase())), ...queue.pending.filter(name => !focused.has(name.toLowerCase()))]
    }
    queue.pending.push(...added)
    if (!queue.pending.length) return
    if (!existing) this.#queues.set(queueKey, queue)
    if (added.length || options.priority) {
      this.#revision += 1
      this.#host.emitSoon()
      void this.#pump(queueKey)
    }
  }
  /**
   * 统计延后调度：表列表到达后不再全量排队。首屏只排约一屏的可见表，其余在空闲窗口按批补，
   * 上一批落定后才排下一批（同一时刻只有少量行显示“统计加载中”）。返回取消函数。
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
  /** 视口优先：同一合并窗口内的多次可见回调合成一条统计请求。 */
  prioritizeTableStats(connection: Connection, schema: string, tables: readonly string[]): void {
    if (!schema || !tables.length || !this.#tableStats || !supportsTableStats(connection.dialect)) return
    if (this.#host.isRetired(this.#host.generationKey(connection))) return
    const key = this.#host.tablesKey(connection, schema)
    let lane = this.#visibleLanes.get(key)
    if (!lane) { lane = { connection, schema, names: new Set() }; this.#visibleLanes.set(key, lane) }
    for (const raw of tables) { const name = String(raw || '').trim(); if (name) lane.names.add(name) }
    if (lane.timer) return
    lane.timer = setTimeout(() => {
      if (this.#visibleLanes.get(key) !== lane) return
      lane!.timer = undefined
      this.#visibleLanes.delete(key)
      const names = [...lane!.names]
      lane!.names.clear()
      if (names.length) this.loadTableStats(lane!.connection, lane!.schema, names, { priority: true })
    }, VIEWPORT_COALESCE_MS)
    unrefTimer(lane.timer)
  }
  async #pump(queueKey: string): Promise<void> {
    if (this.#active) return
    const queue = this.#queues.get(queueKey)
    if (!queue || queue.running || !queue.pending.length || !this.#tableStats) return
    this.#active = true
    queue.running = true
    const pump = ++this.#pumpSeq
    let batchSize = STATS_BATCH_SIZE
    try {
      while (queue.pending.length) {
        if (this.#queues.get(queueKey) !== queue || this.#host.isRetired(this.#host.generationKey(queue.connection))) return
        // 批间让路：前台目录请求静默 200ms 后才发下一批。
        const waitMs = this.#foregroundAt + STATS_YIELD_MS - this.#host.now()
        if (waitMs > 0) await new Promise<void>(resolve => { const timer = setTimeout(resolve, waitMs); unrefTimer(timer) })
        if (this.#queues.get(queueKey) !== queue) return
        const batch = queue.pending.splice(0, batchSize)
        const epoch = ++this.#epoch
        let reply: TableStatsResult
        try {
          reply = await this.#tableStats(queue.connection, { schema: queue.schema, tables: batch })
        } catch (error) {
          if (this.#queues.get(queueKey) !== queue) return
          queue.attempts += 1
          // 补全最多尝试 3 次：还失败就写错误状态并停止，不静默丢弃、也不无限重试。
          if (queue.attempts < COMPLETION_ATTEMPTS && !this.#host.isRetired(this.#host.generationKey(queue.connection))) {
            batchSize = Math.max(1, Math.min(batchSize, Math.ceil(batch.length / 2)))
            queue.pending.unshift(...batch)
            this.#revision += 1
            this.#host.emitSoon()
            await new Promise<void>(resolve => { const timer = setTimeout(resolve, STATS_RETRY_MS * queue.attempts); unrefTimer(timer) })
            continue
          }
          for (const name of batch) {
            const key = this.#host.detailKey(queue.connection, queue.schema, name)
            if (this.#stats.get(key)?.status === 'ready') continue
            this.#stats.set(key, { status: 'error', epoch, failedAt: this.#host.now(), error: error instanceof Error ? error.message : '无法读取表统计' })
          }
          // 队列停止时，缩批退回和后来入队的表都不能遗留 loading 占位。
          for (const name of queue.pending) {
            const key = this.#host.detailKey(queue.connection, queue.schema, name)
            if (this.#stats.get(key)?.status === 'loading') this.#stats.delete(key)
          }
          queue.pending = []
          queue.attempts = 0
          this.#revision += 1
          this.#host.emit()
          return
        }
        if (this.#queues.get(queueKey) !== queue || this.#host.isRetired(this.#host.generationKey(queue.connection))) return
        const byName = new Map<string, TableStats>()
        for (const row of reply.items || []) { const name = String(row?.name || '').toLowerCase(); if (name) byName.set(name, row) }
        for (const name of batch) {
          const key = this.#host.detailKey(queue.connection, queue.schema, name)
          const state = this.#stats.get(key)
          if (state && state.epoch > epoch) continue
          const value = byName.get(name.toLowerCase())
          // 后端读到统计但被权限/字典熔断拒绝时 source 会以「统计不可用」开头：保留原因，右栏不再只显示 —。
          const notice = !value && /^统计不可用/.test(String(reply.source || '')) ? String(reply.source) : undefined
          this.#stats.set(key, { status: 'ready', value, epoch, ...(notice ? { notice } : {}) })
        }
        this.#host.mergeComments(queue.connection, queue.schema, byName)
        queue.attempts = 0
        if (statsReplyBytes(reply) > STATS_REPLY_LIMIT_BYTES && batchSize > 1) batchSize = Math.max(1, Math.floor(batchSize / 2))
        this.#revision += 1
        this.#host.emitSoon()
        await new Promise<void>(resolve => { const timer = setTimeout(resolve, 0); unrefTimer(timer) })
      }
    } finally {
      queue.running = false
      if (this.#queues.get(queueKey) === queue && (!queue.pending.length || this.#host.isRetired(this.#host.generationKey(queue.connection)))) this.#queues.delete(queueKey)
      // 只有当前这一泵能释放占位：cancelPending 之后旧泵的 await 才返回。
      if (pump === this.#pumpSeq) {
        this.#active = false
        if (this.#queues.get(queueKey) === queue && queue.pending.length) void this.#pump(queueKey)
        else this.#drain()
      }
    }
  }
  #drain(): void {
    if (this.#active) return
    for (const [key, queue] of this.#queues) if (queue.pending.length) { void this.#pump(key); return }
  }
  cancelPending(): void {
    // 统计批次不强杀在飞请求：清空队列后，回包会因队列身份不匹配被丢弃。
    this.#dropAllLanes()
    this.#queues.clear()
    this.#pumpSeq++
    this.#active = false
  }
  retireGeneration(generation: string): void {
    this.#dropGenerationLanes(generation)
    for (const queueKey of [...this.#queues.keys()]) if (queueKey.startsWith(generation + '\0')) this.#queues.delete(queueKey)
    for (const key of [...this.#stats.keys()]) if (key === generation || key.startsWith(generation + '\0')) this.#stats.delete(key)
    this.#revision += 1
  }
  carryGeneration(from: string): void {
    this.#dropGenerationLanes(from)
    for (const key of [...this.#queues.keys()]) if (key.startsWith(from + '\0')) this.#queues.delete(key)
    this.#revision += 1
  }
  #dropAllLanes(): void {
    for (const lane of this.#visibleLanes.values()) if (lane.timer) clearTimeout(lane.timer)
    this.#visibleLanes.clear()
  }
  #dropGenerationLanes(generation: string): void {
    for (const [key, lane] of [...this.#visibleLanes]) {
      if (key !== generation && !key.startsWith(generation + '\0')) continue
      if (lane.timer) clearTimeout(lane.timer)
      this.#visibleLanes.delete(key)
    }
  }
  invalidateTable(connection: Connection, schema: string, table: string): void {
    this.#stats.delete(this.#host.detailKey(connection, schema, table))
    for (const queue of this.#queues.values()) queue.pending = queue.pending.filter(name => name.toLowerCase() !== table.toLowerCase())
    this.#revision += 1
  }
  invalidateGeneration(generation: string): void {
    for (const key of [...this.#stats.keys()]) if (key === generation || key.startsWith(generation + '\0')) this.#stats.delete(key)
    this.retireGeneration(generation)
  }
}
