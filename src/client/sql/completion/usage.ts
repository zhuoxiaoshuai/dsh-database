/**
 * SQL 补全候选的选择频率记录。
 *
 * 记录只保存在本机浏览器，用于在同一匹配等级、同一上下文优先级内排序；
 * 不参与候选匹配、插入文本或别名生成。
 */

export const COMPLETION_USAGE_STORAGE_KEY = 'dsh.database.sql-completion-usage'
export const COMPLETION_USAGE_VERSION = 1
export const COMPLETION_USAGE_MAX_ENTRIES = 1000
export const COMPLETION_USAGE_MAX_COUNT = 1_000_000_000
const MAX_KEY_LENGTH = 1024

export type CompletionUsageTarget =
  | { kind: 'table'; connectionId: string; dialect: string; schema: string; table: string }
  | { kind: 'column'; connectionId: string; dialect: string; schema: string; table: string; column: string }
  | { kind: 'keyword'; keyword: string }

export type CompletionUsageEntry = { count: number; lastUsedAt: number }

export type CompletionUsageReader = {
  get(target: CompletionUsageTarget): CompletionUsageEntry | undefined
}

export type CompletionUsageStore = CompletionUsageReader & {
  record(target: CompletionUsageTarget, now?: number): CompletionUsageEntry
  size(): number
}

export type CompletionUsageStorage = Pick<Storage, 'getItem' | 'setItem'>

type StoredUsage = {
  version: number
  entries: Record<string, { count: number; lastUsedAt: number }>
}

/** 候选项身份的稳定键；连接/Schema/表名/列名规范化，查询别名不参与身份。 */
export function completionUsageKey(target: CompletionUsageTarget): string {
  if (target.kind === 'keyword') return JSON.stringify(['keyword', target.keyword.trim().toUpperCase()])
  if (target.kind === 'table') {
    return JSON.stringify(['table', target.connectionId, target.dialect, target.schema.toLocaleLowerCase(), target.table.toLocaleLowerCase()])
  }
  return JSON.stringify([
    'column',
    target.connectionId,
    target.dialect,
    target.schema.toLocaleLowerCase(),
    target.table.toLocaleLowerCase(),
    target.column.toLocaleLowerCase(),
  ])
}

/** 解析本地记录；损坏、旧版本或未知版本都按空记录处理，不抛出。 */
export function parseCompletionUsage(raw: string | null): Map<string, CompletionUsageEntry> {
  const entries = new Map<string, CompletionUsageEntry>()
  if (!raw) return entries
  let parsed: unknown
  try { parsed = JSON.parse(raw) } catch { return entries }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return entries
  const stored = parsed as Partial<StoredUsage>
  if (stored.version !== COMPLETION_USAGE_VERSION) return entries
  const rawEntries = stored.entries
  if (!rawEntries || typeof rawEntries !== 'object' || Array.isArray(rawEntries)) return entries
  for (const [key, value] of Object.entries(rawEntries)) {
    if (!key || key.length > MAX_KEY_LENGTH || !value || typeof value !== 'object' || Array.isArray(value)) continue
    const { count, lastUsedAt } = value as { count?: unknown; lastUsedAt?: unknown }
    if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 1) continue
    if (typeof lastUsedAt !== 'number' || !Number.isFinite(lastUsedAt) || lastUsedAt < 0) continue
    entries.set(key, { count: Math.min(count, COMPLETION_USAGE_MAX_COUNT), lastUsedAt: Math.floor(lastUsedAt) })
  }
  return entries
}

function serializeCompletionUsage(entries: Map<string, CompletionUsageEntry>): string {
  const sorted = [...entries].sort(([left], [right]) => left.localeCompare(right))
  const stored: StoredUsage = { version: COMPLETION_USAGE_VERSION, entries: Object.fromEntries(sorted) }
  return JSON.stringify(stored)
}

function pruneEntries(entries: Map<string, CompletionUsageEntry>): void {
  if (entries.size <= COMPLETION_USAGE_MAX_ENTRIES) return
  const ordered = [...entries].sort((left, right) => (
    right[1].count - left[1].count
    || right[1].lastUsedAt - left[1].lastUsedAt
    || left[0].localeCompare(right[0])
  ))
  entries.clear()
  for (const [key, entry] of ordered.slice(0, COMPLETION_USAGE_MAX_ENTRIES)) entries.set(key, entry)
}

function resolveStorage(explicit: CompletionUsageStorage | null | undefined): CompletionUsageStorage | null {
  if (explicit !== undefined) return explicit
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null
  } catch {
    return null
  }
}

export function createCompletionUsageStore(options: {
  storage?: CompletionUsageStorage | null
  key?: string
  now?: () => number
  listen?: boolean
} = {}): CompletionUsageStore {
  const key = options.key || COMPLETION_USAGE_STORAGE_KEY
  const storage = resolveStorage(options.storage)
  const now = options.now || (() => Date.now())
  let entries: Map<string, CompletionUsageEntry> | null = null

  const load = () => {
    if (entries) return entries
    let raw: string | null = null
    try { raw = storage?.getItem(key) ?? null } catch { raw = null }
    entries = parseCompletionUsage(raw)
    return entries
  }

  const persist = () => {
    if (!storage) return
    try { storage.setItem(key, serializeCompletionUsage(load())) } catch { /* 本地历史只影响排序，写不进去也照常工作。 */ }
  }

  if ((options.listen ?? (options.storage === undefined && storage !== null)) && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('storage', event => {
      if (event.key === key) entries = parseCompletionUsage(event.newValue)
    })
  }

  return {
    get(target) {
      const found = load().get(completionUsageKey(target))
      return found ? { ...found } : undefined
    },
    record(target, at) {
      const map = load()
      const usageKey = completionUsageKey(target)
      const previous = map.get(usageKey)
      const time = typeof at === 'number' && Number.isFinite(at) && at >= 0 ? Math.floor(at) : now()
      const entry = {
        count: Math.min((previous?.count || 0) + 1, COMPLETION_USAGE_MAX_COUNT),
        lastUsedAt: Number.isFinite(time) && time >= 0 ? Math.floor(time) : Date.now(),
      }
      map.set(usageKey, entry)
      pruneEntries(map)
      persist()
      return { ...entry }
    },
    size() { return load().size },
  }
}

let sharedStore: CompletionUsageStore | null = null

/** 浏览器内多个 SQL 编辑器共用一份缓存；非浏览器环境不共享全局可变状态。 */
export function sharedCompletionUsageStore(): CompletionUsageStore {
  if (typeof window === 'undefined') return createCompletionUsageStore({ storage: null })
  if (!sharedStore) sharedStore = createCompletionUsageStore()
  return sharedStore
}