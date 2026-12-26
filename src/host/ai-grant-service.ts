/**
 * AI 人工即时授权（JIT Grant）：Nacos 写入与脱敏读取的一次性人工授权。
 *
 * 宿主只提供 `ctx.approval.request()`（一次性授权、无 allow-always、never 直接拒绝、审计成对写入会话）；
 * 插件在这里注册 `approval/request` 应答者，把本插件发起的请求交给插件页的对比/脱敏弹窗处理：
 * - 2 秒内没有插件页认领 → 调用 next() 回落到宿主自带审批面板，不会卡死；
 * - 插件页认领后等待人工决定，或随工具取消/超时结束；
 * - 每条授权只对应本次工具调用，不能复用。
 */
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { ApprovalOutcome, ApprovalRequestEvent } from '@deepseek-ai/dsh-user-approval/types'
import type { ToolExecution } from './ai-tool-context.ts'
import { approvalSessionId, resolveWriteApprovalTarget } from './write-approval.ts'
import type { GrantPendingView, NacosUnmaskGrantView, NacosWriteGrantView } from '../shared/ai-grant.ts'

export type { GrantPendingView, NacosUnmaskGrantView, NacosWriteGrantView } from '../shared/ai-grant.ts'

export type GrantIntent =
  | { kind: 'nacos-write'; toolName: string; write: NacosWriteGrantView }
  | { kind: 'nacos-unmask'; toolName: string; unmask: NacosUnmaskGrantView }

export type GrantDeniedOutcome = 'rejected' | 'cancelled' | 'unavailable' | 'timeout'
export type GrantDecision = { allowed: true } | { allowed: false; outcome: GrantDeniedOutcome; message: string }

export interface AiGrantPort {
  request(execution: ToolExecution, intent: GrantIntent): Promise<GrantDecision>
}

type StoredEntry = {
  id: string
  owner: string
  toolName: string
  callId?: string
  intent: GrantIntent
  view: GrantPendingView
  createdAt: number
  expiresAt: number
  delivered: boolean
  claimed: boolean
  handedOff: boolean
  decision?: 'allow' | 'deny'
  expired: boolean
  expiryTimer?: ReturnType<typeof setTimeout>
  deliveryWaiters: Array<(result: 'delivered' | 'timeout' | 'expired' | 'aborted' | 'closed') => void>
  decisionWaiters: Array<(result: 'allow' | 'deny' | 'expired' | 'aborted' | 'closed') => void>
}

export type AiGrantQueueOptions = {
  /** 插件页未认领时等待多久后回落到宿主审批面板。 */
  clientClaimMs?: number
  /** 单条授权等待人工决定的最长时间。 */
  ttlMs?: number
  /** 同时挂起的最大授权条数，超出直接拒绝，避免内存堆积。 */
  maxPending?: number
}

/** 挂在内存里的授权队列：只保存本次待审条目，不落盘、不跨会话复用。 */
export class AiGrantQueue {
  private readonly entries = new Map<string, StoredEntry>()
  readonly clientClaimMs: number
  readonly ttlMs: number
  readonly maxPending: number

  constructor(options: AiGrantQueueOptions = {}) {
    this.clientClaimMs = options.clientClaimMs ?? 2000
    this.ttlMs = options.ttlMs ?? 300_000
    this.maxPending = options.maxPending ?? 16
  }

  create(owner: string, intent: GrantIntent, callId?: string): StoredEntry | undefined {
    this.prune()
    if (this.entries.size >= this.maxPending) return undefined
    const now = Date.now()
    const id = randomUUID()
    const view: GrantPendingView = {
      id,
      kind: intent.kind,
      toolName: intent.toolName,
      createdAt: now,
      expiresAt: now + this.ttlMs,
      ...(intent.kind === 'nacos-write' ? { write: { ...intent.write } } : { unmask: { ...intent.unmask, fields: [...intent.unmask.fields] } }),
    }
    const entry: StoredEntry = {
      id, owner, toolName: intent.toolName, intent, view, createdAt: now, expiresAt: now + this.ttlMs,
      delivered: false, claimed: false, handedOff: false, expired: false,
      deliveryWaiters: [], decisionWaiters: [],
      ...(callId === undefined ? {} : { callId }),
    }
    entry.expiryTimer = setTimeout(() => this.expire(entry), this.ttlMs)
    this.entries.set(id, entry)
    return entry
  }

  private prune(now = Date.now()): void {
    for (const entry of [...this.entries.values()]) {
      if (entry.expiresAt <= now) this.expire(entry)
    }
  }

