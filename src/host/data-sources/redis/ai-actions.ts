import type { AiToolContext } from '../../ai-tool-registration.ts'
import type { RedisAiPort } from '../../ai-service-ports.ts'
import type { ToolExecution } from '../../ai-tool-context.ts'
import type { ConnectionRef } from '../../connection-view.ts'
import { authorizeRedisCommand } from '../../redis-policy.ts'
import { nativeErrorText } from '../../connect-error.mjs'
import { displayBytes, isBytesString } from '../../../shared/redis-bytes.ts'
import { appendAudit, type AuditEvent } from '../../audit-log.ts'
import { approvalStageFailure } from '../../write-approval.ts'

/**
 * Redis 的 AI 动作执行体（v1 工具与 v2 公共工具共用）。
 *
 * 只在目标是已解析连接之后运行：目标判定、登录与代次校验由调用方负责，
 * 这里保留控制权、只读锁、环境分级、审批、审计和二进制展示往返。
 */
export type RedisAiOperation = 'redis_keys' | 'redis_value' | 'redis_execute'

/** 执行体只需要这些身份字段；v1 传连接视图，v2 传 ConnectionRef。 */
type AiActionTarget = Pick<ConnectionRef, 'id' | 'name' | 'environment'> & { readOnly?: boolean; generation?: string }

/** 取命令第一个 token 作为语句类型；绝不把完整命令或参数写进审计。 */
export function redisCommandName(command: unknown): string | undefined {
  const name = String(command || '').trim().split(/\s+/, 1)[0]?.toUpperCase()
  return name ? name : undefined
}

/** Key 在 host 内部是 latin1 字节串；给模型看的一律转成 \xNN 展示串，便于其原样回传。 */
export function readableRedisKeys(value: unknown): unknown {
  if (!value || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(readableRedisKeys)
  const record = value as Record<string, unknown>
  const next: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(record)) {
    if ((key === 'keys' && Array.isArray(item))) next[key] = item.map(name => typeof name === 'string' ? displayBytes(name) : name)
    else if (key === 'key' && typeof item === 'string') next[key] = isBytesString(item) ? displayBytes(item) : item
    else next[key] = readableRedisKeys(item)
  }
  return next
}

/** 派发前拒绝：结构化标记「没发出去」，统一回执的 attempt 才能给出 sent=false。 */
function preDispatch(message: string, code: string, extra: Record<string, unknown> = {}): Error {
  return Object.assign(new Error(message), { code, effect: 'none', phase: 'check', ...extra })
}

