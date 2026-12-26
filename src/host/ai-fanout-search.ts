/**
 * 跨 schema / 跨连接的目录搜索：把「逐连接枚举」合并成一次工具调用。
 *
 * 2026-12-14 实测里，模型为了找一张 orders 调了 24 次 db_list（S2-03）、
 * 14 次（S3-05）、18 次（S3-01）——每次都只查一个连接的一个 schema。
 * 这里把遍历放进插件：并发受控、结果带来源、超限如实说明。
 *
 * 约束（见任务书第 1、2 批）：
 * - 跨连接并发 4，同连接内按组串行；可批量查询的方言先按组查询，明确不支持时回退逐库目录；
 * - 从枚举前开始计算总时间预算，到期停止新派发并保留已有结果与剩余范围；
 * - 展示上限 50：搜索完范围内全部对象后再按精确匹配优先、来源稳定排序，仅截断展示；
 * - 只搜传进来的在线目标，离线目标由调用方先过滤（这里不登录）。
 */

export const FANOUT_CONCURRENCY = 4
export const FANOUT_MAX_RESULTS = 50
export const FANOUT_BATCH_GROUP_SIZE = 20
/** 单次工具调用的总目录搜索预算，给宿主超时留出返回时间。 */
export const FANOUT_TIME_BUDGET_MS = 18_000

export interface FanoutTargetResolution {
  schemas?: string[]
  skipped?: FanoutSkip
  failed?: FanoutFailure[]
  stale?: boolean
  deadline?: boolean
}

export interface FanoutTarget {
  connectionId: string
  /** 展示名：MySQL · 127.0.0.1:3306 */
  target: string
  schemas: string[]
  /** 可选：把库枚举和表搜索放进同一个并发任务；返回 schemas 后继续搜索。 */
  resolve?: (signal: AbortSignal) => Promise<FanoutTargetResolution> | FanoutTargetResolution
  /** 可选：该目标的方言级批量目录查询；返回 { batchUnsupported: true } 时回退逐库查询。 */
  queryBatch?: (schemas: readonly string[], offset: number, signal?: AbortSignal) => Promise<CatalogQueryResult> | CatalogQueryResult
}

export interface FanoutSkip {
  connectionId: string
  target: string
  reason: 'offline' | 'no-schema' | 'too-many-schemas' | 'budget'
  /** 离线目标是否保存了密码：后续显式指定该目标时可自动重连。 */
  hasPassword?: boolean
  /** 预算用尽或只完成一部分时，本目标尚未完成的范围。 */
  remainingSchemas?: string[]
}

export interface FanoutFailure {
  connectionId: string
  target: string
  schema?: string
  schemas?: string[]
  code?: string
  error: string
}

export interface FanoutOutcome {
  results: Array<Record<string, unknown>>
  searchedTargets: number
  searchedSchemas: number
  /** 本次收集到的去重命中总数；results 仅展示前 maxResults 条。 */
  matchedCount: number
  skipped: FanoutSkip[]
  failed: FanoutFailure[]
  truncated: boolean
  stale: boolean
  /** 所有目标/库/页都已完成且无失败、过期、预算中断；不因展示截断而变 false。 */
  coverageComplete: boolean
  /** 兼容既有消费者：展示截断也会保守返回 false。 */
  complete: boolean
  deadlineExceeded: boolean
  budgetExhausted: boolean
  remainingSchemas: Array<{ connectionId: string; target: string; schemas: string[] }>
  catalogCalls: number
  batchFallback: boolean
}

/** 目录查询回执：成功页可带 more/stale；ok:false 必须保留 code 与原因。 */
export interface CatalogQueryResult {
  ok?: boolean
  items?: unknown[]
  more?: boolean
  stale?: boolean
  code?: string
  error?: string
  reason?: string
  message?: string
  batchUnsupported?: boolean
}

/** 目录读取抛出的控制类错误（计划变化、取消、连接换代）必须继续向上抛，不能折算成普通失败。 */
const FATAL_CATALOG_CODES = new Set([
  'PLAN_CHANGED',
  'CANCELLED',
  'WORKSET_PLAN_UNAVAILABLE',
  'CONNECTION_STALE',
  'connection_stale',
  'request_cancelled',
  'ABORT_ERR',
])

