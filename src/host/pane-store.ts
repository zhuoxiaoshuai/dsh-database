import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { sanitizeWorkbenchTabs, type PersistedWorkbenchTab } from '../shared/workbench-tabs.ts'
import { coerceVisibleSchemas, type PaneDraft } from '../shared/workbench.ts'
import { atomicWriteFileSync } from './json-file.ts'

/**
 * L3 页签状态的落盘存储：`<dsh home>/database/panes/<sha256(paneId)[0..32]>.json`。
 *
 * 页签是独立实体：宿主页签 id（paneId）就是根键，会话不拥有页签。
 * 与 `workspace-workbench.json`（L1 连接定义 + L2 AI 文档）分开写，关闭页签只删这里。
 */
export const PANE_FILE_LIMIT = 64
export const PANE_TAB_LIMIT = 8
export const PANE_ID_MAX = 200
/** 关闭墓碑上限：只用于拒绝重启后的晚到写，不需要无限增长。 */
export const PANE_CLOSED_LIMIT = 256
const PANE_SCHEMA_MAX = 128
const PANE_CONNECTION_MAX = 160
const PANE_TEXT_MAX = 1024 * 1024
const PANE_FILE_MAX_BYTES = 4 * 1024 * 1024
const PANE_VERSION = 1
const PANE_CLOSED_VERSION = 1
const PANE_CLOSED_FILE = 'pane-closed.json'
/** 页签记录里不允许出现的会话键：除 AI 侧数据外一切按页签存。 */
export const PANE_FORBIDDEN_KEYS = ['conversationId', 'sessionId'] as const
const PANE_VIEWS = ['objects', 'query', 'browse', 'ai'] as const

export type PaneView = (typeof PANE_VIEWS)[number]

/** 页签草稿的三个锚：会话文档 revision / 派生基线 / 连接代次。不含 conversationId。 */
export type { PaneDraft } from '../shared/workbench.ts'

export type PaneRecord = {
  version: number
  paneId: string
  connectionId?: string
  schema?: string
  view?: PaneView
  queryTabs: PersistedWorkbenchTab[]
  activeTabId?: string
  visibleSchemas?: string[]
  draft?: PaneDraft
  updatedAt: string
}

export type PanePatch = Partial<Omit<PaneRecord, 'version' | 'paneId' | 'updatedAt'>>

/** 页签已关闭：晚到的写入必须按「记录不存在」拒绝，不能重建文件。 */
export class PaneClosedError extends Error {
  readonly code = 'PANE_CLOSED'
  constructor() { super('页签已关闭，布局未保存。') }
}

export class PaneLimitError extends Error {
  readonly code = 'PANE_LIMIT'
  constructor() { super(`页签记录已达上限（${PANE_FILE_LIMIT}），请先关闭部分页签。`) }
}

export class PaneFieldError extends Error {
  readonly code = 'PANE_FIELD_FORBIDDEN'
  constructor(key: string) { super(`页签记录不允许保存 ${key}，页签状态只按 paneId 归属。`) }
}

/** paneId 可能来自宿主 tab.id（可能含路径字符），只做合法性收窄，不做格式假设。 */
export function normalizePaneId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > PANE_ID_MAX) return undefined
  // 文件名用哈希，但 paneId 仍进 JSON 与日志：拒绝控制字符，避免换行注入。
  if (/[\0-\x1f\x7f]/.test(trimmed)) return undefined
  return trimmed
}

/** 磁盘文件名：paneId 原文可能含路径字符，只取哈希前 32 位。 */
export function paneFileName(paneId: string): string {
  return `${createHash('sha256').update(paneId, 'utf8').digest('hex').slice(0, 32)}.json`
}

function nonEmptyString(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed ? trimmed.slice(0, max) : undefined
}

function sanitizeDraft(value: unknown): PaneDraft | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const raw = value as Record<string, unknown>
  for (const key of PANE_FORBIDDEN_KEYS) if (Object.hasOwn(raw, key)) throw new PaneFieldError(key)
  const revision = Number(raw.revision)
  const baseRevision = Number(raw.baseRevision)
  return {
    text: typeof raw.text === 'string' ? raw.text.slice(0, PANE_TEXT_MAX) : '',
    revision: Number.isInteger(revision) && revision >= 0 ? revision : 0,
    baseRevision: Number.isInteger(baseRevision) && baseRevision >= 0 ? baseRevision : 0,
    connectionGeneration: typeof raw.connectionGeneration === 'string' ? raw.connectionGeneration.slice(0, PANE_CONNECTION_MAX) : '',
  }
}

