import type { Connection, ConnectionFolder, ConnectionStateReceipt, ConnectionWorkbench, DatabaseWorkspaceSnapshot } from '../shared/workbench.ts'
import { coerceVisibleSchemas } from '../shared/workbench.ts'
import type { ExecutionRecord } from '../shared/execution.ts'
import type { ExecutionDocument } from '../shared/execution-document.ts'
import { toConnectionRef, type ConnectionRef } from './connection-view.ts'
import { publicConnection, type StoredDatabaseConnection } from './saved-connections.ts'
import type { ConversationLayout } from './conversation-workbench-store.ts'
import type { ExecutionStore } from './execution-store.ts'
import { sanitizeWorkbenchTabs, type PersistedWorkbenchTab } from '../shared/workbench-tabs.ts'
import { sanitizeConversationWorkbench } from './conversation-workbench-store.ts'
import type { PaneRecord, PaneStore } from './pane-store.ts'

export interface ConnectionWorkspaceHost {
  /** L3 页签记录：布局只按 paneId 存取。 */
  panes?: PaneStore
  closed(): boolean
  ensure(): Map<string, StoredDatabaseConnection>
  layout(rows: Map<string, StoredDatabaseConnection>): ConversationLayout
  bump(): void
  entry(id: string): { connection: { generation?: string } } | undefined
  liveConnection(id: string): Connection | undefined
  project(row: StoredDatabaseConnection, layout: ConversationLayout, records: readonly ExecutionRecord[], includeSharedQuerySql?: boolean): Connection
  executions?: ExecutionStore
  conversations: { save(layout: ConversationLayout, ids: Set<string>): void; peekLastActiveId?(): string | undefined }
  /** L2 会话文档（只读）：快照按 conversationId 回填 aiDocument，不回写工作区布局。 */
  conversationDocument?(conversationId: string): ExecutionDocument | undefined
  /** L2 会话文档的页签水位（只读）：判断「本会话最后一次写入是否仍是当前版本」。 */
  conversationPaneSeen?(conversationId: string): Record<string, { seenRevision: number; lastWriteRevision: number }> | undefined
  folders: ConnectionFolder[]
  passwordStorage: boolean
  revision: number
  structureRevision: number
  getLastActiveId(): string | undefined
  commit(rows: Map<string, StoredDatabaseConnection>, folders?: ConnectionFolder[], structural?: boolean): void
}

/** 工作区读模型与布局写入：只投影，不触碰连接载体。 */
export class ConnectionWorkspaceProjection {
  readonly host: ConnectionWorkspaceHost
  constructor(host: ConnectionWorkspaceHost) { this.host = host }

  list(): Connection[] {
    if (this.host.closed()) throw new Error('插件已关闭。')
    const rows = this.host.ensure()
    const layout = this.host.layout(rows)
    const byConnection = this.host.executions?.recordsByConnection() || new Map()
    return [...rows.values()].map(row => this.host.project(row, layout, byConnection.get(row.id) || [], false))
  }

  refs(): ConnectionRef[] {
    if (this.host.closed()) throw new Error('插件已关闭。')
    const rows = this.host.ensure()
    const lastActiveId = this.host.conversations.peekLastActiveId?.() ?? this.host.getLastActiveId()
    return [...rows.values()].map(row => toConnectionRef(row, this.host.liveConnection(row.id), row.id === lastActiveId))
  }

  snapshot(includeSharedQuery = true, paneId?: string, conversationId?: string): DatabaseWorkspaceSnapshot {
    if (this.host.closed()) throw new Error('插件已关闭。')
    const rows = this.host.ensure()
    const layout = this.host.layout(rows)
    const pane = this.#pane(paneId)
    const byConnection = this.host.executions?.recordsByConnection() || new Map()
    // 带会话 id 时 aiDocument 只来自该会话文件：工作区里的副本不回填，也不触发迁移。
    const scopedDocument = conversationId ? this.host.conversationDocument?.(conversationId) : undefined
    const connections = [...rows.values()].map(row =>
      withScopedDocument(withPaneWorkbench(this.host.project(row, layout, byConnection.get(row.id) || [], includeSharedQuery), pane), conversationId !== undefined, scopedDocument))
    return {
      connections,
      ...(this.host.folders.length ? { folders: this.host.folders.map(folder => ({ ...folder })) } : {}),
      // 布局来源跟着调用方走：带 paneId 读页签记录，不带（AI / 旧客户端）读遗留工作区布局。
      lastActiveId: pane
        ? (pane.connectionId && rows.has(pane.connectionId) ? pane.connectionId : undefined)
        : (layout.lastActiveId && rows.has(layout.lastActiveId) ? layout.lastActiveId : undefined),
      ...(pane ? (pane.queryTabs.length ? { tabs: pane.queryTabs } : {}) : (layout.tabs?.length ? { tabs: layout.tabs } : {})),
      ...(pane ? (pane.activeTabId ? { activeTabId: pane.activeTabId } : {}) : (layout.activeTabId ? { activeTabId: layout.activeTabId } : {})),
      ...(pane ? { pane: paneSummary(pane, layout, scopedDocument, conversationId ? this.host.conversationPaneSeen?.(conversationId) : undefined) } : {}),
      passwordStorage: this.host.passwordStorage,
      revision: this.host.revision,
      structureRevision: this.host.structureRevision,
    }
  }