  private expire(entry: StoredEntry): void {
    if (entry.handedOff || entry.decision) return
    entry.expired = true
    entry.handedOff = true
    this.entries.delete(entry.id)
    this.flushDelivery(entry, 'expired')
    this.flushDecision(entry, 'expired')
  }

  private flushDelivery(entry: StoredEntry, result: 'delivered' | 'timeout' | 'expired' | 'aborted' | 'closed'): void {
    const waiters = entry.deliveryWaiters.splice(0)
    for (const resolve of waiters) resolve(result)
  }

  private flushDecision(entry: StoredEntry, result: 'allow' | 'deny' | 'expired' | 'aborted' | 'closed'): void {
    const waiters = entry.decisionWaiters.splice(0)
    for (const resolve of waiters) resolve(result)
  }

  /** 释放条目（授权流程结束/取消/回落后统一调用），并唤醒仍在等待的人。 */
  close(entry: StoredEntry): void {
    if (entry.expiryTimer) clearTimeout(entry.expiryTimer)
    entry.expiryTimer = undefined
    entry.handedOff = true
    this.entries.delete(entry.id)
    this.flushDelivery(entry, 'closed')
    this.flushDecision(entry, 'closed')
  }

  /** 回落到宿主审批面板：从待审列表移除，避免插件页继续弹出已经不由插件处理的请求。 */
  handOff(entry: StoredEntry): void {
    if (entry.expiryTimer) clearTimeout(entry.expiryTimer)
    entry.expiryTimer = undefined
    entry.handedOff = true
    entry.claimed = false
    this.entries.delete(entry.id)
    this.flushDelivery(entry, 'timeout')
    this.flushDecision(entry, 'closed')
  }

  /** 插件页拉取待审条目：拉到即视为“已认领给插件页”，应答者不再回落宿主。 */
  listPending(owner: string): GrantPendingView[] {
    this.prune()
    const result: GrantPendingView[] = []
    for (const entry of this.entries.values()) {
      if (entry.owner !== owner || entry.handedOff) continue
      if (!entry.delivered) {
        entry.delivered = true
        this.flushDelivery(entry, 'delivered')
      }
      result.push(entry.view)
    }
    return result.sort((a, b) => a.createdAt - b.createdAt)
  }

  decide(owner: string, id: string, decision: 'allow' | 'deny'): boolean {
    const entry = this.entries.get(id)
    if (!entry || entry.owner !== owner || entry.handedOff) return false
    if (entry.decision) return true
    entry.delivered = true
    this.flushDelivery(entry, 'delivered')
    entry.decision = decision
    this.flushDecision(entry, decision)
    return true
  }

  find(owner: string, toolName: string, callId?: string): StoredEntry | undefined {
    const matches = [...this.entries.values()].filter(entry =>
      !entry.claimed && !entry.handedOff && entry.owner === owner && entry.toolName === toolName
      && (entry.callId ?? undefined) === (callId === undefined ? undefined : String(callId)))
    // 同一工具调用无 callId 且并发多条时无法安全判断归属：不抢占，交给宿主面板。
    if (matches.length !== 1) return undefined
    return matches[0]
  }

  waitForDelivery(entry: StoredEntry, signal?: AbortSignal): Promise<'delivered' | 'timeout' | 'expired' | 'aborted' | 'closed'> {
    if (entry.delivered) return Promise.resolve('delivered')
    if (entry.expired) return Promise.resolve('expired')
    if (entry.handedOff) return Promise.resolve('closed')
    if (signal?.aborted) return Promise.resolve('aborted')
    return new Promise(resolve => {
      let settled = false
      const finish = (result: 'delivered' | 'timeout' | 'expired' | 'aborted' | 'closed') => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        if (result === 'timeout') entry.handedOff = true
        resolve(result)
      }
      const onAbort = () => finish('aborted')
      const timer = setTimeout(() => {
        // 先把 waiter 摘掉，再标记回落；否则 handOff 会再次 settle。
        entry.deliveryWaiters = entry.deliveryWaiters.filter(waiter => waiter !== finish)
        finish('timeout')
      }, this.clientClaimMs)
      entry.deliveryWaiters.push(finish)
      signal?.addEventListener('abort', onAbort, { once: true })
    })
  }

  waitForDecision(entry: StoredEntry, signal?: AbortSignal): Promise<'allow' | 'deny' | 'expired' | 'aborted' | 'closed'> {
    if (entry.decision) return Promise.resolve(entry.decision)
    if (entry.expired) return Promise.resolve('expired')
    if (entry.handedOff) return Promise.resolve('closed')
    if (signal?.aborted) return Promise.resolve('aborted')
    return new Promise(resolve => {
      let settled = false
      const finish = (result: 'allow' | 'deny' | 'expired' | 'aborted' | 'closed') => {
        if (settled) return
        settled = true
        signal?.removeEventListener('abort', onAbort)
        resolve(result)
      }
      const onAbort = () => finish('aborted')
      entry.decisionWaiters.push(finish)
      signal?.addEventListener('abort', onAbort, { once: true })
    })
  }

  /** 仅测试/诊断：当前挂起条数。 */
  get size(): number {
    return this.entries.size
  }

  closeAll(): void {
    for (const entry of [...this.entries.values()]) this.close(entry)
  }
}

