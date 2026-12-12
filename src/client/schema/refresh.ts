import type { Connection } from '../../shared/workbench.ts'
import type { SchemaCache } from './schema-cache.ts'

export type RefreshLayer = 'connection' | 'database' | 'table'

export type RefreshTarget = {
  layer: RefreshLayer
  schema?: string
  table?: string
}

/**
 * Layered metadata refresh: never reconnects the Profile, never invalidates sibling layers.
 * 连接层刷新必须带上已加载的库：外部 DDL 新增/删除的表只存在于库层，
 * 只刷新库名会让左树一直停留在旧表列表（用户看到的“刷新不好使”）。
 * `cascade: false` 只用于“只要库名”的场景（例如新建查询前解析默认库），避免顺带刷新所有已展开的库。
 */
export async function refreshCatalogLayer(
  cache: SchemaCache,
  connection: Connection,
  target: RefreshTarget,
  signal?: AbortSignal,
  options: { cascade?: boolean } = {},
): Promise<void> {
  if (target.layer === 'connection') {
    await cache.loadSchemas(connection, { refresh: true, signal })
    if (options.cascade === false) return
    const loaded = cache.loadedSchemas(connection)
    await Promise.all(loaded.map(schema => cache.loadTables(connection, schema, { refresh: true, signal }).catch(() => {})))
    return
  }
  if (target.layer === 'database' && target.schema) {
    await cache.loadTables(connection, target.schema, { refresh: true, signal })
    return
  }
  if (target.layer === 'table' && target.schema && target.table) {
    await cache.loadTable(connection, target.schema, target.table, { refresh: true, signal })
  }
}

export function sameWorkspaceConnection(a: Connection, b: Connection): boolean {
  return a.id === b.id
    && a.generation === b.generation
    && a.configRevision === b.configRevision
    && a.live === b.live
    && a.health === b.health
    && a.desiredState === b.desiredState
    && (a.folderId || '') === (b.folderId || '')
    && a.recoveryPaused === b.recoveryPaused && a.closing === b.closing
    && a.recentFault?.at === b.recentFault?.at
    && JSON.stringify(a.resources) === JSON.stringify(b.resources)
    && JSON.stringify(a.lifecycle) === JSON.stringify(b.lifecycle)
    && a.version === b.version
    && a.database === b.database
    && a.name === b.name
    && a.environment === b.environment
    && (a.databases || []).join('\0') === (b.databases || []).join('\0')
    && JSON.stringify(a.workbench || {}) === JSON.stringify(b.workbench || {})
}

export function mergeWorkspaceConnections(previous: Connection[], listed: Connection[]): Connection[] {
  return mergeListed(previous, listed, blendLiveConnection)
}

/**
 * 合并一次连接快照：空列表必须连续两次才采纳。
 * 一次异常轮询（宿主重读、竞态）不得让连接列表瞬时变空——那会卸载整个工作台，连带销毁目录缓存并全量重拉。
 */
export function mergeSnapshotConnections(previous: Connection[], listed: Connection[], emptyStreak = 0): { connections: Connection[]; emptyStreak: number } {
  if (!previous.length) return { connections: listed, emptyStreak: 0 }
  if (!listed.length) {
    const streak = emptyStreak + 1
    return { connections: streak < 2 ? previous : listed, emptyStreak: streak }
  }
  return { connections: mergeWorkspaceConnections(previous, listed), emptyStreak: 0 }
}

/** 顺序以服务端 listed 为准，避免拖拽排序/文件夹归类被本地旧顺序覆盖；未变化的对象保持引用。 */
function mergeListed(previous: Connection[], listed: Connection[], blend: (previous: Connection, next: Connection) => Connection): Connection[] {
  const byId = new Map(previous.map(row => [row.id, row]))
  const merged: Connection[] = []
  for (const fresh of listed) {
    const old = byId.get(fresh.id)
    merged.push(old ? (sameWorkspaceConnection(old, fresh) ? old : blend(old, fresh)) : fresh)
  }
  return merged
}

/** 登录/轮询回来的连接不要盖掉本地连接树下一级可见项。空数组表示显示全部，不能用 ?? 回退到服务端旧值。 */
export function blendLiveConnection(previous: Connection, next: Connection): Connection {
  const workbench = { ...previous.workbench, ...next.workbench }
  if (next.workbench?.visibleSchemas?.length) workbench.visibleSchemas = next.workbench.visibleSchemas
  else delete workbench.visibleSchemas
  const connection = { ...previous, ...next, workbench }
  // folderId 属于工作区归类，以服务端为准：移回根级时 spread 不会删除旧值。
  if (next.folderId) connection.folderId = next.folderId
  else delete connection.folderId
  return connection
}
