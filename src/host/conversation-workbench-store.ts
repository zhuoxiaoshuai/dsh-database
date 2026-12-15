import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { sanitizeConnectionWorkbench, type ConnectionWorkbench, type SharedQuery } from '../shared/workbench.ts'
import { migrateLegacyWorkbenchTabs, sanitizeWorkbenchTabs, type PersistedWorkbenchTab } from '../shared/workbench-tabs.ts'
import { atomicWriteFileSync, writeJsonFile } from './json-file.ts'
import { redisCommandTextMayContainCredential } from '../shared/redis-command.ts'
import { sanitizeExecutionDocument, type ExecutionDocument } from '../shared/execution-document.ts'
import { isDataSourceId } from '../shared/data-sources/registry.ts'
import { DEFAULT_PANE_ID } from './workspace-context.ts'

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

/** 页签记录允许出现的 workbench 字段；AI 文档与会话归属一律不在其中。 */
const PANE_WORKBENCH_FIELDS = ['schema', 'view', 'queryTabs', 'activeTabId', 'templates', 'history', 'visibleSchemas', 'sharedQuery'] as const
const PANE_FILE_FIELDS = ['version', 'workbenches', 'tabs', 'activeTabId', 'lastActiveId'] as const
const CONVERSATION_FILE_FIELDS = ['version', 'documents', 'aiConnectionId'] as const
const MAX_LAYOUT_BYTES = 16 * 1024 * 1024
const PANE_VERSION = 1
const CONVERSATION_VERSION = 1
/**
 * 没有会话时（窗口预览、宿主未注入会话）AI 文档仍要有归属，不能留在页签记录里。
 * 用一个固定桶承接，等价于旧版的全局 AI 文档；有会话时按 conversationId 分开。
 */
const ANONYMOUS_CONVERSATION = 'no-conversation'

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

/** 任何层级出现会话身份都拒绝：页签记录只认 paneId。 */
function forbiddenKey(value: unknown, path = ''): string | undefined {
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const found = forbiddenKey(value[index], `${path}[${index}]`)
      if (found) return found
    }
    return undefined
  }
  if (!value || typeof value !== 'object') return undefined
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const here = path ? `${path}.${key}` : key
    if (key === 'conversationId' || key === 'sessionId') return here
    const found = forbiddenKey(child, here)
    if (found) return found
  }
  return undefined
}

function pickFields<T extends object>(value: T, fields: readonly string[]): Record<string, unknown> {
  const picked: Record<string, unknown> = {}
  for (const field of fields) {
    if (Object.hasOwn(value, field)) picked[field] = (value as Record<string, unknown>)[field]
  }
  return picked
}

/** 页签落盘前的 workbench 裁剪：只保留白名单字段，AI 文档留在会话文件。 */
function paneWorkbench(value: unknown): ConnectionWorkbench {
  const sanitized = sanitizeConversationWorkbench(value)
  const { aiDocument: _document, ...rest } = sanitized
  if (sanitized.aiDocument) delete rest.sharedQuery
  return pickFields(rest, PANE_WORKBENCH_FIELDS) as ConnectionWorkbench
}

function documentOf(value: ConnectionWorkbench): ConnectionWorkbench['aiDocument'] {
  return value.aiDocument ? diskDocument(value.aiDocument) : undefined
}

function parsePaneWorkbench(value: unknown): ConnectionWorkbench | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  if (forbiddenKey(value)) throw new Error('页签记录不允许包含会话身份。')
  const picked = pickFields(value as Record<string, unknown>, PANE_WORKBENCH_FIELDS)
  const sanitized = sanitizeConversationWorkbench(picked)
  const { aiDocument: _document, ...rest } = sanitized
  return rest
}

type PaneFile = {
  version: number
  workbenches: Record<string, ConnectionWorkbench>
  tabs?: PersistedWorkbenchTab[]
  activeTabId?: string
  lastActiveId?: string | null
}

