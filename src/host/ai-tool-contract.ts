import { CONNECTION_ERROR_CODES, inferConnectionErrorCode } from '../shared/connection-errors.ts'
import { DEFAULT_QUERY_ROW_LIMIT } from '../shared/limits.ts'
import { isRecord } from '../shared/workbench.ts'
import { buildAttempt, type Attempt, type AttemptLayer } from './attempt.ts'
import { classifySqlError, guessTableFromSql, type SqlErrorCause } from './sql-error-taxonomy.ts'

type JsonRecord = Record<string, unknown>

type FailureDetails = {
  code?: unknown
  category?: string
  cause?: unknown
  effect?: unknown
  phase?: unknown
  databaseCode?: unknown
  executionId?: unknown
  executionStatus?: unknown
  cancelled?: unknown
  errno?: unknown
  sqlState?: unknown
  vendorCode?: unknown
}

function statusToolFor(tool: string): string {
  if (tool.startsWith('kafka_')) return 'kafka_status'
  if (tool.startsWith('redis_')) return 'redis_status'
  if (tool.startsWith('nacos_')) return 'nacos_status'
  return 'database_status'
}

function catalogToolFor(tool: string): string {
  return tool.startsWith('database_') ? 'database_catalog' : statusToolFor(tool)
}

function truncationReasons(record: JsonRecord): string[] {
  const reasons: string[] = []
  if (record.truncated === true) reasons.push('truncated')
  if (record.more === true) reasons.push('more')
  if (record.complete === false) reasons.push('complete=false')
  if (typeof record.nextCursor === 'string' && record.nextCursor !== '') reasons.push('nextCursor')
  return reasons
}

/** 分页/截断统一给出可直接照抄的下一页调用，而不是让模型自己猜字段语义。 */
function nextExample(tool: string, args: JsonRecord, record: JsonRecord): JsonRecord[] | undefined {
  if (typeof record.nextCursor === 'string' && record.nextCursor !== '') {
    return [{ tool, args: { ...args, cursor: record.nextCursor } }]
  }
  if (record.more === true) {
    const offset = Number.isFinite(Number(args.offset)) ? Number(args.offset) : 0
    const items = Array.isArray(record.items) ? record.items.length : 0
    return [{ tool, args: { ...args, offset: offset + items }, ...(items === 0 ? { note: '本页条数未知，请按实际返回条数递增 offset。' } : {}) }]
  }
  if (record.truncated === true) {
    const limit = Number.isFinite(Number(args.limit)) && Number(args.limit) > 0 ? Number(args.limit) : DEFAULT_QUERY_ROW_LIMIT
    // 服务端单次行数硬封顶 DEFAULT_QUERY_ROW_LIMIT；继续增大 limit 只会拿回同样多的行，引导模型死循环。
    if (limit >= DEFAULT_QUERY_ROW_LIMIT) {
      return [{ tool, args, note: `已达单次行数上限（${DEFAULT_QUERY_ROW_LIMIT}），请收窄 WHERE 条件或分页查询，不要继续增大 limit。` }]
    }
    return [{ tool, args: { ...args, limit: Math.min(Math.max(limit + 1, limit * 2), DEFAULT_QUERY_ROW_LIMIT) } }]
  }
  return undefined
}

/**
 * AI 工具统一出口：不改各家族原字段，只派生顶格 truncated 与 resultMeta，
 * 让模型在任何一个家族里都能用同一个信号判断“结果是否完整”。
 *
 * 同时兜住失败信封：各家族内部散落着多种 `ok:false` 形状（多语句回执、软失败等），
 * 以前它们绕过了 `aiToolFailure`，模型看到的字段集合每次都不一样。
 */
export function aiToolResult(tool: string, args: Record<string, unknown>, value: unknown): unknown {
  if (typeof value !== 'string') return value
  let parsed: unknown
  try { parsed = JSON.parse(value) } catch { return value }
  if (!isRecord(parsed)) return value
  // 只在严格 false 时补齐，成功回包与非失败形状一概不动。
  const record: JsonRecord = parsed.ok === false ? normalizeFailureRecord(tool, args, parsed) : parsed

  const reasons = truncationReasons(record)
  const declared = typeof record.truncated === 'boolean' ? record.truncated : undefined
  if (declared === undefined) record.truncated = reasons.length > 0
  const truncated = record.truncated === true
  if (!isRecord(record.resultMeta)) record.resultMeta = { tool, truncated, reasons }
  if (truncated && !Array.isArray(record.next)) {
    const next = nextExample(tool, args, record)
    if (next) record.next = next
  }
  return JSON.stringify(record)
}

