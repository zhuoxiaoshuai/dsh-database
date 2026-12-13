/**
 * 写操作审批。
 *
 * 现状是「只有 SIT 环境可写，写就直执行」。开启 `confirmSitWrites` 后，
 * AI 在 SIT 的写入要人工确认一次；关闭时行为与以前完全一致。
 *
 * 谓词留在各族原有的权威判定点（SQL 的 authorize、Redis/Kafka/Nacos 的 dispatch），
 * 这里只负责「发审批 + 严格失败关闭 + 统一的拒绝形状」，避免四套判定漂移。
 */
import type { Context } from '@deepseek-ai/cordis'
import type { AuditEvent, AuditKind, AuditOutcome, AuditSink, AuditSource } from './audit-log.ts'

export interface ApprovalLike {
  request(req: { agent?: unknown; toolName: string; reason: string; signal?: AbortSignal }): Promise<string>
}

export interface WriteIntent {
  /** 人话动作，如「执行 UPDATE」「写入 Redis key」。 */
  action: string
  /** 目标，如「SIT · users 库」。 */
  target: string
  /** 补充细节；SQL 审批请改用 `sql`，这里只作为非 SQL 通道的说明。 */
  detail?: string
  /** 完整 SQL，供审批人核对原文；超长时按固定上限截断并标注。 */
  sql?: string
  /** 绑定参数；没有参数时传空数组，审批文案会明确写「无」。 */
  params?: readonly unknown[]
  /** 危险原因，由各数据源复用既有语句分类得出；为空按「常规写入」展示。 */
  risk?: readonly string[]
  /** 连接名，帮助审批人确认目标实例。 */
  connection?: string
  /** 连接环境，如 sit / uat / pvt。 */
  environment?: string
  /** 目标库或 Schema。 */
  schema?: string
  /** 审计来源；缺省时回退到 approver 的 options.source，再回退 'sql'。 */
  source?: AuditSource
}

export type WriteApprover = (intent: WriteIntent) => Promise<void>

/** 审批文案里 SQL 的最大展示字符数（含截断标记）。 */
export const WRITE_APPROVAL_SQL_MAX_CHARS = 4000
/** 审批文案里参数列表的最大展示字符数（含截断标记）。 */
export const WRITE_APPROVAL_PARAMS_MAX_CHARS = 1000
/** 子代理上溯祖先时的最大跳数，防止异常链路无限回溯。 */
export const WRITE_APPROVAL_MAX_ANCESTOR_DEPTH = 8
/** 单个参数值在文案里的最大展示字符数。 */
const PARAM_VALUE_MAX_CHARS = 200
const TRUNCATION_SUFFIX = '…（已截断）'

/** 会话头的最小形状：只关心子代理标记与父会话。 */
interface SessionHeaderLike {
  readonly origin?: string
  readonly parentSession?: string
}

/** 注册表返回的 Agent 的最小形状；缺 session/header 视为拿不到完整对象。 */
interface AgentLike {
  readonly id?: string
  readonly session?: { readonly id?: string; readonly header?: SessionHeaderLike }
}

/** 只依赖 get 的注册表接口，避免把宿主 Agent 类型耦合进审批层。 */
interface AgentRegistryLike {
  get(id: string): AgentLike | undefined
}

/** 审批实际落点：发生上溯时记录发起写入的子会话 id，用于文案标注。 */
export interface WriteApprovalTarget {
  agent: unknown
  subagentSessionId?: string
}

/** 从 ctx 读取 Agent 注册表；未提供或形状不符时返回 undefined。 */
function readAgentRegistry(ctx: Context): AgentRegistryLike | undefined {
  let registry: unknown
  try {
    registry = ctx.get('agents', false)
  } catch {
    // 注册表不可用不应改变审批语义，按「解析失败」回退当前代理。
    return undefined
  }
  if (!registry || typeof registry !== 'object') return undefined
  return typeof (registry as { get?: unknown }).get === 'function' ? registry as AgentRegistryLike : undefined
}

/** 取执行身份里的会话 id；缺失或非字符串时返回 undefined。 */
function executionSessionId(agent: unknown): string | undefined {
  if (!agent || typeof agent !== 'object') return undefined
  const session = (agent as { session?: unknown }).session
  if (!session || typeof session !== 'object') return undefined
  const id = (session as { id?: unknown }).id
  return typeof id === 'string' && id ? id : undefined
}

