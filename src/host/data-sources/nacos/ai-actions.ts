import type { AiToolContext } from '../../ai-tool-registration.ts'
import type { NacosAiPort } from '../../ai-service-ports.ts'
import type { ToolExecution } from '../../ai-tool-context.ts'
import type { ConnectionRef } from '../../connection-view.ts'
import { appendAudit, type AuditEvent } from '../../audit-log.ts'
import { aiUnmaskPolicy, aiWritePolicy, normalizeEnvironment } from '../../../shared/connection-permission.mjs'
import { writeDenied } from '../../write-approval.ts'
import { nacosInstanceTarget } from '../../nacos-service.ts'
import { nacosPreviewReview, nacosPreviewReviewId } from './preview-vault.ts'
import { issueNacosGrantProof, nacosGrantTargetKey } from './grant-proof.ts'
import { aiProjection, sensitiveFieldNames } from './config-protection.mjs'
import type { GrantDecision, GrantIntent, NacosWriteGrantView } from '../../ai-grant-service.ts'

const PROTECTED_EDIT_HINT = '无法按普通预览安全修改（含敏感字段、text/无法解析格式、oldText 未唯一匹配或新增含敏感凭据）。请在 nacos_config_write preview 传 unmask:true 并附唯一 edits 或整份 content：SIT 在预览时授权一次明文，UAT 在发布时按完整明文差异授权；如需先查看当前明文，调用 db_read（kind=config, namespaceId/group/name, unmask:true）。PVT/未设置、加密配置或拒绝授权时请人工在页面编辑。'

/** 给被内容保护拒绝的 AI 预览/写入补上可执行的授权编辑路径，保留原有 effect/phase 等回执字段。 */
function protectedEditError(error: unknown, environment: string, alreadyTried = false): unknown {
  if (alreadyTried || aiUnmaskPolicy(environment) === 'deny') return error
  const message = error instanceof Error ? error.message : ''
  if (!message.includes('无法安全解析配置或修改敏感字段') && !message.includes('AI 新增配置不能包含敏感凭据')) return error
  const next = new Error(PROTECTED_EDIT_HINT, { cause: error })
  return Object.assign(next, error instanceof Error ? error : {})
}

/** 只拼接定位字段，配置正文绝不进入审计。 */
function nacosTarget(input: Record<string, unknown>): string | undefined {
  const parts = [input.dataId, input.group, input.namespaceId]
    .filter(value => typeof value === 'string' && value !== '')
  return parts.length > 0 ? parts.join(' / ') : undefined
}

function objectOf(value: unknown): Record<string, any> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, any> : undefined
}

function withFlags(payload: unknown, flags: Record<string, unknown>): unknown {
  const base = objectOf(payload)
  return base ? { ...base, ...flags } : payload
}

function resourceLabel(args: Record<string, unknown>): string {
  const namespace = typeof args.namespaceId === 'string' && args.namespaceId && args.namespaceId !== 'public' ? args.namespaceId : 'public'
  return `${String(args.group ?? '')}/${String(args.dataId ?? '')}（${namespace}）`
}