function failureText(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  if (typeof error === 'string' && error) return error
  try { return JSON.stringify(error) } catch { return String(error) }
}

function failureDetails(error: unknown): FailureDetails {
  return error !== null && typeof error === 'object' ? error as FailureDetails : {}
}

function forbidden(details: FailureDetails, message: string): boolean {
  if (details.effect === 'unknown' || details.executionStatus === 'unknown') return true
  if (details.cancelled === true) return true
  return /结果未知/.test(message)
}

/** 把 code / errno / SQLSTATE / 文案统一映射成模型可判定的类别，结构化信息优先于文案。 */
function failureCategory(details: FailureDetails, message: string): { category: string; cause?: SqlErrorCause } {
  // 取消优先于“结果未知”，否则取消会被误报成需要核验的未知结果。
  if (details.cancelled === true || /请求已取消|读取已取消|aborted|AbortError/i.test(message)) return { category: 'cancelled' }
  if (forbidden(details, message)) return { category: 'unknown-outcome' }
  if (details.category === 'unknown-outcome') return { category: 'unknown-outcome' }

  // 驱动带回了 errno / SQLSTATE 就直接用，不再拿中文文案猜。
  const structured = classifySqlError(details)
  if (structured) return { category: structured.category, cause: structured.cause }

  const code = typeof details.code === 'string' ? details.code : inferConnectionErrorCode(message)
  if (code === CONNECTION_ERROR_CODES.offline || code === CONNECTION_ERROR_CODES.closed) return { category: 'connection-missing' }
  if (code === CONNECTION_ERROR_CODES.stale || code === CONNECTION_ERROR_CODES.session) return { category: 'connection-changed' }
  // 载体断开同样视为连接状态变化；资源换代与排队连坐未执行业务操作，可直接重试。
  if (code === CONNECTION_ERROR_CODES.carrierDropped) return { category: 'connection-changed' }
  if (code === CONNECTION_ERROR_CODES.resourceEpoch || code === CONNECTION_ERROR_CODES.queueDrained) return { category: 'retryable' }
  if (code === CONNECTION_ERROR_CODES.busy) return { category: 'busy' }
  if (code === CONNECTION_ERROR_CODES.timeout) return { category: 'timeout' }
  if (code === CONNECTION_ERROR_CODES.cancelled) return { category: 'cancelled' }
  if (/请先在数据库工作台输入密码登录/.test(message)) return { category: 'no-password' }
  if (/权限|无权|只读|不允许|未授权|拒绝访问/.test(message)) return { category: 'permission-denied' }
  if (/超时/.test(message)) return { category: 'timeout' }
  if (/断开|网络|ECONN|socket/i.test(message)) return { category: 'disconnected' }
  if (/invalid arguments|不是已声明|additionalProperties|必须|请提供|请传|不支持|最多|不能|禁止|须为|格式|无效/.test(message)) return { category: 'validation' }
  return { category: 'execution-failed' }
}

const RETRYABLE = new Set(['connection-missing', 'busy', 'timeout', 'disconnected', 'validation', 'retryable'])

/**
 * `next` 按 cause 定向：以前一律给 `database_status`，与「列名不存在」这类错误完全无关，
 * 等于把调用方送去查连接状态。
 */
