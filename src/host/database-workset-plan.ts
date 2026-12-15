import type { Context } from '@deepseek-ai/cordis'
import type { V2PlanProvider } from './ai-v2-plan.ts'

/**
 * 工作集方案读取：只把会话版本与本插件的条目字段交给派发链。
 *
 * 方案条目只有 `plugin + hint + fields`——工作集没有「目标 / 方案内连接」这一维度，
 * 所以这里不投影连接清单：用哪个连接一律由调用参数（connectionId / target）决定。
 */

/** 工作集确认记录里的条目；工作集只会下发这三种键。 */
interface ConfirmedEntry {
  readonly plugin: string
  readonly hint?: string
  readonly fields?: Readonly<Record<string, unknown>>
}

interface WorksetPlans {
  read(sessionId: string): {
    readonly revision: number
    readonly environment: { readonly id: string }
    readonly entries: readonly ConfirmedEntry[]
  } | undefined
}

/** 方案读取能力：`plans` 有真实方案通道；`entries-only` 是旧版 Workset；`none` 没装工作集。 */
export type WorksetPlanSource = 'plans' | 'entries-only' | 'none'

/** 方案拒绝必须可归类：派发前 check 阶段、零效果、不可重试，避免被归并成 execution-failed。 */
function unavailable(message: string): Error {
  return Object.assign(new Error(message), {
    code: 'WORKSET_PLAN_UNAVAILABLE',
    category: 'permission-denied',
    effect: 'none',
    phase: 'check',
    retryable: false,
  })
}

/**
 * 只读 `ctx.get` 探测方案读取能力，不新增宿主字段。
 * 旧版 Workset 只提供 `worksetEntries`，此时按「无方案」运行，不能整面失败。
 */
export function databaseWorksetPlanSource(ctx: Context): WorksetPlanSource {
  const plans = ctx.get('worksetPlans', false) as WorksetPlans | undefined
  if (typeof plans?.read === 'function') return 'plans'
  return ctx.get('worksetEntries', false) === undefined ? 'none' : 'entries-only'
}

/** 会话版本 + 本插件条目字段；方案没为本插件建条目时只给版本（默认值按插件自己的兜底）。 */
export function databaseWorksetPlanProvider(ctx: Context): V2PlanProvider {
  return sessionId => {
    const plans = ctx.get('worksetPlans', false) as WorksetPlans | undefined
    // 旧版 Workset 只有 entries：按无方案运行（方案环境约束也就无从检查）。
    if (typeof plans?.read !== 'function') return undefined
    const plan = plans.read(sessionId)
    if (plan === undefined) return undefined
    if (plan.environment.id !== 'local') throw unavailable('当前工作集方案不允许在本机派发数据库工具。')
    const entry = plan.entries.find(item => item.plugin === 'dsh-db-suite')
    return {
      sessionId,
      revision: plan.revision,
      ...(entry?.fields === undefined ? {} : { fields: entry.fields }),
    }
  }
}