  state(id: string, paneId?: string): ConnectionStateReceipt {
    if (this.host.closed()) throw new Error('插件已关闭。')
    const rows = this.host.ensure()
    const row = rows.get(id)
    const connection = row ? withPaneWorkbench(this.host.project(row, this.host.layout(rows), this.host.executions?.recordsFor(id) || []), this.#paneRead(paneId)) : undefined
    return { ...(connection ? { connection } : {}), revision: this.host.revision, structureRevision: this.host.structureRevision }
  }

  /** 读页签记录但不在回执路径上建记录：只有挂载快照允许惰性创建。 */
  #paneRead(paneId?: string): PaneRecord | undefined {
    if (!paneId || !this.host.panes) return undefined
    return this.host.panes.read(paneId)
  }

  #pane(paneId?: string): PaneRecord | undefined {
    if (!paneId || !this.host.panes) return undefined
    return this.host.panes.ensure(paneId)
  }

  #updatePane(paneId: string, patch: Parameters<PaneStore['update']>[1]): PaneRecord {
    if (!this.host.panes) throw new Error('页签存储不可用。')
    return this.host.panes.update(paneId, patch)
  }

  activate(id?: string, paneId?: string): void {
    if (this.host.closed()) throw new Error('插件已关闭。')
    const rows = this.host.ensure()
    if (id && !rows.has(id)) throw new Error('连接不存在。')
    if (paneId) {
      // 激活连接属于页签自有状态：只写本页签记录，不改全局布局、不 bump 全局 revision。
      this.#updatePane(paneId, { connectionId: id })
      return
    }
    const layout = this.host.layout(rows)
    layout.lastActiveId = id || null
    this.host.conversations.save(layout, new Set(rows.keys()))
    this.host.bump()
  }

  saveWorkbenchTabs(input: unknown, paneId?: string): { tabs: PersistedWorkbenchTab[]; activeTabId?: string } {
    if (this.host.closed()) throw new Error('插件已关闭。')
    const rows = this.host.ensure()
    const source = input && typeof input === 'object' ? input as { tabs?: unknown; activeTabId?: unknown } : {}
    const tabs = sanitizeWorkbenchTabs(source.tabs)
    const activeTabId = typeof source.activeTabId === 'string' && tabs.some(tab => tab.id === source.activeTabId) ? source.activeTabId : undefined
    if (paneId) {
      const saved = this.#updatePane(paneId, { queryTabs: tabs, activeTabId })
      return { tabs: saved.queryTabs, ...(saved.activeTabId ? { activeTabId: saved.activeTabId } : {}) }
    }
    const layout = this.host.layout(rows)
    layout.tabs = tabs
    layout.activeTabId = activeTabId
    this.host.conversations.save(layout, new Set(rows.keys()))
    this.host.bump()
    return { tabs, ...(activeTabId ? { activeTabId } : {}) }
  }

  saveWorkbench(id: string, patch: unknown, paneId?: string): ConnectionWorkbench {
    if (this.host.closed() || !this.host.ensure().has(id)) throw new Error('连接不存在。')
    const rows = this.host.ensure()
    const incoming = patch && typeof patch === 'object' ? patch as ConnectionWorkbench : {}
    if (Object.hasOwn(incoming, 'visibleSchemas')) throw new Error('请单独保存共享过滤设置。')
    const { sharedQuery: _ignored, aiDocument: _document, aiCollab: _legacy, ...rest } = incoming
    if (paneId) {
      // schema / view 是页签私有布局：写页签记录，连接行上的旧值不再被页签改写。
      const saved = this.#updatePane(paneId, {
        ...(typeof rest.schema === 'string' ? { schema: rest.schema } : {}),
        ...(rest.view ? { view: rest.view } : {}),
      })
      return { ...(saved.schema ? { schema: saved.schema } : {}), ...(saved.view ? { view: saved.view } : {}) }
    }
    const current = this.host.layout(rows)
    const workbench = sanitizeConversationWorkbench({ ...current.workbenches[id], ...rest })
    current.workbenches[id] = workbench
    this.host.conversations.save(current, new Set(rows.keys()))
    return publicConnection(rows.get(id)!, undefined, workbench).workbench || workbench
  }

  saveVisibleSchemas(id: string, value: unknown, paneId?: string): ConnectionWorkbench {
    if (this.host.closed() || !this.host.ensure().has(id)) throw new Error('连接不存在。')
    const visible = coerceVisibleSchemas(value)
    if (paneId) {
      // 可见库过滤是页签私有的：同一连接在两个页签里可以勾不同的库。
      const saved = this.#updatePane(paneId, { visibleSchemas: visible })
      return { visibleSchemas: saved.visibleSchemas ?? [] }
    }
    const candidate = new Map(this.host.ensure())
    const next = { ...candidate.get(id)! }
    if (visible.length) next.visibleSchemas = visible
    else delete next.visibleSchemas
    candidate.set(id, next)
    this.host.commit(candidate)
    return publicConnection(next, undefined, this.host.layout(candidate).workbenches[id]).workbench || {}
  }

  /** 页签草稿：只落本页签记录，不碰会话文档（回写由显式动作驱动）。 */
  savePaneDraft(paneId: string, input: unknown): PaneRecord {
    if (this.host.closed()) throw new Error('插件已关闭。')
    const source = input && typeof input === 'object' ? input as Record<string, unknown> : {}
    return this.#updatePane(paneId, { draft: source as unknown as PaneRecord['draft'] })
  }

  /** 关闭即删除：记录不存在时保持幂等，不重建。 */
  closePane(paneId: string): { closed: true } {
    if (this.host.closed()) throw new Error('插件已关闭。')
    if (this.host.panes) this.host.panes.remove(paneId)
    return { closed: true }
  }
}

