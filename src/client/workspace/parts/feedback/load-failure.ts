/**
 * 读取失败的卡片模型：把 bridge 抛出的错误压成「状态码 + 请求 ID + 可复制诊断」。
 * 断网时 fetch 直接失败、没有 HTTP 状态码，按「无响应」呈现，不能用 0 冒充状态码。
 */
export type LoadFailure = {
  message: string
  /** HTTP 状态码；断网/传输失败时为 undefined。 */
  status?: number
  /** 本端追踪号：随请求头 `X-Request-Id` 发给宿主，失败时桥接层挂回错误对象。 */
  requestId?: string
}

export const NETWORK_LOAD_FAILURE = '网络不可达或连接服务无响应，没能读取数据库连接列表。'

export function loadFailureOf(error: unknown): LoadFailure {
  const raw = error && typeof error === 'object' ? error as { message?: unknown; httpStatus?: unknown; requestId?: unknown } : {}
  const status = typeof raw.httpStatus === 'number' && Number.isFinite(raw.httpStatus) ? raw.httpStatus : undefined
  const requestId = typeof raw.requestId === 'string' && raw.requestId ? raw.requestId : undefined
  // 传输失败的错误文案是写给「写入须核验」看的；读取场景换成读取口径，避免让用户以为要核验数据。
  const reported = typeof raw.message === 'string' ? raw.message.trim() : ''
  return {
    message: status === undefined ? NETWORK_LOAD_FAILURE : reported || `连接服务返回 HTTP ${status}。`,
    status,
    requestId,
  }
}

/** 卡片正文 + 「复制诊断」内容：首行给状态码，第二行给追踪号，一眼能报给宿主排查。 */
export function loadFailureDiagnostic(failure: LoadFailure): string {
  return [
    `数据库工作台读取失败（${failure.status === undefined ? '网络不可达' : `HTTP ${failure.status}`}）`,
    `请求 ID：${failure.requestId || '未分配'}`,
    `错误：${failure.message}`,
  ].join('\n')
}
