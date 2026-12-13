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
  /** 迟到结果已收到但被资源换代丢弃：不能当作「未执行」。 */
  lateResult?: unknown
  errno?: unknown
  sqlState?: unknown
  vendorCode?: unknown
  /** 等待期间状态变化的诊断字段。 */
  expectedRevision?: unknown
  currentRevision?: unknown
  expectedDatabase?: unknown
  currentDatabase?: unknown
  currentGeneration?: unknown
  /** 已解析目标：v2 的 local 路由在工具内部解析，抛错时挂在 error 上供回执钉住目标。 */
  aiTarget?: unknown
}

function statusToolFor(tool: string): string {
  if (tool.startsWith('kafka_')) return 'kafka_status'
  if (tool.startsWith('redis_')) return 'redis_status'
  if (tool.startsWith('nacos_')) return 'nacos_status'
  // v2 公共入口：建议必须指向当下实际注册的工具，不能把模型送回 v1 名称。
  if (tool.startsWith('db_')) return 'db_status'
  return 'database_status'
}

function catalogToolFor(tool: string): string {
  if (tool.startsWith('db_')) return 'db_describe'
  return tool.startsWith('database_') ? 'database_catalog' : statusToolFor(tool)
}

/** Redis SCAN 的游标续页：即使空页也可能带非零游标。 */
function redisCursorNext(tool: string, record: JsonRecord): JsonRecord | undefined {
  if (tool.startsWith('redis_') && record.complete !== true
    && typeof record.cursor === 'string' && record.cursor !== '' && record.cursor !== '0') return { cursor: record.cursor }
  return undefined
}

/** 游标类续页：Kafka 名称页用 nextCursor，Redis 用自身游标。 */
function cursorNext(tool: string, record: JsonRecord): JsonRecord | undefined {
  if (typeof record.nextCursor === 'string' && record.nextCursor !== '') return { cursor: record.nextCursor }
  return redisCursorNext(tool, record)
}

/** 页码类续页：Nacos 只有 pageNo/pageSize/total，既没有游标也没有 truncated。 */
function pageNext(tool: string, args: JsonRecord, record: JsonRecord): { pageNo: number; pageSize: number } | undefined {
  if (!tool.startsWith('nacos_')) return undefined
  const total = Number(record.total)
  if (!Number.isFinite(total)) return undefined
  // 服务端可能只回 items/total（如 Nacos 服务列表）：页码要回落到本次请求的 pageNo，否则第二页会重复请求第一页。
  const pageNo = Number.isFinite(Number(record.pageNo)) ? Number(record.pageNo)
    : Number.isFinite(Number(args.pageNo)) && Number(args.pageNo) > 0 ? Number(args.pageNo) : 1
  const declared = Number.isFinite(Number(record.pageSize)) ? Number(record.pageSize) : Number(args.pageSize)
  const pageSize = Number.isFinite(declared) && declared > 0 ? declared : 50
  return total > pageNo * pageSize ? { pageNo: pageNo + 1, pageSize } : undefined
}

function truncationReasons(tool: string, args: JsonRecord, record: JsonRecord): string[] {
  const reasons: string[] = []
  if (record.truncated === true) reasons.push('truncated')
  if (record.more === true) reasons.push('more')
  if (record.complete === false) reasons.push('complete=false')
  if (typeof record.nextCursor === 'string' && record.nextCursor !== '') reasons.push('nextCursor')
  // 游标/页码还没走完：本页成功不等于全集完整。
  else if (redisCursorNext(tool, record)) reasons.push('cursor')
  if (pageNext(tool, args, record)) reasons.push('page')
  return reasons
}

