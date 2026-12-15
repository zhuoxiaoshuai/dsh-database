import type { Connection, ConnectionFolder, ConnectionWorkbench, SharedQueryLastRun } from '../shared/workbench.ts'
import { coerceVisibleSchemas, defaultExecutionSchema, legacySharedQueryDocument } from '../shared/workbench.ts'
import type { ExecutionRecord } from '../shared/execution.ts'
import type { ConversationLayout, ConversationWorkbenchStore } from './conversation-workbench-store.ts'
import { sanitizeConversationWorkbench } from './conversation-workbench-store.ts'
import type { SavedDatabaseConnections, StoredDatabaseConnection } from './saved-connections.ts'
import { canReuseSavedLogin } from '../shared/connection-input.ts'
import { toConnectionView } from './connection-view.ts'
import type { ExecutionDocument } from '../shared/execution-document.ts'
import { isSqlDataSourceId } from '../shared/data-sources/registry.ts'
import type { SqlTemplateStore } from './sql-template-store.ts'
import type { ConnectionRuntimeState, ConnectionEntry } from './connection-runtime.ts'
import { currentWorkspaceContext } from './workspace-context.ts'

type RuntimeRecords = Map<string, ConnectionRuntimeState>

export interface ConnectionStateHost {
  store: SavedDatabaseConnections
  conversations: ConversationWorkbenchStore
  templates: SqlTemplateStore
  records: RuntimeRecords
  record(id: string): ConnectionRuntimeState
  document(id: string): ExecutionDocument
  lastRun(id: string, document: ExecutionDocument, records: readonly ExecutionRecord[]): { lastExecutionId: string; lastRun: SharedQueryLastRun } | undefined
}

/** 连接持久化状态的唯一写入点：rows/folders/revision/lastActive 只在这里改。 */
export class ConnectionStateStore {
  readonly host: ConnectionStateHost
  rows?: Map<string, StoredDatabaseConnection>
  folders: ConnectionFolder[] = []
  revision = 0
  structureRevision = 0
  lastActiveId?: string
  readonly legacyDrafts = new Map<string, ConnectionWorkbench>()
  readonly legacyTemplates = new Map<string, string[]>()
  /** 旧全局连接行上的可见库过滤：一次性搬进页签，之后不再写连接行。 */
  readonly legacyVisible = new Map<string, string[]>()

  constructor(host: ConnectionStateHost) { this.host = host }

  ensure(): Map<string, StoredDatabaseConnection> {
    if (!this.rows) {
      const loaded = this.host.store.load()
      this.lastActiveId = loaded.lastActiveId
      this.folders = loaded.folders || []
      this.rows = new Map()
      for (const row of loaded.connections) {
        if (row.workbench?.queryTabs?.length || row.workbench?.history?.length) this.legacyDrafts.set(row.id, sanitizeConversationWorkbench(row.workbench))
        if (row.workbench?.templates?.length) this.legacyTemplates.set(row.id, row.workbench.templates)
        if (row.visibleSchemas?.length) this.legacyVisible.set(row.id, coerceVisibleSchemas(row.visibleSchemas))
        this.rows.set(row.id, {
          id: row.id,
          settings: row.settings,
          ...(row.folderId ? { folderId: row.folderId } : {}),
          desiredState: row.desiredState ?? (canReuseSavedLogin({ dialect: row.settings.dialect, hasPassword: !!row.protectedPassword }) ? 'online' : 'offline'),
          ...(row.protectedPassword ? { protectedPassword: row.protectedPassword } : {}),
          ...(row.protectedCa ? { protectedCa: row.protectedCa } : {}),
        })
      }
      if (this.legacyDrafts.size || this.legacyTemplates.size || this.legacyVisible.size || this.lastActiveId) this.persist()
      for (const [id, sqls] of this.legacyTemplates) {
        const dialect = this.rows.get(id)?.settings.dialect
        if (isSqlDataSourceId(dialect)) void this.host.templates.ingestUnpublished(sqls, dialect).catch(error => { console.warn('[database] 迁移未发布的 SQL 模板失败。', error instanceof Error ? error.message : 'unknown') })
      }
      this.legacyTemplates.clear()
      void this.host.store.primeSecrets(this.rows.values()).catch(() => {})
    }
    return this.rows
  }