export function catalogErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  if (error !== null && typeof error === 'object') {
    const record = error as { message?: unknown; reason?: unknown; error?: unknown }
    for (const value of [record.message, record.reason, record.error]) {
      if (typeof value === 'string' && value.trim()) return value
    }
  }
  return String(error)
}

export function catalogErrorCode(error: unknown): string | undefined {
  if (error === null || typeof error !== 'object') return undefined
  const record = error as { code?: unknown; cause?: unknown }
  if (typeof record.code === 'string' && record.code) return record.code
  return record.cause === undefined ? undefined : catalogErrorCode(record.cause)
}

export function isFatalCatalogError(error: unknown): boolean {
  if (error instanceof Error && error.name === 'AbortError') return true
  const code = catalogErrorCode(error)
  return code !== undefined && FATAL_CATALOG_CODES.has(code)
}

/** 有上限的并发映射：不引入依赖，顺序稳定，异常交给调用方处理。 */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const size = Math.max(1, Math.min(limit, items.length || 1))
  const out = new Array<R>(items.length)
  let next = 0
  const worker = async (): Promise<void> => {
    for (;;) {
      const index = next++
      if (index >= items.length) return
      out[index] = await fn(items[index])
    }
  }
  await Promise.all(Array.from({ length: size }, () => worker()))
  return out
}

/** 在共享截止时间前等待一次目录查询；超时后早返回，迟到结果不会写回本次收集。 */
export async function waitWithinDeadline<T>(
  promise: Promise<T>,
  deadlineAt: number,
  now: () => number = Date.now,
): Promise<{ timedOut: true } | { timedOut: false; value: T }> {
  const remaining = deadlineAt - now()
  if (remaining <= 0) {
    promise.catch(() => {})
    return { timedOut: true }
  }
  return await new Promise((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      resolve({ timedOut: true })
    }, remaining)
    if (typeof timer === 'object' && timer && 'unref' in timer) (timer as NodeJS.Timeout).unref()
    promise.then(
      value => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve({ timedOut: false, value })
      },
      error => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}

export interface SearchSchemasInput {
  connectionId: string
  target: string
  schemas: readonly string[]
  search: string
  query: (schema: string, offset: number, signal?: AbortSignal) => Promise<CatalogQueryResult> | CatalogQueryResult
  /** 方言支持批量时按组查询；返回 batchUnsupported 或抛出不支持标记时退回逐库查询。 */
  queryBatch?: (schemas: readonly string[], offset: number, signal?: AbortSignal) => Promise<CatalogQueryResult> | CatalogQueryResult
  maxResults: number
  /** 共享预算：每真的派发一次目录请求就减一；返回 false 表示预算用尽。 */
  takeBudget?: () => boolean
  /** 共享截止时间（毫秒）；未给时按 timeBudgetMs（默认 18s）计算。 */
  deadlineAt?: number
  timeBudgetMs?: number
  now?: () => number
  /** 到达截止时间时释放非 SQLite 方言的在途请求；SQLite 由调用方保持原连接不终止 worker。 */
  abortOnDeadline?: () => void
  /** 本次搜索的在途信号；由 fanout 统一在到期时取消（SQLite 调用方不把它传给 worker 取消）。 */
  signal?: AbortSignal
}

export interface SchemaSearchFailure {
  schema?: string
  schemas?: string[]
  code?: string
  error: string
}

export interface SearchSchemasOutcome {
  results: Array<Record<string, unknown>>
  searchedSchemas: number
  matchedCount: number
  failed: SchemaSearchFailure[]
  truncated: boolean
  budgetExhausted: boolean
  stale: boolean
  coverageComplete: boolean
  complete: boolean
  deadlineExceeded: boolean
  remainingSchemas: string[]
  catalogCalls: number
  batchFallback: boolean
}