/** 分页/截断统一给出可直接照抄的下一页调用，而不是让模型自己猜字段语义。 */
function nextExample(tool: string, args: JsonRecord, record: JsonRecord): JsonRecord[] | undefined {
  const cursor = cursorNext(tool, record)
  if (cursor) return [{ tool, args: { ...args, ...cursor } }]
  const page = pageNext(tool, args, record)
  if (page) return [{ tool, args: { ...args, ...page } }]
  if (record.more === true) {
    const offset = Number.isFinite(Number(args.offset)) ? Number(args.offset) : 0
    // v1 Redis 读列表用 rows，不是 items；按 items 计算会原地重读同一页。
    const items = Array.isArray(record.items) ? record.items.length
      : Array.isArray(record.rows) ? record.rows.length : 0
    return [{ tool, args: { ...args, offset: offset + items }, ...(items === 0 ? { note: '本页条数未知，请按实际返回条数递增 offset。' } : {}) }]
  }
  // 行数上限只对 SQL 有意义：Redis/Kafka/Nacos 没有 WHERE，也没有 limit 行数语义。
  const sqlRead = tool.startsWith('database_') || (tool === 'db_read' && (args.kind === undefined || args.kind === 'table'))
  if (record.truncated === true && sqlRead) {
    const limit = Number.isFinite(Number(args.limit)) && Number(args.limit) > 0 ? Number(args.limit) : DEFAULT_QUERY_ROW_LIMIT
    // 服务端单次行数硬封顶 DEFAULT_QUERY_ROW_LIMIT；继续增大 limit 只会拿回同样多的行。
    // 达到上限时不再给“原参数重跑”的 next，避免模型空转；改用 guidance 说明必须收窄条件。
    if (limit >= DEFAULT_QUERY_ROW_LIMIT) return []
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
  // local 路由在工具内部解析目标：后续 next 必须以回执里的实际目标为准，而不是模型最初传入的参数。
  const callArgs = withResolvedTarget(args, record.target)

  const hasMore = record.hasMore === true
  // hasMore 表示「还有下一页」，不是数据被截断：分页类原因不再计入 truncated。
  const reasons = truncationReasons(tool, callArgs, record)
    .filter(reason => !hasMore || !PAGINATION_REASONS.has(reason))
  const declared = typeof record.truncated === 'boolean' ? record.truncated : undefined
  if (declared === undefined) record.truncated = reasons.length > 0
  const truncated = record.truncated === true
  if (!isRecord(record.resultMeta)) {
    record.resultMeta = {
      tool, truncated, reasons,
      // hasMore 只表示“还有下一页”，与数据被截断是两回事；两个信号分开给。
      ...(typeof record.hasMore === 'boolean' ? { hasMore: record.hasMore } : {}),
    }
  }
  if (truncated && !Array.isArray(record.next)) {
    const next = nextExample(tool, callArgs, record)
    if (next) {
      record.next = next
      if (next.length === 0) {
        record.guidance = `已达单次行数上限（${DEFAULT_QUERY_ROW_LIMIT}）：收窄 WHERE 或改用聚合，不要用同一参数重跑。`
      }
    }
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
  // 迟到结果说明执行可能已经发生，只是被换代丢弃；按「结果未知」处理，禁止直接重试。
  if (details.lateResult === true) return { category: 'unknown-outcome' }
  if (forbidden(details, message)) return { category: 'unknown-outcome' }
  if (details.category === 'unknown-outcome') return { category: 'unknown-outcome' }
  // 派发前拒绝的结构化 code 先于文案判定：它们不会到达数据库。
  if (details.code === 'POLICY_DENIED' || details.code === 'DOCUMENT_TAKEOVER' || details.code === 'INVALID_OWNER') return { category: 'permission-denied' }
  if (details.code === 'DOCUMENT_CHANGED' || details.code === 'CONNECTION_STALE') return { category: 'connection-changed' }
  if (details.code === 'CANCELLED') return { category: 'cancelled' }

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

/** 分页类原因：有 hasMore 时它们只表示“还能继续读”，不算数据截断。 */
const PAGINATION_REASONS = new Set(['cursor', 'page', 'nextCursor', 'complete=false', 'more'])
/** 派发前拒绝的结构化 code：保留原 code，便于模型区分“没发”与“库拒绝”。 */
const PRE_DISPATCH_ERROR_CODES = new Set(['POLICY_DENIED', 'DOCUMENT_TAKEOVER', 'DOCUMENT_CHANGED', 'CONNECTION_STALE', 'CANCELLED', 'INVALID_OWNER', 'APPROVAL_FAILED'])

/**
 * 下一步调用沿用本次**已解析**的目标。
 * 失败信封里的 args 由注册层传入派发参数，因此这里能拿到 connectionId/generation；
 * 不钉住的话，建议一照抄就会重新按「最近活跃」选连接，把 A 上的纠正落到 B 上。
 */
/** 把回执里已解析的目标补进调用参数；next/attempt 都必须基于同一目标生成。 */
function withResolvedTarget(args: JsonRecord, target: unknown): JsonRecord {
  if (!isRecord(target) || typeof target.connectionId !== 'string' || !target.connectionId) return args
  return {
    ...args,
    connectionId: target.connectionId,
    ...(typeof target.generation === 'string' && target.generation ? { generation: target.generation } : {}),
  }
}

function pinnedTarget(args: JsonRecord): JsonRecord {
  const connectionId = typeof args.connectionId === 'string' && args.connectionId ? args.connectionId : undefined
  const generation = typeof args.generation === 'string' && args.generation ? args.generation : undefined
  return { ...(connectionId ? { connectionId } : {}), ...(generation ? { generation } : {}) }
}

/** 可重试建议的参数：原请求已通过校验，原样保留；只去掉 undefined，不再裁剪成连接字段。 */
function retryArgs(args: JsonRecord): JsonRecord {
  return Object.fromEntries(Object.entries(args).filter(([, value]) => value !== undefined))
}

/** 超时能收窄的工具：只有这些接受 limit，其它工具追加 limit 会被参数校验拒绝。 */
function acceptsLimit(tool: string, v2: boolean): boolean {
  return v2 ? tool === 'db_read' || tool === 'db_execute' : tool === 'database_query'
}

/**
 * `next` 按 cause 定向：以前一律给 `database_status`，与「列名不存在」这类错误完全无关，
 * 等于把调用方送去查连接状态。
 */
function failureNext(tool: string, category: string, cause?: SqlErrorCause, args: JsonRecord = {}): JsonRecord[] {
  const status = statusToolFor(tool)
  const catalog = catalogToolFor(tool)
  // v2 用单数 kind + name；v1 用 kind + table。混用会让照抄的建议直接变成无效参数。
  const v2 = tool.startsWith('db_')
  const listTool = v2 ? 'db_list' : catalog
  const schema = typeof args.schema === 'string' && args.schema ? args.schema : undefined
  const sqlText = typeof args.sql === 'string' ? args.sql : v2 && typeof args.command === 'string' ? args.command : undefined
  const table = guessTableFromSql(sqlText) ?? (typeof args.table === 'string' && args.table ? args.table : typeof args.name === 'string' && args.name ? args.name : undefined)
  const target = pinnedTarget(args)
  // db_status 的目标参数是 target（id 或名称），不接受 connectionId/generation。
  const statusArgs = v2 && typeof target.connectionId === 'string' ? { target: target.connectionId } : {}

  switch (cause) {
    case 'missing-column':
      // 确定表名才给 describe；否则退回列表，避免生成缺 name 的无效建议。
      if (v2 && !table) {
        return [{
          tool: 'db_list',
          args: { ...target, kind: 'table', ...(schema ? { schema } : {}) },
          note: '字段不存在且无法从 SQL 确定表名：先用 db_list 找到真实表，再查结构。',
        }]
      }
      return [{
        tool: catalog,
        args: { ...target, kind: 'table', ...(schema ? { schema } : {}), ...(table ? (v2 ? { name: table } : { table }) : {}) },
        note: '字段不存在：先取列清单再改写 SQL；重试原句一定还是失败。',
      }]
    case 'missing-table':
      return [{
        tool: listTool,
        args: { ...target, kind: v2 ? 'table' : 'tables', ...(schema ? { schema } : {}), ...(table ? { search: table } : {}) },
        note: '表不存在：先确认表名与库名，不要重试原 SQL。',
      }]
    case 'permission':
      return [{ tool: status, args: statusArgs, note: '账号无权限：换连接或请 DBA 授权；重试同一条一定还是失败。' }]
    case 'readonly':
      return [{ tool: status, args: statusArgs, note: '该环境只读：UAT/PVT 不允许写入，改用 SIT 连接。' }]
    case 'timeout':
      break
    case 'deadlock':
      return [{ tool, args, note: '死锁/锁等待：可原样重试一次，仍失败就拆小事务。' }]
    case 'connection':
      return [{ tool: status, args: statusArgs, note: '连接已断开：先确认连接在线再重试。' }]
    case 'syntax':
      // 语法错误没有可照抄的“下一次调用”：改写只能由模型结合 message 完成，不给空参数假建议。
      return []
    default:
      break
  }

  // 超时按 category 判定：cause 只用于 SQL 细分，超时并不总有 cause。
  if (category === 'timeout') {
    // 只对接受 limit 的工具收窄，且不放大原请求：原来查 10 行，重试仍查 10 行。
    const supported = acceptsLimit(tool, v2)
    const original = typeof args.limit === 'number' && Number.isFinite(args.limit) ? args.limit : undefined
    const narrowed = supported ? Math.min(original ?? 200, 200) : undefined
    return [{
      tool,
      args: { ...retryArgs(args), ...(narrowed !== undefined ? { limit: narrowed } : {}) },
      note: supported ? '超时：加 LIMIT 或收窄 WHERE 后重试。' : '超时：该工具不接受 limit，请收窄 count/search 等范围后重试。',
    }]
  }
  if (category === 'no-password') return [{ tool: status, args: statusArgs, note: '请用户先在数据库工作台输入密码登录，然后重试。' }]
  if (category === 'unknown-outcome') return [{ tool: status, args: statusArgs, note: '先核验结果，不要重试原操作。' }]
  // 参数错误时不再把原工具名 + 空参数回给模型：那是一条缺必填字段、照抄必失败的建议。
  if (category === 'validation') return [{ tool: status, args: statusArgs, note: '按提示修正参数后重试；本次未派发任何请求。' }]
  // 未执行即中断：原工具 + 完整参数可以直接重试（缺任一必填字段都会让照抄失败）。
  if (category === 'retryable') return [{ tool, args: retryArgs(args), note: '请求未执行即被中断，可直接重试原操作。' }]
  return [{ tool: status, args: statusArgs }]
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
  tool: string,
  args: JsonRecord,
  details: FailureDetails,
  category: string,
): Attempt | undefined {
  const declaredSql = typeof args.sql === 'string' && args.sql.trim() ? args.sql : undefined
  // v2 的执行入口把 SQL 放在 command 里。只认 db_ 家族，避免把 redis_execute 的 command 当成 SQL 回执。
  const commandSql = tool.startsWith('db_') && args.kind !== 'redis' && typeof args.command === 'string' && args.command.trim() ? args.command : undefined
  // db_execute(kind=redis) 的 command 不是 SQL：按 Redis 动作生成回执，本地拒绝必须 sent=false。
  const redisCommand = tool === 'db_execute' && args.kind === 'redis' && typeof args.command === 'string' && args.command.trim()
    ? args.command
    : undefined
  if (redisCommand) {
    const preDispatch = category === 'validation' || category === 'permission-denied'
      || category === 'connection-missing' || category === 'connection-changed' || category === 'disconnected'
      || details.phase === 'check' || details.effect === 'none' || details.executionStatus === 'not-run'
    const hasDriverCode = details.errno !== undefined || details.databaseCode !== undefined || typeof details.sqlState === 'string'
    const sent = !preDispatch
    const layer: AttemptLayer = sent ? (hasDriverCode ? 'upstream' : 'transport')
      : category === 'connection-missing' || category === 'connection-changed' || category === 'disconnected' ? 'transport' : 'validate'
    const target = typeof args.connectionId === 'string' && args.connectionId ? args.connectionId : '(redis)'
    return buildAttempt({ method: 'Redis', target, headers: {}, body: redisCommand, sent, layer })
  }
  const sql = declaredSql ?? commandSql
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
  const callArgs = withResolvedTarget(args, record.target)
  // 家族自己回 ok:false 的形状（多语句部分失败、SCHEMA_REQUIRED）也必须有执行回执，
  // 否则同一次失败换个出口就丢了「发没发」。
  const attempt = record.attempt ?? attemptForFailure(tool, callArgs, record as FailureDetails, category)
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
    next: Array.isArray(record.next) ? record.next : failureNext(tool, category, cause, callArgs),
    ...(attempt ? { attempt } : {}),
  }
}

/** 所有 AI 工具失败统一成同一信封；保留原始 message 作为 error/message，避免模型靠中文猜类别。 */
export function aiToolFailure(tool: string, error: unknown, args: JsonRecord = {}): string {
  const message = failureText(error)
  const details = failureDetails(error)
  // v2 在工具内部解析目标；抛错时把结果挂到 error.aiTarget，这里补回 args。
  const callArgs = withResolvedTarget(args, details.aiTarget)
  const { category, cause } = failureCategory(details, message)
  const structured = classifySqlError(details)
  const record = failureRecord({
    tool,
    args: callArgs,
    category,
    // 派发前拒绝保留原 code（POLICY_DENIED 等），其余仍按类别归并。
    code: typeof details.code === 'string' && PRE_DISPATCH_ERROR_CODES.has(details.code) ? details.code : category,
    cause,
    error: message,
    // 结构化结论只在它确实决定了 category 时才采信 retryable：
    // 取消/结果未知优先于 errno，此时「死锁可重试」这类结论是矛盾的。
    retryable: structured && category === structured.category ? structured.retryable : RETRYABLE.has(category),
    attempt: attemptForFailure(tool, callArgs, details, category),
    extra: {
      // 失败回执也要带实际目标：缺表/缺列等异常发生在派发之后，模型需要知道查的是哪条连接。
      ...(isRecord(details.aiTarget) ? { target: details.aiTarget } : {}),
      ...(typeof callArgs.taskId === 'string' && callArgs.taskId ? { taskId: callArgs.taskId } : {}),
      ...(typeof details.executionId === 'string' && details.executionId ? { executionId: details.executionId } : {}),
      ...(typeof details.effect === 'string' ? { effect: details.effect } : {}),
      ...(typeof details.phase === 'string' ? { phase: details.phase } : {}),
      ...(details.databaseCode !== undefined || details.category === 'driver' ? { driverMessage: message } : {}),
      // 原值透传：模型可自行二次判断，且这些字段不含凭据。
      ...(details.errno !== undefined ? { errno: details.errno } : {}),
      ...(typeof details.sqlState === 'string' ? { sqlState: details.sqlState } : {}),
      ...(typeof details.vendorCode === 'string' ? { vendorCode: details.vendorCode } : {}),
      ...(typeof details.databaseCode === 'string' ? { databaseCode: details.databaseCode } : {}),
      // 等待期间状态变化的诊断字段：只放标识与版本号，不含文本正文。
      ...(typeof details.expectedRevision === 'number' ? { expectedRevision: details.expectedRevision } : {}),
      ...(typeof details.currentRevision === 'number' ? { currentRevision: details.currentRevision } : {}),
      ...(typeof details.expectedDatabase === 'string' || typeof details.expectedDatabase === 'number' ? { expectedDatabase: details.expectedDatabase } : {}),
      ...(typeof details.currentDatabase === 'string' || typeof details.currentDatabase === 'number' ? { currentDatabase: details.currentDatabase } : {}),
      ...(typeof details.currentGeneration === 'string' ? { currentGeneration: details.currentGeneration } : {}),
    },
  })
  return JSON.stringify(record)
}
