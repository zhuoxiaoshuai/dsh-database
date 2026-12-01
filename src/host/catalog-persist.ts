import { createHash } from 'node:crypto'
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { CatalogResult } from '../shared/workbench.ts'
import { writeJsonFile } from './json-file.ts'

/** 只有列表类结果值得落盘：详情与列变更频繁、体积大，留给内存层。 */
export type CatalogPersistScope = { connectionId: string; schema?: string; table?: string; kind: string }

type PersistEntry = { at: number; bytes: number; scope: CatalogPersistScope; value: CatalogResult }

export type CatalogPersistOptions = {
  /** 插件数据目录（databaseWorkspaceRoot 的返回值），不要传用户主目录。 */
  root: string
  /** 显式开关；缺省由环境变量 DSH_CATALOG_CACHE=off 关闭。 */
  enabled?: boolean
  ttlMs?: number
  maxEntries?: number
  maxBytes?: number
  now?(): number
  flushDelayMs?: number
}

export const CATALOG_PERSIST_FILE = 'catalog-cache.json'
const DEFAULT_TTL_MS = 10 * 60_000
const DEFAULT_MAX_ENTRIES = 64
const DEFAULT_MAX_BYTES = 512 * 1024
const DEFAULT_FLUSH_DELAY_MS = 800
const FILE_VERSION = 1
const ENCODER = new TextEncoder()

/**
 * 稳定缓存键：用登录身份（方言/主机/端口/账号/默认库）加请求体做哈希，
 * 不掺 connection.id 与 generation，所以重连、重启后仍能命中同一条快照。
 */
export function catalogPersistKey(identity: readonly unknown[], input: Record<string, unknown>): string {
  return createHash('sha256').update(JSON.stringify([...identity, input])).digest('hex')
}

function byteLength(value: unknown): number {
  try { return ENCODER.encode(JSON.stringify(value)).byteLength } catch { return Number.POSITIVE_INFINITY }
}

function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  if (typeof timer === 'object' && timer && 'unref' in timer) (timer as NodeJS.Timeout).unref()
}

/**
 * 目录快照持久缓存：单文件、按 TTL 与容量上限主动清理。
 * 任何读写失败都只降级为“没有缓存”，不得阻塞目录加载。
 */
export class CatalogPersistStore {
  readonly path: string
  readonly enabled: boolean
  #entries = new Map<string, PersistEntry>()
  #bytes = 0
  #ttlMs: number
  #maxEntries: number
  #maxBytes: number
  #flushDelayMs: number
  #now: () => number
  #timer: ReturnType<typeof setTimeout> | undefined
  #closed = false

  constructor(options: CatalogPersistOptions) {
    this.path = join(options.root, CATALOG_PERSIST_FILE)
    this.enabled = options.enabled ?? process.env.DSH_CATALOG_CACHE !== 'off'
    this.#ttlMs = options.ttlMs ?? DEFAULT_TTL_MS
    this.#maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_MAX_ENTRIES)
    this.#maxBytes = Math.max(1024, options.maxBytes ?? DEFAULT_MAX_BYTES)
    this.#flushDelayMs = options.flushDelayMs ?? DEFAULT_FLUSH_DELAY_MS
    this.#now = options.now || Date.now
    if (this.enabled) this.#load()
  }