function writeActionText(view: NacosWriteGrantView): string {
  if (view.operation === 'instance') return view.writeKind === 'online' ? '上线实例' : '下线实例'
  return view.writeKind === 'create' ? '新增配置' : view.writeKind === 'update' ? '修改配置' : '删除配置'
}

function writeTargetText(view: NacosWriteGrantView): string {
  const namespace = view.namespaceId && view.namespaceId !== 'public' ? view.namespaceId : 'public'
  if (view.operation === 'instance') {
    return `${view.group}/${view.serviceName} · ${view.ip}:${view.port}${view.clusterName ? ` · ${view.clusterName}` : ''}（${namespace}）`
  }
  return `${view.group}/${view.dataId}（${namespace}）`
}

/** 宿主审批审计里的 reason：只拼接定位字段与动作，不含配置正文或敏感值。 */
export function grantApprovalReason(intent: GrantIntent, subagentSessionId?: string): string {
  const lines: string[] = []
  if (intent.kind === 'nacos-write') {
    const view = intent.write
    lines.push(`AI 请求在 ${view.environment.toUpperCase()} ${writeActionText(view)}`)
    if (subagentSessionId) lines.push(`由子任务发起（当前子会话：${subagentSessionId}）`)
    lines.push(`连接：${view.connectionName} · 环境 ${view.environment.toUpperCase()}`)
    lines.push(`目标：${writeTargetText(view)}`)
    lines.push('请在数据库插件页的对比界面核对差异后授权；拒绝则不会下发。')
  } else {
    const view = intent.unmask
    lines.push(`AI 请求查看 Nacos 配置明文（${view.scope === 'preview' ? '预览差异' : '读取正文'}）`)
    if (subagentSessionId) lines.push(`由子任务发起（当前子会话：${subagentSessionId}）`)
    lines.push(`连接：${view.connectionName} · 环境 ${view.environment.toUpperCase()}`)
    lines.push(`目标：${view.resource}`)
    lines.push(`将公开：${view.fields.length ? view.fields.join('、') : '整段配置正文'}`)
    lines.push('仅在本次调用有效；批准后明文会进入模型上下文与会话记录。')
  }
  return lines.join('\n')
}

type ApprovalServiceLike = {
  request(req: { agent: unknown; toolName: string; callId?: string; reason?: string; signal?: AbortSignal }): Promise<string>
}

const MAX_DECISION_BODY_BYTES = 16 * 1024

function sendJson(res: { writeHead(status: number, headers: Record<string, string>): void; end(body?: string): void }, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(body))
}

function readJsonBody(req: import('node:http').IncomingMessage): Promise<Record<string, unknown> | undefined> {
  return new Promise(resolve => {
    const chunks: Buffer[] = []
    let size = 0
    let done = false
    const finish = (value: Record<string, unknown> | undefined) => {
      if (done) return
      done = true
      resolve(value)
    }
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_DECISION_BODY_BYTES) { finish(undefined); req.destroy(); return }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        finish(parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : undefined)
      } catch { finish(undefined) }
    })
    req.on('error', () => finish(undefined))
  })
}

export type AiGrantService = {
  port: AiGrantPort
  queue: AiGrantQueue
  dispose(): void
}