function failureOf(record: CatalogQueryResult): SchemaSearchFailure | undefined {
  if (record.ok !== false) return undefined
  const code = typeof record.code === 'string' && record.code ? record.code : undefined
  const error = [record.error, record.reason, record.message]
    .find(value => typeof value === 'string' && value.trim()) ?? '目录查询失败。'
  return { ...(code === undefined ? {} : { code }), error }
}

function resultNameOf(record: Record<string, unknown>): string {
  return typeof record.name === 'string' ? record.name.trim() : ''
}

function resultSchemaOf(record: Record<string, unknown>): string {
  return typeof record.schema === 'string' ? record.schema.trim() : ''
}

function compareResultRecords(a: { record: Record<string, unknown>; targetIndex: number; schemaIndex: number }, b: { record: Record<string, unknown>; targetIndex: number; schemaIndex: number }, needle: string): number {
  const aName = resultNameOf(a.record)
  const bName = resultNameOf(b.record)
  const aExact = needle !== '' && aName.toLowerCase() === needle ? 0 : 1
  const bExact = needle !== '' && bName.toLowerCase() === needle ? 0 : 1
  if (aExact !== bExact) return aExact - bExact
  if (a.targetIndex !== b.targetIndex) return a.targetIndex - b.targetIndex
  if (a.schemaIndex !== b.schemaIndex) return a.schemaIndex - b.schemaIndex
  if (aName !== bName) return aName < bName ? -1 : 1
  const aKey = `${String(a.record.connectionId ?? '')}\u0000${String(a.record.schema ?? '')}`
  const bKey = `${String(b.record.connectionId ?? '')}\u0000${String(b.record.schema ?? '')}`
  return aKey < bKey ? -1 : aKey > bKey ? 1 : 0
}