  get size(): number { return this.#entries.size }

  /** 命中且未过期才返回；过期条目就地回收，避免继续占容量。 */
  get(key: string): CatalogResult | undefined {
    if (!this.enabled || this.#closed) return undefined
    try {
      const entry = this.#entries.get(key)
      if (!entry) return undefined
      if (this.#now() - entry.at >= this.#ttlMs) {
        this.#remove(key)
        this.#scheduleFlush()
        return undefined
      }
      return entry.value
    } catch { return undefined }
  }

  /** 单条超过容量上限时宁可不落盘，也不挤掉其它库的快照。 */
  set(key: string, value: CatalogResult, scope: CatalogPersistScope): boolean {
    if (!this.enabled || this.#closed) return false
    try {
      const bytes = byteLength(value)
      if (!Number.isFinite(bytes) || bytes > this.#maxBytes) return false
      this.#remove(key)
      this.#entries.set(key, { at: this.#now(), bytes, scope, value })
      this.#bytes += bytes
      this.#evict()
      this.#scheduleFlush()
      return true
    } catch { return false }
  }

  /** DDL 与删除连接时按范围失效；schema 缺省表示该连接全部快照。 */
  drop(match: { connectionId?: string; schema?: string }): number {
    if (!this.enabled) return 0
    let removed = 0
    for (const [key, entry] of [...this.#entries]) {
      if (match.connectionId && entry.scope.connectionId !== match.connectionId) continue
      if (match.schema && entry.scope.schema !== match.schema) continue
      this.#remove(key)
      removed += 1
    }
    if (removed) this.flush()
    return removed
  }

  /** 同步落盘；过小的文件不值得走磁盘，直接忽略异常。 */
  flush(): void {
    if (!this.enabled || this.#closed) return
    if (this.#timer) { clearTimeout(this.#timer); this.#timer = undefined }
    try {
      if (!this.#entries.size) {
        if (existsSync(this.path)) rmSync(this.path, { force: true })
        return
      }
      writeJsonFile(this.path, {
        version: FILE_VERSION,
        entries: [...this.#entries].map(([key, entry]) => [key, { at: entry.at, scope: entry.scope, value: entry.value }]),
      })
    } catch { /* 缓存写失败只影响下次启动，不抛给调用方 */ }
  }

  dispose(): void {
    this.flush()
    this.#closed = true
    this.#entries.clear()
    this.#bytes = 0
  }

  #remove(key: string): void {
    const entry = this.#entries.get(key)
    if (!entry) return
    this.#entries.delete(key)
    this.#bytes = Math.max(0, this.#bytes - entry.bytes)
  }

  /** 先按 TTL 清理过期，再按条目数与字节数淘汰最旧的。 */
  #evict(): void {
    const now = this.#now()
    for (const [key, entry] of [...this.#entries]) if (now - entry.at >= this.#ttlMs) this.#remove(key)
    while (this.#entries.size > this.#maxEntries || this.#bytes > this.#maxBytes) {
      let oldestKey: string | undefined
      let oldestAt = Number.POSITIVE_INFINITY
      for (const [key, entry] of this.#entries) if (entry.at < oldestAt) { oldestAt = entry.at; oldestKey = key }
      if (oldestKey === undefined) break
      this.#remove(oldestKey)
    }
  }

  #scheduleFlush(): void {
    if (this.#closed || this.#timer) return
    this.#timer = setTimeout(() => { this.#timer = undefined; this.flush() }, this.#flushDelayMs)
    unrefTimer(this.#timer)
  }

  /** 文件损坏、超限或被外部删除时一律当作空缓存，不阻止后续写入。 */
  #load(): void {
    try {
      if (!existsSync(this.path) || statSync(this.path).size > this.#maxBytes * 2) {
        if (existsSync(this.path)) rmSync(this.path, { force: true })
        return
      }
      const parsed = JSON.parse(readFileSync(this.path, 'utf8')) as unknown
      if (!parsed || typeof parsed !== 'object' || (parsed as { version?: unknown }).version !== FILE_VERSION) return
      const rows = (parsed as { entries?: unknown }).entries
      if (!Array.isArray(rows)) return
      for (const row of rows) this.#restore(row)
      this.#evict()
    } catch { this.#entries.clear(); this.#bytes = 0 }
  }

  #restore(row: unknown): void {
    if (!Array.isArray(row) || row.length !== 2) return
    const [key, raw] = row as [unknown, unknown]
    if (typeof key !== 'string' || !raw || typeof raw !== 'object') return
    const entry = raw as { at?: unknown; scope?: unknown; value?: unknown }
    const scope = entry.scope as CatalogPersistScope | undefined
    if (typeof entry.at !== 'number' || !scope || typeof scope !== 'object' || typeof scope.connectionId !== 'string') return
    if (!entry.value || typeof entry.value !== 'object') return
    const bytes = byteLength(entry.value)
    if (!Number.isFinite(bytes) || bytes > this.#maxBytes) return
    if (this.#now() - entry.at >= this.#ttlMs) return
    this.#entries.set(key, { at: entry.at, bytes, scope, value: entry.value as CatalogResult })
    this.#bytes += bytes
  }
}