/** 只接受带 session.header 的完整 Agent，其余一律视为不可解析。 */
function asSessionAgent(value: unknown): AgentLike | undefined {
  if (!value || typeof value !== 'object') return undefined
  const session = (value as { session?: unknown }).session
  if (!session || typeof session !== 'object') return undefined
  const header = (session as { header?: unknown }).header
  if (!header || typeof header !== 'object') return undefined
  return value as AgentLike
}

/**
 * 解析写审批的目标代理：子代理沿 parentSession 上溯到最近的非子代理祖先，
 * 超过深度上限或链路断裂时回退当前执行代理。
 */
export function resolveWriteApprovalTarget(ctx: Context, executionAgent: unknown): WriteApprovalTarget {
  const currentId = executionSessionId(executionAgent)
  const registry = readAgentRegistry(ctx)
  if (!currentId || !registry) return { agent: executionAgent }
  let current: AgentLike | undefined
  try {
    current = asSessionAgent(registry.get(currentId))
    if (!current) return { agent: executionAgent }
    // 主会话自己发起：直接用注册表里的完整对象。
    if (current.session?.header?.origin !== 'subagent') return { agent: current }
    let cursor = current
    for (let depth = 0; depth < WRITE_APPROVAL_MAX_ANCESTOR_DEPTH; depth += 1) {
      const parentId = cursor.session?.header?.parentSession
      if (!parentId) break
      const parent = asSessionAgent(registry.get(parentId))
      if (!parent) break
      if (parent.session?.header?.origin !== 'subagent') {
        return { agent: parent, subagentSessionId: currentId }
      }
      cursor = parent
    }
  } catch {
    // 注册表在审批期间被销毁等情况：回退当前代理，由「无审批方」路径失败关闭。
  }
  return { agent: current ?? executionAgent }
}

/** 按固定上限截断，并在末尾明确标注；上限包含标记本身。 */
function clipText(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value
  return `${value.slice(0, Math.max(0, maxChars - TRUNCATION_SUFFIX.length))}${TRUNCATION_SUFFIX}`
}

/** 参数值转成单行文本；无法序列化时退回 String，避免审批因 JSON 失败而中断。 */
function formatParam(value: unknown): string {
  if (typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'bigint') return `${value}n`
  try {
    const text = JSON.stringify(value)
    if (typeof text === 'string') return text
  } catch {
    // 循环引用等无法序列化的值继续走 String 兜底。
  }
  return String(value)
}

function formatParams(params: readonly unknown[]): string {
  if (!params.length) return '绑定参数：无'
  const values = params.map(param => clipText(formatParam(param), PARAM_VALUE_MAX_CHARS))
  return clipText(`绑定参数（${params.length} 个）：${values.join(', ')}`, WRITE_APPROVAL_PARAMS_MAX_CHARS)
}

/** 被拒绝或没有审批方时抛出：`effect: 'none'` 让回执明确「没发出去」。 */
export function writeDenied(message: string): Error {
  return Object.assign(new Error(message), { code: 'POLICY_DENIED', effect: 'none', phase: 'check', sent: false })
}

/**
 * 组装审计事件：只映射 intent 的结构字段，绝不携带 SQL 原文、参数或 detail。
 * 未提供的可选字段直接省略，避免出现 undefined 键。
 */
function writeAuditEvent(
  intent: WriteIntent,
  fallback: { source?: AuditSource; sessionId?: string },
  verdict: { kind: AuditKind; outcome: AuditOutcome; reason?: string },
): AuditEvent {
  const event: AuditEvent = {
    kind: verdict.kind,
    outcome: verdict.outcome,
    source: intent.source ?? fallback.source ?? 'sql',
    action: intent.action,
    target: intent.target,
  }
  if (intent.connection) event.connectionName = intent.connection
  if (intent.environment) event.environment = intent.environment
  if (intent.schema) event.schema = intent.schema
  if (fallback.sessionId) event.sessionId = fallback.sessionId
  if (verdict.reason) event.reason = verdict.reason
  return event
}

/** 审计写入失败绝不能影响审批语义：同步异常与异步拒绝都吞掉。 */
function appendAudit(sink: AuditSink | undefined, event: AuditEvent): void {
  if (!sink) return
  try {
    void sink.append(event).catch(() => undefined)
  } catch {
    // 审计实现同步抛错时同样忽略，审批结果只由 verdict 决定。
  }
}

