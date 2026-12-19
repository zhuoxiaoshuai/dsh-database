/** 消费消息抽屉的纯模型：窗口方向、offset 运算、PEEK 返回解析与状态判定。 */
export type LagdTab = 'lag' | 'history'

export type LagdBytes = { kind: 'null' | 'text' | 'binary' | string; text?: string; base64?: string; length?: number; truncated?: boolean }
export type LagdMessage = {
  offset: string
  timestamp?: string
  key?: LagdBytes
  value?: LagdBytes
  headers?: Record<string, LagdBytes | LagdBytes[]>
}

export type LagdPartition = {
  partition: number
  current?: string | null
  end?: string | null
  earliest?: string | null
  lag?: string | null
  status?: string | null
}

export type LagdWindow = { fromOffset: string; limit: number; total: number; remaining: number }

export const LAGD_PAGE = 20

export function parseOffset(value: string | number | null | undefined): bigint | null {
  if (value === null || value === undefined) return null
  const text = String(value).trim()
  if (!/^(0|[1-9]\d*)$/.test(text)) return null
  try { return BigInt(text) } catch { return null }
}

export function lagdStatusKind(status?: string | null): 'normal' | 'non-normal' {
  return !status || status === 'normal' ? 'normal' : 'non-normal'
}

export function lagdEmptyMeta(partition: LagdPartition): { partition: number; current: bigint; end: bigint; earliest: bigint; hasLag: boolean; hasHistory: boolean; status: string } | null {
  const current = parseOffset(partition.current)
  const end = parseOffset(partition.end)
  const earliest = parseOffset(partition.earliest)
  if (current === null || end === null || earliest === null) return null
  if (lagdStatusKind(partition.status) !== 'normal') return null
  if (earliest > current || current > end) return null
  return { partition: partition.partition, current, end, earliest, hasLag: end > current, hasHistory: current > earliest, status: 'normal' }
}

/** 规划一页窗口：积压 [current,end) 升序，历史 [earliest,current) 倒序；cursor 是下一页尚未读取的边界。 */
export function lagdWindow(tab: LagdTab, current: bigint, earliest: bigint, end: bigint, cursor?: bigint | null, limit = LAGD_PAGE): LagdWindow | null {
  const size = BigInt(Math.max(1, Math.min(LAGD_PAGE, Math.trunc(limit || LAGD_PAGE))))
  if (tab === 'lag') {
    const start = cursor ?? current
    if (start < current || start >= end) return null
    const remaining = end - start
    const count = remaining < size ? Number(remaining) : Number(size)
    return { fromOffset: start.toString(), limit: count, total: Number(end - current), remaining: Number(remaining) }
  }
  const upper = cursor ?? current
  if (upper > current || upper <= earliest) return null
  const remaining = upper - earliest
  const count = remaining < size ? Number(remaining) : Number(size)
  const from = upper - BigInt(count)
  return { fromOffset: from.toString(), limit: count, total: Number(current - earliest), remaining: Number(remaining) }
}

export function lagdNextCursor(tab: LagdTab, cursor: bigint | null, messages: readonly LagdMessage[]): bigint | null {
  if (!messages.length) return cursor
  const offsets = messages.map(item => parseOffset(item.offset)).filter((item): item is bigint => item !== null)
  if (!offsets.length) return cursor
  if (tab === 'lag') {
    const max = offsets.reduce((a, b) => a > b ? a : b)
    return max + 1n
  }
  const min = offsets.reduce((a, b) => a < b ? a : b)
  return min
}

export function lagdSortDedupe(tab: LagdTab, messages: readonly LagdMessage[]): LagdMessage[] {
  const map = new Map<string, LagdMessage>()
  for (const item of messages) map.set(item.offset, item)
  const list = [...map.values()]
  list.sort((a, b) => {
    const left = parseOffset(a.offset) ?? 0n, right = parseOffset(b.offset) ?? 0n
    return tab === 'lag' ? (left < right ? -1 : left > right ? 1 : 0) : (left > right ? -1 : left < right ? 1 : 0)
  })
  return list
}

export type LagdPeekEnvelope = {
  messages: LagdMessage[]
  complete: boolean
  reason?: string
  warning?: string
  high?: string
  start?: string
  elapsedMs?: number
  collectedAt?: string
}

