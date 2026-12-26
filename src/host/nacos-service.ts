import {validateNacosConfigFormat} from '../shared/nacos-config-format.mjs'
import {normalizeNacosConfigType} from '../shared/nacos-config-types.mjs'
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { applyAuthorizedUpdate, applyPublicEdits, protectedConfig, aiProjection } from './data-sources/nacos/config-protection.mjs'
import { runOperation } from './operation-runtime.ts'
import { aiWritePolicy, isConnectionReadOnly } from '../shared/connection-permission.ts'
import { writeDenied } from './write-approval.ts'
import type { Connection } from '../shared/workbench.ts'
import type { ExecutionStore } from './execution-store.ts'
import { NacosPreviewConsumption } from './nacos-preview-consumption.ts'
import { nacosPreviewReviewId, rememberNacosPreviewReview } from './data-sources/nacos/preview-vault.ts'
import { consumeNacosGrantProof, nacosGrantTargetKey } from './data-sources/nacos/grant-proof.ts'

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export const NACOS_READ_ACTIONS = ['nacos-namespaces', 'nacos-configs', 'nacos-config', 'nacos-history', 'nacos-listeners', 'nacos-services', 'nacos-service', 'nacos-instances', 'nacos-datasource-discovery', 'nacos-config-preview'] as const
/** 实例上下线的输入规范化：只接受明确的目标与布尔状态，其余一律拒绝。 */
export function nacosInstanceTarget(input: Record<string, any>) {
  const text = (value: unknown, label: string): string => {
    if (typeof value !== 'string' || !value || value.length > 256 || /[\x00-\x1f]/.test(value)) throw new Error(`${label}无效。`)
    return value
  }
  if (typeof input.namespaceId !== 'string') throw new Error('请明确提供 Namespace。')
  if (typeof input.enabled !== 'boolean') throw new Error('请明确提供实例启用状态。')
  if (!Number.isSafeInteger(input.port) || input.port < 1 || input.port > 65535) throw new Error('实例端口无效。')
  if (input.ephemeral !== undefined && typeof input.ephemeral !== 'boolean') throw new Error('实例临时标记无效。')
  const weight = input.weight
  if (weight !== undefined && (typeof weight !== 'number' || !Number.isFinite(weight) || weight < 0 || weight > 10000)) throw new Error('实例权重无效。')
  return {
    namespaceId: input.namespaceId,
    group: text(input.group, 'Group'),
    serviceName: text(input.serviceName, '服务名'),
    ip: text(input.ip, '实例 IP'),
    port: input.port as number,
    clusterName: input.clusterName === undefined ? 'DEFAULT' : text(input.clusterName, '集群'),
    ...(input.ephemeral !== undefined ? {ephemeral: input.ephemeral as boolean} : {}),
    enabled: input.enabled as boolean,
    ...(weight !== undefined ? {weight: weight as number} : {}),
  }
}
type Send = (action: string, input: Record<string, unknown>, signal?: AbortSignal, dispatched?: () => void) => Promise<Record<string, any>>
export type NacosTargetRequest = {
  /** 只有 AI 执行携带会话归属。 */
  owner?: string; connectionId: string; generation: unknown; action: string
  input: Record<string, any>; actor: 'user' | 'ai'; signal?: AbortSignal
  callId?: string; rootCallId?: string
}
type NacosExecutionRequest = Omit<NacosTargetRequest, 'connectionId' | 'generation'> & { connection: Connection }
export class NacosService {
  private key = randomBytes(32)
  private executions?: ExecutionStore
  private readonly consumption = new NacosPreviewConsumption()
  constructor(executions?: ExecutionStore) {this.executions = executions}
  async request(request: NacosExecutionRequest, send: Send, validate: () => void): Promise<any> {
    const { owner, connection, action, input, actor, signal, callId, rootCallId } = request
    try {
    validate()
    if(Buffer.byteLength(JSON.stringify(input),'utf8')>524288)throw new Error('Nacos 请求超过 512 KiB，不能提交。')
    // 只读锁优先于环境分级：配置与实例写入在下发前拒绝，读取路径保持不变。
    if (isConnectionReadOnly(connection.settings) && (action === 'nacos-write' || action === 'nacos-instance-write')) throw writeDenied('该连接已开启只读锁，不能执行 Nacos 写操作。')
    if (NACOS_READ_ACTIONS.includes(action as any)) {
      const result = actor === 'ai' ? await runOperation(this.executions, {owner,connectionId:connection.id,generation:connection.generation!,connectionName:connection.name,sourceId:'nacos',environment:connection.environment}, {operation:action,title:action,initiator:actor,type:'tool',callId,rootCallId}, (workSignal, dispatched) => send(action,input,workSignal,dispatched), () => 'Nacos 读取完成。', signal) : await send(action, input, signal)
      validate()
      // __plaintext 只由 Host 在脱敏授权流程中注入；AI 入口不会透传模型传入的同名字段。
      return actor === 'ai' && input.__plaintext !== true ? aiProjection(result) : result
    }
    if (action === 'nacos-instance-write') {
      // 实例上下线与配置写入同一套环境口径：SIT 直接、UAT 逐次人工授权、PVT/未设置拒绝。
      const writePolicy = aiWritePolicy(connection.environment, connection.readOnly === true)
      if (actor === 'ai' && writePolicy === 'deny') throw new Error('Nacos AI 写入仅在 SIT/UAT 开放，当前连接仅支持人工操作。')
      const instance = nacosInstanceTarget(input)
      validate()
      const binding = {owner, connectionId: connection.id, generation: connection.generation!, connectionName: connection.name, sourceId: 'nacos', environment: connection.environment}
      return await runOperation(this.executions, binding, {
        operation: instance.enabled ? 'nacos_instance_online' : 'nacos_instance_offline',
        title: `${instance.enabled ? '上线' : '下线'} ${instance.group}/${instance.serviceName} ${instance.ip}:${instance.port}`,
        initiator: actor, type: 'tool', callId, rootCallId,
        context: {namespaceId: instance.namespaceId, group: instance.group, serviceName: instance.serviceName, ip: instance.ip, port: String(instance.port), clusterName: instance.clusterName, enabled: String(instance.enabled)},
      }, async (workSignal, markDispatched) => {
        validate()
        if (actor === 'ai' && writePolicy === 'approval') {
          const granted = consumeNacosGrantProof(input.__aiGrant, {
            owner: owner ?? '', connectionId: connection.id, generation: String(connection.generation ?? ''),
            action: 'nacos-instance-write', targetKey: nacosGrantTargetKey(JSON.stringify(instance)),
          })
          if (!granted) throw writeDenied('Nacos AI 写入需要人工授权；授权无效、已过期或与本次目标不一致，请重新发起。')
        }
        return await send('nacos-instance-write', instance, workSignal, markDispatched)
      }, () => instance.enabled ? 'Nacos 已确认实例上线。' : 'Nacos 已确认实例下线。', signal, undefined, {
        classifyInterruption: (e, state) => state.dispatched && (e as {effect?: string})?.effect !== 'none' ? 'unknown' : state.aborted && !state.dispatched ? 'cancelled' : 'failed',
        summarizeFailure: (_e, _state, status) => status === 'unknown' ? '实例状态结果未知，请刷新实例列表核对，勿重试。' : _e instanceof Error ? _e.message : 'Nacos 实例操作失败。',
      })
    }
    if (!['nacos-preview', 'nacos-write'].includes(action) || !['create','update','delete'].includes(input.kind)) throw new Error('不支持此 Nacos 操作。')
    const writePolicy = aiWritePolicy(connection.environment, connection.readOnly === true)
    if (action === 'nacos-write' && actor === 'ai' && writePolicy === 'deny') throw new Error('Nacos AI 写入仅在 SIT/UAT 开放，当前连接仅支持人工操作。')
    if (typeof input.namespaceId !== 'string' || !input.group || !input.dataId) throw new Error('请明确提供 Namespace、Group 和 Data ID。')
    const target = {namespaceId: input.namespaceId, group: input.group, dataId: input.dataId}
    let before: Record<string, any> | undefined
    try { before = await send('nacos-config', target, signal) }
    catch (e) { if (input.kind !== 'create' || (e as {category?: string}).category !== 'not-found') throw e }
    if (input.kind === 'create' ? !!before : !before || !input.expectedMd5 || before.md5 !== input.expectedMd5) throw new Error('配置版本冲突，请重新读取并查看差异。')
    const type = normalizeNacosConfigType(input.type || before?.type || 'text')
    if (actor === 'ai' && input.kind === 'update' && type !== normalizeNacosConfigType(before?.type)) throw new Error('AI 局部修改不能改变配置类型。')
    if (actor === 'ai' && before?.encrypted && input.kind !== 'delete') throw new Error('加密配置只能由人工修改。')
    const content = input.kind === 'delete' ? '' : actor === 'ai' && input.kind === 'update'
      ? (input.__allowProtectedEdits === true
        ? applyAuthorizedUpdate(before!.content, input)
        : applyPublicEdits(before!.content, type, input.edits)) : input.content
    if(input.kind!=='delete'&&Buffer.byteLength(JSON.stringify({...target,content,type}),'utf8')>524288)throw new Error('配置变更超过 512 KiB，不能提交。')
    if (input.kind !== 'delete') validateNacosConfigFormat(content, type)
    if (actor === 'ai' && input.kind === 'create' && input.__allowProtectedEdits !== true) {
      const p = protectedConfig(content, type)
      if (!p.safe || p.ranges.length) throw new Error('AI 新增配置不能包含敏感凭据。')
    }
    const binding = {owner, connectionId: connection.id, generation: connection.generation!, connectionName: connection.name, sourceId: 'nacos', environment: connection.environment}
    const proof = {owner, connectionId: connection.id, generation: connection.generation, actor, ...target, kind: input.kind, md5: before?.md5 || '', hash: digest({content, type})}
    const sign = (text: string) => createHmac('sha256', this.key).update(text).digest('base64url')
    const concurrencyProtection = input.kind === 'update' ? 'cas' : 'best-effort'
    const concurrency = {concurrencyProtection, ...(concurrencyProtection === 'best-effort' ? {warning:'仅在执行前核对目标和版本；新增、删除不具备原子条件保护，检查后其他客户端仍可能修改配置。'} : {})}
    if (action === 'nacos-preview') {
      const expires = Date.now() + 300000
      const encoded = Buffer.from(JSON.stringify({...proof, nonce:randomBytes(16).toString('hex'), expires})).toString('base64url')
      const preview = {permissionCheck:'remote-at-execution',...concurrency,target, kind: input.kind, before: before?.content || '', after: content, type, expectedMd5: before?.md5 || '', previewToken: `${encoded}.${sign(encoded)}`}
      if (actor === 'ai') {
        const maskedBefore = protectedConfig(preview.before, type).text
        const maskedAfter = input.kind === 'delete' ? '' : protectedConfig(content, type).text
        // 人类核对视图只在 Host 内存保留：AI 拿到的仍是脱敏前后文，授权弹窗与发布前核对用完整明文。
        rememberNacosPreviewReview({
          id: nacosPreviewReviewId(preview.previewToken), owner: owner ?? '', connectionId: connection.id,
          generation: String(connection.generation ?? ''), connectionName: connection.name,
          environment: connection.environment, target, kind: input.kind, type,
          before: preview.before, after: input.kind === 'delete' ? '' : content,
          allowProtectedEdits: input.__allowProtectedEdits === true, expiresAt: expires,
        })
        return {...preview, before: maskedBefore, after: maskedAfter}
      }
      return preview
    }
    const [encoded, signature, extra] = String(input.previewToken || '').split('.')
    const expected = sign(encoded || '')
    if (!encoded || extra || !signature || signature.length !== expected.length || !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) throw new Error('缺少有效变更预览，请重新预览。')
    let parsed: any
    try { parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString()) } catch { throw new Error('预览无效。') }
    const {expires, nonce, ...signed} = parsed
    if (!Number.isSafeInteger(expires) || expires <= Date.now() || digest(signed) !== digest(proof)) throw new Error('预览已过期或变更内容已变化，请重新预览。')
    const previewId=digest(input.previewToken)
    validate()
    signal?.throwIfAborted()
    if (actor === 'ai' && writePolicy === 'approval') {
      const granted = consumeNacosGrantProof(input.__aiGrant, {
        owner: owner ?? '', connectionId: connection.id, generation: String(connection.generation ?? ''),
        action: 'nacos-write', targetKey: nacosGrantTargetKey(String(input.previewToken ?? '')),
      })
      if (!granted) throw writeDenied('Nacos AI 写入需要人工授权；授权无效、已过期或与本次变更不一致，请重新发起。')
    }
    this.consumption.consume(previewId, expires)
    return await runOperation(this.executions, binding, {operation: `nacos_${input.kind}`, title: `${input.kind} ${target.group}/${target.dataId}`, initiator: actor, type: 'tool', callId, rootCallId, context: {...target,previewId,baselineMd5:before?.md5 || '',changeDigest:proof.hash}},
      async (workSignal, markDispatched) => {
        validate()
        return {...await send('nacos-write', {...target, kind: input.kind, expectedMd5: before?.md5, content, type}, workSignal, markDispatched), ...concurrency}
      }, () => 'Nacos 已确认配置变更。', signal, undefined, {
        classifyInterruption: (e, state) => state.dispatched && (e as {effect?: string})?.effect !== 'none' ? 'unknown' : state.aborted && !state.dispatched ? 'cancelled' : 'failed',
        summarizeFailure: (_e, _state, status) => status === 'unknown' ? '配置变更结果未知，请重新读取核对，勿重试原写入。' : _e instanceof Error ? _e.message : 'Nacos 变更失败。',
      })
    } catch (error) {
      // Before the operation lifecycle starts, only validation and baseline reads ran.
      // Give HTTP a definite no-write receipt instead of freezing the UI as unknown.
      if(action==='nacos-write' && !(error as {executionStatus?:string})?.executionStatus) {
        throw Object.assign(error instanceof Error ? error : new Error('Nacos 变更检查失败。'),{effect:'none',phase:'check'})
      }
      throw error
    }
  }
}