/** 逐行组装审批文案：发起来源、连接/环境、目标、危险原因、完整 SQL、绑定参数。 */
function approvalReason(intent: WriteIntent, subagentSessionId?: string): string {
  const lines = [`AI 请求在可写环境执行写入：${intent.action}`]
  if (subagentSessionId) lines.push(`由子任务发起（当前子会话：${subagentSessionId}）`)
  const connection = [intent.connection, intent.environment ? `环境 ${intent.environment.toUpperCase()}` : '']
    .filter(Boolean).join(' · ')
  if (connection) lines.push(`连接：${connection}`)
  lines.push(`目标：${intent.target}`)
  if (intent.schema) lines.push(`库/Schema：${intent.schema}`)
  lines.push(`危险原因：${intent.risk && intent.risk.length > 0 ? intent.risk.join('、') : '常规写入'}`)
  if (typeof intent.sql === 'string' && intent.sql) {
    lines.push('SQL：', clipText(intent.sql, WRITE_APPROVAL_SQL_MAX_CHARS))
  } else if (intent.detail) {
    lines.push(`内容：${intent.detail}`)
  }
  lines.push(formatParams(intent.params ?? []))
  lines.push('批准后本次写入会直接下发；拒绝则不会执行，数据保持不变。')
  return lines.join('\n')
}

/**
 * 开关关闭时返回 undefined（调用方据此跳过审批）；开启但没有审批方时，
 * 返回的 approver 会在调用时失败关闭——宁可写不进去，也不能静默放行。
 */
/**
 * 审批阶段异常：无论审批方抛什么，都明确「写入未执行」。
 * 保留原始 message/结构化字段，避免把审批服务故障误报成用户取消。
 */
export function approvalStageFailure(error: unknown): Error {
  if (error && typeof error === 'object') {
    try {
      if (Object.isExtensible(error)) {
        const record = error as Record<string, unknown>
        if (record.effect === undefined) record.effect = 'none'
        if (record.phase === undefined) record.phase = 'check'
        if (record.code === undefined) record.code = 'APPROVAL_FAILED'
        return error as Error
      }
    } catch { /* 走副本 */ }
  }
  const message = error instanceof Error && error.message
    ? error.message
    : typeof error === 'string' && error ? error : '审批服务异常，写入未执行。'
  return Object.assign(new Error(message), { code: 'APPROVAL_FAILED', effect: 'none', phase: 'check', original: error })
}

export function createWriteApprover(
  ctx: Context,
  execution: { agent?: unknown; signal?: AbortSignal },
  options: { enabled: boolean; toolName: string; audit?: AuditSink; source?: AuditSource },
): WriteApprover | undefined {
  if (!options.enabled) return undefined
  const approval = (ctx as { approval?: ApprovalLike }).approval
  return async (intent: WriteIntent): Promise<void> => {
    // 取消也属于派发前拒绝：结构化标记 effect=none，回执不能报「已发送」。
    const cancelled = () => Object.assign(new Error('写入审批已取消，未执行。'), { code: 'CANCELLED', effect: 'none', phase: 'check', cancelled: true })
    if (execution.signal?.aborted) throw cancelled()
    const target = resolveWriteApprovalTarget(ctx, execution.agent)
    const auditTarget = { source: options.source, sessionId: executionSessionId(target.agent) }
    if (!approval) {
      appendAudit(options.audit, writeAuditEvent(intent, auditTarget, { kind: 'write-denied', outcome: 'denied', reason: 'no-approver' }))
      throw writeDenied('宿主没有可用的审批方，写入未执行。')
    }
    appendAudit(options.audit, writeAuditEvent(intent, auditTarget, { kind: 'approval-pending', outcome: 'pending' }))
    let verdict: string
    try {
      verdict = await approval.request({
        agent: target.agent,
        toolName: options.toolName,
        reason: approvalReason(intent, target.subagentSessionId),
        signal: execution.signal,
      })
    } catch (error) {
      // 等待期间取消与审批方自身异常必须分开：前者是用户主动，后者是服务故障。
      if (execution.signal?.aborted) throw cancelled()
      throw approvalStageFailure(error)
    }
    if (execution.signal?.aborted) throw cancelled()
    if (verdict === 'allowed-once') {
      appendAudit(options.audit, writeAuditEvent(intent, auditTarget, { kind: 'write-allowed', outcome: 'allowed' }))
      return
    }
    const reason = verdict
    appendAudit(options.audit, writeAuditEvent(intent, auditTarget, { kind: 'write-denied', outcome: 'denied', reason }))
    throw writeDenied(
      verdict === 'cancelled' ? '写入审批已取消，未执行。'
        : verdict === 'rejected' ? '用户拒绝写入，未执行。'
          : `写入未获批准（${verdict}），未执行。`,
    )
  }
}