export async function runRedisAiOperation(input: {
  ctx: AiToolContext
  service: RedisAiPort
  execution: ToolExecution
  session: string
  connection: AiActionTarget
  operation: RedisAiOperation
  args: Record<string, unknown>
  /** 派发前复核（工作集方案版本）：由调用方按本次调用传入；不传即不复核。 */
  beforeDispatch?(): void
}): Promise<Record<string, unknown>> {
  const { ctx, service, execution, session, connection, operation, args, beforeDispatch } = input
  const document = service.getExecutionDocument(connection.id)
  if (document.controller !== 'ai') {
    // 派发前拒绝：带 phase/effect，统一回执才能明确「命令没有发出去」。
    throw preDispatch('用户已接管 AI Query，无法继续操作 Redis。', 'DOCUMENT_TAKEOVER')
  }
  if (operation === 'redis_execute' && connection.readOnly === true) throw preDispatch('该连接已开启只读锁，不能执行 Redis 命令。', 'TARGET_READONLY')
  if (operation === 'redis_execute' && connection.environment !== 'sit') throw preDispatch('UAT／PVT 的 AI 不开放任意 Redis 命令。', 'ENVIRONMENT_READ_ONLY')
  if (operation === 'redis_execute') {
    const commandName = redisCommandName(args.command)
    // 开关关闭时工厂返回 undefined，行为与以前一致。
    const confirmWrite = ctx.writeApproval?.(execution)
    if (confirmWrite) {
      try {
        await confirmWrite({
          action: '执行 Redis 命令',
          target: `SIT · ${String(connection.name ?? connection.id)}`,
          detail: String(args.command || '').replace(/\s+/g, ' ').slice(0, 160),
          source: 'redis',
        })
      } catch (error) {
        // 审批阶段的任何失败都发生在派发前：统一标记，且不得伪装成用户取消。
        throw approvalStageFailure(error)
      }
    }
    authorizeRedisCommand(String(args.command || ''))
    // 审批可能等待很久：重新核对取消、连接代次与执行文档，任何变化都不得继续派发。
    if (execution.signal?.aborted) throw preDispatch('请求已取消。', 'CANCELLED', { cancelled: true })
    // 兼容只实现文档/执行的最小测试替身：没有 refs() 时按原连接快照继续，不额外探测。
    const currentRef = typeof service.refs === 'function'
      ? service.refs().find(item => item.id === connection.id)
      : { id: connection.id, generation: connection.generation }
    if (!currentRef || !currentRef.generation || currentRef.generation !== connection.generation) {
      throw preDispatch('连接已变化，命令未派发。', 'CONNECTION_STALE', { currentGeneration: currentRef?.generation })
    }
    const latest = service.getExecutionDocument(connection.id)
    if (latest.controller !== 'ai') throw preDispatch('用户已接管 AI Query，无法继续操作 Redis。', 'DOCUMENT_TAKEOVER')
    if (latest.revision !== document.revision) {
      throw preDispatch('AI Query 在等待审批期间已被修改，命令未派发。', 'DOCUMENT_CHANGED', { expectedRevision: document.revision, currentRevision: latest.revision })
    }
    const snapshotDatabase = (document.context as { database?: unknown } | undefined)?.database
    const latestDatabase = (latest.context as { database?: unknown } | undefined)?.database
    if (String(snapshotDatabase ?? '') !== String(latestDatabase ?? '')) {
      throw preDispatch('Redis 逻辑 DB 在等待审批期间发生变化，命令未派发。', 'DOCUMENT_CHANGED', { expectedDatabase: snapshotDatabase, currentDatabase: latestDatabase })
    }
    // 用审批前的 revision 更新：拿最新 revision 强行续写会把并发修改覆盖掉。
    // 工作集方案在审批等待期间可能换版：旧方案的目标不得再改文档、再发命令。
    beforeDispatch?.()
    const published = service.updateExecutionDocument(connection.id, String(args.command || ''), 'ai', document.revision, currentRef.generation)
    try {
      const result = await service.executeText({ owner: session, connectionId: connection.id, generation: connection.generation, text: published.text, signal: execution.signal, initiator: 'ai', callId: execution.callId, queryRevision: published.revision, rootCallId: execution.rootCallId, context: published.context, options: { type: 'tool', ...(beforeDispatch === undefined ? {} : { beforeDispatch }) } })
      appendAudit(ctx.audit, {
        kind: 'write-allowed',
        source: 'redis',
        action: '执行 Redis 命令',
        outcome: 'allowed',
        connectionId: connection.id,
        connectionName: connection.name,
        environment: connection.environment,
        sessionId: session,
        ...(commandName ? { statementKind: commandName } : {}),
      } satisfies AuditEvent)
      return result
    } catch (error) {
      appendAudit(ctx.audit, {
        kind: 'write-error',
        source: 'redis',
        action: '执行 Redis 命令',
        outcome: 'failed',
        connectionId: connection.id,
        connectionName: connection.name,
        environment: connection.environment,
        sessionId: session,
        ...(commandName ? { statementKind: commandName } : {}),
        errorCode: 'redis-execute-failed',
      } satisfies AuditEvent)
      if (error instanceof Error) throw error
      throw new Error(nativeErrorText(error, 'Redis 命令失败。'))
    }
  }
  try {
    // 结构化读取同样要下传复核：目标在排队后、真正发给 Worker 前可能已经换版或被移出方案。
    return readableRedisKeys(await service.executeRedisReadTool(session, connection.id, connection.generation, operation, args,
      execution.signal, execution.callId, execution.rootCallId, beforeDispatch === undefined ? undefined : { beforeDispatch })) as Record<string, unknown>
  } catch (error) {
    if (error instanceof Error) throw error
    throw new Error(nativeErrorText(error, 'Redis 操作失败。'))
  }
}
