import type { AiToolContext } from '../../ai-tool-registration.ts'
import type { NacosAiPort } from '../../ai-service-ports.ts'
import type { ToolExecution } from '../../ai-tool-context.ts'
import type { ConnectionRef } from '../../connection-view.ts'
import { appendAudit, type AuditEvent } from '../../audit-log.ts'

/** 只拼接定位字段，配置正文绝不进入审计。 */
export function nacosTarget(input: Record<string, unknown>): string | undefined {
  const parts = [input.dataId, input.group, input.namespaceId]
    .filter(value => typeof value === 'string' && value !== '')
  return parts.length > 0 ? parts.join(' / ') : undefined
}

/**
 * Nacos 的 AI 动作执行体（v1 工具与 v2 公共工具共用）。
 *
 * 写操作保留只读锁、审批与审计；preview 只生成差异不落盘，因此不进审计。
 * 目标解析与登录仍由调用方完成。
 */
type AiActionTarget = Pick<ConnectionRef, 'id' | 'name' | 'environment'> & { readOnly?: boolean; generation?: string }

export async function runNacosAiOperation(input: {
  ctx: AiToolContext
  service: NacosAiPort
  execution: ToolExecution
  session: string
  connection: AiActionTarget
  operation: string
  args: Record<string, unknown>
  /** 派发前复核（工作集方案版本）：由调用方按本次调用传入；不传即不复核。 */
  validateExtra?(): void
}): Promise<unknown> {
  const { ctx, service, execution, session, connection, operation, args, validateExtra } = input
  // 只读锁优先于环境分级：写入在改文档或下发前直接拒绝，读取不受影响。
  if ((operation === 'nacos-write' || operation === 'nacos-instance-write') && connection.readOnly === true) throw new Error('该连接已开启只读锁，不能执行 Nacos 写操作。')
  const kind = typeof args.kind === 'string' ? args.kind : (operation === 'nacos-instance-write' ? 'instance' : 'write')
  const auditedWrite = (operation === 'nacos-write' || operation === 'nacos-instance-write') && kind !== 'preview'
  // 开关关闭时工厂返回 undefined，行为与以前一致；只拦真正的写入，preview 不打扰。
  if (operation === 'nacos-write') {
    const confirmWrite = ctx.writeApproval?.(execution)
    if (confirmWrite) {
      await confirmWrite({
        action: `写入 Nacos 配置（${kind}）`,
        target: `SIT · ${String(connection.name ?? connection.id)}`,
        detail: [args.dataId, args.group, args.namespace].filter(value => typeof value === 'string' && value).join(' / '),
        source: 'nacos',
      })
    }
  }
  // 审批可能等待很久：方案换版后旧目标不得再读基线、也不再提交变更。
  // 同一份复核继续交给 native 请求的 validate：Nacos 内部的「读基线 → 校验版本 → 预览 → 提交」沿用同一份复核。
  validateExtra?.()
  const auditEvent = (): Omit<AuditEvent, 'kind' | 'outcome'> => {
    const target = nacosTarget(args)
    return {
      source: 'nacos',
      action: operation === 'nacos-instance-write' ? 'Nacos 实例上下线' : `写入 Nacos 配置（${kind}）`,
      connectionId: connection.id,
      connectionName: connection.name,
      environment: connection.environment,
      statementKind: kind,
      ...(target ? { target } : {}),
    } satisfies Omit<AuditEvent, 'kind' | 'outcome'>
  }
  try {
    const payload = await service.sourceNative({ owner: session, connectionId: connection.id, generation: connection.generation, action: operation, input: args, actor: 'ai', signal: execution.signal, callId: execution.callId, rootCallId: execution.rootCallId, ...(validateExtra === undefined ? {} : { validateExtra }) })
    if (auditedWrite) appendAudit(ctx.audit, { ...auditEvent(), kind: 'write-allowed', outcome: 'allowed' })
    return payload
  } catch (error) {
    if (auditedWrite) appendAudit(ctx.audit, { ...auditEvent(), kind: 'write-error', outcome: 'failed', errorCode: 'nacos-write-failed' })
    throw error
  }
}
