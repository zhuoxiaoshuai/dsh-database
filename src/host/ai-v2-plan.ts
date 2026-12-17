import type { ConnectionRef } from './connection-view.ts'
import { resolveV2Target, v2Failure, type V2Family } from './ai-v2-target.ts'
import { applyPlanFields, type WorksetAppliedLimit, type WorksetPlan } from './workset-capabilities.ts'

/**
 * 工作集方案与 AI 工具派发的唯一接入点（F5-04）。
 *
 * 方案由宿主按会话提供（现状是 `worksetPlans.read(sessionId)`，见 `database-workset-plan.ts`），
 * 这里只认这个可信提供器接缝：
 * - 有方案：先按原有规则解析连接，再把方案条目 `fields` 里的业务参数补上；
 * - 无方案：行为与独立运行完全一致，不多加任何参数。
 *
 * 方案**不限定连接**：没有「方案内目标」这个概念，连接一律由 `connectionId` / `target` 决定。
 * 插件不二次读取工作台；测试可用替身提供器，生产用真实 provider。
 */
export type V2PlanProvider = (sessionId: string) => WorksetPlan | undefined

/** 解析时的方案版本快照：不能持有可变方案对象，否则登录期间的换版会被自己覆盖。 */
export type V2PlanSnapshot = { sessionId: string; revision: number }

export type V2PlannedOutcome =
  | {
    ok: true
    connection: ConnectionRef
    args: Record<string, unknown>
    source: 'explicit' | 'unique' | 'plan'
    plan?: V2PlanSnapshot
    notes: readonly string[]
    limitCap?: number
    /** 统一计算后的有效读取上限：回执据此说明实际用了多少行。 */
    applied?: WorksetAppliedLimit
    /** 默认 schema 由方案补齐（回执 `defaultsSource` 的真实来源判定）。 */
    schemaFromPlan?: true
    /** 方案真的改变了生效行数上限。 */
    limitFromPlan?: true
  }
  | { ok: false; receipt: Record<string, unknown> }


/** 统一解析路径：连接判定 → 方案字段落地；任何一步失败都零登录、零派发。 */
export function resolveV2PlannedTarget(input: {
  refs: readonly ConnectionRef[]
  plan?: WorksetPlan
  tool: string
  kind?: string
  family: V2Family
  args: Record<string, unknown>
  /** 会话最近解析过的目标（可选）：只影响多候选回执的 suggested 排序。 */
  recentTargetId?: string
}): V2PlannedOutcome {
  const resolved = resolveV2Target({
    refs: input.refs,
    family: input.family,
    target: input.args.target,
    connectionId: input.args.connectionId,
    generation: input.args.generation,
    environment: input.args.environment,
    ...(input.recentTargetId === undefined ? {} : { recentTargetId: input.recentTargetId }),
  })
  if (!resolved.ok) return resolved
  if (input.plan === undefined) {
    return { ok: true, connection: resolved.connection, args: input.args, source: resolved.source, notes: [] }
  }
  const applied = applyPlanFields({
    plan: input.plan,
    tool: input.tool,
    ...(input.kind === undefined ? {} : { kind: input.kind }),
    family: input.family,
    args: input.args,
    connection: resolved.connection,
  })
  if (!applied.ok) return applied
  // 方案补全参数不等于模型明确指定：写操作仍只认显式 connectionId/target。
  const declared = typeof input.args.connectionId === 'string' && input.args.connectionId.trim() !== ''
    || typeof input.args.target === 'string' && input.args.target.trim() !== ''
  return {
    ok: true,
    connection: resolved.connection,
    args: applied.args,
    source: declared ? 'explicit' : 'plan',
    plan: { sessionId: input.plan.sessionId, revision: input.plan.revision },
    notes: applied.notes,
    ...(applied.limitCap === undefined ? {} : { limitCap: applied.limitCap }),
    ...(applied.applied === undefined ? {} : { applied: applied.applied }),
    ...(applied.schemaFromPlan === undefined ? {} : { schemaFromPlan: applied.schemaFromPlan }),
    ...(applied.limitFromPlan === undefined ? {} : { limitFromPlan: applied.limitFromPlan }),
  }
}

/** 登录/等待之后复核方案版本：等待期间换版，旧方案算出的目标与上限不得继续派发。 */
export function checkV2PlanRevision(plan: V2PlanSnapshot, current: WorksetPlan | undefined): Record<string, unknown> | undefined {
  if (current !== undefined && current.sessionId === plan.sessionId && current.revision === plan.revision) return undefined
  // §2.4 要求 false：换版后同一份参数再跑仍会被拒，重试没有意义。
  return v2Failure('PLAN_CHANGED', 'connection-changed', `工作集方案已更新（${plan.revision} → ${current?.revision ?? '不可用'}），本次操作未派发。`, {
    expectedRevision: plan.revision,
    ...(current === undefined ? {} : { currentRevision: current.revision }),
    help: '按最新方案重新确认目标与上限后重试；本次零派发。',
  }, false)
}

/**
 * 统一失败回执（F6-02 §2.4）：方案已变、业务未派发。
 * `attempt` 由统一信封按 phase=check 推出 sent=false，这里只保证字段齐全。
 */