/**
 * Nacos 的 AI 动作执行体（v1 工具与 v2 公共工具共用）。
 *
 * 写操作：SIT 直接执行（可选 confirmSitWrites），UAT 逐次人工即时授权，PVT/未设置/只读锁硬拒；
 * 预览在 SIT/UAT 可用；脱敏读取/预览仅 SIT/UAT 可逐次人工授权，其余环境保持脱敏。
 * 预览的人类核对明文只留在 Host 内存，不进入模型上下文。
 */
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
  const isWriteOp = operation === 'nacos-write' || operation === 'nacos-instance-write'
  const isPreview = operation === 'nacos-preview'
  const isConfigRead = operation === 'nacos-config'
  const kind = typeof args.kind === 'string' ? args.kind : (operation === 'nacos-instance-write' ? 'instance' : 'write')
  const environment = normalizeEnvironment(connection.environment)
  const readOnly = connection.readOnly === true
  const policy = aiWritePolicy(environment, readOnly)
  const previewPolicy = aiWritePolicy(environment)
  const wantUnmask = args.unmask === true && isConfigRead

  // 只读锁优先于环境分级：写入在改文档或下发前直接拒绝，读取不受影响。
  if (isWriteOp && readOnly) throw new Error('该连接已开启只读锁，不能执行 Nacos 写操作。')
  if (isWriteOp && policy === 'deny') throw writeDenied('Nacos AI 写入仅在 SIT/UAT 开放，当前连接仅支持人工操作。')

  // 模型输入无法注入内部字段：统一剥离后再由 Host 按授权结果注入。
  const clean: Record<string, unknown> = { ...args }
  delete clean.unmask
  delete clean.__aiGrant
  delete clean.__allowProtectedEdits
  delete clean.__plaintext

  const askGrant = async (intent: GrantIntent): Promise<GrantDecision> => {
    if (!ctx.grants) return { allowed: false, outcome: 'unavailable', message: '当前环境没有人工授权通道，操作未执行。' }
    return await ctx.grants.request(execution, intent)
  }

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
  const auditWrite = (event: Pick<AuditEvent, 'kind' | 'outcome' | 'errorCode' | 'reason'>): void => {
    if (isWriteOp) appendAudit(ctx.audit, { ...auditEvent(), ...event })
  }

  // ---- 写入：UAT 逐次人工授权；preview 未脱敏授权时继续拒绝敏感字段编辑 ----
  if (isPreview && kind === 'update' && clean.edits === undefined && clean.content === undefined) {
    throw new Error('nacos_config_write preview 修改需要提供 edits 或整份 content；如只需查看明文，请改用 db_read(kind=config, unmask:true)。')
  }
  if (isWriteOp) {
    if (operation === 'nacos-write') {
      const token = typeof clean.previewToken === 'string' ? clean.previewToken : ''
      const review = token ? nacosPreviewReview(nacosPreviewReviewId(token), {
        owner: session, connectionId: connection.id, generation: String(connection.generation ?? ''),
      }) : undefined
      if (policy === 'approval') {
        if (!review) {
          auditWrite({ kind: 'write-denied', outcome: 'denied', errorCode: 'preview-missing' })
          throw writeDenied('没有找到有效的变更预览，请先 preview 生成差异（预览已过期也需重新生成）后再写入。')
        }
        validateExtra?.()
        const write: NacosWriteGrantView = {
          operation: 'config', writeKind: review.kind,
          connectionId: connection.id, connectionName: review.connectionName || String(connection.name ?? connection.id),
          environment: review.environment || environment,
          namespaceId: review.target.namespaceId, group: review.target.group, dataId: review.target.dataId,
          type: review.type, before: review.before, after: review.after,
        }
        const decision = await askGrant({ kind: 'nacos-write', toolName: 'nacos_config_write', write })
        if (!decision.allowed) {
          auditWrite({ kind: 'write-denied', outcome: 'denied', errorCode: 'grant-denied', reason: decision.outcome })
          throw writeDenied(decision.message)
        }
        clean.__aiGrant = issueNacosGrantProof({
          owner: session, connectionId: connection.id, generation: String(connection.generation ?? ''),
          action: 'nacos-write', targetKey: nacosGrantTargetKey(token),
        })
      }
      // 只有本次预览已允许受保护编辑（SIT 预览授权或 UAT 待发布授权），才跳过敏感区间保护；UAT 发布仍单独人审整份差异。
      if (review?.allowProtectedEdits && review.kind !== 'delete') clean.__allowProtectedEdits = true
    } else {
      // 实例上下线：先规范化目标，再按策略请求一次性授权。
      const instance = nacosInstanceTarget(clean)
      if (policy === 'approval') {
        const write: NacosWriteGrantView = {
          operation: 'instance', writeKind: instance.enabled ? 'online' : 'offline',
          connectionId: connection.id, connectionName: String(connection.name ?? connection.id), environment,
          namespaceId: instance.namespaceId, group: instance.group, serviceName: instance.serviceName,
          ip: instance.ip, port: instance.port, clusterName: instance.clusterName,
        }
        validateExtra?.()
        const decision = await askGrant({ kind: 'nacos-write', toolName: 'nacos_instance_write', write })
        if (!decision.allowed) {
          auditWrite({ kind: 'write-denied', outcome: 'denied', errorCode: 'grant-denied', reason: decision.outcome })
          throw writeDenied(decision.message)
        }
        clean.__aiGrant = issueNacosGrantProof({
          owner: session, connectionId: connection.id, generation: String(connection.generation ?? ''),
          action: 'nacos-instance-write', targetKey: nacosGrantTargetKey(JSON.stringify(instance)),
        })
      }
    }
  }

  // 兼容旧开关：SIT 下 confirmSitWrites=true 仍走宿主确认；UAT 已由上面的即时授权覆盖，不重复打扰。
  if (operation === 'nacos-write' && policy === 'direct') {
    const confirmWrite = ctx.writeApproval?.(execution)
    if (confirmWrite) {
      await confirmWrite({
        action: `写入 Nacos 配置（${kind}）`,
        target: `SIT · ${String(connection.name ?? connection.id)}`,
        detail: [args.dataId, args.group, args.namespaceId].filter(value => typeof value === 'string' && value).join(' / '),
        source: 'nacos',
      })
    }
  }

  // ---- 读取：unmask=true 时才考虑脱敏授权；PVT/未设置继续保持脱敏 ----
  if (isConfigRead && wantUnmask) {
    if (aiUnmaskPolicy(environment) === 'deny') {
      const payload = await service.sourceNative({ owner: session, connectionId: connection.id, generation: connection.generation, action: operation, input: clean, actor: 'ai', signal: execution.signal, callId: execution.callId, rootCallId: execution.rootCallId, ...(validateExtra === undefined ? {} : { validateExtra }) })
      return withFlags(payload, { unmasked: false, unmaskReason: '仅 SIT/UAT 支持脱敏授权，当前环境仅返回脱敏内容。' })
    }
    const raw = await service.sourceNative({ owner: session, connectionId: connection.id, generation: connection.generation, action: operation, input: { ...clean, __plaintext: true }, actor: 'ai', signal: execution.signal, callId: execution.callId, rootCallId: execution.rootCallId, ...(validateExtra === undefined ? {} : { validateExtra }) })
    const rawRecord = objectOf(raw)
    if (!rawRecord) return raw
    if (rawRecord.encrypted === true) return withFlags(aiProjection(rawRecord), { unmasked: false, unmaskReason: '加密配置不向 AI 返回明文。' })
    const projection = aiProjection(rawRecord)
    if (JSON.stringify(projection) === JSON.stringify(rawRecord)) return withFlags(rawRecord, { unmasked: true })
    const fields = sensitiveFieldNames(typeof rawRecord.content === 'string' ? rawRecord.content : '', rawRecord.type)
    const decision = await askGrant({
      kind: 'nacos-unmask', toolName: 'db_read',
      unmask: { connectionId: connection.id, connectionName: String(connection.name ?? connection.id), environment, resource: resourceLabel(clean), fields: fields.length ? fields : ['配置正文或元数据中的敏感字段'], scope: 'read' },
    })
    if (!decision.allowed) return withFlags(projection, { unmasked: false, unmaskReason: decision.message })
    return withFlags(rawRecord, { unmasked: true })
  }

  // ---- 预览带 unmask：允许修改受保护内容，预览本身不落盘 ----
  // 先在 Host 内校验并算出差异，确认可预览后再申请明文授权，避免先弹授权再必然失败。
  // SIT 无写入审批，预览时授权一次明文并返回明文差异；UAT 预览保持脱敏，发布时由人按完整明文差异授权一次。
  if (isPreview && args.unmask === true) {
    const protectedPreview = previewPolicy !== 'deny'
    let payload: unknown
    try {
      payload = await service.sourceNative({ owner: session, connectionId: connection.id, generation: connection.generation, action: operation, input: protectedPreview ? { ...clean, __allowProtectedEdits: true } : clean, actor: 'ai', signal: execution.signal, callId: execution.callId, rootCallId: execution.rootCallId, ...(validateExtra === undefined ? {} : { validateExtra }) })
    } catch (error) {
      throw protectedEditError(error, environment, protectedPreview)
    }
    if (!protectedPreview) return withFlags(payload, { unmasked: false, unmaskReason: '仅 SIT/UAT 支持脱敏授权，当前环境仅返回脱敏差异。' })
    const record = objectOf(payload)
    const token = typeof record?.previewToken === 'string' ? record.previewToken as string : ''
    const review = token ? nacosPreviewReview(nacosPreviewReviewId(token), { owner: session, connectionId: connection.id, generation: String(connection.generation ?? '') }) : undefined
    // 预览结果与明文一致说明没有字段被脱敏，无需申请明文授权。
    const nothingMasked = review !== undefined && record?.before === review.before && record?.after === review.after
    if (previewPolicy === 'direct') {
      if (!review) return withFlags(payload, { unmasked: false, unmaskReason: '未找到本次预览的明文视图，仅返回脱敏差异。' })
      if (nothingMasked) return withFlags(payload, { unmasked: true })
      const decision = await askGrant({
        kind: 'nacos-unmask', toolName: 'nacos_config_write',
        unmask: { connectionId: connection.id, connectionName: String(connection.name ?? connection.id), environment, resource: resourceLabel(clean), fields: ['配置完整正文（含已脱敏的敏感字段，如有）'], scope: 'preview' },
      })
      if (!decision.allowed) {
        review.allowProtectedEdits = false
        throw writeDenied(decision.message)
      }
      return withFlags(payload, { before: review.before, after: review.after, unmasked: true })
    }
    if (nothingMasked) return withFlags(payload, { unmasked: true })
    return withFlags(payload, { unmasked: false, unmaskReason: 'UAT 在发布时按完整明文差异授权，预览只返回脱敏差异；如需查看明文请先 db_read(unmask:true)。' })
  }

  validateExtra?.()
  try {
    const payload = await service.sourceNative({ owner: session, connectionId: connection.id, generation: connection.generation, action: operation, input: clean, actor: 'ai', signal: execution.signal, callId: execution.callId, rootCallId: execution.rootCallId, ...(validateExtra === undefined ? {} : { validateExtra }) })
    auditWrite({ kind: 'write-allowed', outcome: 'allowed' })
    return payload
  } catch (error) {
    auditWrite({ kind: 'write-error', outcome: 'failed', errorCode: 'nacos-write-failed' })
    throw protectedEditError(error, environment, clean.__allowProtectedEdits === true)
  }
}

type AiActionTarget = Pick<ConnectionRef, 'id' | 'name' | 'environment'> & { readOnly?: boolean; generation?: string }