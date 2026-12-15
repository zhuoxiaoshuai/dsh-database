import { existsSync, copyFileSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { sanitizeConnectionWorkbench, type ConnectionWorkbench, type SharedQuery } from '../shared/workbench.ts'
import { migrateLegacyWorkbenchTabs, sanitizeWorkbenchTabs, type PersistedWorkbenchTab } from '../shared/workbench-tabs.ts'
import { atomicWriteFileSync, writeJsonFile } from './json-file.ts'
import { redisCommandTextMayContainCredential } from '../shared/redis-command.ts'

export type ConversationLayout = {
  workbenches: Record<string, ConnectionWorkbench>
  /** 工作台级查询页签：与连接无关，每项自带目标连接与库。 */
  tabs?: PersistedWorkbenchTab[]
  activeTabId?: string | null
  /** Undefined means legacy layout; null records an explicitly empty selection. */
  lastActiveId?: string | null
}

/** 页签已提到工作区级：连接 workbench 里不再保留这两项，避免两套状态并存。 */
function stripLegacyTabs(workbench: ConnectionWorkbench): ConnectionWorkbench {
  const { queryTabs: _tabs, activeTabId: _active, ...rest } = workbench
  return rest
}

export function sanitizeConversationWorkbench(value: unknown): ConnectionWorkbench {
  const saved = sanitizeConnectionWorkbench(value)
  const { templates: _templates, ...rest } = saved
  if (rest.aiDocument) delete rest.sharedQuery
  return rest
}

/**
 * 只处理旧 SharedQuery 的会话字段；权威 ExecutionDocument 原样保留控制权。
 */
function resetSessionScopedFields(query: SharedQuery | undefined): SharedQuery | undefined {
  if (!query) return query
  return { ...query, controller: 'ai' }
}

function diskDocument(value: ConnectionWorkbench['aiDocument']): ConnectionWorkbench['aiDocument'] {
  if (!value) return value
  const text = value.sourceId === 'redis' && redisCommandTextMayContainCredential(value.text) ? '' : value.text
  return { ...value, text }
}

/**
 * 解析一份会话布局文本（v1/v2/v3）。页签 store 的旧数据迁移也走这里，
 * 保证「读工作区」与「导入遗留页签」对同一份旧文件的理解一致。
 */
export function parseConversationLayoutText(text: string): ConversationLayout {
  const parsed = JSON.parse(text) as { version?: number; workbenches?: unknown; tabs?: unknown; activeTabId?: unknown; lastActiveId?: unknown }
  if (parsed.version !== 1 && parsed.version !== 2 && parsed.version !== 3) throw new Error('Unsupported conversation workbench layout.')
  const workbenches: Record<string, ConnectionWorkbench> = {}
  if (parsed.workbenches && typeof parsed.workbenches === 'object' && !Array.isArray(parsed.workbenches)) {
    for (const [id, value] of Object.entries(parsed.workbenches as Record<string, unknown>)) {
      if (typeof id !== 'string' || !id || id.length > 160) continue
      try {
        const sanitized = sanitizeConversationWorkbench(value)
        workbenches[id] = { ...sanitized, sharedQuery: resetSessionScopedFields(sanitized.sharedQuery), ...(sanitized.aiDocument ? { aiDocument: diskDocument(sanitized.aiDocument) } : {}) }
      } catch { /* skip one broken tab */ }
    }
  }
  const lastActiveId = Object.hasOwn(parsed, 'lastActiveId') && typeof parsed.lastActiveId === 'string' ? parsed.lastActiveId.slice(0, 160) : null
  // v1/v2：页签还挂在各自连接下，一次性提到工作区级，目标取原连接与该连接保存时的库。
  const layout: ConversationLayout = parsed.version === 3
    ? { workbenches: Object.fromEntries(Object.entries(workbenches).map(([id, workbench]) => [id, stripLegacyTabs(workbench)])) }
    : migrateLegacyWorkbenchTabs(workbenches, lastActiveId)
  if (parsed.version === 3) {
    const tabs = sanitizeWorkbenchTabs(parsed.tabs)
    if (tabs.length) layout.tabs = tabs
    const activeTabId = typeof parsed.activeTabId === 'string' && tabs.some(tab => tab.id === parsed.activeTabId) ? parsed.activeTabId : null
    if (activeTabId) layout.activeTabId = activeTabId
  }
  // 未记录时保持 undefined，交给 ConnectionService 按当前连接回填。
  if (parsed.lastActiveId !== undefined) layout.lastActiveId = lastActiveId
  return layout
}

/** 工作区只有一份布局；旧的会话布局文件只作一次性迁移输入。
 *  会话 AI 文档自 S-I10 起搬进 `conversations/<hash>.json`（见 conversation-ai-store.ts）：
 *  这里的 `workbenches[id].aiDocument` 只剩过渡作用，首次带会话 id 的读写会把它迁走并清空。 */
export class ConversationWorkbenchStore {
  private readonly root: string
  #cached?: ConversationLayout
  storageDegraded = false
  constructor(root: string) {
    this.root = root
  }

  private get workspacePath(): string {
    return join(this.root, 'workspace-workbench.json')
  }

  /**
   * 幂等迁移：工作区文件已存在时绝不覆盖；不存在时取最近修改且能通过完整校验的会话布局复制过来。
   * 复制失败时退回直接读原文件，保证草稿可见且原文件不被删除。
   */
  private resolveReadPath(): string {
    const target = this.workspacePath
    if (existsSync(target)) return target
    const source = this.latestConversationFile()
    if (!source) return target
    try {
      const text = readFileSync(source, 'utf8')
      this.parseLayoutText(text)
      atomicWriteFileSync(target, text)
      return target
    } catch {
      this.storageDegraded = true
      return source
    }
  }

  private latestConversationFile(): string | undefined {
    const directory = join(this.root, 'conversation-workbenches')
    if (!existsSync(directory)) return undefined
    const candidates: Array<{ path: string; time: number }> = []
    try {
      for (const name of readdirSync(directory)) {
        if (!name.endsWith('.json')) continue
        const path = join(directory, name)
        const stat = statSync(path)
        if (!stat.isFile()) continue
        candidates.push({ path, time: stat.mtimeMs })
      }
    } catch {
      this.storageDegraded = true
      return undefined
    }
    candidates.sort((left, right) => right.time - left.time || left.path.localeCompare(right.path))
    for (const candidate of candidates) {
      try {
        const text = readFileSync(candidate.path, 'utf8')
        if (Buffer.byteLength(text, 'utf8') > 16 * 1024 * 1024) continue
        this.parseLayoutText(text)
        return candidate.path
      } catch { /* a newer corrupt candidate must not hide an older valid draft */ }
    }
    return undefined
  }

  private parseLayoutText(text: string): ConversationLayout {
    return parseConversationLayoutText(text)
  }

  load(): ConversationLayout {
    if (this.#cached) return structuredClone(this.#cached)
    const path = this.resolveReadPath()
    if (!existsSync(path)) {
      const empty: ConversationLayout = { workbenches: {} }
      this.#cached = empty
      return structuredClone(empty)
    }
    try {
      const text = readFileSync(path, 'utf8')
      if (Buffer.byteLength(text, 'utf8') > 16 * 1024 * 1024) throw new Error('Conversation workbench layout is too large.')
      if (path === this.workspacePath && !existsSync(`${path}.v1.bak`)) {
        try { const previous = JSON.parse(text); if (previous.version === 1) copyFileSync(path, `${path}.v1.bak`) } catch { /* backup is best effort */ }
      }
      const layout = this.parseLayoutText(text)
      this.#cached = layout
      return structuredClone(layout)
    } catch {
      this.storageDegraded = true
      if (!existsSync(`${path}.corrupt.bak`)) copyFileSync(path, `${path}.corrupt.bak`)
      const empty: ConversationLayout = { workbenches: {} }
      this.#cached = empty
      return structuredClone(empty)
    }
  }

  /** 只读最近激活连接，不克隆整份 workbench；没有缓存时先加载一次。 */
  peekLastActiveId(): string | undefined {
    if (!this.#cached) this.load()
    return this.#cached?.lastActiveId ?? undefined
  }

  save(layout: ConversationLayout, knownIds: Set<string>): void {
    const path = this.workspacePath
    const workbenches: Record<string, ConnectionWorkbench> = {}
    for (const [id, value] of Object.entries(layout.workbenches)) {
      if (!knownIds.has(id)) continue
      const sanitized = sanitizeConversationWorkbench(value)
      workbenches[id] = stripLegacyTabs({ ...sanitized, sharedQuery: resetSessionScopedFields(sanitized.sharedQuery), ...(sanitized.aiDocument ? { aiDocument: diskDocument(sanitized.aiDocument) } : {}) })
    }
    // 页签与连接隔离：删掉连接不清页签，指向已删除连接的页签保留给用户复制或另存。
    const tabs = sanitizeWorkbenchTabs(layout.tabs)
    const activeTabId = typeof layout.activeTabId === 'string' && tabs.some(tab => tab.id === layout.activeTabId) ? layout.activeTabId : null
    // 过渡投影：单一真相是顶层 tabs，这里按目标连接反写一份，保证尚未切到新读取路径的客户端仍能看到页签。
    for (const [id, workbench] of Object.entries(workbenches)) {
      const owned = tabs.filter(tab => tab.target.connectionId === id)
      if (!owned.length) continue
      workbenches[id] = {
        ...workbench,
        queryTabs: owned.map(tab => ({ id: tab.id, name: tab.name, sql: tab.sql, ...(tab.binding ? { binding: tab.binding } : {}) })),
        ...(activeTabId && owned.some(tab => tab.id === activeTabId) ? { activeTabId } : {}),
      }
    }
    this.#backupVersion(path, 1)
    this.#backupVersion(path, 2)
    const lastActiveId = layout.lastActiveId && knownIds.has(layout.lastActiveId) ? layout.lastActiveId : null
    try {
      writeJsonFile(path, { version: 3, workbenches, ...(tabs.length ? { tabs } : {}), ...(activeTabId ? { activeTabId } : {}), ...(layout.lastActiveId !== undefined ? { lastActiveId } : {}) })
      this.storageDegraded = false
    }
    catch (error) { this.storageDegraded = true; throw error }
    // 内存缓存保留调用方的真实状态（会话字段不在这里改写）；写盘的是上面清洗后的副本。
    this.#cached = structuredClone({ ...layout, tabs, activeTabId })
  }

  /** 升级前留一份原文件：回滚只需把它放回原位。 */
  #backupVersion(path: string, version: number): void {
    const backup = `${path}.v${version}.bak`
    if (!existsSync(path) || existsSync(backup)) return
    try {
      const previous = JSON.parse(readFileSync(path, 'utf8')) as { version?: number }
      if (previous.version === version) copyFileSync(path, backup)
    } catch { if (!existsSync(`${path}.corrupt.bak`)) copyFileSync(path, `${path}.corrupt.bak`) }
  }
}
