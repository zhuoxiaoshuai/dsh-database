import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { sanitizeWorkbenchTabs, type PersistedWorkbenchTab } from '../shared/workbench-tabs.ts'
import { coerceVisibleSchemas, type PaneDraft } from '../shared/workbench.ts'
import { atomicWriteFileSync } from './json-file.ts'
import { parseConversationLayoutText, type ConversationLayout } from './conversation-workbench-store.ts'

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
const PANE_ADOPTED_MAX = 200
const PANE_TEXT_MAX = 1024 * 1024
const PANE_FILE_MAX_BYTES = 4 * 1024 * 1024
const PANE_VERSION = 1
const PANE_CLOSED_VERSION = 1
const PANE_CLOSED_FILE = 'pane-closed.json'
/** 旧会话布局导入后的页签前缀：只在「导入 → 首次挂载」窗口里存在。 */
const LEGACY_PREFIX = 'legacy-'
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
  /** 只在旧数据认领时写入：值是被认领后的 paneId；遗留记录为 null。 */
  adoptedBy?: string | null
  updatedAt: string
}

export type PanePatch = Partial<Omit<PaneRecord, 'version' | 'paneId' | 'updatedAt' | 'adoptedBy'>>

/** 旧会话布局导入结果：失败时不留半迁移状态，原目录保留。 */
export type LegacyImportReport = {
  migrated: number
  skipped: number
  discarded: string[]
  failed: boolean
}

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

/** 旧会话布局 → 遗留页签 id：同一会话文件与连接永远得到同一个 id，重复导入不重复建记录。 */
export function legacyPaneId(sourceName: string, connectionId: string): string {
  return `${LEGACY_PREFIX}${createHash('sha256').update(`${sourceName}\0${connectionId}`, 'utf8').digest('hex').slice(0, 16)}`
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
  const adoptedBy = raw.adoptedBy === null ? null : nonEmptyString(raw.adoptedBy, PANE_ADOPTED_MAX)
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
    ...(adoptedBy === undefined ? {} : { adoptedBy }),
    updatedAt: typeof raw.updatedAt === 'string' && raw.updatedAt ? raw.updatedAt.slice(0, 40) : new Date().toISOString(),
  }
}

/**
 * 单个旧会话文件里选一条布局：优先本次激活的连接，否则取最后写入的那条。
 * 旧文件没有按连接的更新时间，剩下的连接布局只能丢弃，并在迁移报告里列出。
 */