/**
 * 页签摘要：草稿锚点 + 是否落后于会话文档（O3 的分层在页签侧只做「不互相覆盖」的最小保护）。
 * 回写文档仍走原路径，这里只回答「本页签草稿基于哪一版、文档是不是已经往前走了」。
 * 带会话 id 的快照按会话文档算，不带时仍是工作区布局里的那份。
 *
 * `aiModified` 是「AI 已修改〈页签名〉，当前第 N 版」的数据面：草稿落后，且本会话最后一次写入
 * （所有登记页签的最大 `lastWriteRevision`）仍是当前版本时才给；写入被别的会话/页签覆盖后自动消失。
 */
function paneSummary(pane: PaneRecord, layout: ConversationLayout, scoped?: ExecutionDocument, paneSeen?: Record<string, { seenRevision: number; lastWriteRevision: number }>): { paneId: string; draft?: PaneRecord['draft']; draftBehind?: boolean; documentRevision?: number; aiModified?: { revision: number } } {
  const document = scoped ?? (pane.connectionId ? layout.workbenches[pane.connectionId]?.aiDocument : undefined)
  const documentRevision = document && typeof document.revision === 'number' ? document.revision : undefined
  const behind = !!pane.draft && documentRevision !== undefined && documentRevision > pane.draft.baseRevision
  const lastWrite = Object.values(paneSeen || {}).reduce((top, entry) => Math.max(top, entry.lastWriteRevision), 0)
  return {
    paneId: pane.paneId,
    ...(pane.draft ? { draft: pane.draft } : {}),
    ...(documentRevision === undefined ? {} : { documentRevision }),
    ...(pane.draft && documentRevision !== undefined ? { draftBehind: behind } : {}),
    ...(behind && documentRevision !== undefined && lastWrite === documentRevision ? { aiModified: { revision: documentRevision } } : {}),
  }
}

/**
 * 会话文档回填：带会话 id 的快照里 aiDocument 只来自会话文件，工作区里的副本一律不展示。
 * 会话文件只有一份文档，所以只回填方言一致的那条连接。
 */
function withScopedDocument(connection: Connection, scoped: boolean, document: ExecutionDocument | undefined): Connection {
  if (!scoped || !connection.workbench) return connection
  const { aiDocument: _workspace, ...rest } = connection.workbench
  const workbench: ConnectionWorkbench = document && document.sourceId === connection.dialect ? { ...rest, aiDocument: document } : rest
  return { ...connection, workbench }
}

function withPaneWorkbench(connection: Connection, pane: PaneRecord | undefined): Connection {
  if (!pane || pane.connectionId !== connection.id) return connection
  const workbench: ConnectionWorkbench = { ...connection.workbench }
  if (pane.schema) workbench.schema = pane.schema
  if (pane.view) workbench.view = pane.view
  // 页签没存过滤等价于「全部显示」：不能回落到连接行上的全局旧值，否则一个页签的过滤会串到别的页签。
  workbench.visibleSchemas = pane.visibleSchemas ? [...pane.visibleSchemas] : []
  return { ...connection, workbench }
}