function failureNext(tool: string, category: string, cause?: SqlErrorCause, args: JsonRecord = {}): JsonRecord[] {
  const status = statusToolFor(tool)
  const catalog = catalogToolFor(tool)
  const schema = typeof args.schema === 'string' && args.schema ? args.schema : undefined
  const table = guessTableFromSql(args.sql) ?? (typeof args.table === 'string' && args.table ? args.table : undefined)

  switch (cause) {
    case 'missing-column':
      return [{
        tool: catalog,
        args: { kind: 'table', ...(schema ? { schema } : {}), ...(table ? { table } : {}) },
        note: '字段不存在：先取列清单再改写 SQL；重试原句一定还是失败。',
      }]
    case 'missing-table':
      return [{
        tool: catalog,
        args: { kind: 'tables', ...(schema ? { schema } : {}), ...(table ? { search: table } : {}) },
        note: '表不存在：先确认表名与库名，不要重试原 SQL。',
      }]
    case 'permission':
      return [{ tool: status, args: {}, note: '账号无权限：换连接或请 DBA 授权；重试同一条一定还是失败。' }]
    case 'readonly':
      return [{ tool: status, args: {}, note: '该环境只读：UAT/PVT 不允许写入，改用 SIT 连接。' }]
    case 'timeout':
      return [{ tool, args: { ...args, limit: 200 }, note: '超时：加 LIMIT 或收窄 WHERE 后重试。' }]
    case 'deadlock':
      return [{ tool, args, note: '死锁/锁等待：可原样重试一次，仍失败就拆小事务。' }]
    case 'connection':
      return [{ tool: status, args: {}, note: '连接已断开：先确认连接在线再重试。' }]
    case 'syntax':
      return [{ tool, args: {}, note: '语法错误：按 message 定位改写，不要盲目重试。' }]
    default:
      break
  }

  if (category === 'no-password') return [{ tool: status, args: {}, note: '请用户先在数据库工作台输入密码登录，然后重试。' }]
  if (category === 'unknown-outcome') return [{ tool: status, args: {}, note: '先核验结果，不要重试原操作。' }]
  if (category === 'validation') return [{ tool, args: {}, note: '按提示修正参数后重试。' }]
  if (category === 'retryable') return [{ tool, args: {}, note: '请求未执行即被中断，可直接重试原操作。' }]
  return [{ tool: status, args: {} }]
}

export type FailureRecordInput = {
  tool: string
  args?: JsonRecord
  category: string
  code: string
  cause?: SqlErrorCause
  error: string
  retryable: boolean
  next?: JsonRecord[]
  /** 本次动作的执行回执：SQL 文本指纹 + 发没发、发到哪层。 */
  attempt?: Attempt
  /** 家族自有字段（steps / statements / executionId / phase / effect …）平铺叠加。 */
  extra?: JsonRecord
}

const PRE_DISPATCH_CODES = new Set(['SCHEMA_REQUIRED', 'INVALID_PAYLOAD', 'VALIDATION_FAILED', 'NOT_RUN', 'POLICY_DENIED'])

/**
 * 失败时的执行回执。判定优先级与设计文档一致：
 * 库回了错误码 → 语句确实到了库里；phase=check → 没过派发；连接类 → 没到。
 * 拿不到 sql 的失败（如 database_status）不生成回执，避免噪声。
 */
function attemptForFailure(
  args: JsonRecord,
  details: FailureDetails,
  category: string,
): Attempt | undefined {
  const sql = typeof args.sql === 'string' && args.sql.trim() ? args.sql : undefined
  if (!sql) return undefined
  const hasDriverCode = details.errno !== undefined
    || details.databaseCode !== undefined
    || typeof details.sqlState === 'string'
  let sent = true
  let layer: AttemptLayer = 'transport'
  // 顺序即语义，别按「有没有错误码」一刀切：
  // 1) 连接类（含 SQLSTATE 08xx → disconnected）说明语句没到库，先于错误码判定；
  // 2) 结果未知（写操作可能已生效）必须先于错误码判定，否则会被误报成「库已拒绝」→ 重复提交；
  // 3) 其余带驱动错误码的，才是「到了库、被库拒绝」。
  if (category === 'connection-missing' || category === 'connection-changed' || category === 'disconnected') {
    sent = false
    layer = 'transport'
  } else if (details.effect === 'unknown' || category === 'unknown-outcome') {
    sent = true
    layer = 'transport'
  } else if (hasDriverCode) {
    layer = 'upstream'
  } else if (details.phase === 'check' || details.executionStatus === 'not-run') {
    sent = false
    layer = 'prepare'
  } else if (typeof details.code === 'string' && PRE_DISPATCH_CODES.has(details.code)) {
    // 缺少 schema、参数非法这类在派发前就被拦下：重试原句不会有任何变化。
    sent = false
    layer = 'validate'
  } else if (category === 'validation' || category === 'no-password') {
    sent = false
    layer = 'validate'
  }
  const target = (typeof args.schema === 'string' && args.schema)
    || (typeof args.connectionId === 'string' && args.connectionId)
    || '(sql)'
  return buildAttempt({ method: 'SQL', target, headers: {}, body: sql, sent, layer })
}

