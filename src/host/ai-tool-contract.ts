import { CONNECTION_ERROR_CODES, inferConnectionErrorCode } from '../shared/connection-errors.ts'
import { isKafkaWrite } from '../shared/kafka-command.mjs'
import { DEFAULT_QUERY_ROW_LIMIT, KAFKA_READ_DEFAULT, SOURCE_READ_MAX } from '../shared/limits.ts'
import { isRecord } from '../shared/workbench.ts'
import { buildAttempt, type Attempt, type AttemptLayer } from './attempt.ts'
import { v2TextOf } from './ai-v2-target.ts'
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
  /** 同一任务延续时由调用方带回的任务标识：没有执行记录时按它回看。 */
  taskId?: unknown
  cancelled?: unknown
  /** 迟到结果已收到但被资源换代丢弃：不能当作「未执行」。 */
  lateResult?: unknown
  /** 多语句/批处理的部分成功回执：已有步骤完成时整批不可重放。 */
  steps?: unknown
  batch?: unknown
  statementsComplete?: unknown
  errno?: unknown
  sqlState?: unknown
  vendorCode?: unknown
  /** 等待期间状态变化的诊断字段。 */
  expectedRevision?: unknown
  currentRevision?: unknown
  expectedDatabase?: unknown
  currentDatabase?: unknown
  currentGeneration?: unknown
  /** 本次实际生效的行数上限（工作集收窄后的 cap）：失败建议不得突破它。 */
  limitCap?: unknown
  /** 已解析目标：v2 的 local 路由在工具内部解析，抛错时挂在 error 上供回执钉住目标。 */
  aiTarget?: unknown
  /** 登录阶段失败（未派发业务请求）：不靠原始文案猜测类别。 */
  loginFailed?: unknown
}

function statusToolFor(tool: string, v2Surface = false): string {
  // v2 候选面没有 kafka_status/nacos_status/redis_status：专属工具也统一引到 db_status。
  if (v2Surface) return 'db_status'
  if (tool.startsWith('kafka_')) return 'kafka_status'
  if (tool.startsWith('redis_')) return 'redis_status'
  if (tool.startsWith('nacos_')) return 'nacos_status'
  // v2 公共入口：建议必须指向当下实际注册的工具，不能把模型送回 v1 名称。
  if (tool.startsWith('db_')) return 'db_status'
  return 'database_status'
}

function catalogToolFor(tool: string, v2Surface = false): string {
  if (v2Surface || tool.startsWith('db_')) return 'db_describe'
  return tool.startsWith('database_') ? 'database_catalog' : statusToolFor(tool, v2Surface)
}

/** 超时可收窄的范围：与工具、kind、源端默认值共同决定，不能只看工具名。 */
function limitPlan(tool: string, kind: unknown, v2Surface: boolean): { support: boolean; cap: number; sourceDefault: number } {
  const unsupported = { support: false, cap: 0, sourceDefault: 0 }
  // 数值只从 shared/limits 取：工作集层用的是同一份来源上限与默认值，不在这里另写一套。
  if (v2Surface) {
    if (tool === 'db_read') {
      if (kind === 'table') return { support: true, cap: SOURCE_READ_MAX, sourceDefault: DEFAULT_QUERY_ROW_LIMIT }
      // Kafka 默认 20 条：无 limit 时不能追加 200，否则等于放大。
      if (kind === 'topic') return { support: true, cap: SOURCE_READ_MAX, sourceDefault: KAFKA_READ_DEFAULT }
      return unsupported
    }
    if (tool === 'db_execute') return kind === 'command' || kind === undefined ? { support: true, cap: SOURCE_READ_MAX, sourceDefault: DEFAULT_QUERY_ROW_LIMIT } : unsupported
    return unsupported
  }
  if (tool === 'database_query' || tool === 'database_execute_sql' || tool === 'database_read') {
    return { support: true, cap: SOURCE_READ_MAX, sourceDefault: DEFAULT_QUERY_ROW_LIMIT }
  }
  return unsupported
}

/** 超时是否属于写操作：写操作不能仅凭超时就建议重放。 */
const NACOS_WRITE_ACTIONS = new Set(['preview', 'publish', 'delete'])

/** Kafka 工具名与命令层 kind 一一对应（kafka_set_group_offsets → set-group-offsets）。 */
function kafkaActionOf(tool: string): string {
  return tool.slice('kafka_'.length).replace(/_/g, '-')
}