/** 单连接内按 schema 组搜索：批量优先，明确不支持时回退逐库；结果带 schema 并去重。 */
export async function searchSchemas(input: SearchSchemasInput): Promise<SearchSchemasOutcome> {
  const maxResults = Math.max(1, input.maxResults)
  const now = input.now ?? Date.now
  const deadlineAt = input.deadlineAt ?? now() + (input.timeBudgetMs ?? FANOUT_TIME_BUDGET_MS)
  const collected: Array<{ record: Record<string, unknown>; targetIndex: number; schemaIndex: number }> = []
  const seen = new Set<string>()
  const failed: SchemaSearchFailure[] = []
  const remaining: string[] = []
  const addedRemaining = new Set<string>()
  let searchedSchemas = 0
  let budgetExhausted = false
  let stale = false
  let deadlineExceeded = false
  let stopped = false
  let catalogCalls = 0
  let batchFallback = false

  const recordRemaining = (schemas: readonly string[]): void => {
    for (const schema of schemas) {
      if (addedRemaining.has(schema)) continue
      addedRemaining.add(schema)
      remaining.push(schema)
    }
  }
  const expire = (): void => {
    if (deadlineExceeded) return
    deadlineExceeded = true
    input.abortOnDeadline?.()
  }
  const awaitQuery = async (work: () => Promise<CatalogQueryResult> | CatalogQueryResult): Promise<{ timedOut: true } | { timedOut: false; value: CatalogQueryResult }> => {
    if (now() >= deadlineAt) {
      expire()
      return { timedOut: true }
    }
    const waited = await waitWithinDeadline(Promise.resolve().then(work), deadlineAt, now)
    if (waited.timedOut) expire()
    return waited
  }
  const takeBudget = (): boolean => {
    if (input.takeBudget !== undefined && !input.takeBudget()) {
      budgetExhausted = true
      stopped = true
      return false
    }
    return true
  }
  const pushResult = (raw: unknown, schema: string, schemaIndex: number): { added: boolean; invalid: boolean } => {
    const record: Record<string, unknown> = raw !== null && typeof raw === 'object' ? { ...(raw as Record<string, unknown>) } : { name: String(raw) }
    const name = resultNameOf(record)
    if (!name || !schema) return { added: false, invalid: true }
    const key = `${schema}\u0000${name}`
    if (seen.has(key)) return { added: false, invalid: false }
    seen.add(key)
    const evidence = { ...record }
    delete evidence.connectionId
    delete evidence.target
    delete evidence.schema
    collected.push({
      targetIndex: 0,
      schemaIndex,
      record: { connectionId: input.connectionId, target: input.target, schema, name, ...evidence },
    })
    return { added: true, invalid: false }
  }

  let index = 0
  let useBatch = input.queryBatch !== undefined
  while (index < input.schemas.length && !stopped) {
    if (useBatch && input.queryBatch !== undefined) {
      const group = input.schemas.slice(index, index + FANOUT_BATCH_GROUP_SIZE)
      const batchQuery = input.queryBatch
      let offset = 0
      let counted = false
      let unsupported = false
      let batchError = false
      for (;;) {
        if (stopped) break
        if (!takeBudget()) { recordRemaining(input.schemas.slice(index)); break }
        catalogCalls += 1
        let page: CatalogQueryResult
        let waited: { timedOut: true } | { timedOut: false; value: CatalogQueryResult }
        try {
          waited = await awaitQuery(() => batchQuery(group, offset, input.signal))
        } catch (error) {
          if (isFatalCatalogError(error) && (deadlineExceeded || now() >= deadlineAt)) {
            deadlineExceeded = true
            recordRemaining(group)
            recordRemaining(input.schemas.slice(index + group.length))
            stopped = true
            break
          }
          if (isFatalCatalogError(error)) throw error
          const code = catalogErrorCode(error)
          failed.push({
            ...(group.length === 1 ? { schema: group[0] } : {}),
            schemas: group,
            ...(code === undefined ? {} : { code }),
            error: catalogErrorMessage(error),
          })
          batchError = true
          break
        }
        if (waited.timedOut) {
          recordRemaining(group)
          recordRemaining(input.schemas.slice(index + group.length))
          stopped = true
          break
        }
        page = waited.value
        if (page === null || typeof page !== 'object') {
          failed.push({
            ...(group.length === 1 ? { schema: group[0] } : {}),
            schemas: group,
            error: '目录查询返回无效结果。',
          })
          batchError = true
          break
        }
        if (page.batchUnsupported === true) {
          batchFallback = true
          useBatch = false
          unsupported = true
          if (counted) searchedSchemas -= group.length
          break
        }
        const failure = failureOf(page)
        if (failure !== undefined) {
          failed.push({
            ...(group.length === 1 ? { schema: group[0] } : {}),
            schemas: group,
            ...failure,
          })
          batchError = true
          break
        }
        if (!counted) {
          counted = true
          searchedSchemas += group.length
        }
        if (page.stale === true) stale = true
        const items = Array.isArray(page.items) ? page.items : []
        let invalid = false
        for (const item of items) {
          const record = item !== null && typeof item === 'object' ? { ...(item as Record<string, unknown>) } : { name: String(item) }
          let schema = resultSchemaOf(record)
          if (!schema && group.length === 1) schema = group[0]
          let schemaIndex = input.schemas.indexOf(schema)
          if (schemaIndex < 0 && schema) {
            const caseMatch = group.find(name => name.toLowerCase() === schema.toLowerCase())
            if (caseMatch !== undefined) {
              schema = caseMatch
              schemaIndex = input.schemas.indexOf(schema)
            }
          }
          if (!schema || schemaIndex < 0) {
            invalid = true
            continue
          }
          const result = pushResult(record, schema, schemaIndex)
          if (result.invalid) invalid = true
        }
        if (invalid) {
          failed.push({
            ...(group.length === 1 ? { schema: group[0] } : {}),
            schemas: group,
            code: 'CATALOG_INCOMPLETE',
            error: '批量目录结果缺少所属库或超出本次范围，无法确认来源。',
          })
        }
        if (page.more !== true) break
        if (items.length === 0) {
          failed.push({
            ...(group.length === 1 ? { schema: group[0] } : {}),
            schemas: group,
            code: 'CATALOG_INCOMPLETE',
            error: '目录分页游标未前进，结果不完整。',
          })
          break
        }
        offset += items.length
      }
      if (unsupported) continue
      if (batchError) {
        stopped = true
        recordRemaining(input.schemas.slice(index + group.length))
        break
      }
      if (stopped) break
      index += group.length
      continue
    }

    const schema = input.schemas[index]
    const schemaIndex = index
    let offset = 0
    let counted = false
    for (;;) {
      if (stopped) break
      if (!takeBudget()) { recordRemaining(input.schemas.slice(index)); break }
      catalogCalls += 1
      let page: CatalogQueryResult
      try {
        const waited = await awaitQuery(() => input.query(schema, offset, input.signal))
        if (waited.timedOut) {
          recordRemaining(input.schemas.slice(index))
          stopped = true
          break
        }
        page = waited.value
      } catch (error) {
        if (isFatalCatalogError(error) && (deadlineExceeded || now() >= deadlineAt)) {
          deadlineExceeded = true
          recordRemaining(input.schemas.slice(index))
          stopped = true
          break
        }
        if (isFatalCatalogError(error)) throw error
        const code = catalogErrorCode(error)
        failed.push({ schema, ...(code === undefined ? {} : { code }), error: catalogErrorMessage(error) })
        break
      }
      if (page === null || typeof page !== 'object') {
        failed.push({ schema, error: '目录查询返回无效结果。' })
        break
      }
      if (page.batchUnsupported === true) {
        // 单库查询不支持批量标记没有意义；仍按明确不支持处理，避免误当成功空页。
        failed.push({ schema, code: 'CATALOG_UNAVAILABLE', error: '目录查询不支持该请求。' })
        break
      }
      const failure = failureOf(page)
      if (failure !== undefined) {
        failed.push({ schema, ...failure })
        break
      }
      if (!counted) { counted = true; searchedSchemas += 1 }
      if (page.stale === true) stale = true
      const items = Array.isArray(page.items) ? page.items : []
      for (const item of items) {
        const record = item !== null && typeof item === 'object' ? { ...(item as Record<string, unknown>) } : { name: String(item) }
        const result = pushResult(record, schema, schemaIndex)
        if (result.invalid) {
          failed.push({ schema, code: 'CATALOG_INCOMPLETE', error: '目录结果缺少表名，无法确认来源。' })
        }
      }
      if (page.more !== true) break
      if (page.more === true && items.length === 0) {
        failed.push({ schema, code: 'CATALOG_INCOMPLETE', error: '目录分页游标未前进，结果不完整。' })
        break
      }
      offset += items.length
    }
    if (stopped) break
    index += 1
  }
  if (stopped && remaining.length === 0) {
    // 预算/截止时间在最后一页前触发时也交代尚未完成的库。
    if (deadlineExceeded || budgetExhausted) recordRemaining(input.schemas.slice(index))
  }

  const needle = input.search.trim().toLowerCase()
  const sorted = [...collected].sort((a, b) => compareResultRecords(a, b, needle))
  const records = sorted.map(item => item.record)
  const truncated = records.length > maxResults
  const coverageComplete = failed.length === 0
    && !budgetExhausted
    && !deadlineExceeded
    && !stale
    && remaining.length === 0
    && searchedSchemas >= input.schemas.length
  return {
    results: records.slice(0, maxResults),
    searchedSchemas,
    matchedCount: records.length,
    failed,
    truncated,
    budgetExhausted,
    stale,
    coverageComplete,
    complete: coverageComplete && !truncated,
    deadlineExceeded,
    remainingSchemas: remaining,
    catalogCalls,
    batchFallback,
  }
}

