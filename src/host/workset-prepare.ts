import type { ConnectionRef } from './connection-view.ts'
import { describeWorksetTarget } from './workset-capabilities.ts'

/**
 * 工作集准备（方案 §6.2，F4-08）。
 *
 * 边界：
 * - 默认不访问远端：`warm` 未开启时只返回本地范围；
 * - 只预热 SQL 常用表结构，不读业务行、不发布文档、不调用写工具；
 * - 预算：每次方案 8 个对象、同时最多 2 个目标、同连接串行；
 * - 同修订 + 同参数 + 同 generation 才复用；旧修订不得取消新修订；
 * - 出队与每次等待后都重新校验；预算耗尽明确返回 partial 与跳过原因。
 */

/** 试点预算；调大前先记录依据（方案 §6.2 允许可调整）。 */
const PREPARE_MAX_OBJECTS = 8
const PREPARE_CONCURRENCY = 2

type PrepareService = {
  refs(): readonly ConnectionRef[]
  executeCatalogTool(
    owner: string,
    connectionId: string,
    generation: string,
    input: Record<string, unknown>,
    signal?: AbortSignal,
    callId?: string,
    rootCallId?: string,
  ): Promise<unknown>
}

export type PrepareTargetInput = {
  id: string
  schema?: string
  tables?: readonly string[]
  /** 目标级关闭预热；`false` 优先于全局 `warm`。 */
  warm?: boolean
}

export type PrepareInput = {
  sessionId: string
  revision: number
  targets: readonly PrepareTargetInput[]
  warm?: boolean
}

export type PrepareTargetStatus = 'ready' | 'offline' | 'partial' | 'failed' | 'cancelled'

export type PrepareTargetResult = {
  id: string
  status: PrepareTargetStatus
  /** 本地范围是否已解析（始终为 true：范围来自连接引用）。 */
  local: true
  /** 远端元数据是否已验证；未要求预热或预算跳过时为 not-attempted。 */
  remote: 'verified' | 'partial' | 'not-attempted'
  summary: { id: string; name: string; family: string; environment: string; schema?: string; tableCount: number }
  tools: readonly string[]
  /** 方案里请求预热的表数。 */
  requested: number
  warmed: number
  /** 因预算或取消没有预热的表数。 */
  skipped: number
  reason?: 'OBJECT_BUDGET_EXHAUSTED' | 'TARGET_CANCELLED' | 'TARGET_OFFLINE' | 'TARGET_MISSING'
  errors: readonly { table: string; message: string }[]
}

export type PrepareResult = {
  sessionId: string
  revision: number
  results: readonly PrepareTargetResult[]
  budget: { maxObjects: number; concurrency: number; perConnection: number }
  /** 同修订且目标未变化的重复确认命中已有结果。 */
  reused: boolean
  /** 请求的修订比已登记的旧：没有派发，也没有取消新修订。 */
  stale: boolean
}

type Snapshot = Record<string, { generation?: string; live: boolean }>
type Entry = {
  revision: number
  fingerprint: string
  snapshot: Snapshot
  controller: AbortController
  promise: Promise<PrepareResult>
}

const budgetLabel = () => ({ maxObjects: PREPARE_MAX_OBJECTS, concurrency: PREPARE_CONCURRENCY, perConnection: 1 })

/** 错误只留首行并限长：准备失败原因会进提示摘要，不能带堆栈。 */
function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : typeof error === 'string' ? error : '准备失败。'
  const first = text.split(/\r?\n/, 1)[0] ?? '准备失败。'
  return first.length > 120 ? `${first.slice(0, 119)}…` : first
}

/** 提示摘要里的名称限长：连接名由用户输入，过长会撑坏方案卡片。 */
function clipLabel(text: string): string {
  return text.length > 60 ? `${text.slice(0, 59)}…` : text
}

function summaryOf(target: ConnectionRef | undefined, input: PrepareTargetInput) {
  return {
    id: input.id,
    name: clipLabel(target?.name ?? input.id),
    family: target?.family ?? 'unknown',
    environment: target?.environment ?? 'unset',
    ...(input.schema ? { schema: input.schema } : {}),
    tableCount: input.tables?.length ?? 0,
  }
}

/** 目标参数指纹：同名不同表、同表不同 schema 或开关变化都不能复用旧结果。 */
function fingerprintOf(input: PrepareInput): string {
  return JSON.stringify({
    warm: input.warm === true,
    targets: input.targets.map(item => ({ id: item.id, schema: item.schema ?? '', tables: item.tables ?? [], warm: item.warm !== false })),
  })
}

