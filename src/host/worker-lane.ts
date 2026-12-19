/**
 * P0 通道埋点：只做「轻活 / 重活」判定与观测，不改变任何调度。
 * 判定口径与设计文档 §1.2 一致：只读且有界的目录/统计/探测/轮询为 light；
 * 用户 SQL、维护提交、Oracle 大字段、Nacos/Kafka/Redis 写入为 heavy。
 * 默认落 light，避免未知动作被误判为隔离通道。
 */
export type WorkerChannel = 'light' | 'heavy'

/** 显式写操作：即便走共用 worker 也必须按重活观测，P1 之前不能依赖默认值。 */
const HEAVY_ACTIONS = new Set([
  'query',
  'manual-query',
  'oracle-value',
  'redis-command',
  'nacos-write',
  'nacos-instance-write',
  'kafka-produce',
  'kafka-produce-batch',
  'kafka-tombstone',
  'kafka-create-topic',
  'kafka-create-partitions',
  'kafka-delete-topic',
  'kafka-create-acls',
  'kafka-set-group-offsets',
])

/**
 * 维护动作只有 execute（提交事务 / 逐步 DDL）算重活，预览与能力探测仍走轻活。
 * 注意：宿主当前只派发 revive；worker 协议里的 reconnect 没有宿主调用路径，不计入入口清单。
 */
export function workerChannel(action: string, input: { kind?: unknown; operation?: unknown } = {}): WorkerChannel {
  if (HEAVY_ACTIONS.has(action)) return 'heavy'
  if (action === 'maintenance') return input.kind === 'execute' ? 'heavy' : 'light'
  // redis-key 只有 operation 缺省或 read 是只读；rename / delete / persist / expire / xadd 等写操作算重活。
  if (action === 'redis-key') return input.operation === undefined || input.operation === 'read' ? 'light' : 'heavy'
  return 'light'
}

/** 仅诊断模式计算字节数，避免在热路径上对大结果做 JSON 序列化。 */
export function resultBytes(enabled: boolean, value: unknown): number | undefined {
  if (!enabled || value === undefined) return undefined
  try { return Buffer.byteLength(JSON.stringify(value) ?? '') } catch { return undefined }
}

/** 一次请求的埋点样本；观测字段全部可选，缺省表示该路径拿不到。 */
export interface LaneSample {
  action: string
  channel: WorkerChannel
  /** 宿主侧端到端耗时（毫秒）。 */
  ms: number
  failed?: boolean
  /** 失败时的错误码（无字符串 code 时用 name）。 */
  code?: string
  bytes?: number
  /** 同一 worker 上相邻两次请求的空闲间隔。 */
  idleMs?: number
  /** 宿主排队耗时：进入派发到 postMessage 的时间。 */
  queueMs?: number
  /** 连接归属。 */
  connection?: string
  /** worker 归属（threadId）。 */
  worker?: number
  /** 记录时刻宿主在飞请求数。 */
  inflight?: number
  /** 记录时刻同连接排队深度。 */
  depth?: number
}

export interface LaneMetric {
  action: string
  channel: WorkerChannel
  count: number
  failed: number
  p50Ms: number
  p95Ms: number
  maxMs: number
  p50QueueMs: number
  p95QueueMs: number
  maxQueueMs: number
  /** 观测到的最大在飞请求数与最大同连接排队深度。 */
  maxInflight: number
  maxDepth: number
  /** 实际参与 p50/p95 的样本数（最多 SAMPLE_LIMIT 个）。 */
  sampled: number
  /** 样本超过 SAMPLE_LIMIT 后为 true：p50/p95 只代表最近 SAMPLE_LIMIT 个样本。 */
  truncated: boolean
  lastBytes?: number
  /** 同一 worker 上相邻两次请求之间的最大空闲间隔（毫秒）。 */
  maxIdleMs?: number
  lastCode?: string
  lastConnection?: string
  /** 最近出现过的 worker threadId（最多 8 个）。 */
  workers: number[]
}

interface LaneRow {
  action: string
  channel: WorkerChannel
  count: number
  failed: number
  samples: number[]
  truncated: boolean
  queueSamples: number[]
  queueTruncated: boolean
  maxMs: number
  maxQueueMs: number
  maxIdleMs: number
  hasIdle: boolean
  maxInflight: number
  maxDepth: number
  lastBytes?: number
  lastCode?: string
  lastConnection?: string
  workers: number[]
}

/** p50/p95 的样本上限：超出后丢最旧样本，并在快照里暴露 truncated。 */
export const SAMPLE_LIMIT = 128
const WORKER_LIMIT = 8

