import type { Connection, ConnectionFolder, ConnectionWorkbench, SharedQueryLastRun, SourceConnectionInput } from '../shared/workbench.ts'
import { initialSettings, editMetadata } from './connection-settings.ts'
import { coerceVisibleSchemas, defaultExecutionSchema } from '../shared/workbench.ts'
import type { ExecutionRecord } from '../shared/execution.ts'
import type { ConversationLayout, ConversationWorkbenchStore } from './conversation-workbench-store.ts'
import { sanitizeConversationWorkbench } from './conversation-workbench-store.ts'
import type { SavedDatabaseConnections, StoredDatabaseConnection } from './saved-connections.ts'
import { canReuseSavedLogin } from '../shared/connection-input.ts'
import { toConnectionView } from './connection-view.ts'
import type { ExecutionDocument } from '../shared/execution-document.ts'
import { legacySharedQueryDocument } from '../shared/workbench.ts'
import { isSqlDataSourceId } from '../shared/data-sources/registry.ts'
import type { SqlTemplateStore } from './sql-template-store.ts'
import { connectionForView, type ConnectionRuntimeState } from './connection-runtime.ts'

type RuntimeRecords = ReadonlyMap<string, ConnectionRuntimeState>

export interface ConnectionStateHost {
  store: SavedDatabaseConnections
  conversations: ConversationWorkbenchStore
  templates: SqlTemplateStore
  records: RuntimeRecords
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
        this.rows.set(row.id, {
          id: row.id,
          settings: row.settings,
          ...(row.folderId ? { folderId: row.folderId } : {}),
          desiredState: row.desiredState ?? (canReuseSavedLogin({ dialect: row.settings.dialect, hasPassword: !!row.protectedPassword }) ? 'online' : 'offline'),
          ...(row.protectedPassword ? { protectedPassword: row.protectedPassword } : {}),
          ...(row.protectedCa ? { protectedCa: row.protectedCa } : {}),
          ...(row.visibleSchemas?.length ? { visibleSchemas: row.visibleSchemas } : {}),
        })
      }
      if (this.legacyDrafts.size || this.legacyTemplates.size) this.persist()
      for (const [id, sqls] of this.legacyTemplates) {
        const dialect = this.rows.get(id)?.settings.dialect
        if (isSqlDataSourceId(dialect)) void this.host.templates.ingestUnpublished(sqls, dialect).catch(error => { console.warn('[database] 迁移未发布的 SQL 模板失败。', error instanceof Error ? error.message : 'unknown') })
      }
      this.legacyTemplates.clear()
    }
    return this.rows
  }

  persist(): void {
    const lastActiveId = this.lastActiveId && this.rows!.has(this.lastActiveId) ? this.lastActiveId : undefined
    this.lastActiveId = lastActiveId
    this.host.store.save({ connections: [...this.rows!.values()], folders: this.folders, lastActiveId })
  }

  commit(rows: Map<string, StoredDatabaseConnection>, folders: ConnectionFolder[] = this.folders, structural = false): void {
    const lastActiveId = this.lastActiveId && rows.has(this.lastActiveId) ? this.lastActiveId : undefined
    this.host.store.save({ connections: [...rows.values()], folders, lastActiveId })
    this.rows = rows
    this.folders = folders
    this.lastActiveId = lastActiveId
    if (structural) this.structureRevision += 1
    this.bump()
  }

  /** 单行更新保留其他行的对象身份，写盘成功后再发布新快照。 */
  saveRow(row: StoredDatabaseConnection): void {
    const rows = new Map(this.ensure())
    const created = !rows.has(row.id)
    rows.set(row.id, row)
    this.commit(rows, this.folders, created)
  }

  /** 先保存新连接的坐标。编辑只更新意图，握手成功前继续保留原配置。 */
  accept(id: string, input: SourceConnectionInput, folderId?: string): void {
    const previous = this.ensure().get(id)
    if (previous) {
      this.saveRow({ ...previous, desiredState: 'online' })
      return
    }
    const settings = initialSettings(input, input.caPem || '')
    this.saveRow({ id, settings, ...(folderId ? { folderId } : {}), desiredState: 'online' })
  }

  saveMetadata(row: StoredDatabaseConnection, input: SourceConnectionInput): StoredDatabaseConnection {
    const updated = editMetadata(row, input)
    this.saveRow(updated)
    return updated
  }

  saveVisibleSchemas(id: string, value: unknown): StoredDatabaseConnection {
    const row = this.ensure().get(id)
    if (!row) throw new Error('连接不存在。')
    const next = { ...row }
    const visible = coerceVisibleSchemas(value)
    if (visible.length) next.visibleSchemas = visible
    else delete next.visibleSchemas
    this.saveRow(next)
    return next
  }

  setDesiredState(id: string, desiredState: 'online' | 'offline'): void {
    const row = this.ensure().get(id)
    if (row) this.saveRow({ ...row, desiredState })
  }

  remove(id: string): void {
    const rows = new Map(this.ensure())
    if (rows.delete(id)) this.commit(rows, this.folders, true)
  }

  layout(rows: Map<string, StoredDatabaseConnection>): ConversationLayout {
    const layout = this.host.conversations.load()
    let changed = false
    if (layout.lastActiveId === undefined) {
      layout.lastActiveId = this.lastActiveId && rows.has(this.lastActiveId) ? this.lastActiveId : null
      changed = true
    }
    for (const [id, draft] of this.legacyDrafts) {
      if (!layout.workbenches[id]) { layout.workbenches[id] = draft; changed = true }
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
    if (changed) this.host.conversations.save(layout, new Set(rows.keys()))
    return layout
  }

  bump(): void { this.revision += 1 }

  projectConnection(row: StoredDatabaseConnection, layout: ConversationLayout, records: readonly ExecutionRecord[], includeSharedQuerySql = true): Connection {
    const runtime = this.host.records.get(row.id)
    const projection = runtime?.attempt?.projection
    const live = connectionForView(runtime)
    return { ...toConnectionView(row, live, layout.workbenches[row.id], this.lastRunForView(row.id, records), { includeSharedQuerySql }), lifecycle: projection ? { ...projection } : undefined, recoveryPaused: runtime?.recoveryPaused, closing: runtime?.closing, recentFault: runtime?.recentFault ? { ...runtime.recentFault } : undefined }
  }

  lastRun(id: string, document: ExecutionDocument, records: readonly ExecutionRecord[]): { lastExecutionId: string; lastRun: SharedQueryLastRun } | undefined {
    return this.host.lastRun(id, document, records)
  }

  lastRunForView(id: string, records: readonly ExecutionRecord[]): SharedQueryLastRun | undefined {
    try { return this.lastRun(id, this.host.document(id), records)?.lastRun } catch { return undefined }
  }
}
