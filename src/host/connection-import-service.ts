import type { ConnectionFolder, ConnectionStateReceipt, DatabaseWorkspaceSnapshot } from '../shared/workbench.ts'
import { publicConnection, type StoredDatabaseConnection } from './saved-connections.ts'
import { scanNavicatConnections } from './navicat-scan.ts'
import { applyMove, applyOrganize, reconcileImportConnections, reconcileImportQueries, reconcileNavicatScan, reconcileSyncNavicat, type ImportLookup } from './connection-import.ts'
import type { NavicatScanResult } from '../shared/navicat.ts'
import type { SqlTemplateStore } from './sql-template-store.ts'
import type { DataSourceId } from '../shared/data-sources/types.ts'
import type { NavicatSourceStore } from './navicat-sources.ts'

export interface ConnectionImportHost {
  closed(): boolean
  ensure(): Map<string, StoredDatabaseConnection>
  folders(): ConnectionFolder[]
  structureRevision(): number
  commit(rows: Map<string, StoredDatabaseConnection>, folders?: ConnectionFolder[], structural?: boolean): void
  snapshot(): DatabaseWorkspaceSnapshot
  state(id: string): ConnectionStateReceipt
  disconnect(id: string): Promise<void>
  navicatSources: NavicatSourceStore
  templates: SqlTemplateStore
  dispatchKnowledge(dialect: DataSourceId, connectionId: string, body: Record<string, unknown>): Promise<unknown>
}

/** 导入、扫描、整理与移动：只做对账，连接读写由宿主端口提供。 */
export class ConnectionImport {
  readonly host: ConnectionImportHost
  constructor(host: ConnectionImportHost) { this.host = host }

  importConnections(items: unknown): {
    created: ReturnType<typeof publicConnection>[]
    skipped: { name: string; host: string; port?: number; username: string; database: string; reason: 'duplicate' | 'invalid'; message?: string }[]
  } {
    if (this.host.closed()) throw new Error('插件已关闭。')
    const rows = new Map(structuredClone([...this.host.ensure()]))
    const result = reconcileImportConnections(items, rows)
    if (result.created.length) this.host.commit(result.nextRows, this.host.folders(), true)
    return { created: result.created.map(row => publicConnection(row)), skipped: result.skipped }
  }

  /** 扫描 Navicat 并对账：标注新增/更新/未变化/冲突，以及源已移除的条目。 */
  async navicatScan(): Promise<NavicatScanResult> {
    const scan = await scanNavicatConnections()
    if (!scan.supported || (!scan.items.length && !scan.queries.length)) return scan
    return reconcileNavicatScan(scan, [...this.host.ensure().values()], this.host.folders(), this.host.navicatSources.load(), this.#lookup())
  }

  /** 重复导入的对账落盘：新增、原地更新；冲突与源已移除只提示。 */
  async syncNavicat(items: unknown): Promise<{
    created: ReturnType<typeof publicConnection>[]
    updated: ReturnType<typeof publicConnection>[]
    unchanged: number
    foldersCreated: number
    skipped: { name: string; host: string; port?: number; username: string; database: string; reason: 'duplicate' | 'conflict' | 'invalid'; message?: string }[]
  }> {
    if (this.host.closed()) throw new Error('插件已关闭。')
    const rows = new Map(structuredClone([...this.host.ensure()]))
    const result = reconcileSyncNavicat(items, rows, structuredClone(this.host.folders()), this.host.navicatSources.load())
    if (result.created.length || result.updated.length || result.foldersCreated) {
      this.host.commit(result.nextRows, result.nextFolders, result.created.length > 0 || result.foldersCreated > 0)
    }
    this.host.navicatSources.save(result.nextMapping)
    // 登录要素变化后断掉旧会话，避免界面显示新配置却仍用旧主机。
    for (const id of result.loginChangedIds) {
      if (!this.host.ensure().get(id)) continue
      try { await this.host.disconnect(id) } catch { /* 已离线 */ }
    }
    return { created: result.created.map(row => publicConnection(row)), updated: result.updated.map(row => publicConnection(row)), unchanged: result.unchanged, foldersCreated: result.foldersCreated, skipped: result.skipped }
  }

  /** 导入/扫描共用的模板查找端口：只读模板存储，不写。 */
  #lookup(): ImportLookup {
    return {
      templateGet: id => this.host.templates.get(id, true),
      queryEntry: (connectionId, dialect, title, schema) => {
        const summary = this.host.templates.search(title, dialect, connectionId).find(item => item.title === title && (item.schema || '') === schema)
        return summary ? this.host.templates.get(summary.id, true) : undefined
      },
    }
  }

  /** 把 Navicat 查询写入当前连接的「查询」列表；内容变化时新增版本而不是覆盖。 */
  async importQueries(items: unknown): Promise<{
    imported: { name: string; connectionName: string; merged: boolean; version: number }[]
    unchanged: { name: string; connectionName: string; version: number }[]
    skipped: { name: string; connectionName: string; message: string }[]
  }> {
    if (this.host.closed()) throw new Error('插件已关闭。')
    const result = await reconcileImportQueries(items, [...this.host.ensure().values()], this.host.navicatSources.load(),
      (dialect, connectionId, body) => this.host.dispatchKnowledge(dialect, connectionId, body) as Promise<{ id?: unknown; title?: unknown; merged?: unknown; version?: unknown }>,
      this.#lookup())
    if (result.mappingChanged) this.host.navicatSources.save(result.nextMapping)
    return { imported: result.imported, unchanged: result.unchanged, skipped: result.skipped }
  }

  /** 整理文件夹结构与连接顺序：先完整校验，再一次性落盘。 */
  organizeWorkspace(input: unknown): DatabaseWorkspaceSnapshot {
    if (this.host.closed()) throw new Error('插件已关闭。')
    const result = applyOrganize(input, this.host.ensure())
    this.host.commit(result.nextRows, result.nextFolders, true)
    return this.host.snapshot()
  }

  /** 单连接移动：校验操作前修订，只替换目标行，其他连接与文件夹原样保留。 */
  moveConnection(input: unknown): ConnectionStateReceipt {
    if (this.host.closed()) throw new Error('插件已关闭。')
    const result = applyMove(input, this.host.ensure(), this.host.folders(), this.host.structureRevision())
    if (!result.unchanged) this.host.commit(result.nextRows, this.host.folders(), true)
    return this.host.state(result.id)
  }
}