/** 兼容裸 PEEK 结果与宿主 { executionStatus, ...payload } / { payload } / { result } 包装。 */
export function lagdParsePeek(raw: unknown): LagdPeekEnvelope {
  if (!raw || typeof raw !== 'object') throw new Error('读取结果为空。')
  const outer = raw as Record<string, unknown>
  const status = outer.executionStatus ?? outer.status
  if (typeof status === 'string' && status !== 'succeeded' && status !== 'ok' && status !== 'success') {
    const err = outer.error as { message?: string } | string | undefined
    const message = typeof err === 'string' ? err : err?.message || (typeof outer.message === 'string' ? outer.message : '') || `读取失败（${status}）。`
    throw new Error(message)
  }
  const nested = [outer.payload, outer.result, outer.data].find(item => item && typeof item === 'object' && ('messages' in (item as object) || (item as { kind?: string }).kind === 'peek'))
  const body = (nested && typeof nested === 'object' ? nested : outer) as Record<string, unknown>
  const messages = Array.isArray(body.messages) ? body.messages.filter(item => item && typeof item === 'object') as LagdMessage[] : []
  return {
    messages,
    complete: body.complete !== false,
    reason: typeof body.reason === 'string' ? body.reason : undefined,
    warning: typeof body.warning === 'string' ? body.warning : typeof outer.warning === 'string' ? outer.warning : undefined,
    high: body.high != null ? String(body.high) : undefined,
    start: body.start != null ? String(body.start) : undefined,
    elapsedMs: typeof body.elapsedMs === 'number' ? body.elapsedMs : undefined,
    collectedAt: typeof body.collectedAt === 'string' ? body.collectedAt : undefined,
  }
}

export function kafkaBytesText(value?: LagdBytes | null, max = 120): string {
  if (!value || value.kind === 'null') return 'null'
  if (value.kind === 'text') {
    const text = value.text || ''
    return text.length > max ? `${text.slice(0, max)}…` : text
  }
  const base64 = value.base64 || ''
  return `base64:${base64.length > max ? `${base64.slice(0, max)}…` : base64}`
}

export function kafkaBytesSize(value?: LagdBytes | null): number {
  return value?.length ?? (value?.kind === 'text' ? (value.text || '').length : value?.base64 ? value.base64.length : 0)
}

export function kafkaTimeText(timestamp: string | number | undefined): string {
  if (timestamp == null || timestamp === '') return '—'
  if (typeof timestamp === 'number') {
    const date = new Date(timestamp)
    return Number.isNaN(date.getTime()) ? String(timestamp) : date.toLocaleTimeString('zh-CN', { hour12: false })
  }
  const text = String(timestamp)
  const match = text.match(/(\d{1,2}:\d{2}:\d{2}(?:\.\d+)?)/)
  if (match) return match[1]
  const date = new Date(text)
  return Number.isNaN(date.getTime()) ? text : date.toLocaleTimeString('zh-CN', { hour12: false })
}

export function kafkaTimeFull(timestamp: string | number | undefined): string {
  if (timestamp == null || timestamp === '') return '—'
  const n = typeof timestamp === 'number' ? timestamp : Date.parse(String(timestamp))
  if (Number.isNaN(n)) return String(timestamp)
  const date = new Date(n)
  const pad = (v: number, len = 2) => String(v).padStart(len, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`
}

export function lagdReplayCommand(topic: string, partition: number, message: LagdMessage): string | undefined {
  const source = (value?: LagdBytes): string | { base64: string } | undefined => {
    if (!value || value.truncated || value.kind === 'null') return undefined
    return value.kind === 'text' ? value.text || '' : { base64: value.base64 || '' }
  }
  const value = source(message.value)
  if (value === undefined) return undefined
  const key = source(message.key)
  if (message.key && message.key.kind !== 'null' && key === undefined) return undefined
  const headers: Record<string, unknown> = {}
  for (const [name, item] of Object.entries(message.headers || {})) {
    const parts = (Array.isArray(item) ? item : [item]).map(source)
    if (parts.some(part => part === undefined)) return undefined
    headers[name] = Array.isArray(item) ? parts : parts[0]
  }
  return `PRODUCE ${JSON.stringify({ topic, ...(key !== undefined ? { key } : {}), value, ...(Object.keys(headers).length ? { headers } : {}), replayFrom: { topic, partition, offset: message.offset } })}`
}