export function createAiGrantService(ctx: Context, options: AiGrantQueueOptions & { liveOwner(owner: string): boolean }): AiGrantService {
  const queue = new AiGrantQueue(options)
  const approval = (ctx as unknown as { approval?: ApprovalServiceLike }).approval

  const port: AiGrantPort = {
    async request(execution: ToolExecution, intent: GrantIntent): Promise<GrantDecision> {
      const cancelled = (): GrantDecision => ({ allowed: false, outcome: 'cancelled', message: '授权已取消，操作未执行。' })
      if (execution.signal?.aborted) return cancelled()
      if (!approval) return { allowed: false, outcome: 'unavailable', message: '宿主没有可用的审批方，操作未执行。' }
      const target = resolveWriteApprovalTarget(ctx, execution.agent)
      const owner = approvalSessionId(target.agent)
      if (!owner) return { allowed: false, outcome: 'unavailable', message: '缺少会话身份，无法请求人工授权。' }
      const entry = queue.create(owner, intent, execution.callId)
      if (!entry) return { allowed: false, outcome: 'unavailable', message: '待授权请求过多，请稍后重试。' }
      try {
        const verdict = await approval.request({
          agent: target.agent,
          toolName: intent.toolName,
          ...(execution.callId === undefined ? {} : { callId: execution.callId }),
          reason: grantApprovalReason(intent, target.subagentSessionId),
          ...(execution.signal === undefined ? {} : { signal: execution.signal }),
        })
        if (verdict === 'allowed-once') return { allowed: true }
        if (verdict === 'rejected') return { allowed: false, outcome: 'rejected', message: '用户拒绝授权，操作未执行。' }
        if (verdict === 'cancelled') {
          return entry.expired
            ? { allowed: false, outcome: 'timeout', message: '授权已超时，操作未执行，请重新发起。' }
            : cancelled()
        }
        return { allowed: false, outcome: 'unavailable', message: '没有可用的审批方，操作未执行。' }
      } catch (error) {
        if (execution.signal?.aborted) return cancelled()
        const message = error instanceof Error && error.message ? `审批服务异常，操作未执行：${error.message}` : '审批服务异常，操作未执行。'
        return { allowed: false, outcome: 'unavailable', message }
      } finally {
        queue.close(entry)
      }
    },
  }

  const offApproval = ctx.on('approval/request', async (req: ApprovalRequestEvent, next: () => Promise<ApprovalOutcome>): Promise<ApprovalOutcome> => {
    const owner = req.agent?.session?.id
    if (!owner) return next()
    const entry = queue.find(owner, req.toolName, req.callId === undefined ? undefined : String(req.callId))
    if (!entry) return next()
    entry.claimed = true
    const delivery = await queue.waitForDelivery(entry, req.signal)
    if (delivery === 'aborted') return 'cancelled'
    if (delivery === 'expired' || delivery === 'closed') return 'cancelled'
    if (delivery === 'timeout') {
      queue.handOff(entry)
      return next()
    }
    const outcome = await queue.waitForDecision(entry, req.signal)
    if (outcome === 'allow') return 'allowed-once'
    if (outcome === 'deny') return 'rejected'
    if (outcome === 'expired' || outcome === 'aborted') return 'cancelled'
    return next()
  }, { prepend: true })

  const stopPending = ctx.webServer.register({
    kind: 'exact', path: '/plugins/database/ai-grant/pending',
    handler(req, res) {
      if (req.method !== 'GET') { sendJson(res, 405, { error: '仅支持 GET。' }); return }
      const owner = new URL(req.url || '', 'http://x').searchParams.get('conversationId') || ''
      if (!options.liveOwner(owner)) { sendJson(res, 404, { error: '当前对话已失效。' }); return }
      sendJson(res, 200, { pending: queue.listPending(owner) })
    },
  })
  const stopDecision = ctx.webServer.register({
    kind: 'exact', path: '/plugins/database/ai-grant/decision',
    handler(req, res) {
      if (req.method !== 'POST') { sendJson(res, 405, { error: '仅支持 POST。' }); return }
      void (async () => {
        const body = await readJsonBody(req)
        if (!body) { sendJson(res, 400, { error: '请求格式不正确。' }); return }
        const owner = typeof body.conversationId === 'string' ? body.conversationId : ''
        const id = typeof body.id === 'string' ? body.id : ''
        const decision = body.decision === 'allow' || body.decision === 'deny' ? body.decision : undefined
        if (!owner || !id || !decision) { sendJson(res, 400, { error: '缺少必要的授权参数。' }); return }
        if (!options.liveOwner(owner)) { sendJson(res, 404, { error: '当前对话已失效。' }); return }
        if (!queue.decide(owner, id, decision)) { sendJson(res, 404, { error: '授权请求已失效。' }); return }
        sendJson(res, 200, { ok: true })
      })()
    },
  })

  const stopQuietly = (stop: () => unknown): void => {
    try {
      const result = stop()
      // 宿主 webServer.register 返回同步释放函数，测试夹具可能是 async 函数：拒绝不能冒泡成未处理 rejection。
      if (result !== null && typeof result === 'object' && typeof (result as PromiseLike<unknown>).then === 'function') {
        void Promise.resolve(result).catch(() => { /* 宿主释放失败不影响插件卸载 */ })
      }
    } catch { /* 宿主可能已卸载 */ }
  }

  return {
    port,
    queue,
    dispose() {
      stopQuietly(offApproval)
      stopQuietly(stopPending)
      stopQuietly(stopDecision)
      queue.closeAll()
    },
  }
}