function percentile(samples: number[], ratio: number): number {
  if (!samples.length) return 0
  const sorted = [...samples].sort((left, right) => left - right)
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * ratio) - 1))
  return Math.round(sorted[index] * 10) / 10
}

function pushSample(samples: number[], value: number): boolean {
  samples.push(value)
  if (samples.length <= SAMPLE_LIMIT) return false
  samples.shift()
  return true
}

export class LaneMetrics {
  #rows = new Map<string, LaneRow>()
  #trace?: (line: string) => void

  constructor(options: { trace?: (line: string) => void } = {}) {
    this.#trace = options.trace
  }

  get tracing(): boolean { return !!this.#trace }

  record(sample: LaneSample): void {
    const { action, channel, ms } = sample
    const key = `${channel}:${action}`
    let row = this.#rows.get(key)
    if (!row) {
      row = { action, channel, count: 0, failed: 0, samples: [], truncated: false, queueSamples: [], queueTruncated: false,
        maxMs: 0, maxQueueMs: 0, maxIdleMs: 0, hasIdle: false, maxInflight: 0, maxDepth: 0, workers: [] }
      this.#rows.set(key, row)
    }
    row.count += 1
    if (sample.failed) row.failed += 1
    row.maxMs = Math.max(row.maxMs, ms)
    row.truncated = pushSample(row.samples, ms) || row.truncated
    if (sample.queueMs !== undefined) {
      row.maxQueueMs = Math.max(row.maxQueueMs, sample.queueMs)
      row.queueTruncated = pushSample(row.queueSamples, sample.queueMs) || row.queueTruncated
    }
    if (sample.bytes !== undefined) row.lastBytes = sample.bytes
    if (sample.code !== undefined) row.lastCode = sample.code
    if (sample.idleMs !== undefined) { row.hasIdle = true; row.maxIdleMs = Math.max(row.maxIdleMs, sample.idleMs) }
    if (sample.inflight !== undefined) row.maxInflight = Math.max(row.maxInflight, sample.inflight)
    if (sample.depth !== undefined) row.maxDepth = Math.max(row.maxDepth, sample.depth)
    if (sample.connection !== undefined) row.lastConnection = sample.connection
    if (sample.worker !== undefined && !row.workers.includes(sample.worker)) {
      row.workers.push(sample.worker)
      if (row.workers.length > WORKER_LIMIT) row.workers.shift()
    }
    this.#trace?.(traceLine(sample, row.count))
  }

  snapshot(): LaneMetric[] {
    return [...this.#rows.values()].map(row => ({
      action: row.action,
      channel: row.channel,
      count: row.count,
      failed: row.failed,
      p50Ms: percentile(row.samples, 0.5),
      p95Ms: percentile(row.samples, 0.95),
      maxMs: Math.round(row.maxMs * 10) / 10,
      p50QueueMs: percentile(row.queueSamples, 0.5),
      p95QueueMs: percentile(row.queueSamples, 0.95),
      maxQueueMs: Math.round(row.maxQueueMs * 10) / 10,
      maxInflight: row.maxInflight,
      maxDepth: row.maxDepth,
      sampled: row.samples.length,
      truncated: row.truncated || row.queueTruncated,
      ...(row.lastBytes === undefined ? {} : { lastBytes: row.lastBytes }),
      ...(row.hasIdle ? { maxIdleMs: Math.round(row.maxIdleMs) } : {}),
      ...(row.lastCode === undefined ? {} : { lastCode: row.lastCode }),
      ...(row.lastConnection === undefined ? {} : { lastConnection: row.lastConnection }),
      workers: [...row.workers],
    })).sort((left, right) => left.channel === right.channel ? left.action.localeCompare(right.action) : left.channel.localeCompare(right.channel))
  }
}

function traceLine(sample: LaneSample, count: number): string {
  const queue = sample.queueMs === undefined ? undefined : Math.round(sample.queueMs * 10) / 10
  const exec = queue === undefined ? undefined : Math.round((sample.ms - sample.queueMs!) * 10) / 10
  return `[worker-lane] at=${new Date().toISOString()} action=${sample.action} channel=${sample.channel}`
    + ` connection=${sample.connection ?? '-'} worker=${sample.worker ?? '-'} ms=${Math.round(sample.ms * 10) / 10}`
    + ` queue=${queue ?? '-'} exec=${exec ?? '-'} outcome=${sample.failed ? 'error' : 'ok'} code=${sample.code ?? '-'}`
    + ` bytes=${sample.bytes ?? '-'} idle=${sample.idleMs === undefined ? '-' : Math.round(sample.idleMs)}`
    + ` inflight=${sample.inflight ?? '-'} depth=${sample.depth ?? '-'} count=${count}`
}