/** 统一失败骨架：任何失败形状都能用它表达，避免每个工具各写一套。 */
export function failureRecord(input: FailureRecordInput): JsonRecord {
  return {
    ok: false,
    category: input.category,
    code: input.code,
    ...(input.cause ? { cause: input.cause } : {}),
    error: input.error,
    message: input.error,
    retryable: input.retryable,
    next: input.next ?? failureNext(input.tool, input.category, input.cause, input.args ?? {}),
    ...(input.attempt ? { attempt: input.attempt } : {}),
    ...(input.extra ?? {}),
  }
}

/** 把家族内已有的 `ok:false` 形状补齐成统一信封；已有字段一律不覆盖。 */
function normalizeFailureRecord(tool: string, args: JsonRecord, record: JsonRecord): JsonRecord {
  const message = typeof record.error === 'string' && record.error
    ? record.error
    : typeof record.message === 'string' && record.message ? record.message : '操作失败。'
  const structured = classifySqlError(record as FailureDetails)
  const category = typeof record.category === 'string' && record.category
    ? record.category
    : structured?.category ?? failureCategory(record as FailureDetails, message).category
  const cause = typeof record.cause === 'string'
    ? record.cause as SqlErrorCause
    : structured?.cause
  // 家族自己回 ok:false 的形状（多语句部分失败、SCHEMA_REQUIRED）也必须有执行回执，
  // 否则同一次失败换个出口就丢了「发没发」。
  const attempt = record.attempt ?? attemptForFailure(args, record as FailureDetails, category)
  return {
    ...record,
    ...(typeof args.taskId === 'string' && args.taskId ? { taskId: args.taskId } : {}),
    message: typeof record.message === 'string' && record.message ? record.message : message,
    category,
    code: typeof record.code === 'string' && record.code ? record.code : category,
    ...(cause ? { cause } : {}),
    // 结构化结论只在它决定了 category 时才采信 retryable（与 aiToolFailure 同一守卫）。
    retryable: typeof record.retryable === 'boolean'
      ? record.retryable
      : structured && category === structured.category ? structured.retryable : RETRYABLE.has(category),
    next: Array.isArray(record.next) ? record.next : failureNext(tool, category, cause, args),
    ...(attempt ? { attempt } : {}),
  }
}

/** 所有 AI 工具失败统一成同一信封；保留原始 message 作为 error/message，避免模型靠中文猜类别。 */
export function aiToolFailure(tool: string, error: unknown, args: JsonRecord = {}): string {
  const message = failureText(error)
  const details = failureDetails(error)
  const { category, cause } = failureCategory(details, message)
  const structured = classifySqlError(details)
  const record = failureRecord({
    tool,
    args,
    category,
    code: category,
    cause,
    error: message,
    // 结构化结论只在它确实决定了 category 时才采信 retryable：
    // 取消/结果未知优先于 errno，此时「死锁可重试」这类结论是矛盾的。
    retryable: structured && category === structured.category ? structured.retryable : RETRYABLE.has(category),
    attempt: attemptForFailure(args, details, category),
    extra: {
      ...(typeof args.taskId === 'string' && args.taskId ? { taskId: args.taskId } : {}),
      ...(typeof details.executionId === 'string' && details.executionId ? { executionId: details.executionId } : {}),
      ...(typeof details.effect === 'string' ? { effect: details.effect } : {}),
      ...(typeof details.phase === 'string' ? { phase: details.phase } : {}),
      ...(details.databaseCode !== undefined || details.category === 'driver' ? { driverMessage: message } : {}),
      // 原值透传：模型可自行二次判断，且这些字段不含凭据。
      ...(details.errno !== undefined ? { errno: details.errno } : {}),
      ...(typeof details.sqlState === 'string' ? { sqlState: details.sqlState } : {}),
      ...(typeof details.vendorCode === 'string' ? { vendorCode: details.vendorCode } : {}),
      ...(typeof details.databaseCode === 'string' ? { databaseCode: details.databaseCode } : {}),
    },
  })
  return JSON.stringify(record)
}