/**
 * 记录裁剪 + 字段白名单：只认设计 §6 的字段，出现会话键直接拒绝（不是静默丢弃）。
 * 读损坏与写非法走同一条路，保证磁盘上永远不会留下按会话键归属的页签布局。
 */
export function sanitizePaneRecord(value: unknown, paneId: string): PaneRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('页签记录格式不正确。')
  const raw = value as Record<string, unknown>
  for (const key of PANE_FORBIDDEN_KEYS) if (Object.hasOwn(raw, key)) throw new PaneFieldError(key)
  const tabs = sanitizeWorkbenchTabs(raw.queryTabs).slice(0, PANE_TAB_LIMIT)
  const activeTabId = typeof raw.activeTabId === 'string' && tabs.some(tab => tab.id === raw.activeTabId) ? raw.activeTabId : undefined
  const visibleSchemas = coerceVisibleSchemas(raw.visibleSchemas)
  const view = PANE_VIEWS.includes(raw.view as PaneView) ? raw.view as PaneView : undefined
  const draft = sanitizeDraft(raw.draft)
  return {
    version: PANE_VERSION,
    paneId,
    ...(nonEmptyString(raw.connectionId, PANE_CONNECTION_MAX) ? { connectionId: nonEmptyString(raw.connectionId, PANE_CONNECTION_MAX)! } : {}),
    ...(nonEmptyString(raw.schema, PANE_SCHEMA_MAX) ? { schema: nonEmptyString(raw.schema, PANE_SCHEMA_MAX)! } : {}),
    ...(view ? { view } : {}),
    queryTabs: tabs,
    ...(activeTabId ? { activeTabId } : {}),
    ...(visibleSchemas.length ? { visibleSchemas } : {}),
    ...(draft ? { draft } : {}),
    updatedAt: typeof raw.updatedAt === 'string' && raw.updatedAt ? raw.updatedAt.slice(0, 40) : new Date().toISOString(),
  }
}

/**
 * 页签记录存储。写入是同步原子写（tmp + rename），同一进程内天然串行；
 * 不做目录索引，按需枚举（正常文件数等于当前打开的页签数）。
 */
export class PaneStore {
  private readonly base: string
  private readonly root: string
  /** 内存缓存只用于避免每次快照都读盘；文件仍是唯一真相。 */
  #cached = new Map<string, PaneRecord>()
  /** 已关闭页签的墓碑（paneId → 关闭时间）。落盘后重启仍能拒绝晚到写，不靠文件是否存在推断。 */
  #closed = new Map<string, string>()
  storageDegraded = false
  constructor(root: string) {
    this.base = root
    this.root = join(root, 'panes')
    this.#loadClosed()
    this.#filterClosedRecords()
  }

  private path(paneId: string): string {
    return join(this.root, paneFileName(paneId))
  }

  private get closedPath(): string {
    return join(this.base, PANE_CLOSED_FILE)
  }

  /** 磁盘上的页签文件数（用于上限判断；读失败按 0 处理，不阻止打开）。 */
  count(): number {
    try {
      return readdirSync(this.root).filter(name => name.endsWith('.json')).length
    } catch {
      return 0
    }
  }

  read(paneId: string): PaneRecord | undefined {
    const cached = this.#cached.get(paneId)
    if (cached) return structuredClone(cached)
    const path = this.path(paneId)
    if (!existsSync(path)) return undefined
    try {
      if (statSync(path).size > PANE_FILE_MAX_BYTES) throw new Error('页签记录文件过大。')
      const parsed = sanitizePaneRecord(JSON.parse(readFileSync(path, 'utf8')), paneId)
      this.#cached.set(paneId, parsed)
      return structuredClone(parsed)
    } catch {
      // 损坏文件留证后按空页签处理，不阻止打开。
      this.storageDegraded = true
      this.#quarantine(path)
      this.#cached.delete(paneId)
      return undefined
    }
  }