export interface FanoutInput {
  targets: readonly FanoutTarget[]
  skipped: readonly FanoutSkip[]
  search: string
  query: (target: FanoutTarget, schema: string, offset: number, signal?: AbortSignal) => Promise<CatalogQueryResult> | CatalogQueryResult
  /** 可选全局批量入口（target.queryBatch 优先）。 */
  queryBatch?: (target: FanoutTarget, schemas: readonly string[], offset: number, signal?: AbortSignal) => Promise<CatalogQueryResult> | CatalogQueryResult
  concurrency?: number
  maxResults?: number
  /** 共享截止时间：由调用方在枚举前计算并传入。 */
  deadlineAt?: number
  timeBudgetMs?: number
  now?: () => number
}

/**
 * 跨目标搜索：目标间并发 4，目标内按组串行；时间预算与展示上限在所有目标间共享。
 * `coverageComplete` 表示搜索范围是否全部查完；`complete` 在展示截断时保守为 false。
 */
export async function fanoutSearch(input: FanoutInput): Promise<FanoutOutcome> {
  const maxResults = Math.max(1, input.maxResults ?? FANOUT_MAX_RESULTS)
  const now = input.now ?? Date.now
  const deadlineAt = input.deadlineAt ?? now() + (input.timeBudgetMs ?? FANOUT_TIME_BUDGET_MS)
  const skipped = [...input.skipped]
  const failed: FanoutFailure[] = []
  const remainingSchemas: FanoutOutcome['remainingSchemas'] = []
  let searchedTargets = 0
  let searchedSchemas = 0
  let deadlineExceeded = false
  let budgetExhausted = false
  let stale = false
  let catalogCalls = 0
  let batchFallback = false
  const controller = new AbortController()
  const abortOnDeadline = (): void => { if (!controller.signal.aborted) controller.abort(new Error('deadline')) }

  interface TargetRun {
    target: FanoutTarget
    schemas: string[]
    outcome?: SearchSchemasOutcome
    skip?: FanoutSkip
    failed: FanoutFailure[]
    stale: boolean
    deadline: boolean
  }
  const outcomes = await mapLimit<TargetRun['target'], TargetRun>(input.targets, input.concurrency ?? FANOUT_CONCURRENCY, async target => {
    if (target.resolve === undefined && target.schemas.length === 0) {
      return { target, schemas: [], failed: [], stale: false, deadline: false, skip: { connectionId: target.connectionId, target: target.target, reason: 'no-schema' as const } }
    }
    if (now() >= deadlineAt) {
      abortOnDeadline()
      return {
        target, schemas: [], failed: [], stale: false, deadline: true,
        skip: { connectionId: target.connectionId, target: target.target, reason: 'budget' as const, remainingSchemas: [...target.schemas] },
      }
    }
    let schemas = target.schemas
    let resolutionFailed: FanoutFailure[] = []
    let resolutionStale = false
    let resolutionDeadline = false
    if (target.resolve !== undefined) {
      let resolution: FanoutTargetResolution
      try {
        resolution = await target.resolve(controller.signal)
      } catch (error) {
        if (isFatalCatalogError(error)) throw error
        const code = catalogErrorCode(error)
        return {
          target, schemas: [], failed: [{ connectionId: target.connectionId, target: target.target, ...(code === undefined ? {} : { code }), error: catalogErrorMessage(error) }],
          stale: false, deadline: false,
        }
      }
      resolutionFailed = resolution.failed ?? []
      resolutionStale = resolution.stale === true
      resolutionDeadline = resolution.deadline === true
      schemas = resolution.schemas ?? []
      if (resolution.skipped !== undefined) {
        if (resolution.skipped.reason === 'budget') abortOnDeadline()
        return { target, schemas, skip: resolution.skipped, failed: resolutionFailed, stale: resolutionStale, deadline: resolutionDeadline }
      }
      if (schemas.length === 0) {
        return { target, schemas, failed: resolutionFailed, stale: resolutionStale, deadline: resolutionDeadline }
      }
      if (now() >= deadlineAt) {
        abortOnDeadline()
        return {
          target, schemas, failed: resolutionFailed, stale: resolutionStale, deadline: true,
          skip: { connectionId: target.connectionId, target: target.target, reason: 'budget' as const, remainingSchemas: [...schemas] },
        }
      }
    }
    const batch = target.queryBatch
      ?? (input.queryBatch === undefined ? undefined : (batchSchemas: readonly string[], offset: number, signal?: AbortSignal) => input.queryBatch!(target, batchSchemas, offset, signal))
    const outcome = await searchSchemas({
      connectionId: target.connectionId,
      target: target.target,
      schemas,
      search: input.search,
      query: (schema, offset, signal) => input.query(target, schema, offset, signal),
      ...(batch === undefined ? {} : { queryBatch: batch }),
      maxResults: Number.MAX_SAFE_INTEGER,
      deadlineAt,
      now,
      abortOnDeadline,
      signal: controller.signal,
    })
    return { target, schemas, outcome, failed: resolutionFailed, stale: resolutionStale, deadline: resolutionDeadline }
  })

  // 按目标输入顺序合并，避免并发完成顺序影响结果顺序。
  const all: Array<{ record: Record<string, unknown>; targetIndex: number; schemaIndex: number }> = []
  const seen = new Set<string>()
  for (let targetIndex = 0; targetIndex < outcomes.length; targetIndex += 1) {
    const { target, schemas, outcome, skip, failed: resolutionFailed, stale: resolutionStale, deadline: resolutionDeadline } = outcomes[targetIndex]
    if (resolutionFailed.length > 0) for (const failure of resolutionFailed) failed.push(failure)
    if (resolutionStale) stale = true
    if (resolutionDeadline) deadlineExceeded = true
    if (skip !== undefined) {
      skipped.push(skip)
      if (skip.reason === 'budget') {
        deadlineExceeded = true
        if (skip.remainingSchemas?.length) remainingSchemas.push({ connectionId: target.connectionId, target: target.target, schemas: [...skip.remainingSchemas] })
      }
      continue
    }
    if (outcome === undefined) continue
    if (outcome.searchedSchemas > 0) {
      searchedTargets += 1
      searchedSchemas += outcome.searchedSchemas
    }
    if (outcome.deadlineExceeded) deadlineExceeded = true
    if (outcome.budgetExhausted) budgetExhausted = true
    if (outcome.stale) stale = true
    if (outcome.batchFallback) batchFallback = true
    catalogCalls += outcome.catalogCalls
    if (outcome.deadlineExceeded || outcome.budgetExhausted) {
      const remaining = [...outcome.remainingSchemas]
      skipped.push({
        connectionId: target.connectionId,
        target: target.target,
        reason: 'budget',
        ...(remaining.length ? { remainingSchemas: remaining } : {}),
      })
      if (remaining.length) remainingSchemas.push({ connectionId: target.connectionId, target: target.target, schemas: remaining })
    } else if (outcome.remainingSchemas.length > 0) {
      remainingSchemas.push({ connectionId: target.connectionId, target: target.target, schemas: [...outcome.remainingSchemas] })
    }
    if (outcome.failed.length > 0) {
      for (const failure of outcome.failed) {
        failed.push({
          connectionId: target.connectionId,
          target: target.target,
          ...(failure.schema === undefined ? {} : { schema: failure.schema }),
          ...(failure.schemas === undefined ? {} : { schemas: failure.schemas }),
          ...(failure.code === undefined ? {} : { code: failure.code }),
          error: failure.error,
        })
      }
    }
    for (const record of outcome.results) {
      const schema = resultSchemaOf(record)
      const name = resultNameOf(record)
      const key = `${target.connectionId}\u0000${schema}\u0000${name}`
      if (seen.has(key)) continue
      seen.add(key)
      const schemaIndex = schemas.indexOf(schema)
      all.push({ record, targetIndex, schemaIndex: schemaIndex < 0 ? Number.MAX_SAFE_INTEGER : schemaIndex })
    }
  }
  if (deadlineExceeded) abortOnDeadline()

  const needle = input.search.trim().toLowerCase()
  const sorted = [...all].sort((a, b) => compareResultRecords(a, b, needle)).map(item => item.record)
  const matchedCount = sorted.length
  const truncated = matchedCount > maxResults
  const budgetSkipped = skipped.some(item => item.reason === 'budget')
  const incompleteSkipped = skipped.some(item => item.reason === 'too-many-schemas')
  const coverageComplete = failed.length === 0
    && !deadlineExceeded
    && !budgetExhausted
    && !stale
    && remainingSchemas.length === 0
    && !budgetSkipped
    && !incompleteSkipped
  return {
    results: sorted.slice(0, maxResults),
    searchedTargets,
    searchedSchemas,
    matchedCount,
    skipped,
    failed,
    truncated,
    stale,
    coverageComplete,
    complete: coverageComplete && !truncated,
    deadlineExceeded,
    budgetExhausted,
    remainingSchemas,
    catalogCalls,
    batchFallback,
  }
}