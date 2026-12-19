/**
 * 跨 schema / 跨连接的目录搜索：把「逐连接枚举」合并成一次工具调用。
 *
 * 2026-12-14 实测里，模型为了找一张 orders 调了 24 次 db_list（S2-03）、
 * 14 次（S3-05）、18 次（S3-01）——每次都只查一个连接的一个 schema。
 * 这里把遍历放进插件：并发受控、结果带来源、超限如实说明。
 *
 * 约束（见 docs/ai-execution-efficiency-plan.md §2.1）：
 * - 并发 4，单连接内串行；
 * - catalog 子调用总预算默认 40，超预算的连接记 skipped:budget；
 * - 单连接 schema 上限 20，超出记 skipped:too-many-schemas；
 * - 结果上限 50，超出置 truncated；
 * - 只搜传进来的在线目标，离线目标由调用方先过滤（这里不登录）。
 */

export const FANOUT_CONCURRENCY = 4
export const FANOUT_MAX_CATALOG_CALLS = 40
export const FANOUT_MAX_SCHEMAS = 20
export const FANOUT_MAX_RESULTS = 50

export interface FanoutTarget {
  connectionId: string
  /** 展示名：MySQL · 127.0.0.1:3306 */
  target: string
  schemas: string[]
}

export interface FanoutSkip {
  connectionId: string
  target: string
  reason: 'offline' | 'no-schema' | 'too-many-schemas' | 'budget'
}

export interface FanoutFailure {
  connectionId: string
  target: string
  schema?: string
  error: string
}

export interface FanoutOutcome {
  results: Array<Record<string, unknown>>
  searchedTargets: number
  searchedSchemas: number
  skipped: FanoutSkip[]
  failed: FanoutFailure[]
  truncated: boolean
  complete: boolean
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

export interface SearchSchemasInput {
  connectionId: string
  target: string
  schemas: readonly string[]
  search: string
  query: (schema: string) => Promise<{ items?: unknown[]; more?: boolean }>
  maxResults: number
  /** 共享预算：每真的派发一次目录请求就减一；返回 false 表示预算用尽。 */
  takeBudget?: () => boolean
}

export interface SearchSchemasOutcome {
  results: Array<Record<string, unknown>>
  searchedSchemas: number
  failure?: string
  truncated: boolean
  budgetExhausted: boolean
}

/** 单连接内按 schema 顺序搜索：命中条目自动带上 schema，避免同名表混淆。 */
export async function searchSchemas(input: SearchSchemasInput): Promise<SearchSchemasOutcome> {
  const results: Array<Record<string, unknown>> = []
  let searchedSchemas = 0
  let truncated = false
  let budgetExhausted = false
  for (const schema of input.schemas) {
    if (results.length >= input.maxResults) { truncated = true; break }
    if (input.takeBudget !== undefined && !input.takeBudget()) { budgetExhausted = true; break }
    let page: { items?: unknown[]; more?: boolean }
    try {
      page = await input.query(schema)
    } catch (error) {
      return { results, searchedSchemas, failure: error instanceof Error ? error.message : String(error), truncated, budgetExhausted }
    }
    searchedSchemas += 1
    for (const item of Array.isArray(page.items) ? page.items : []) {
      if (results.length >= input.maxResults) { truncated = true; break }
      const record = item !== null && typeof item === 'object' ? { ...(item as Record<string, unknown>) } : { name: String(item) }
      results.push({
        connectionId: input.connectionId,
        target: input.target,
        schema,
        name: typeof record.name === 'string' ? record.name : '',
        ...record,
      })
    }
    if (page.more === true && results.length >= input.maxResults) truncated = true
  }
  return { results, searchedSchemas, truncated, budgetExhausted }
}

export interface FanoutInput {
  targets: readonly FanoutTarget[]
  skipped: readonly FanoutSkip[]
  search: string
  query: (target: FanoutTarget, schema: string) => Promise<{ items?: unknown[]; more?: boolean }>
  concurrency?: number
  maxResults?: number
  maxCatalogCalls?: number
  maxSchemasPerTarget?: number
}

/**
 * 跨目标搜索：目标间的并发受控，目标内串行；预算与结果上限在所有目标间共享。
 * `complete` 只有「所有目标都搜到、无失败、未截断」才为 true——
 * 「查过了，没有」是 complete:true + results:[]，不是错误。
 */
export async function fanoutSearch(input: FanoutInput): Promise<FanoutOutcome> {
  const maxResults = input.maxResults ?? FANOUT_MAX_RESULTS
  const maxCalls = input.maxCatalogCalls ?? FANOUT_MAX_CATALOG_CALLS
  const maxSchemas = input.maxSchemasPerTarget ?? FANOUT_MAX_SCHEMAS
  const skipped = [...input.skipped]
  const failed: FanoutFailure[] = []
  let budget = maxCalls
  let searchedTargets = 0
  let searchedSchemas = 0
  let truncated = false
  let budgetExhausted = false
  const all: Array<Record<string, unknown>> = []

  await mapLimit(input.targets, input.concurrency ?? FANOUT_CONCURRENCY, async target => {
    if (target.schemas.length === 0) {
      skipped.push({ connectionId: target.connectionId, target: target.target, reason: 'no-schema' })
      return
    }
    if (target.schemas.length > maxSchemas) {
      skipped.push({ connectionId: target.connectionId, target: target.target, reason: 'too-many-schemas' })
      return
    }
    const outcome = await searchSchemas({
      connectionId: target.connectionId,
      target: target.target,
      schemas: target.schemas,
      search: input.search,
      query: schema => input.query(target, schema),
      maxResults: Math.max(1, maxResults - all.length),
      takeBudget: () => {
        if (budget <= 0) { budgetExhausted = true; return false }
        budget -= 1
        return true
      },
    })
    if (outcome.searchedSchemas > 0) {
      searchedTargets += 1
      searchedSchemas += outcome.searchedSchemas
    }
    if (outcome.truncated) truncated = true
    if (outcome.budgetExhausted) {
      budgetExhausted = true
      // 预算在目标搜完前用尽：如实标注这个目标只搜了一部分。
      if (outcome.searchedSchemas < target.schemas.length && outcome.failure === undefined) {
        skipped.push({ connectionId: target.connectionId, target: target.target, reason: 'budget' })
      }
    }
    if (outcome.failure !== undefined) {
      failed.push({ connectionId: target.connectionId, target: target.target, error: outcome.failure })
      return
    }
    all.push(...outcome.results)
  })

  const results = all.slice(0, maxResults)
  if (all.length > maxResults) truncated = true
  const complete = failed.length === 0 && !truncated && !budgetExhausted
  return { results, searchedTargets, searchedSchemas, skipped, failed, truncated, complete }
}