function snapshotOf(refs: readonly ConnectionRef[]): Snapshot {
  const snapshot: Snapshot = {}
  for (const item of refs) snapshot[item.id] = { ...(item.generation ? { generation: item.generation } : {}), live: item.live }
  return snapshot
}

/**
 * 预热器按会话保存最近一次修订：重复确认合并，换版则取消旧任务。
 * 不持久化任何结果，卸载后自然清空。
 */
export class WorksetPreparer {
  private readonly entries = new Map<string, Entry>()
  private readonly chains = new Map<string, Promise<void>>()
  private readonly service: PrepareService
  private disposed = false

  constructor(service: PrepareService) {
    this.service = service
  }

  prepare(input: PrepareInput, external?: AbortSignal): Promise<PrepareResult> {
    if (this.disposed) return Promise.resolve(this.empty(input, false))
    const current = this.entries.get(input.sessionId)
    const fingerprint = fingerprintOf(input)
    if (current !== undefined && current.revision === input.revision) {
      if (current.fingerprint === fingerprint && this.sameSnapshot(current.snapshot)) {
        return current.promise.then(result => ({ ...result, reused: true }))
      }
      // 同修订但目标参数或 generation 变了：旧结果不能复用，按新请求重跑。
      current.controller.abort()
    } else if (current !== undefined && input.revision < current.revision) {
      // 迟到的旧修订不能取消或替换新修订。
      return Promise.resolve({ ...this.empty(input, true), stale: true })
    } else {
      current?.controller.abort()
    }
    const controller = new AbortController()
    if (external?.aborted) controller.abort()
    else external?.addEventListener('abort', () => controller.abort(), { once: true })
    const entry: Entry = {
      revision: input.revision,
      fingerprint,
      snapshot: snapshotOf(this.service.refs()),
      controller,
      promise: Promise.resolve(this.empty(input, false)),
    }
    this.entries.set(input.sessionId, entry)
    entry.promise = this.run(input, controller.signal)
    return entry.promise
  }

  /** 方案取消/会话删除：中止该会话在跑的准备。 */
  cancelSession(sessionId: string): void {
    this.entries.get(sessionId)?.controller.abort()
    this.entries.delete(sessionId)
  }

  /** 插件卸载：中止全部准备。 */
  dispose(): void {
    this.disposed = true
    for (const entry of this.entries.values()) entry.controller.abort()
    this.entries.clear()
    this.chains.clear()
  }

  /** 当前连接快照是否仍与登记时一致：重连（generation 变）或离线都不能复用旧结果。 */
  private sameSnapshot(snapshot: Snapshot): boolean {
    const now = snapshotOf(this.service.refs())
    const ids = new Set([...Object.keys(snapshot), ...Object.keys(now)])
    for (const id of ids) {
      const before = snapshot[id]
      const after = now[id]
      if (!before || !after) return false
      if (before.live !== after.live || before.generation !== after.generation) return false
    }
    return true
  }

  private empty(input: PrepareInput, stale: boolean): PrepareResult {
    return {
      sessionId: input.sessionId,
      revision: input.revision,
      results: input.targets.map(target => this.cancelledResult(target, undefined, [], 0, target.tables?.length ?? 0)),
      budget: budgetLabel(),
      reused: false,
      stale,
    }
  }

  /** 同连接串行：前一个任务失败也继续下一个，避免一次失败卡死整条队列。 */
  private serialize<T>(connectionId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.chains.get(connectionId) ?? Promise.resolve()
    const next = previous.then(task, task)
    this.chains.set(connectionId, next.then(() => undefined, () => undefined))
    return next
  }

  private async run(input: PrepareInput, signal: AbortSignal): Promise<PrepareResult> {
    const refs = this.service.refs()
    const remaining = { objects: PREPARE_MAX_OBJECTS }
    const tasks = input.targets.map(target => () => this.prepareTarget(input, target, refs, remaining, signal))
    const results: PrepareTargetResult[] = []
    let cursor = 0
    // 小并发池：保持返回顺序与输入一致，最多 2 个目标同时准备。
    const worker = async (): Promise<void> => {
      while (cursor < tasks.length) {
        const index = cursor
        cursor += 1
        results[index] = await tasks[index]()
      }
    }
    await Promise.all(Array.from({ length: Math.min(PREPARE_CONCURRENCY, tasks.length) }, worker))
    return { sessionId: input.sessionId, revision: input.revision, results, budget: budgetLabel(), reused: false, stale: false }
  }

  /** 当前修订是否仍是这个会话的最新值：换版后旧任务不再写任何东西。 */
  private current(input: PrepareInput): boolean {
    return !this.disposed && this.entries.get(input.sessionId)?.revision === input.revision
  }

