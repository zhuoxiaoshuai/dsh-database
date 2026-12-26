import type { Connection, ConnectionStateReceipt, ConnectionWorkbench, DatabaseWorkspaceSnapshot } from '../shared/workbench.ts'
import type { ConnectionStateStore } from './connection-state-store.ts'
import { toConnectionRef, type ConnectionRef } from './connection-view.ts'
import { publicConnection, type StoredDatabaseConnection } from './saved-connections.ts'
import type { ConversationLayout } from './conversation-workbench-store.ts'
import type { ExecutionStore } from './execution-store.ts'
import { sanitizeWorkbenchTabs, type PersistedWorkbenchTab } from '../shared/workbench-tabs.ts'
import { sanitizeConversationWorkbench } from './conversation-workbench-store.ts'

export interface ConnectionWorkspaceHost {
  closed(): boolean
  store: Pick<ConnectionStateStore,
    'ensure' | 'layout' | 'bump' | 'projectConnection' | 'folders' | 'revision' | 'structureRevision' | 'lastActiveId' | 'saveVisibleSchemas'>
  liveConnection(id: string): Connection | undefined
  executions?: ExecutionStore
  conversations: { save(layout: ConversationLayout, ids: Set<string>): void; peekLastActiveId?(): string | undefined }
  passwordStorage: boolean
}

/** 工作区读模型与布局写入：只投影，不触碰连接载体。 */
export class ConnectionWorkspaceProjection {
  readonly host: ConnectionWorkspaceHost
  constructor(host: ConnectionWorkspaceHost) { this.host = host }

  private rows() {
    if (this.host.closed()) throw new Error('插件已关闭。')
    return this.host.store.ensure()
  }

  private projectRows(rows: Map<string, StoredDatabaseConnection>, layout: ConversationLayout, includeSharedQuery: boolean) {
    const byConnection = this.host.executions?.recordsByConnection()
    return [...rows.values()].map(row =>
      this.host.store.projectConnection(row, layout, byConnection?.get(row.id) ?? [], includeSharedQuery))
  }

  list(): Connection[] {
    const rows = this.rows()
    return this.projectRows(rows, this.host.store.layout(rows), false)
  }

  refs(): ConnectionRef[] {
    const rows = this.rows()
    const lastActiveId = this.host.conversations.peekLastActiveId?.() ?? this.host.store.lastActiveId
    return [...rows.values()].map(row => toConnectionRef(row, this.host.liveConnection(row.id), row.id === lastActiveId))
  }

  snapshot(includeSharedQuery = true): DatabaseWorkspaceSnapshot {
    const rows = this.rows()
    const layout = this.host.store.layout(rows)
    return {
      connections: this.projectRows(rows, layout, includeSharedQuery),
      ...(this.host.store.folders.length ? { folders: this.host.store.folders.map(folder => ({ ...folder })) } : {}),
      lastActiveId: layout.lastActiveId && rows.has(layout.lastActiveId) ? layout.lastActiveId : undefined,
      ...(layout.tabs?.length ? { tabs: layout.tabs } : {}),
      ...(layout.activeTabId ? { activeTabId: layout.activeTabId } : {}),
      passwordStorage: this.host.passwordStorage,
      revision: this.host.store.revision,
      structureRevision: this.host.store.structureRevision,
    }
  }

  state(id: string): ConnectionStateReceipt {
    const rows = this.rows()
    const row = rows.get(id)
    const connection = row ? this.host.store.projectConnection(row, this.host.store.layout(rows), this.host.executions?.recordsFor(id) || []) : undefined
    return { ...(connection ? { connection } : {}), revision: this.host.store.revision, structureRevision: this.host.store.structureRevision }
  }

  activate(id?: string): void {
    const rows = this.rows()
    if (id && !rows.has(id)) throw new Error('连接不存在。')
    const layout = this.host.store.layout(rows)
    layout.lastActiveId = id || null
    this.host.conversations.save(layout, new Set(rows.keys()))
    this.host.store.bump()
  }

  saveWorkbenchTabs(input: unknown): { tabs: PersistedWorkbenchTab[]; activeTabId?: string } {
    const rows = this.rows()
    const layout = this.host.store.layout(rows)
    const source = input && typeof input === 'object' ? input as { tabs?: unknown; activeTabId?: unknown } : {}
    const tabs = sanitizeWorkbenchTabs(source.tabs)
    const activeTabId = typeof source.activeTabId === 'string' && tabs.some(tab => tab.id === source.activeTabId) ? source.activeTabId : undefined
    layout.tabs = tabs
    layout.activeTabId = activeTabId
    this.host.conversations.save(layout, new Set(rows.keys()))
    this.host.store.bump()
    return { tabs, ...(activeTabId ? { activeTabId } : {}) }
  }

  saveWorkbench(id: string, patch: unknown): ConnectionWorkbench {
    if (this.host.closed() || !this.host.store.ensure().has(id)) throw new Error('连接不存在。')
    const rows = this.host.store.ensure()
    const incoming = patch && typeof patch === 'object' ? patch as ConnectionWorkbench : {}
    if (Object.hasOwn(incoming, 'visibleSchemas')) throw new Error('请单独保存共享过滤设置。')
    const { sharedQuery: _ignored, aiDocument: _document, aiCollab: _legacy, ...rest } = incoming
    const current = this.host.store.layout(rows)
    const workbench = sanitizeConversationWorkbench({ ...current.workbenches[id], ...rest })
    current.workbenches[id] = workbench
    this.host.conversations.save(current, new Set(rows.keys()))
    return publicConnection(rows.get(id)!, undefined, workbench).workbench || workbench
  }

  saveVisibleSchemas(id: string, value: unknown): ConnectionWorkbench {
    if (this.host.closed()) throw new Error('连接不存在。')
    const row = this.host.store.saveVisibleSchemas(id, value)
    return publicConnection(row, undefined, this.host.store.layout(this.host.store.ensure()).workbenches[id]).workbench || {}
  }
}
