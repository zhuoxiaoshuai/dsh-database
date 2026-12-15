import type { Connection, ConnectionFolder, ConnectionStateReceipt, ConnectionWorkbench, DatabaseWorkspaceSnapshot } from '../shared/workbench.ts'
import { coerceVisibleSchemas } from '../shared/workbench.ts'
import type { ExecutionRecord } from '../shared/execution.ts'
import { toConnectionRef, type ConnectionRef } from './connection-view.ts'
import { publicConnection, type StoredDatabaseConnection } from './saved-connections.ts'
import type { ConversationLayout } from './conversation-workbench-store.ts'
import type { ExecutionStore } from './execution-store.ts'
import { sanitizeWorkbenchTabs, type PersistedWorkbenchTab } from '../shared/workbench-tabs.ts'
import { sanitizeConversationWorkbench } from './conversation-workbench-store.ts'
import { currentWorkspaceContext } from './workspace-context.ts'

export interface ConnectionWorkspaceHost {
  closed(): boolean
  ensure(): Map<string, StoredDatabaseConnection>
  layout(rows: Map<string, StoredDatabaseConnection>): ConversationLayout
  bump(): void
  entry(id: string): { connection: { generation?: string } } | undefined
  liveConnection(id: string): Connection | undefined
  project(row: StoredDatabaseConnection, layout: ConversationLayout, records: readonly ExecutionRecord[], includeSharedQuerySql?: boolean): Connection
  executions?: ExecutionStore
  conversations: { save(layout: ConversationLayout, ids: Set<string>, paneId?: string, conversationId?: string): void; peekLastActiveId?(paneId?: string, conversationId?: string): string | undefined }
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
    const context = currentWorkspaceContext()
    const lastActiveId = this.host.conversations.peekLastActiveId?.(context.paneId, context.conversationId) ?? this.host.getLastActiveId()
    return [...rows.values()].map(row => toConnectionRef(row, this.host.liveConnection(row.id), row.id === lastActiveId))
  }

  snapshot(includeSharedQuery = true): DatabaseWorkspaceSnapshot {
    if (this.host.closed()) throw new Error('插件已关闭。')
    const rows = this.host.ensure()
    const layout = this.host.layout(rows)
    const byConnection = this.host.executions?.recordsByConnection() || new Map()
    return {
      connections: [...rows.values()].map(row => this.host.project(row, layout, byConnection.get(row.id) || [], includeSharedQuery)),
      ...(this.host.folders.length ? { folders: this.host.folders.map(folder => ({ ...folder })) } : {}),
      lastActiveId: layout.lastActiveId && rows.has(layout.lastActiveId) ? layout.lastActiveId : undefined,
      ...(layout.tabs?.length ? { tabs: layout.tabs } : {}),
      ...(layout.activeTabId ? { activeTabId: layout.activeTabId } : {}),
      passwordStorage: this.host.passwordStorage,
      revision: this.host.revision,
      structureRevision: this.host.structureRevision,
    }
  }

  state(id: string): ConnectionStateReceipt {
    if (this.host.closed()) throw new Error('插件已关闭。')
    const rows = this.host.ensure()
    const row = rows.get(id)
    const connection = row ? this.host.project(row, this.host.layout(rows), this.host.executions?.recordsFor(id) || []) : undefined
    return { ...(connection ? { connection } : {}), revision: this.host.revision, structureRevision: this.host.structureRevision }
  }

  activate(id?: string): void {
    if (this.host.closed()) throw new Error('插件已关闭。')
    const rows = this.host.ensure()
    if (id && !rows.has(id)) throw new Error('连接不存在。')
    const layout = this.host.layout(rows)
    layout.lastActiveId = id || null
    const context = currentWorkspaceContext()
    this.host.conversations.save(layout, new Set(rows.keys()), context.paneId, context.conversationId)
    this.host.bump()
  }

  saveWorkbenchTabs(input: unknown): { tabs: PersistedWorkbenchTab[]; activeTabId?: string } {
    if (this.host.closed()) throw new Error('插件已关闭。')
    const rows = this.host.ensure()
    const layout = this.host.layout(rows)
    const source = input && typeof input === 'object' ? input as { tabs?: unknown; activeTabId?: unknown } : {}
    const tabs = sanitizeWorkbenchTabs(source.tabs)
    const activeTabId = typeof source.activeTabId === 'string' && tabs.some(tab => tab.id === source.activeTabId) ? source.activeTabId : undefined
    layout.tabs = tabs
    layout.activeTabId = activeTabId
    const context = currentWorkspaceContext()
    this.host.conversations.save(layout, new Set(rows.keys()), context.paneId, context.conversationId)
    this.host.bump()
    return { tabs, ...(activeTabId ? { activeTabId } : {}) }
  }

  saveWorkbench(id: string, patch: unknown): ConnectionWorkbench {
    if (this.host.closed() || !this.host.ensure().has(id)) throw new Error('连接不存在。')
    const rows = this.host.ensure()
    const incoming = patch && typeof patch === 'object' ? patch as ConnectionWorkbench : {}
    if (Object.hasOwn(incoming, 'visibleSchemas')) throw new Error('请单独保存共享过滤设置。')
    const { sharedQuery: _ignored, aiDocument: _document, aiCollab: _legacy, ...rest } = incoming
    const current = this.host.layout(rows)
    const workbench = sanitizeConversationWorkbench({ ...current.workbenches[id], ...rest })
    current.workbenches[id] = workbench
    const context = currentWorkspaceContext()
    this.host.conversations.save(current, new Set(rows.keys()), context.paneId, context.conversationId)
    return publicConnection(rows.get(id)!, undefined, workbench).workbench || workbench
  }

  saveVisibleSchemas(id: string, value: unknown): ConnectionWorkbench {
    if (this.host.closed() || !this.host.ensure().has(id)) throw new Error('连接不存在。')
    const rows = this.host.ensure()
    const layout = this.host.layout(rows)
    const visible = coerceVisibleSchemas(value)
    const workbench = { ...(layout.workbenches[id] || {}) }
    if (visible.length) workbench.visibleSchemas = visible
    else delete workbench.visibleSchemas
    layout.workbenches[id] = workbench
    const context = currentWorkspaceContext()
    this.host.conversations.save(layout, new Set(rows.keys()), context.paneId, context.conversationId)
    this.host.bump()
    // 可见库过滤是页签私有状态：只写页签布局，不动全局连接行。
    return publicConnection(rows.get(id)!, undefined, workbench).workbench || {}
  }
}
