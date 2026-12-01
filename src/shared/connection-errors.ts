export const CONNECTION_ERROR_CODES = {
  offline: 'connection_offline',
  stale: 'connection_stale',
  closed: 'connection_closed',
  session: 'session_invalid',
  busy: 'connection_busy',
  timeout: 'connection_timeout',
  cancelled: 'request_cancelled',
  // 失败域拆码：stale 只保留「代次过期」语义，其余三种性质不同的事件各自成码。
  carrierDropped: 'carrier_dropped',
  resourceEpoch: 'resource_epoch',
  queueDrained: 'queue_drained',
} as const

export type ConnectionErrorCode = typeof CONNECTION_ERROR_CODES[keyof typeof CONNECTION_ERROR_CODES]

const OFFLINE_CODES = new Set<string>([
  CONNECTION_ERROR_CODES.offline,
  CONNECTION_ERROR_CODES.closed,
])

export class ConnectionRequestError extends Error {
  readonly code?: ConnectionErrorCode | string
  readonly connectionId?: string
  constructor(message: string, code?: ConnectionErrorCode | string, connectionId?: string) {
    super(message)
    this.name = 'ConnectionRequestError'
    this.code = code
    this.connectionId = connectionId
  }
}

export type RequestPhase = 'before-fetch' | 'fetch' | 'response'

/** HTTP dispatch is not evidence of database dispatch or rollback. */
export function transportRequestError(message: string, connectionId: string | undefined, requestPhase: RequestPhase) {
  return Object.assign(new ConnectionRequestError(message, requestPhase === 'before-fetch' ? CONNECTION_ERROR_CODES.cancelled : undefined, connectionId), {
    requestPhase, trustedReceipt: false, effect: requestPhase === 'before-fetch' ? 'none' : 'unknown',
    phase: requestPhase === 'before-fetch' ? 'check' : 'receipt',
  })
}

export class ServiceError extends Error {
  readonly code: ConnectionErrorCode
  constructor(message: string, code: ConnectionErrorCode) {
    super(message)
    this.name = 'ServiceError'
    this.code = code
  }
}

export function inferConnectionErrorCode(message: string): ConnectionErrorCode | undefined {
  if (/当前对话已失效|不属于当前对话/.test(message)) return CONNECTION_ERROR_CODES.session
  if (/请先连接数据库|连接不存在/.test(message)) return CONNECTION_ERROR_CODES.offline
  // 拆码文案必须先于 stale/closed 判定，避免被「已变化/已断开」类宽松正则吞掉。
  if (/连接载体已断开/.test(message)) return CONNECTION_ERROR_CODES.carrierDropped
  if (/资源已变化/.test(message)) return CONNECTION_ERROR_CODES.resourceEpoch
  if (/排队请求已中断/.test(message)) return CONNECTION_ERROR_CODES.queueDrained
  if (/连接已变化|连接或对话已变化|原连接已变化/.test(message)) return CONNECTION_ERROR_CODES.stale
  if (/连接已关闭|连接已中断/.test(message)) return CONNECTION_ERROR_CODES.closed
  if (/正在保存|正在维护|维护操作正在执行|正在处理请求|排队已满|已有查询正在执行/.test(message)) return CONNECTION_ERROR_CODES.busy
  if (/超时|维护超时/.test(message)) return CONNECTION_ERROR_CODES.timeout
  if (/已取消|aborted/i.test(message)) return CONNECTION_ERROR_CODES.cancelled
  return undefined
}

export function errorCodeOf(error: unknown): string | undefined {
  if (error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string') {
    return (error as { code: string }).code
  }
  return undefined
}

export function connectionIdOf(error: unknown): string | undefined {
  if (error && typeof error === 'object' && 'connectionId' in error && typeof (error as { connectionId?: unknown }).connectionId === 'string') {
    return (error as { connectionId: string }).connectionId
  }
  return undefined
}

export function isAbortError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true
  if (errorCodeOf(error) === CONNECTION_ERROR_CODES.cancelled) return true
  if (error && typeof error === 'object' && 'name' in error && (error as { name?: string }).name === 'AbortError') return true
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  return /aborted|AbortError|请求已取消|读取已取消/i.test(message)
}

export function shouldMarkConnectionOffline(code?: string, message = ''): boolean {
  if (code === CONNECTION_ERROR_CODES.cancelled || isAbortError(message ? new Error(message) : undefined)) return false
  if (code === CONNECTION_ERROR_CODES.stale || code === CONNECTION_ERROR_CODES.session || code === CONNECTION_ERROR_CODES.busy || code === CONNECTION_ERROR_CODES.timeout) return false
  // 拆码三事件均非连接不可用：载体断开可重连、资源换代可重试、排队中断可重试。
  if (code === CONNECTION_ERROR_CODES.carrierDropped || code === CONNECTION_ERROR_CODES.resourceEpoch || code === CONNECTION_ERROR_CODES.queueDrained) return false
  if (code && OFFLINE_CODES.has(code)) return true
  return /请先连接数据库|连接不存在|连接已关闭|连接已中断/.test(message)
}

export function keepResultOnFailure(message: string, code?: string): boolean {
  if (code === CONNECTION_ERROR_CODES.stale || code === CONNECTION_ERROR_CODES.session) return true
  // 拆码事件发生时已有结果仍可信：迟到结果被丢弃不代表旧结果失效。
  if (code === CONNECTION_ERROR_CODES.carrierDropped || code === CONNECTION_ERROR_CODES.resourceEpoch || code === CONNECTION_ERROR_CODES.queueDrained) return true
  return shouldMarkConnectionOffline(code, message) || /结果未知|维护超时|连接已变化|当前对话已失效/.test(message)
}

export function httpStatusForConnectionError(code?: string): number {
  return code === CONNECTION_ERROR_CODES.session ? 404 : 400
}