function parsePaneText(text: string): PaneFile {
  const parsed = JSON.parse(text) as Record<string, unknown>
  if (forbiddenKey(parsed)) throw new Error('页签记录不允许包含会话身份。')
  if (parsed.version !== PANE_VERSION) throw new Error('不支持的页签记录版本。')
  const raw = pickFields(parsed, PANE_FILE_FIELDS)
  const workbenches: Record<string, ConnectionWorkbench> = {}
  if (raw.workbenches && typeof raw.workbenches === 'object' && !Array.isArray(raw.workbenches)) {
    for (const [id, value] of Object.entries(raw.workbenches as Record<string, unknown>)) {
      if (typeof id !== 'string' || !id || id.length > 160) continue
      const workbench = parsePaneWorkbench(value)
      if (workbench) workbenches[id] = workbench
    }
  }
  const tabs = sanitizeWorkbenchTabs(raw.tabs)
  const activeTabId = typeof raw.activeTabId === 'string' && tabs.some(tab => tab.id === raw.activeTabId) ? raw.activeTabId : undefined
  const lastActiveId = Object.hasOwn(raw, 'lastActiveId') && (typeof raw.lastActiveId === 'string' || raw.lastActiveId === null)
    ? raw.lastActiveId as string | null
    : undefined
  return { version: PANE_VERSION, workbenches, ...(tabs.length ? { tabs } : {}), ...(activeTabId ? { activeTabId } : {}), ...(lastActiveId !== undefined ? { lastActiveId } : {}) }
}

type ConversationFile = { version: number; documents: Record<string, ExecutionDocument>; aiConnectionId?: string }

function parseConversationText(text: string): ConversationFile {
  const parsed = JSON.parse(text) as Record<string, unknown>
  if (parsed.version !== CONVERSATION_VERSION) throw new Error('不支持的会话记录版本。')
  const raw = pickFields(parsed, CONVERSATION_FILE_FIELDS)
  const documents: Record<string, ExecutionDocument> = {}
  if (raw.documents && typeof raw.documents === 'object' && !Array.isArray(raw.documents)) {
    for (const [id, value] of Object.entries(raw.documents as Record<string, unknown>)) {
      if (typeof id !== 'string' || !id || id.length > 160) continue
      const document = value && typeof value === 'object' ? value as ExecutionDocument : undefined
      if (!document || !isDataSourceId(document.sourceId) || typeof document.text !== 'string') continue
      try { documents[id] = sanitizeExecutionDocument(document, document.sourceId) } catch { /* 单条损坏不影响其它文档 */ }
    }
  }
  const aiConnectionId = typeof raw.aiConnectionId === 'string' && raw.aiConnectionId.trim() ? raw.aiConnectionId.trim().slice(0, 160) : undefined
  return { version: CONVERSATION_VERSION, documents, ...(aiConnectionId ? { aiConnectionId } : {}) }
}

/** 旧布局解析：v1/v2 的 queryTabs 提到工作区级，v3 直接读顶层 tabs。 */
function parseLegacyLayoutText(text: string): ConversationLayout {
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
  const layout: ConversationLayout = parsed.version === 3
    ? { workbenches: Object.fromEntries(Object.entries(workbenches).map(([id, workbench]) => [id, stripLegacyTabs(workbench)])) }
    : migrateLegacyWorkbenchTabs(workbenches, lastActiveId)
  if (parsed.version === 3) {
    const tabs = sanitizeWorkbenchTabs(parsed.tabs)
    if (tabs.length) layout.tabs = tabs
    const activeTabId = typeof parsed.activeTabId === 'string' && tabs.some(tab => tab.id === parsed.activeTabId) ? parsed.activeTabId : null
    if (activeTabId) layout.activeTabId = activeTabId
  }
  if (parsed.lastActiveId !== undefined) layout.lastActiveId = lastActiveId
  return layout
}

/**
 * 工作台状态按页签隔离：
 * - `panes/<sha256(paneId)>.json` 只放布局、schema、queryTabs、草稿与可见库过滤，出现会话身份直接拒绝；
 * - `conversations/<sha256(conversationId)>.json` 只放 AI 文档与 AI 默认连接指针；
 * - 会话删除只删会话文件，页签文件与连接定义不动。
 */
export class ConversationWorkbenchStore {
  private readonly root: string
  #panes = new Map<string, ConversationLayout>()
  #conversations = new Map<string, ConversationFile>()
  #closedPanes = new Set<string>()
  storageDegraded = false
  constructor(root: string) {
    this.root = root
  }

  private get panesDirectory(): string { return join(this.root, 'panes') }
  private get conversationsDirectory(): string { return join(this.root, 'conversations') }
  private get legacyWorkspacePath(): string { return join(this.root, 'workspace-workbench.json') }
  private get legacyConversationDirectory(): string { return join(this.root, 'conversation-workbenches') }