  persist(): void {
    // database-workspace.json 只放连接与文件夹；当前连接已经按页签存进 panes/<hash>.json。
    this.host.store.save({ connections: [...this.rows!.values()], folders: this.folders })
  }

  commit(rows: Map<string, StoredDatabaseConnection>, folders: ConnectionFolder[] = this.folders, structural = false): void {
    this.host.store.save({ connections: [...rows.values()], folders })
    this.rows = rows
    this.folders = folders
    if (structural) this.structureRevision += 1
    this.bump()
  }

  setDesiredState(id: string, desiredState: 'online' | 'offline'): void {
    const candidate = new Map(this.ensure())
    const row = candidate.get(id)
    if (!row) return
    candidate.set(id, { ...row, desiredState })
    this.commit(candidate)
  }

  layout(rows: Map<string, StoredDatabaseConnection>): ConversationLayout {
    const context = currentWorkspaceContext()
    const layout = this.host.conversations.load(context.paneId, context.conversationId)
    let changed = false
    if (layout.lastActiveId === undefined) {
      layout.lastActiveId = this.lastActiveId && rows.has(this.lastActiveId) ? this.lastActiveId : null
      // 旧全局当前连接只借给第一个打开的页签一次；之后当前连接只按页签存。
      this.lastActiveId = undefined
      changed = true
    }
    for (const [id, draft] of this.legacyDrafts) {
      if (!layout.workbenches[id]) { layout.workbenches[id] = draft; changed = true }
    }
    // visibleSchemas 归页签：旧连接行上的值一次性搬进来，之后读页签自己的。
    for (const [id, visible] of this.legacyVisible) {
      if (!rows.has(id) || layout.workbenches[id]?.visibleSchemas?.length) continue
      layout.workbenches[id] = { ...(layout.workbenches[id] || {}), visibleSchemas: [...visible] }
      changed = true
    }
    for (const [id, workbench] of Object.entries(layout.workbenches)) {
      const saved = rows.get(id)
      if (!saved || workbench.aiDocument) continue
      const settings = saved.settings
      const legacy = legacySharedQueryDocument(workbench, settings.dialect, defaultExecutionSchema({ dialect: settings.dialect, database: 'database' in settings ? settings.database : '', settings }))
      if (!legacy) continue
      layout.workbenches[id] = sanitizeConversationWorkbench({ ...workbench, aiDocument: { ...legacy, revision: Math.max(1, legacy.revision) } })
      changed = true
    }
    if (changed) this.host.conversations.save(layout, new Set(rows.keys()), context.paneId, context.conversationId)
    return layout
  }

  bump(): void { this.revision += 1 }

  entry(id: string): ConnectionEntry | undefined { return this.host.records.get(id)?.entry }
  hasEntry(id: string): boolean { return !!this.entry(id) }
  isChanging(id: string): boolean { const state = this.host.records.get(id)?.attempt?.projection.status; return state === 'queued' || state === 'running' }

  projectConnection(row: StoredDatabaseConnection, layout: ConversationLayout, records: readonly ExecutionRecord[], includeSharedQuerySql = true): Connection {
    const runtime = this.host.records.get(row.id)
    const projection = runtime?.attempt?.projection
    const live = this.entry(row.id)?.connection ?? runtime?.lastConnection
    return { ...toConnectionView(row, live, layout.workbenches[row.id], this.lastRunForView(row.id, records), { includeSharedQuerySql }), lifecycle: projection ? { ...projection } : undefined, recoveryPaused: runtime?.recoveryPaused, closing: runtime?.closing, recentFault: runtime?.recentFault ? { ...runtime.recentFault } : undefined }
  }

  lastRun(id: string, document: ExecutionDocument, records: readonly ExecutionRecord[]): { lastExecutionId: string; lastRun: SharedQueryLastRun } | undefined {
    return this.host.lastRun(id, document, records)
  }

  lastRunForView(id: string, records: readonly ExecutionRecord[]): SharedQueryLastRun | undefined {
    try { return this.lastRun(id, this.host.document(id), records)?.lastRun } catch { return undefined }
  }
}