  /** 挂载时惰性建记录：已有就复用，没有且未超上限才新建空记录。重开页签即新记录。 */
  ensure(paneId: string): PaneRecord {
    this.#reopen(paneId)
    const existing = this.read(paneId)
    if (existing) return existing
    if (this.count() >= PANE_FILE_LIMIT) throw new PaneLimitError()
    return this.#write(paneId, { version: PANE_VERSION, paneId, queryTabs: [], updatedAt: new Date().toISOString() })
  }

  /**
   * 部分更新：已关闭的页签一律拒绝，绝不重建文件。
   * 首次写入（记录还没建）走惰性创建——挂载快照没到时用户先动手，不能因此丢布局。
   */
  update(paneId: string, patch: PanePatch): PaneRecord {
    if (this.#closed.has(paneId)) throw new PaneClosedError()
    const current = this.read(paneId) ?? this.ensure(paneId)
    return this.#write(paneId, sanitizePaneRecord({ ...current, ...patch, paneId }, paneId))
  }

  /** 关闭即删除：先落墓碑再删记录，进程重启后晚到的写仍按「已关闭」拒绝。 */
  remove(paneId: string): void {
    const path = this.path(paneId)
    this.#cached.delete(paneId)
    this.#closed.set(paneId, new Date().toISOString())
    this.#persistClosed()
    try {
      rmSync(path, { force: true })
      this.storageDegraded = false
    } catch {
      this.storageDegraded = true
      throw new Error('页签记录未能删除，请检查存储后重试。')
    }
  }

  /** 重开：同一 paneId 再次挂载就是新页签，清掉墓碑允许新建空记录。 */
  #reopen(paneId: string): void {
    if (!this.#closed.delete(paneId)) return
    this.#persistClosed()
  }

  #write(paneId: string, record: PaneRecord): PaneRecord {
    const next = { ...record, updatedAt: new Date().toISOString() }
    try {
      atomicWriteFileSync(this.path(paneId), JSON.stringify(next))
      this.storageDegraded = false
    } catch (error) {
      // 写失败保留内存态：页签继续可用，只是这次没落盘。
      this.storageDegraded = true
      this.#cached.set(paneId, next)
      throw error
    }
    this.#cached.set(paneId, next)
    return structuredClone(next)
  }

  #deleteRecord(paneId: string): void {
    this.#cached.delete(paneId)
    try { rmSync(this.path(paneId), { force: true }) } catch { this.storageDegraded = true }
  }

  #loadClosed(): void {
    const path = this.closedPath
    if (!existsSync(path)) return
    try {
      const parsed = JSON.parse(readFileSync(path, 'utf8')) as { version?: number; closed?: unknown }
      if (parsed.version !== PANE_CLOSED_VERSION || !parsed.closed || typeof parsed.closed !== 'object' || Array.isArray(parsed.closed)) throw new Error('墓碑格式不正确。')
      for (const [key, at] of Object.entries(parsed.closed as Record<string, unknown>)) {
        const paneId = normalizePaneId(key)
        if (paneId) this.#closed.set(paneId, typeof at === 'string' ? at.slice(0, 40) : new Date().toISOString())
      }
    } catch {
      // 墓碑坏了按「没有墓碑」处理并降级：不能因为读不懂墓碑就让页签打不开。
      this.storageDegraded = true
      this.#closed.clear()
    }
  }

  /** 启动过滤：墓碑对应的记录即使还在（关闭与删文件之间被杀）也不恢复。 */
  #filterClosedRecords(): void {
    for (const paneId of this.#closed.keys()) {
      if (existsSync(this.path(paneId))) this.#deleteRecord(paneId)
    }
  }

  #persistClosed(): void {
    const entries = [...this.#closed.entries()]
      .sort((left, right) => right[1].localeCompare(left[1]))
      .slice(0, PANE_CLOSED_LIMIT)
    const closed: Record<string, string> = {}
    for (const [paneId, at] of entries) closed[paneId] = at
    try {
      atomicWriteFileSync(this.closedPath, JSON.stringify({ version: PANE_CLOSED_VERSION, closed }))
    } catch {
      // 墓碑落盘失败只影响重启后的拦截能力，关闭本身仍要完成。
      this.storageDegraded = true
    }
  }

  #quarantine(path: string): void {
    try { renameSync(path, `${path}.corrupt.${Date.now()}`) } catch { /* 留证失败不阻止降级 */ }
  }
}
