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

export interface ApprovalLike {
  request(req: { agent?: unknown; toolName: string; reason: string; signal?: AbortSignal }): Promise<string>
}

export interface WriteIntent {
  /** 人话动作，如「执行 UPDATE」「写入 Redis key」。 */
  action: string
  /** 目标，如「SIT · users 库」。 */
  target: string
  /** 补充细节，如 SQL 前 160 字。 */
  detail?: string
}

export type WriteApprover = (intent: WriteIntent) => Promise<void>

/** 被拒绝或没有审批方时抛出：`effect: 'none'` 让回执明确「没发出去」。 */
export function writeDenied(message: string): Error {
  return Object.assign(new Error(message), { code: 'POLICY_DENIED', effect: 'none', phase: 'check', sent: false })
}

/**
 * 开关关闭时返回 undefined（调用方据此跳过审批）；开启但没有审批方时，
 * 返回的 approver 会在调用时失败关闭——宁可写不进去，也不能静默放行。
 */
export function createWriteApprover(
  ctx: Context,
  execution: { agent?: unknown; signal?: AbortSignal },
  options: { enabled: boolean; toolName: string },
): WriteApprover | undefined {
  if (!options.enabled) return undefined
  const approval = (ctx as { approval?: ApprovalLike }).approval
  return async (intent: WriteIntent): Promise<void> => {
    if (execution.signal?.aborted) throw execution.signal.reason
    if (!approval) throw writeDenied('宿主没有可用的审批方，写入未执行。')
    const verdict = await approval.request({
      agent: execution.agent,
      toolName: options.toolName,
      reason: [
        `AI 请求在可写环境执行写入：${intent.action}`,
        `目标：${intent.target}`,
        ...(intent.detail ? [`内容：${intent.detail}`] : []),
        '批准后本次写入会直接下发；拒绝则不会执行，数据保持不变。',
      ].join('\n'),
      signal: execution.signal,
    })
    if (execution.signal?.aborted) throw execution.signal.reason
    if (verdict === 'allowed-once') return
    throw writeDenied(
      verdict === 'cancelled' ? '写入审批已取消，未执行。'
        : verdict === 'rejected' ? '用户拒绝写入，未执行。'
          : `写入未获批准（${verdict}），未执行。`,
    )
  }
}