/**
 * 写入属性从**实际操作**派生，而不是维护一份写入工具名清单：
 * Kafka 用命令层的 isKafkaWrite，Nacos 看动作是否真的写入，SQL/Redis 执行入口按「可能写库」保守处理
 * （契约层拿不到方言与命令语义，宁可引导回看记录，也不建议重放）。
 */
function writeAction(tool: string, args: JsonRecord): boolean {
  if (tool.startsWith('kafka_')) return isKafkaWrite(kafkaActionOf(tool))
  if (tool.startsWith('nacos_')) {
    const action = typeof args.action === 'string' ? args.action : ''
    // preview 只生成差异不落盘：只读操作单独判断，不能跟着写入一起禁止重试。
    return NACOS_WRITE_ACTIONS.has(action) && action !== 'preview'
  }
  return tool === 'db_execute' || tool === 'database_execute_sql'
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
export function aiToolResult(tool: string, args: Record<string, unknown>, value: unknown, options: { v2Surface?: boolean } = {}): unknown {
  if (typeof value !== 'string') return value
  let parsed: unknown
  try { parsed = JSON.parse(value) } catch { return value }
  if (!isRecord(parsed)) return value
  // 只在严格 false 时补齐，成功回包与非失败形状一概不动。
  const record: JsonRecord = parsed.ok === false ? normalizeFailureRecord(tool, args, parsed, options) : parsed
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
  // 工作集方案不可用（方案环境非本机等）属于派发前拒绝，不能降级成 execution-failed。
  if (details.code === 'WORKSET_PLAN_UNAVAILABLE') return { category: 'permission-denied' }
  // 工作集方案换版与文档/连接变化同属「目标已不可用」，不得降级成 execution-failed。
  if (details.code === 'DOCUMENT_CHANGED' || details.code === 'CONNECTION_STALE' || details.code === 'PLAN_CHANGED') return { category: 'connection-changed' }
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
  if (/请先在数据库工作台输入密码登录|未保存密码/.test(message)) return { category: 'no-password' }
  if (/权限|无权|只读|不允许|未授权|拒绝访问/.test(message)) return { category: 'permission-denied' }
  if (/超时/.test(message)) return { category: 'timeout' }
  if (/断开|网络|ECONN|socket/i.test(message)) return { category: 'disconnected' }
  if (/invalid arguments|不是已声明|additionalProperties|必须|请提供|请传|不支持|最多|不能|禁止|须为|格式|无效/.test(message)) return { category: 'validation' }
  // 登录阶段失败：特定原因（缺密码/权限/超时）已在前面的分支归类；其余文案含糊的错误（如 Connection lost）算连接不可用。
  if (details.loginFailed === true) return { category: 'connection-missing' }
  return { category: 'execution-failed' }
}

const RETRYABLE = new Set(['connection-missing', 'busy', 'timeout', 'disconnected', 'validation', 'retryable'])

/** 分页类原因：有 hasMore 时它们只表示“还能继续读”，不算数据截断。 */
const PAGINATION_REASONS = new Set(['cursor', 'page', 'nextCursor', 'complete=false', 'more'])
/** 派发前拒绝的结构化 code：保留原 code，便于模型区分“没发”与“库拒绝”。 */
const PRE_DISPATCH_ERROR_CODES = new Set(['POLICY_DENIED', 'DOCUMENT_TAKEOVER', 'DOCUMENT_CHANGED', 'CONNECTION_STALE', 'CANCELLED', 'INVALID_OWNER', 'APPROVAL_FAILED', 'PLAN_CHANGED', 'WORKSET_PLAN_UNAVAILABLE'])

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

/**
 * 失败上下文：在工具/类别/参数之外补上本次**真实的执行事实**。
 * 建议生成只依赖这一份上下文，返回式（ok:false）与抛出式（异常）失败才能给出一致的建议。
 */
export type FailureNextContext = {
  tool: string
  args: JsonRecord
  category: string
  cause?: SqlErrorCause
  v2Surface: boolean
  /** 真实执行记录标识：来自异常或回执，不是模型现编的。 */
  executionId?: string
  taskId?: string
  phase?: string
  effect?: string
  executionStatus?: string
  lateResult?: boolean
  /** 部分成功：多语句/批处理里已有步骤完成，整批不可重放。 */
  partialSuccess?: boolean
  /** 派发前拒绝的结构化 code：个别 code 不能套用通用状态建议。 */
  code?: string
  /** 登录阶段失败：不提示立即重试同一目标。 */
  loginFailed?: boolean
  /** 本次实际生效的行数上限：有工作集收窄时，建议不能超过它。 */
  limitCap?: number
}

/** 建议自带结论：retryable 必须与 next 一致，不能一边标记可重试一边要求不要重放写入。 */
type FailureAdvice = { next: JsonRecord[]; retryable?: boolean; help?: string }

const NO_RECORD_HELP = '无法定位本次执行记录，请先核验实际执行结果。'

/**
 * 回看执行记录：只有拿到真实标识才生成 history 建议。
 * 没有标识时给空建议并把 retryable 钉成 false——只带 includeResult 的 history 调用必然再次失败。
 *
 * 三条出口（failureRecord / normalizeFailureRecord / aiToolFailure）都以本对象为准：
 * 只要建议是「不要重放原写入」，信封就必须带 retryable=false，否则模型会照着重试。
 */
function historyAdvice(ctx: FailureNextContext): FailureAdvice {
  const tool = ctx.v2Surface ? 'db_history' : 'database_history'
  const executionId = v2TextOf(ctx.executionId) ?? v2TextOf(ctx.args.executionId)
  if (executionId) {
    return {
      retryable: false,
      next: [{ tool, args: { executionId, includeResult: true }, note: '执行结果未知：先回看本次执行记录的逐步状态，不要重放原写入。' }],
    }
  }
  const taskId = v2TextOf(ctx.taskId) ?? v2TextOf(ctx.args.taskId)
  if (taskId) {
    return {
      retryable: false,
      next: [{ tool, args: { taskId, includeResult: true }, note: '执行结果未知：先按任务回看本次执行记录，不要重放原写入。' }],
    }
  }
  return { next: [], retryable: false, help: NO_RECORD_HELP }
}

/** 部分成功：多语句 / 批处理里已有步骤完成，此时重放整批会把已成功的步骤再做一次。 */
function partialSuccessOf(facts: FailureDetails): boolean {
  const steps = Array.isArray(facts.steps) ? facts.steps : []
  if (steps.some(step => isRecord(step) && step.status === 'succeeded')) return true
  const batch = Array.isArray(facts.batch) ? facts.batch : []
  return batch.some(item => isRecord(item) && item.ok === true)
}

/**
 * 执行事实：结果未知 / 迟到结果 / 部分成功优先，其次才是可证明的派发前阶段。
 *
 * `effect=none` 单独出现不足以证明「没派发」：只读查询已经发出也可能没有副作用，
 * 所以写操作只认 phase=check 或 executionStatus=not-run 这类显式派发前证据；
 * 其余一律按已派发处理——宁可让模型回看记录，也不能建议重放一次可能已生效的写入。
 */
function dispatchFact(ctx: FailureNextContext): 'none' | 'unknown' | 'dispatched' {
  if (ctx.effect === 'unknown' || ctx.executionStatus === 'unknown' || ctx.lateResult === true) return 'unknown'
  if (ctx.partialSuccess === true) return 'unknown'
  if (ctx.phase === 'check' || ctx.executionStatus === 'not-run') return 'none'
  // 只读请求没有副作用：effect=none 可以直接当未派发；写操作保守处理。
  if (ctx.effect === 'none' && !writeAction(ctx.tool, ctx.args)) return 'none'
  return 'dispatched'
}

/** db_status 的目标参数是 target（id 或名称），不接受 connectionId/generation。 */
function statusArgsOf(ctx: FailureNextContext): JsonRecord {
  return ctx.tool.startsWith('db_') && typeof ctx.args.connectionId === 'string' ? { target: ctx.args.connectionId } : {}
}

/**
 * `next` 按 cause 定向：以前一律给 `database_status`，与「列名不存在」这类错误完全无关，
 * 等于把调用方送去查连接状态。
 */
function causeAdviceOf(ctx: FailureNextContext): FailureAdvice | undefined {
  const { cause, args } = ctx
  if (cause === undefined) return undefined
  const status = statusToolFor(ctx.tool, ctx.v2Surface)
  const catalog = catalogToolFor(ctx.tool, ctx.v2Surface)
  // v2 用单数 kind + name；v1 用 kind + table。混用会让照抄的建议直接变成无效参数。
  const v2 = ctx.tool.startsWith('db_')
  const listTool = v2 ? 'db_list' : catalog
  const schema = v2TextOf(args.schema)
  const sqlText = typeof args.sql === 'string' ? args.sql : v2 && typeof args.command === 'string' ? args.command : undefined
  const table = guessTableFromSql(sqlText) ?? v2TextOf(args.table) ?? v2TextOf(args.name)
  const target = pinnedTarget(args)
  const statusArgs = statusArgsOf(ctx)

  switch (cause) {
    case 'missing-column':
      // 确定表名才给 describe；否则退回列表，避免生成缺 name 的无效建议。
      if (v2 && !table) {
        return {
          next: [{
            tool: 'db_list',
            args: { ...target, kind: 'table', ...(schema ? { schema } : {}) },
            note: '字段不存在且无法从 SQL 确定表名：先用 db_list 找到真实表，再查结构。',
          }],
        }
      }
      return {
        next: [{
          tool: catalog,
          args: { ...target, kind: 'table', ...(schema ? { schema } : {}), ...(table ? (v2 ? { name: table } : { table }) : {}) },
          note: '字段不存在：先取列清单再改写 SQL；重试原句一定还是失败。',
        }],
      }
    case 'missing-table':
      return {
        next: [{
          tool: listTool,
          args: { ...target, kind: v2 ? 'table' : 'tables', ...(schema ? { schema } : {}), ...(table ? { search: table } : {}) },
          note: '表不存在：先确认表名与库名，不要重试原 SQL。',
        }],
      }
    case 'permission':
      return { next: [{ tool: status, args: statusArgs, note: '账号无权限：换连接或请 DBA 授权；重试同一条一定还是失败。' }] }
    case 'readonly':
      return { next: [{ tool: status, args: statusArgs, note: '该环境只读：UAT/PVT 不允许写入，改用 SIT 连接。' }] }
    case 'deadlock':
      return { next: [{ tool: ctx.tool, args, note: '死锁/锁等待：可原样重试一次，仍失败就拆小事务。' }] }
    case 'connection':
      return { next: [{ tool: status, args: statusArgs, note: '连接已断开：先确认连接在线再重试。' }] }
    case 'syntax':
      // 语法错误没有可照抄的「下一次调用」：改写只能由模型结合 message 完成，不给空参数假建议。
      return { next: [] }
    default:
      return undefined
  }
}

/** 普通只读超时：只在原请求范围内收窄，绝不放大到来源默认值以上，也不越过有效上限。 */
function readTimeoutAdvice(ctx: FailureNextContext): FailureAdvice {
  const plan = limitPlan(ctx.tool, ctx.args.kind, ctx.v2Surface)
  const asked = typeof ctx.args.limit === 'number' && Number.isFinite(ctx.args.limit) ? ctx.args.limit : undefined
  // 有效上限 = 工具上限与本次实际生效上限的较小者：工作集收窄后不得再建议更大行数。
  const cap = ctx.limitCap === undefined ? plan.cap : Math.min(plan.cap, ctx.limitCap)
  // 有原始 limit 就只收窄；没有时只有源端默认值大于上限才补，避免把 20 条放大成 200 条。
  const narrowed = plan.support
    ? asked !== undefined ? Math.min(asked, cap) : plan.sourceDefault > cap ? cap : undefined
    : undefined
  return {
    next: [{
      tool: ctx.tool,
      args: { ...retryArgs(ctx.args), ...(narrowed !== undefined ? { limit: narrowed } : {}) },
      note: plan.support ? '超时：加 LIMIT 或收窄 WHERE 后重试。' : '超时：该 kind 不接受 limit，请收窄范围后重试。',
    }],
  }
}

/** 其余类别：能确定派发前被拒的给修正方向，判断不了的只给状态入口。 */
function categoryAdvice(ctx: FailureNextContext): FailureAdvice {
  const status = statusToolFor(ctx.tool, ctx.v2Surface)
  const statusArgs = statusArgsOf(ctx)
  if (ctx.category === 'no-password') return { next: [{ tool: status, args: statusArgs, note: '请用户先在数据库工作台输入密码登录，然后重试。' }] }
  // 参数错误没有可照抄的下一次调用：给修正方向即可，不把 db_status 伪装成「下一步」（note 与 next 会自相矛盾）。
  if (ctx.category === 'validation') return { next: [], help: '按提示修正参数后重试；本次未派发任何请求。' }
  // 未执行即中断：原工具 + 完整参数可以直接重试（缺任一必填字段都会让照抄失败）。
  if (ctx.category === 'retryable') return { next: [{ tool: ctx.tool, args: retryArgs(ctx.args), note: '请求未执行即被中断，可直接重试原操作。' }] }
  // 未连接且登录未成功：再调同一目标只会再撞一次登录，先让用户处理连接或换成在线目标。
  if (ctx.category === 'connection-missing' && ctx.phase === 'check') {
    return {
      retryable: false,
      next: [{ tool: status, args: statusArgs, note: '目标未连接且自动登录未成功：请先让用户在工作台确认该连接可登录，或改用在线连接；不要立即重试同一目标。' }],
      help: '本次未派发任何业务请求。',
    }
  }
  return { next: [{ tool: status, args: statusArgs }] }
}

/** 明确未派发：写操作可以原样重试，也不会出现「结果未知」的说法。 */
function undispatchedAdvice(ctx: FailureNextContext): FailureAdvice {
  const causeAdvice = causeAdviceOf(ctx)
  if (causeAdvice) return causeAdvice
  if (ctx.category === 'timeout' || ctx.category === 'retryable' || ctx.category === 'unknown-outcome') {
    return { next: [{ tool: ctx.tool, args: retryArgs(ctx.args), note: '本次未派发任何业务请求，可直接重试原操作。' }] }
  }
  return categoryAdvice(ctx)
}

/**
 * 下一步建议的唯一入口：返回式失败与抛出式失败共用同一套规则。
 * 决策顺序：明确未派发 → 结果未知/迟到结果/部分成功 → 写操作超时 → 原因定向 → 只读超时收窄 → 类别兜底。
 */
function failureAdvice(ctx: FailureNextContext): FailureAdvice {
  // 工作集拒绝与 db_status 走同一个方案提供器：再建议 db_status 只会自指循环，一律不给 next。
  if (ctx.code === 'WORKSET_PLAN_UNAVAILABLE') {
    return {
      next: [],
      retryable: false,
      help: '工作集方案读取不可用，或方案环境不允许在本机派发数据库工具：请在工作集调整方案与环境；本次零派发，重复调用同一工具或 db_status 都会同样失败。',
    }
  }
  const fact = dispatchFact(ctx)
  if (fact === 'none') return undispatchedAdvice(ctx)
  // 结果未知、迟到结果、部分成功：任何重放都可能把一次写入变成两次，只能先回看记录。
  if (ctx.category === 'unknown-outcome' || fact === 'unknown'
    || (ctx.category === 'timeout' && writeAction(ctx.tool, ctx.args))) {
    return historyAdvice(ctx)
  }
  const causeAdvice = causeAdviceOf(ctx)
  if (causeAdvice) return causeAdvice
  if (ctx.category === 'timeout') return readTimeoutAdvice(ctx)
  return categoryAdvice(ctx)
}

/** 把任意形状的失败记录归一成建议上下文：只保留真实存在的标识与执行事实。 */
function advisoryContext(input: {
  tool: string
  args: JsonRecord
  category: string
  cause?: SqlErrorCause
  v2Surface: boolean
  facts?: FailureDetails
}): FailureNextContext {
  const facts = input.facts ?? {}
  const executionId = v2TextOf(facts.executionId)
  const taskId = v2TextOf(facts.taskId) ?? v2TextOf(input.args.taskId)
  const phase = v2TextOf(facts.phase)
  const effect = v2TextOf(facts.effect)
  const executionStatus = v2TextOf(facts.executionStatus)
  const code = v2TextOf(facts.code)
  const loginFailed = facts.loginFailed === true ? true : undefined
  const limitCap = typeof facts.limitCap === 'number' && Number.isFinite(facts.limitCap) ? facts.limitCap : undefined
  return {
    tool: input.tool,
    args: input.args,
    category: input.category,
    ...(input.cause === undefined ? {} : { cause: input.cause }),
    v2Surface: input.v2Surface,
    ...(executionId === undefined ? {} : { executionId }),
    ...(taskId === undefined ? {} : { taskId }),
    ...(phase === undefined ? {} : { phase }),
    ...(effect === undefined ? {} : { effect }),
    ...(executionStatus === undefined ? {} : { executionStatus }),
    ...(loginFailed === undefined ? {} : { loginFailed }),
    ...(code === undefined ? {} : { code }),
    ...(facts.lateResult === true ? { lateResult: true } : {}),
    ...(partialSuccessOf(facts) ? { partialSuccess: true } : {}),
    ...(limitCap === undefined ? {} : { limitCap }),
  }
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
  /** 当前注册面是 v2 候选集：状态引导必须指向 db_status。 */
  v2Surface?: boolean
  /** 本次失败的真实执行事实：executionId / phase / effect / executionStatus / lateResult。 */
  facts?: FailureDetails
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
    // 结果未知/迟到结果优先：与「本地拒绝」冲突时按已发出处理。
    const unknownFact = details.effect === 'unknown' || details.executionStatus === 'unknown' || details.lateResult === true
    const preDispatch = !unknownFact && (category === 'validation' || category === 'permission-denied'
      || category === 'connection-missing' || category === 'connection-changed' || category === 'disconnected'
      || details.phase === 'check' || details.effect === 'none' || details.executionStatus === 'not-run')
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
  } else if (details.effect === 'unknown' || details.executionStatus === 'unknown' || details.lateResult === true || category === 'unknown-outcome') {
    // 结果未知/迟到结果优先于任何「未派发」标记：冲突时按已发出处理，避免重复提交。
    sent = true
    layer = 'transport'
  } else if (details.phase === 'check' || details.effect === 'none' || details.executionStatus === 'not-run') {
    // 明确的派发前阶段优先于驱动错误码：登录失败可能带 errno（如 1045），但业务语句没有发出去。
    sent = false
    layer = 'prepare'
  } else if (hasDriverCode) {
    layer = 'upstream'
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
  // 家族已给出合法 next 时保留，其余情况由统一建议器按执行事实生成。
  const advice = input.next === undefined
    ? failureAdvice(advisoryContext({
      tool: input.tool,
      args: input.args ?? {},
      category: input.category,
      ...(input.cause === undefined ? {} : { cause: input.cause }),
      v2Surface: input.v2Surface === true,
      ...(input.facts === undefined ? {} : { facts: input.facts }),
    }))
    : undefined
  return {
    ok: false,
    category: input.category,
    code: input.code,
    ...(input.cause ? { cause: input.cause } : {}),
    error: input.error,
    message: input.error,
    retryable: advice?.retryable ?? input.retryable,
    next: input.next ?? advice?.next ?? [],
    ...(advice?.help ? { help: advice.help } : {}),
    ...(input.attempt ? { attempt: input.attempt } : {}),
    ...(input.extra ?? {}),
  }
}

/** 把家族内已有的 `ok:false` 形状补齐成统一信封；已有字段一律不覆盖。 */
function normalizeFailureRecord(tool: string, args: JsonRecord, record: JsonRecord, options: { v2Surface?: boolean } = {}): JsonRecord {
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
  // 与抛出式失败共用同一套建议规则：只有家族明确给出 next 时才保留。
  const advice = Array.isArray(record.next)
    ? undefined
    : failureAdvice(advisoryContext({ tool, args: callArgs, category, ...(cause ? { cause } : {}), v2Surface: options.v2Surface === true, facts: record as FailureDetails }))
  return {
    ...record,
    ...(typeof args.taskId === 'string' && args.taskId ? { taskId: args.taskId } : {}),
    message: typeof record.message === 'string' && record.message ? record.message : message,
    category,
    code: typeof record.code === 'string' && record.code ? record.code : category,
    ...(cause ? { cause } : {}),
    // 结构化结论只在它决定了 category 时才采信 retryable（与 aiToolFailure 同一守卫）。
    retryable: advice?.retryable ?? (typeof record.retryable === 'boolean'
      ? record.retryable
      : structured && category === structured.category ? structured.retryable : RETRYABLE.has(category)),
    next: Array.isArray(record.next) ? record.next : advice?.next ?? [],
    ...(advice?.help && record.help === undefined ? { help: advice.help } : {}),
    ...(attempt ? { attempt } : {}),
  }
}

/** 所有 AI 工具失败统一成同一信封；保留原始 message 作为 error/message，避免模型靠中文猜类别。 */
export function aiToolFailure(tool: string, error: unknown, args: JsonRecord = {}, options: { v2Surface?: boolean } = {}): string {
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
    v2Surface: options.v2Surface === true,
    // 建议只依赖这份执行事实：与返回式失败同一套规则（history 标识、写操作禁止重放）。
    facts: details,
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
