import type { AiToolContext } from '../../ai-tool-registration.ts'
import type { AiDocumentPort } from '../../ai-service-ports.ts'
import type { ToolExecution } from '../../ai-tool-context.ts'
import type { ConnectionRef } from '../../connection-view.ts'
import { nativeErrorText } from '../../connect-error.mjs'
import { formatKafkaCommand, isKafkaWrite, parseKafkaCommand } from './command.mjs'
import { assertDocumentRevision } from '../../../shared/execution-document.ts'
import { appendAudit, type AuditEvent } from '../../audit-log.ts'
import { approvalStageFailure } from '../../write-approval.ts'

/**
 * Kafka 的 AI 动作执行体（v1 工具与 v2 公共工具共用）。
 *
 * v1 只开放受控动作，没有通用文本执行；这里保留控制权、只读锁、SIT 写限制、
 * 审批、命令再解析、文档修订校验和审计。目标解析与登录由调用方先完成。
 */
type AiActionTarget = Pick<ConnectionRef, 'id' | 'name' | 'environment'> & { readOnly?: boolean; generation?: string }

export async function runKafkaAiOperation(input: {
  ctx: AiToolContext
  service: AiDocumentPort
  execution: ToolExecution
  session: string
  connection: AiActionTarget
  operation: Record<string, unknown>
  /** 派发前复核（工作集方案版本）：由调用方按本次调用传入；不传即不复核。 */
  beforeDispatch?(): void
}): Promise<Record<string, unknown>> {
  const { ctx, service, execution, session, connection, operation, beforeDispatch } = input
  const kind = String(operation.kind)
  const isWrite = isKafkaWrite(kind)
  if (isWrite && connection.readOnly === true) throw new Error('该连接已开启只读锁，不能执行 Kafka 写操作。')
  if (isWrite && connection.environment !== 'sit') throw new Error('Kafka 写操作仅在 SIT 开放。')
  const command = formatKafkaCommand(operation)
  // 开关关闭时工厂返回 undefined，行为与以前一致。
  if (isWrite) {
    const confirmWrite = ctx.writeApproval?.(execution)
    if (confirmWrite) {
      try {
        await confirmWrite({
          action: `执行 Kafka 写操作（${kind}）`,
          target: `SIT · ${String(connection.name ?? connection.id)}`,
          detail: command.slice(0, 160),
          source: 'kafka',
        })
      } catch (error) {
        throw approvalStageFailure(error)
      }
    }
  }
  parseKafkaCommand(command)
  // 审批可能等待很久：工作集方案换版后旧目标不得再改文档、再发命令。
  beforeDispatch?.()
  const before = service.getExecutionDocument(connection.id, connection.generation)
  if (before.controller !== 'ai') {
    throw Object.assign(new Error('用户已接管 AI Query，无法继续操作 Kafka。'), { code: 'DOCUMENT_TAKEOVER', effect: 'none', phase: 'check' })
  }
  const published = service.updateExecutionDocument(connection.id, command, 'ai', before.revision, connection.generation)
  const current = service.getExecutionDocument(connection.id, connection.generation)
  assertDocumentRevision(current, published.revision, 'AI Query 已被修改，操作没有执行。')
  if (current.controller !== 'ai' || current.text !== command) {
    throw Object.assign(new Error('AI Query 已被修改，操作没有执行。'), { code: 'DOCUMENT_CHANGED', effect: 'none', phase: 'check' })
  }
  try {
    const result = await service.executeText({ owner: session, connectionId: connection.id, generation: connection.generation, text: command, signal: execution.signal, initiator: 'ai', callId: execution.callId, queryRevision: published.revision, rootCallId: execution.rootCallId, options: { type: 'tool', ...(beforeDispatch === undefined ? {} : { beforeDispatch }) } })
    if (isWrite) {
      appendAudit(ctx.audit, {
        kind: 'write-allowed',
        source: 'kafka',
        action: `执行 Kafka 写操作（${kind}）`,
        outcome: 'allowed',
        connectionId: connection.id,
        connectionName: connection.name,
        environment: connection.environment,
        statementKind: kind,
        sessionId: session,
        ...(typeof operation.topic === 'string' && operation.topic !== '' ? { target: operation.topic } : {}),
      } satisfies AuditEvent)
    }
    return result
  } catch (error) {
    if (isWrite) {
      appendAudit(ctx.audit, {
        kind: 'write-error',
        source: 'kafka',
        action: `执行 Kafka 写操作（${kind}）`,
        outcome: 'failed',
        connectionId: connection.id,
        connectionName: connection.name,
        environment: connection.environment,
        statementKind: kind,
        sessionId: session,
        ...(typeof operation.topic === 'string' && operation.topic !== '' ? { target: operation.topic } : {}),
        errorCode: 'kafka-write-failed',
      } satisfies AuditEvent)
    }
    if (error instanceof Error) throw error
    throw new Error(nativeErrorText(error, 'Kafka 读取失败。'))
  }
}