  private panePath(paneId: string): string { return join(this.panesDirectory, `${sha256(paneId)}.json`) }
  private conversationPath(conversationId: string): string { return join(this.conversationsDirectory, `${sha256(conversationId)}.json`) }

  paneFileExists(paneId: string): boolean { return existsSync(this.panePath(paneId || DEFAULT_PANE_ID)) }

  /**
   * 读页签布局。页签文件不存在时尝试一次性导入旧全局布局；
   * 旧布局只有在页签文件与会话文件都写成功后才删除，失败时保留旧文件并降级。
   */
  load(paneId: string = DEFAULT_PANE_ID, conversationId = ''): ConversationLayout {
    const pane = paneId || DEFAULT_PANE_ID
    const cached = this.#panes.get(pane)
    if (cached) return structuredClone(this.#mergeDocuments(cached, conversationId))
    const path = this.panePath(pane)
    if (existsSync(path)) {
      let file: PaneFile
      try {
        file = parsePaneText(this.#readText(path))
      } catch {
        this.storageDegraded = true
        this.#backupCorrupt(path)
        file = { version: PANE_VERSION, workbenches: {} }
      }
      // 页签文件可能是早期版本先建的空壳；旧全局布局还在时仍按迁移处理。
      if (!Object.keys(file.workbenches).length && !file.tabs?.length) {
        const imported = this.#importLegacy(pane, conversationId)
        if (imported) file = {
          version: PANE_VERSION,
          workbenches: imported.workbenches,
          ...(imported.tabs?.length ? { tabs: imported.tabs } : {}),
          ...(imported.activeTabId ? { activeTabId: imported.activeTabId } : {}),
          ...(imported.lastActiveId !== undefined ? { lastActiveId: imported.lastActiveId } : {}),
        }
      }
      this.#panes.set(pane, file)
      return structuredClone(this.#mergeDocuments(file, conversationId))
    }
    const imported = this.#importLegacy(pane, conversationId)
    if (imported) {
      this.#panes.set(pane, imported)
      return structuredClone(this.#mergeDocuments(imported, conversationId))
    }
    const empty: ConversationLayout = { workbenches: {} }
    this.#panes.set(pane, empty)
    return structuredClone(empty)
  }

  /** 只读最近激活连接指针：AI 上下文读会话指针，其余读当前页签。 */
  peekLastActiveId(paneId: string = DEFAULT_PANE_ID, conversationId = ''): string | undefined {
    if (conversationId) {
      const conversation = this.#loadConversation(conversationId)
      if (conversation?.aiConnectionId) return conversation.aiConnectionId
    }
    if (!this.#panes.has(paneId)) this.load(paneId, conversationId)
    return this.#panes.get(paneId)?.lastActiveId ?? undefined
  }

  save(layout: ConversationLayout, knownIds: Set<string>, paneId: string = DEFAULT_PANE_ID, conversationId = ''): void {
    const pane = paneId || DEFAULT_PANE_ID
    const paneHash = sha256(pane)
    if (this.#closedPanes.has(paneHash)) throw new Error('页签记录不存在，请重新打开页签。')
    const workbenches: Record<string, ConnectionWorkbench> = {}
    const documents: Record<string, ExecutionDocument> = {}
    for (const [id, value] of Object.entries(layout.workbenches)) {
      if (!knownIds.has(id)) continue
      const found = forbiddenKey(value)
      if (found) throw new Error(`页签记录不允许包含会话身份（${found}）。`)
      const source = sanitizeConversationWorkbench(value)
      const foundAfter = forbiddenKey(source)
      if (foundAfter) throw new Error(`页签记录不允许包含会话身份（${foundAfter}）。`)
      workbenches[id] = paneWorkbench({ ...source, sharedQuery: resetSessionScopedFields(source.sharedQuery) })
      if (source.aiDocument) documents[id] = source.aiDocument
    }
    const tabs = sanitizeWorkbenchTabs(layout.tabs)
    const activeTabId = typeof layout.activeTabId === 'string' && tabs.some(tab => tab.id === layout.activeTabId) ? layout.activeTabId : null
    const lastActiveId = layout.lastActiveId && knownIds.has(layout.lastActiveId) ? layout.lastActiveId : null
    const paneFile: PaneFile = {
      version: PANE_VERSION,
      workbenches,
      ...(tabs.length ? { tabs } : {}),
      ...(activeTabId ? { activeTabId } : {}),
      ...(layout.lastActiveId !== undefined ? { lastActiveId } : {}),
    }
    const existingConversation = this.#loadConversation(conversationId || ANONYMOUS_CONVERSATION)
    const mergedDocuments: Record<string, ExecutionDocument> = {}
    for (const [id, document] of Object.entries(existingConversation?.documents || {})) if (knownIds.has(id)) mergedDocuments[id] = document
    Object.assign(mergedDocuments, documents)
    // 磁盘副本按凭据规则清洗，内存缓存保留调用方的真实文档。
    const diskDocuments: Record<string, ExecutionDocument> = {}
    for (const [id, document] of Object.entries(mergedDocuments)) {
      const disk = documentOf({ aiDocument: document })
      if (disk) diskDocuments[id] = disk
    }
    const conversationKey = conversationId || ANONYMOUS_CONVERSATION
    const previousPaneExists = existsSync(this.panePath(pane))
    try {
      this.#writeConversation(conversationKey, { version: CONVERSATION_VERSION, documents: diskDocuments, ...(existingConversation?.aiConnectionId ? { aiConnectionId: existingConversation.aiConnectionId } : {}) })
      this.#writePane(pane, paneFile)
      this.storageDegraded = false
    } catch (error) {
      // 不让一次失败留下「会话文件已写、页签文件没写」的半迁移。
      if (!previousPaneExists && !existsSync(this.panePath(pane))) {
        try { rmSync(this.conversationPath(conversationKey), { force: true }) } catch { /* 保留错误本体 */ }
        this.#conversations.delete(conversationKey)
      }
      this.storageDegraded = true
      throw error
    }
    this.#panes.set(pane, structuredClone({ ...layout, workbenches, tabs, ...(activeTabId ? { activeTabId } : {}), ...(lastActiveId !== undefined ? { lastActiveId } : {}) }))
    this.#conversations.set(conversationKey, { version: CONVERSATION_VERSION, documents: mergedDocuments, ...(existingConversation?.aiConnectionId ? { aiConnectionId: existingConversation.aiConnectionId } : {}) })
  }

  /** 关闭页签：删除落盘文件并留墓碑，晚到的保存按记录不存在拒绝，不会重建。 */
  destroyPane(paneId: string): void {
    const pane = paneId || DEFAULT_PANE_ID
    const hash = sha256(pane)
    this.#closedPanes.add(hash)
    this.#panes.delete(pane)
    rmSync(this.panePath(pane), { force: true })
  }

  /** 删除会话只清 AI 数据；页签文件与连接定义保持原样。 */
  releaseConversation(conversationId: string): void {
    if (!conversationId) return
    this.#conversations.delete(conversationId)
    rmSync(this.conversationPath(conversationId), { force: true })
  }

  /** AI 默认连接指针跟着会话走；连接不随会话销毁。 */
  setAiConnection(conversationId: string, connectionId: string): void {
    if (!conversationId || !connectionId) return
    const previous = this.#loadConversation(conversationId) || { version: CONVERSATION_VERSION, documents: {} }
    this.#writeConversation(conversationId, { ...previous, aiConnectionId: connectionId })
    this.#conversations.set(conversationId, { ...previous, aiConnectionId: connectionId })
  }

  #writePane(paneId: string, file: PaneFile): void {
    writeJsonFile(this.panePath(paneId), file)
  }

  #writeConversation(conversationId: string, file: ConversationFile): void {
    writeJsonFile(this.conversationPath(conversationId), file)
  }

  #readText(path: string): string {
    if (statSync(path).size > MAX_LAYOUT_BYTES) throw new Error('工作台布局超过安全读取上限。')
    return readFileSync(path, 'utf8')
  }

  #backupCorrupt(path: string): void {
    try {
      if (!existsSync(`${path}.corrupt.bak`)) atomicWriteFileSync(`${path}.corrupt.bak`, readFileSync(path, 'utf8'))
    } catch { /* 备份失败不阻断降级读取 */ }
  }

  #loadConversation(conversationId: string): ConversationFile | undefined {
    if (!conversationId) return undefined
    const cached = this.#conversations.get(conversationId)
    if (cached) return cached
    const path = this.conversationPath(conversationId)
    if (!existsSync(path)) return undefined
    try {
      const file = parseConversationText(this.#readText(path))
      this.#conversations.set(conversationId, file)
      return file
    } catch {
      this.storageDegraded = true
      this.#backupCorrupt(path)
      return undefined
    }
  }

  /** 把会话文件里的 AI 文档合并进页签布局，供读模型投影；不改变页签落盘内容。 */
  #mergeDocuments(layout: ConversationLayout, conversationId: string): ConversationLayout {
    const conversation = this.#loadConversation(conversationId || ANONYMOUS_CONVERSATION)
    if (!conversation) return layout
    const merged: ConversationLayout = { ...layout, workbenches: { ...layout.workbenches } }
    for (const [id, document] of Object.entries(conversation.documents)) {
      merged.workbenches[id] = { ...(merged.workbenches[id] || {}), aiDocument: document }
    }
    return merged
  }

  /**
   * 一次性导入旧布局：`workbenches[connectionId]` 按字段拆分到页签文件，
   * AI 文档进会话文件。两份文件都写成功后删除旧文件/旧目录，失败保留旧数据。
   */
  #importLegacy(paneId: string, conversationId: string): ConversationLayout | undefined {
    const candidates: Array<{ path: string; directory?: string }> = []
    if (existsSync(this.legacyWorkspacePath)) candidates.push({ path: this.legacyWorkspacePath })
    if (existsSync(this.legacyConversationDirectory)) {
      for (const candidate of this.#legacyConversationFiles()) candidates.push({ path: candidate, directory: this.legacyConversationDirectory })
    }
    for (const candidate of candidates) {
      let layout: ConversationLayout
      try {
        layout = parseLegacyLayoutText(readFileSync(candidate.path, 'utf8'))
      } catch {
        this.storageDegraded = true
        this.#backupCorrupt(candidate.path)
        continue
      }
      try {
        this.#persistImported(paneId, conversationId, layout)
      } catch {
        // 写失败：旧文件保留，本次以内存布局继续可用，下一次 load 仍会重试迁移。
        this.storageDegraded = true
        return layout
      }
      try {
        rmSync(candidate.path, { force: true })
        rmSync(`${candidate.path}.v1.bak`, { force: true })
        rmSync(`${candidate.path}.v2.bak`, { force: true })
        rmSync(`${candidate.path}.v3.bak`, { force: true })
        if (candidate.directory) rmSync(candidate.directory, { recursive: true, force: true })
      } catch { /* 数据已导入，旧文件删不掉不影响读 */ }
      return layout
    }
    return undefined
  }

  #legacyConversationFiles(): string[] {
    const directory = this.legacyConversationDirectory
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
      return []
    }
    candidates.sort((left, right) => right.time - left.time || left.path.localeCompare(right.path))
    return candidates.map(candidate => candidate.path)
  }

  #persistImported(paneId: string, conversationId: string, layout: ConversationLayout): void {
    const workbenches: Record<string, ConnectionWorkbench> = {}
    const documents: Record<string, ExecutionDocument> = {}
    for (const [id, value] of Object.entries(layout.workbenches)) {
      const source = sanitizeConversationWorkbench(value)
      workbenches[id] = paneWorkbench(source)
      const document = documentOf(source)
      if (document) documents[id] = document
    }
    const tabs = sanitizeWorkbenchTabs(layout.tabs)
    const activeTabId = typeof layout.activeTabId === 'string' && tabs.some(tab => tab.id === layout.activeTabId) ? layout.activeTabId : null
    const conversationExisted = existsSync(this.conversationPath(conversationId || ANONYMOUS_CONVERSATION))
    if (Object.keys(documents).length) {
      const conversationKey = conversationId || ANONYMOUS_CONVERSATION
      this.#writeConversation(conversationKey, { version: CONVERSATION_VERSION, documents })
      this.#conversations.set(conversationKey, { version: CONVERSATION_VERSION, documents })
    }
    try {
      this.#writePane(paneId, { version: PANE_VERSION, workbenches, ...(tabs.length ? { tabs } : {}), ...(activeTabId ? { activeTabId } : {}), ...(layout.lastActiveId !== undefined ? { lastActiveId: layout.lastActiveId } : {}) })
    } catch (error) {
      // 旧布局迁移要么页签文件与会话文件都写入，要么旧数据原样保留。
      if (!conversationExisted) {
        const conversationKey = conversationId || ANONYMOUS_CONVERSATION
        try { rmSync(this.conversationPath(conversationKey), { force: true }) } catch { /* 保留原始错误 */ }
        this.#conversations.delete(conversationKey)
      }
      throw error
    }
    this.#panes.set(paneId, structuredClone({ ...layout, workbenches }))
  }
}