function pickLegacyLayout(layout: ConversationLayout): {
  connectionId: string
  schema?: string
  view?: PaneView
  queryTabs: PersistedWorkbenchTab[]
  activeTabId?: string
  visibleSchemas?: string[]
  discarded: string[]
} | undefined {
  const entries = Object.entries(layout.workbenches)
  if (!entries.length) return undefined
  const connectionId = layout.lastActiveId && layout.workbenches[layout.lastActiveId] ? layout.lastActiveId : entries[entries.length - 1][0]
  const workbench = layout.workbenches[connectionId]
  const tabs = (layout.tabs || []).filter(tab => tab.target.connectionId === connectionId)
  const activeTabId = layout.activeTabId && tabs.some(tab => tab.id === layout.activeTabId) ? layout.activeTabId : tabs[0]?.id
  return {
    connectionId,
    ...(workbench?.schema ? { schema: workbench.schema } : {}),
    ...(workbench?.view ? { view: workbench.view as PaneView } : {}),
    queryTabs: tabs,
    ...(activeTabId ? { activeTabId } : {}),
    ...(workbench?.visibleSchemas?.length ? { visibleSchemas: [...workbench.visibleSchemas] } : {}),
    discarded: entries.map(([id]) => id).filter(id => id !== connectionId),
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
    const adopted = this.#adopt(paneId)
    if (adopted) return adopted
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

  /**
   * 旧会话布局一次性导入成遗留页签记录（`adoptedBy: null`）。
   * 全部文件导入成功才删除旧目录；任一文件失败则回滚本次写入并保留原目录。
   * `beforeDelete` 用来先把只存在于旧目录的 AI 文档并进工作区布局。
   *
   * 已知限制：旧文件名是 `sha256(conversationId)` 的前 32 位，无法反推 conversationId，
   * 所以这里**不**为旧数据新建 `conversations/<hash>.json`；旧 AI 文档只并进工作区布局，
   * 再由首次带会话 id 的文档读写一次性转成会话文件（见 ExecutionDocumentService）。
   */
  importLegacy(beforeDelete?: () => void): LegacyImportReport {
    const report: LegacyImportReport = { migrated: 0, skipped: 0, discarded: [], failed: false }
    // 上次启动没被认领的遗留记录不再跨进程保留。
    this.#pruneOrphans()
    const directory = join(this.base, 'conversation-workbenches')
    if (!existsSync(directory)) return report
    let names: string[]
    try { names = readdirSync(directory).filter(name => name.endsWith('.json')) }
    catch { this.storageDegraded = true; report.failed = true; return report }
    const created: string[] = []
    try {
      for (const name of names) {
        const path = join(directory, name)
        const layout = parseConversationLayoutText(readFileSync(path, 'utf8'))
        const picked = pickLegacyLayout(layout)
        if (!picked) { report.skipped += 1; continue }
        const paneId = legacyPaneId(name, picked.connectionId)
        const stamp = statSync(path).mtime.toISOString()
        this.#write(paneId, {
          version: PANE_VERSION,
          paneId,
          connectionId: picked.connectionId,
          ...(picked.schema ? { schema: picked.schema } : {}),
          ...(picked.view ? { view: picked.view } : {}),
          queryTabs: picked.queryTabs,
          ...(picked.activeTabId ? { activeTabId: picked.activeTabId } : {}),
          ...(picked.visibleSchemas ? { visibleSchemas: picked.visibleSchemas } : {}),
          adoptedBy: null,
          updatedAt: stamp,
        }, stamp)
        created.push(paneId)
        report.migrated += 1
        report.discarded.push(...picked.discarded)
      }
      beforeDelete?.()
      rmSync(directory, { recursive: true, force: true })
    } catch {
      for (const paneId of created) {
        try { rmSync(this.path(paneId), { force: true }) } catch { /* 回滚尽力而为，原目录才是这份数据的真相 */ }
        this.#cached.delete(paneId)
      }
      this.storageDegraded = true
      report.migrated = 0
      report.discarded = []
      report.failed = true
    }
    return report
  }

  /** 启动收尾：上一进程残留的未认领遗留记录一律删除，不按时间保留。 */
  #pruneOrphans(): void {
    for (const record of this.#listRecords()) {
      if (!record.paneId.startsWith(LEGACY_PREFIX) || record.adoptedBy != null) continue
      this.#deleteRecord(record.paneId)
    }
  }

  /** 首次挂载认领一条遗留记录：恰好一条直接认领，多条取最新、其余删除，认领只改写不合并。 */
  #adopt(paneId: string): PaneRecord | undefined {
    const orphans = this.#listRecords()
      .filter(record => record.paneId.startsWith(LEGACY_PREFIX) && record.adoptedBy == null)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt) || left.paneId.localeCompare(right.paneId))
    if (!orphans.length) return undefined
    const [winner, ...rest] = orphans
    const adopted = this.#write(paneId, { ...winner, paneId, adoptedBy: paneId, updatedAt: new Date().toISOString() })
    this.#deleteRecord(winner.paneId)
    for (const loser of rest) this.#deleteRecord(loser.paneId)
    return adopted
  }

  /** 重开：同一 paneId 再次挂载就是新页签，清掉墓碑允许新建空记录。 */
  #reopen(paneId: string): void {
    if (!this.#closed.delete(paneId)) return
    this.#persistClosed()
  }

  #write(paneId: string, record: PaneRecord, stamp?: string): PaneRecord {
    const next = { ...record, updatedAt: stamp ?? new Date().toISOString() }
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

  /** 全部页签记录（跳过损坏文件），用于遗留记录认领与启动收尾。 */
  #listRecords(): PaneRecord[] {
    let names: string[]
    try { names = readdirSync(this.root).filter(name => name.endsWith('.json')) } catch { return [] }
    const records: PaneRecord[] = []
    for (const name of names) {
      try {
        const raw = JSON.parse(readFileSync(join(this.root, name), 'utf8')) as Record<string, unknown>
        const paneId = normalizePaneId(raw.paneId)
        if (paneId) records.push(sanitizePaneRecord(raw, paneId))
      } catch { /* 单条损坏不影响其它记录 */ }
    }
    return records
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