  private cancelledResult(target: PrepareTargetInput, targetRef: ConnectionRef | undefined, tools: readonly string[], warmed: number, requested: number, reason: PrepareTargetResult['reason'] = 'TARGET_CANCELLED'): PrepareTargetResult {
    return {
      id: target.id,
      status: 'cancelled',
      local: true,
      remote: warmed > 0 ? 'partial' : 'not-attempted',
      summary: summaryOf(targetRef, target),
      tools,
      requested,
      warmed,
      skipped: Math.max(0, requested - warmed),
      reason,
      errors: [],
    }
  }

  private async prepareTarget(
    input: PrepareInput,
    target: PrepareTargetInput,
    refs: readonly ConnectionRef[],
    remaining: { objects: number },
    signal: AbortSignal,
  ): Promise<PrepareTargetResult> {
    const targetRef = refs.find(item => item.id === target.id)
    const description = describeWorksetTarget(this.service, target.id)
    const tools = description.ok === true ? description.tools : []
    const requested = target.tables?.length ?? 0
    if (targetRef === undefined) {
      return {
        id: target.id,
        status: 'failed',
        local: true,
        remote: 'not-attempted',
        summary: summaryOf(undefined, target),
        tools,
        requested,
        warmed: 0,
        skipped: requested,
        reason: 'TARGET_MISSING',
        errors: [{ table: '', message: '目标已不存在，请刷新方案。' }],
      }
    }
    if (!targetRef.live || !targetRef.generation) {
      return {
        id: target.id, status: 'offline', local: true, remote: 'not-attempted', summary: summaryOf(targetRef, target),
        tools, requested, warmed: 0, skipped: requested, reason: 'TARGET_OFFLINE', errors: [],
      }
    }
    // 只预热 SQL：其它来源没有无副作用的元数据通道，返回本地范围即可。
    const wanted = input.warm === true && target.warm !== false && targetRef.family === 'sql' ? (target.tables ?? []) : []
    if (wanted.length === 0) {
      return { id: target.id, status: 'ready', local: true, remote: 'not-attempted', summary: summaryOf(targetRef, target), tools, requested, warmed: 0, skipped: requested, errors: [] }
    }
    const taken = wanted.slice(0, Math.max(0, remaining.objects))
    remaining.objects -= taken.length
    const skipped = wanted.length - taken.length
    // schema 未给时用连接默认；再拿不到就不传，交给目录的真实默认规则。
    const effectiveSchema = target.schema ?? (description.ok === true && description.defaults.schemaSource === 'connection-default' ? description.defaults.schema : undefined)
    const errors: { table: string; message: string }[] = []
    let warmed = 0
    // 预热期间连接换代：旧代次的预热结果不能继续写回本次方案。
    const staleTarget = (): boolean => {
      // 必须读当前引用：`refs` 只是本次开始的快照，感知不到中途重连。
      const now = this.service.refs().find(item => item.id === targetRef.id)
      return now === undefined || !now.live || now.generation !== targetRef.generation
    }
    for (const table of taken) {
      if (signal.aborted || !this.current(input) || staleTarget()) return this.cancelledResult(target, targetRef, tools, warmed, requested)
      const ran = await this.serialize(targetRef.id, async (): Promise<'ok' | 'failed' | 'cancelled'> => {
        // 排队期间可能已取消或换版：真正执行前再检查一次。
        if (signal.aborted || !this.current(input)) return 'cancelled'
        try {
          await this.service.executeCatalogTool(
            input.sessionId,
            targetRef.id,
            targetRef.generation ?? '',
            { kind: 'table', table, ...(effectiveSchema ? { schema: effectiveSchema } : {}) },
            signal,
            `prepare-${table}`,
            `prepare-${input.sessionId}`,
          )
          return 'ok'
        } catch (error) {
          if (signal.aborted || !this.current(input)) return 'cancelled'
          errors.push({ table, message: errorText(error) })
          return 'failed'
        }
      })
      if (ran === 'cancelled') return this.cancelledResult(target, targetRef, tools, warmed, requested)
      if (ran === 'ok') warmed += 1
    }
    if (signal.aborted || !this.current(input)) return this.cancelledResult(target, targetRef, tools, warmed, requested)
    const failed = errors.length > 0
    const status: PrepareTargetStatus = warmed === 0 && failed ? 'failed' : failed || skipped > 0 ? 'partial' : 'ready'
    return {
      id: target.id,
      status,
      local: true,
      remote: warmed === 0 ? 'not-attempted' : failed || skipped > 0 ? 'partial' : 'verified',
      summary: summaryOf(targetRef, target),
      tools,
      requested,
      warmed,
      skipped,
      ...(skipped > 0 ? { reason: 'OBJECT_BUDGET_EXHAUSTED' as const } : {}),
      errors,
    }
  }
}
