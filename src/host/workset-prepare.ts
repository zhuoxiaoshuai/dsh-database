import type { ConnectionRef } from './connection-view.ts'
import { describeWorksetTarget } from './workset-capabilities.ts'
import { executionTargetSchema, type Connection } from '../shared/workbench.ts'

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
  /** 连接全量视图：仅用于取 settings.username 推导 Oracle 等方言的默认 schema。 */
  list?(): readonly Connection[]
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
  sessionId: string
  revision: number
  fingerprint: string
  snapshot: Snapshot
  controller: AbortController
  promise: Promise<PrepareResult>
}

/** 单张表的预热结果：取消与换代都要能和业务失败区分开。 */
type TableOutcome = { kind: 'ok' } | { kind: 'failed'; message: string } | { kind: 'cancelled' } | { kind: 'stale' }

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
 * 同一会话同一时刻只有一个有效任务；等待到的任务失效时只交回取消结果，不自行重启（F6-05）。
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
    // 已卸载或确认前就被取消：不登记任务，也不会派发。
    if (this.disposed || external?.aborted === true) return Promise.resolve(this.empty(input, false))
    const current = this.entries.get(input.sessionId)
    const fingerprint = fingerprintOf(input)
    if (current !== undefined && input.revision < current.revision) {
      // 迟到的旧修订不能取消或替换新修订。
      return Promise.resolve({ ...this.empty(input, true), stale: true })
    }
    if (current !== undefined && this.reusable(current, input, fingerprint)) return this.reuse(current, input)
    current?.controller.abort()
    return this.start(input, fingerprint, external)
  }

  /** 复用条件：同修订、同参数、未被取消、选中目标的连接快照未变。 */
  private reusable(entry: Entry, input: PrepareInput, fingerprint: string): boolean {
    return entry.revision === input.revision && !entry.controller.signal.aborted && entry.fingerprint === fingerprint
      && this.sameSnapshot(entry.snapshot, input.targets.map(item => item.id))
  }

  /**
   * 等待已登记的任务（F6-05 §5.3）：等到的不再是原任务就只交回失效结果。
   * 这里绝不能自行 `start()`：旧等待者会把已登记的新修订覆盖回旧修订，也会复活已取消的会话。
   * 重新准备只能由后续新的明确确认触发。
   */
  private async reuse(entry: Entry, input: PrepareInput): Promise<PrepareResult> {
    const selected = input.targets.map(item => item.id)
    // 等待前取快照：等待期间重连只有和旧值对比才能发现。
    const before = snapshotOf(this.service.refs())
    const result = await entry.promise
    const cancelled = result.results.some(item => item.status === 'cancelled')
    if (!cancelled && this.stillCurrent(entry) && this.sameSnapshot(before, selected)) return { ...result, reused: true }
    // 已登记的修订更新时，这个等待者拿到的只能是过期的失效结果。
    const registered = this.entries.get(input.sessionId)
    return this.empty(input, registered !== undefined && registered.revision > input.revision)
  }

  /** 登记并启动一轮准备；同会话的旧任务已由调用方中止。 */
  private start(input: PrepareInput, fingerprint: string, external?: AbortSignal): Promise<PrepareResult> {
    const controller = new AbortController()
    if (external?.aborted) controller.abort()
    else external?.addEventListener('abort', () => controller.abort(), { once: true })
    const entry: Entry = {
      sessionId: input.sessionId,
      revision: input.revision,
      fingerprint,
      snapshot: snapshotOf(this.service.refs()),
      controller,
      promise: Promise.resolve(this.empty(input, false)),
    }
    this.entries.set(input.sessionId, entry)
    entry.promise = this.run(input, entry)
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

  /** 只比较方案选中的目标：无关连接重连不应让本方案的准备结果失效。 */
  private sameSnapshot(snapshot: Snapshot, ids: readonly string[]): boolean {
    const now = snapshotOf(this.service.refs())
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

  private async run(input: PrepareInput, entry: Entry): Promise<PrepareResult> {
    const refs = this.service.refs()
    const remaining = { objects: PREPARE_MAX_OBJECTS }
    const tasks = input.targets.map(target => () => this.prepareTarget(input, entry, target, refs, remaining))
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
    return this.summarize(input, entry, refs, results)
  }

  /**
   * 汇总前复核（F6-05 §5.4）：任务身份、方案修订、每个已选目标的代次与在线状态。
   * 只失效受影响的目标，其它正常目标结果必须保留。
   */
  private summarize(input: PrepareInput, entry: Entry, started: readonly ConnectionRef[], results: readonly PrepareTargetResult[]): PrepareResult {
    const alive = this.stillCurrent(entry)
    const now = this.service.refs()
    const final = input.targets.map((target, index) => {
      const result = results[index]
      // 已取消的结果保留累计的 warmed 数，只是不再报告为就绪。
      if (alive && result !== undefined && result.status !== 'cancelled' && !this.targetChanged(target, started, now)) return result
      return this.cancelledResult(target, now.find(item => item.id === target.id), result?.tools ?? [], result?.warmed ?? 0,
        result?.requested ?? target.tables?.length ?? 0)
    })
    return { sessionId: input.sessionId, revision: input.revision, results: final, budget: budgetLabel(), reused: false, stale: false }
  }

  /** 目标在整轮准备期间是否被移除、离线或换代；开始时就不存在的目标由 prepareTarget 报 failed。 */
  private targetChanged(target: PrepareTargetInput, started: readonly ConnectionRef[], now: readonly ConnectionRef[]): boolean {
    const before = started.find(item => item.id === target.id)
    if (before === undefined) return false
    const after = now.find(item => item.id === target.id)
    return after === undefined || after.live !== before.live || after.generation !== before.generation
  }

  /**
   * 是否仍是这个会话的唯一有效准备任务：同一 entry + 未取消 + 未卸载。
   * 只比修订不够：同修订换参数会换掉 entry，旧任务仍然修订相同。
   */
  private stillCurrent(entry: Entry): boolean {
    return !this.disposed && !entry.controller.signal.aborted && this.entries.get(entry.sessionId) === entry
  }

  /** 预热期间连接换代的统一判定：`refs` 只是开始时的快照，感知不到中途重连。 */
  private targetStale(targetRef: ConnectionRef): boolean {
    const now = this.service.refs().find(item => item.id === targetRef.id)
    return now === undefined || !now.live || now.generation !== targetRef.generation
  }

  /** 取消、换版、卸载、换代任一成立都必须中止本轮预热。 */
  private interrupted(entry: Entry, targetRef: ConnectionRef): boolean {
    return !this.stillCurrent(entry) || this.targetStale(targetRef)
  }

  /**
   * 方言默认 schema 复用共享解析：与 AI 读表、人工执行同一入口，
   * 不在预热器里另写一份 MySQL/Oracle/SQLite 的分支。
   */
  private schemaOf(targetRef: ConnectionRef, target: PrepareTargetInput): string | undefined {
    const view = this.service.list?.().find(item => item.id === targetRef.id)
    const schema = executionTargetSchema({
      dialect: targetRef.dialect,
      database: view?.database || targetRef.database,
      ...(view?.settings ? { settings: view.settings } : {}),
    }, target.schema)
    return schema || undefined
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
    entry: Entry,
    target: PrepareTargetInput,
    refs: readonly ConnectionRef[],
    remaining: { objects: number },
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
    // schema 未给时按方言默认解析：Oracle 用登录用户，SQLite/SQL Server 用方言常量。
    const effectiveSchema = this.schemaOf(targetRef, target)
    const errors: { table: string; message: string }[] = []
    let warmed = 0
    for (const table of taken) {
      if (this.interrupted(entry, targetRef)) return this.cancelledResult(target, targetRef, tools, warmed, requested)
      const outcome = await this.warmTable(input, entry, targetRef, table, effectiveSchema)
      if (outcome.kind === 'cancelled' || outcome.kind === 'stale') return this.cancelledResult(target, targetRef, tools, warmed, requested)
      if (outcome.kind === 'ok') warmed += 1
      else errors.push({ table, message: outcome.message })
    }
    // 汇总前最后校验：等待期间换代/换版都不能返回 ready + verified。
    if (this.interrupted(entry, targetRef)) return this.cancelledResult(target, targetRef, tools, warmed, requested)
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

  /** 单表预热：排队前后与执行返回后都要复核取消/换版/换代。 */
  private async warmTable(
    input: PrepareInput,
    entry: Entry,
    targetRef: ConnectionRef,
    table: string,
    schema: string | undefined,
  ): Promise<TableOutcome> {
    return this.serialize(targetRef.id, async (): Promise<TableOutcome> => {
      // 排队期间可能已取消或换版：真正执行前再检查一次。
      if (!this.stillCurrent(entry)) return { kind: 'cancelled' }
      if (this.targetStale(targetRef)) return { kind: 'stale' }
      try {
        await this.service.executeCatalogTool(
          input.sessionId,
          targetRef.id,
          targetRef.generation ?? '',
          { kind: 'table', table, ...(schema ? { schema } : {}) },
          entry.controller.signal,
          `prepare-${table}`,
          `prepare-${input.sessionId}`,
        )
        // 执行返回后再查一次：最后一张表等待期间换代不会被下一轮循环发现。
        return this.targetStale(targetRef) ? { kind: 'stale' } : { kind: 'ok' }
      } catch (error) {
        if (!this.stillCurrent(entry)) return { kind: 'cancelled' }
        if (this.targetStale(targetRef)) return { kind: 'stale' }
        return { kind: 'failed', message: errorText(error) }
      }
    })
  }
}