function planChangedReceipt(input: {
  expectedRevision: number
  currentRevision?: number
  reason: string
}): Record<string, unknown> {
  return {
    ok: false,
    code: 'PLAN_CHANGED',
    category: 'connection-changed',
    phase: 'check',
    effect: 'none',
    expectedRevision: input.expectedRevision,
    ...(input.currentRevision === undefined ? {} : { currentRevision: input.currentRevision }),
    retryable: false,
    error: input.reason,
    message: input.reason,
    next: [{ tool: 'db_status', args: {} }],
  }
}

function connectionChangedReceipt(input: { connectionId: string; expectedGeneration?: string; currentGeneration?: string }): Record<string, unknown> {
  const reason = '连接已变化，本次操作未派发。'
  return {
    ok: false,
    code: 'CONNECTION_STALE',
    category: 'connection-changed',
    phase: 'check',
    effect: 'none',
    retryable: false,
    error: reason,
    message: reason,
    connectionId: input.connectionId,
    ...(input.expectedGeneration === undefined ? {} : { expectedGeneration: input.expectedGeneration }),
    ...(input.currentGeneration === undefined ? {} : { currentGeneration: input.currentGeneration }),
    next: [{ tool: 'db_status', args: {} }],
  }
}

function cancelledReceipt(): Record<string, unknown> {
  const reason = '请求已取消，本次操作未派发。'
  return {
    ok: false,
    code: 'CANCELLED',
    category: 'cancelled',
    phase: 'check',
    effect: 'none',
    cancelled: true,
    retryable: false,
    error: reason,
    message: reason,
    next: [],
  }
}

/** 工作集方案不可用的结构化回执：派发前检查、零效果、不可重试。 */
function planUnavailableReceipt(error: unknown): Record<string, unknown> | undefined {
  if (error === null || typeof error !== 'object' || (error as { code?: unknown }).code !== 'WORKSET_PLAN_UNAVAILABLE') return undefined
  const reason = error instanceof Error && error.message ? error.message : '工作集方案不可用，本次操作未派发。'
  return {
    ok: false,
    code: 'WORKSET_PLAN_UNAVAILABLE',
    category: 'permission-denied',
    phase: 'check',
    effect: 'none',
    retryable: false,
    error: reason,
    message: reason,
    next: [],
  }
}

/** 读取当前方案：提供器的可识别错误转成回执，其余异常继续上抛（不把缺陷伪装成方案拒绝）。 */
function readCurrentPlan(read: () => WorksetPlan | undefined): { plan?: WorksetPlan; receipt?: Record<string, unknown> } {
  try {
    return { plan: read() }
  } catch (error) {
    const receipt = planUnavailableReceipt(error)
    if (receipt === undefined) throw error
    return { receipt }
  }
}

/**
 * 单次调用的方案复核守卫（F6-02 §2.2）。
 *
 * 只保存不可变的会话/版本/目标快照，每次复核都重新向可信提供器取当前方案；
 * 不持有可被外部修改的方案对象，也不向 AI 暴露（不是工具参数）。
 * 等待动作（登录、目录、审批、排队）之后调用它，任何变化都在派发前停下。
 */
export type V2PlanGuard = {
  /** 违规时返回统一失败回执（直接回执的调用点用）；一切正常返回 undefined。 */
  check(): Record<string, unknown> | undefined
  /** 违规时抛结构化错误（Worker 派发前的 beforeDispatch 用）。 */
  assertCurrent(): void
}

export function createV2PlanGuard(input: {
  plan: V2PlanSnapshot
  connectionId: string
  generation?: string
  /** 当前可信方案提供器：宿主下发什么就复核什么，不做缓存。 */
  current(): WorksetPlan | undefined
  /** 当前连接读模型：代次变化说明等待期间发生过重连。 */
  refs(): readonly ConnectionRef[]
  signal?: AbortSignal
}): V2PlanGuard {
  const violation = (): Record<string, unknown> | undefined => {
    if (input.signal?.aborted) return cancelledReceipt()
    const current = readCurrentPlan(input.current)
    if (current.receipt !== undefined) return current.receipt
    const plan = current.plan
    const expected = input.plan.revision
    if (plan === undefined || plan.sessionId !== input.plan.sessionId || plan.revision !== expected) {
      return planChangedReceipt({
        expectedRevision: expected,
        ...(plan === undefined ? {} : { currentRevision: plan.revision }),
        reason: `工作集方案已更新（${expected} → ${plan?.revision ?? '不可用'}），本次操作未派发。`,
      })
    }
    // 只有版本与环境复核：方案不限定连接，所以不核对「连接是否在方案内」。
    const live = input.refs().find(item => item.id === input.connectionId)
    if (!live || !live.live || live.generation !== input.generation) {
      return connectionChangedReceipt({
        connectionId: input.connectionId,
        ...(input.generation === undefined ? {} : { expectedGeneration: input.generation }),
        ...(live?.generation === undefined ? {} : { currentGeneration: live.generation }),
      })
    }
    return undefined
  }
  return {
    check: violation,
    assertCurrent() {
      const receipt = violation()
      if (receipt === undefined) return
      const message = typeof receipt.message === 'string' ? receipt.message : '工作集方案已变化，本次操作未派发。'
      throw Object.assign(new Error(message), receipt)
    },
  }
}
