import { ConnectionService } from './connection-service.ts'
import { connectionFamily } from './connection-view.ts'
import { catalogSchemaName, type Connection, type ConnectionFolder } from '../shared/workbench.ts'
/** 工作集「连接与库」字段的树节点：文件夹 → 连接 → 库/逻辑库/主题/命名空间。 */
export interface WorksetTreeNode {
  value: string
  label: string
  /** 提示词路径专用的干净名称：去掉状态与计数，避免模型把目录计数当成已选数量。 */
  promptLabel?: string
  dialect?: string
  status?: 'online' | 'offline'
  childLabel?: string
  truncated?: boolean
  children: readonly WorksetTreeNode[]
}

/** 树节点预算：文件夹与连接先占位，余下按连接顺序分配下一级。 */
const WORKSET_TREE_NODE_LIMIT = 100
/** 单连接取下一级的超时：太慢的连接只丢子项，不让整棵树等它。 */
const WORKSET_TREE_QUERY_MS = 2_000
/** 下一级缓存：工作集面板重复展开时不重复打库。 */
const WORKSET_TREE_CACHE_MS = 60_000
const WORKSET_CHILD_LABEL: Record<string, string> = { sql: '数据库', redis: '逻辑库', kafka: '主题', nacos: '命名空间' }
const WORKSET_FOLDER_PREFIX = 'folder:'
const WORKSET_UNGROUPED_VALUE = `${WORKSET_FOLDER_PREFIX}__ungrouped__`
const treeChildCache = new Map<string, { at: number; children: readonly WorksetTreeNode[]; truncated: boolean }>()

function withTreeTimeout<T>(promise: Promise<T>, fallback: T, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<T>(resolve => { timer = setTimeout(() => resolve(fallback), ms) })
  return Promise.race([promise, timeout]).finally(() => { if (timer !== undefined) clearTimeout(timer) })
}

/** 子项预算平均分配，至少 1；分不到的就直接没有子项。 */
function childQuotas(ids: readonly string[], budget: number): Map<string, number> {
  const quotas = new Map<string, number>()
  let left = budget
  let remaining = ids.length
  for (const id of ids) {
    if (left <= 0 || remaining <= 0) break
    const share = Math.max(1, Math.floor(left / remaining))
    const take = Math.min(share, left)
    quotas.set(id, take)
    left -= take
    remaining -= 1
  }
  return quotas
}

/** 已连接连接的下一级：SQL 库、Redis 逻辑库、Kafka 主题、Nacos 命名空间。 */
async function readTreeChildren(
  service: ConnectionService,
  connection: Connection,
  signal: AbortSignal,
): Promise<{ children: readonly WorksetTreeNode[]; truncated: boolean }> {
  const generation = connection.generation
  if (typeof generation !== 'string' || generation.length === 0) return { children: [], truncated: false }
  const cacheKey = `${connection.id}\0${generation}`
  const cached = treeChildCache.get(cacheKey)
  if (cached !== undefined && Date.now() - cached.at < WORKSET_TREE_CACHE_MS) return cached
  const family = connectionFamily(connection.dialect)
  let children: WorksetTreeNode[] = []
  let truncated = false
  if (family === 'sql') {
    const known = (connection.databases ?? []).filter(name => typeof name === 'string' && name.trim() !== '')
    if (known.length > 0) {
      children = [...new Set(known)].map(name => ({ value: name, label: name, children: [] }))
    } else {
      const result = await service.catalog(connection.id, generation, { kind: 'schemas' }, signal)
      const names = (result.items ?? []).map(row => catalogSchemaName(row)).filter(name => name !== '')
      children = [...new Set(names)].map(name => ({ value: name, label: name, children: [] }))
      truncated = result.more === true
    }
    children.sort((left, right) => left.label.localeCompare(right.label))
  } else if (family === 'redis') {
    const counts = connection.databaseKeyCounts ?? {}
    children = (connection.databases ?? []).map(String).filter(id => /^\d+$/.test(id))
      .map(id => ({ value: id, label: counts[id] === undefined ? `DB ${id}` : `DB ${id} · ${counts[id]} keys`, children: [] }))
  } else if (family === 'kafka') {
    const page = await service.explorerList(connection.id, generation, {}, signal)
    children = page.nodes.map(node => ({ value: node.title, label: node.title, children: [] }))
    truncated = page.complete === false
  } else {
    const result = await service.sourceNative({
      sourceId: 'nacos', connectionId: connection.id, generation, action: 'nacos-namespaces', input: {}, actor: 'user', signal,
    })
    const items = Array.isArray(result.items) ? result.items : []
    children = items.flatMap(item => {
      if (typeof item !== 'object' || item === null) return []
      const row = item as Record<string, unknown>
      const raw = typeof row.namespace === 'string' ? row.namespace : ''
      const shown = typeof row.namespaceShowName === 'string' && row.namespaceShowName.trim() ? row.namespaceShowName.trim() : raw
      return [{ value: raw === '' ? 'public' : raw, label: shown === '' ? 'public' : shown, children: [] }]
    })
  }
  const entry = { at: Date.now(), children, truncated }
  treeChildCache.set(cacheKey, entry)
  if (treeChildCache.size > 64) {
    const oldest = [...treeChildCache.entries()].sort((left, right) => left[1].at - right[1].at)[0]
    if (oldest !== undefined) treeChildCache.delete(oldest[0])
  }
  return entry
}

function connectionTreeLabel(connection: Connection, status: WorksetTreeNode['status'], childCount: number, truncated: boolean): string {
  const parts = [connection.name]
  const environment = typeof connection.environment === 'string' && connection.environment !== 'unset' ? connection.environment.toUpperCase() : ''
  if (environment !== '') parts.push(environment)
  parts.push(status === 'online' ? '已连接' : '未连接')
  if (status === 'online' && childCount > 0) {
    const label = WORKSET_CHILD_LABEL[connectionFamily(connection.dialect)] ?? '数据库'
    parts.push(`${truncated ? `前 ${childCount} 个` : `${childCount} 个`}${label}`)
  }
  return parts.join(' · ')
}

function folderConnectionCount(folderId: string, childFolders: Map<string, ConnectionFolder[]>, byFolder: Map<string, Connection[]>): number {
  const own = byFolder.get(folderId)?.length ?? 0
  return (childFolders.get(folderId) ?? []).reduce((total, child) => total + folderConnectionCount(child.id, childFolders, byFolder), own)
}

/**
 * 工作集「连接与库」树：枚举全部连接与文件夹，已连接的连接展开下一级。
 *
 * 这里只做枚举，不知道「方案」，也不接受任何筛选参数——用户勾选什么，
 * 只是写进提示词告诉 AI 这次用哪些连接。
 */
export async function assembleWorksetTree(
  connections: readonly Connection[],
  folders: readonly ConnectionFolder[],
  read: (connection: Connection) => Promise<{ children: readonly WorksetTreeNode[]; truncated: boolean }>,
): Promise<readonly WorksetTreeNode[]> {
  const known = new Map(folders.map(folder => [folder.id, folder]))
  const childFolders = new Map<string, ConnectionFolder[]>()
  const rootFolders: ConnectionFolder[] = []
  for (const folder of folders) {
    const parent = folder.parentId && folder.parentId !== folder.id && known.has(folder.parentId) ? folder.parentId : ''
    if (parent === '') rootFolders.push(folder)
    else childFolders.set(parent, [...childFolders.get(parent) ?? [], folder])
  }
  // 防环：只有能从根走到的文件夹才渲染；走不到的一律按「未分组」降级。
  const reachable = new Set<string>()
  const visit = (id: string): void => {
    if (reachable.has(id)) return
    reachable.add(id)
    for (const child of childFolders.get(id) ?? []) visit(child.id)
  }
  for (const folder of rootFolders) visit(folder.id)
  const hasUngrouped = connections.some(connection => !connection.folderId || !reachable.has(connection.folderId))
  const folderCount = reachable.size + (hasUngrouped ? 1 : 0)
  const visible = connections.slice(0, Math.max(0, WORKSET_TREE_NODE_LIMIT - folderCount))
  const byFolder = new Map<string, Connection[]>()
  const ungrouped: Connection[] = []
  for (const connection of visible) {
    const folderId = connection.folderId
    if (folderId && reachable.has(folderId)) byFolder.set(folderId, [...byFolder.get(folderId) ?? [], connection])
    else ungrouped.push(connection)
  }
  const budget = Math.max(0, WORKSET_TREE_NODE_LIMIT - folderCount - visible.length)
  const online = visible.filter(connection => connection.live === true && typeof connection.generation === 'string')
  const quotas = childQuotas(online.map(connection => connection.id), budget)
  const loaded = new Map<string, { children: readonly WorksetTreeNode[]; truncated: boolean }>()
  await Promise.all(online.map(async connection => {
    const limit = quotas.get(connection.id) ?? 0
    if (limit <= 0) return
    const result = await read(connection).catch(() => ({ children: [], truncated: false }))
    loaded.set(connection.id, result)
  }))
  const nodeOf = (connection: Connection): WorksetTreeNode => {
    const status: 'online' | 'offline' = connection.live === true ? 'online' : 'offline'
    const fetched = loaded.get(connection.id)
    const limit = quotas.get(connection.id) ?? 0
    const all = fetched?.children ?? []
    const children = all.slice(0, limit)
    const truncated = all.length > limit || fetched?.truncated === true
    return {
      value: connection.id,
      label: connectionTreeLabel(connection, status, children.length, truncated),
      promptLabel: connection.name,
      dialect: connection.dialect,
      status,
      childLabel: WORKSET_CHILD_LABEL[connectionFamily(connection.dialect)] ?? '数据库',
      children: children.map(child => ({ value: child.value, label: child.label, children: [] })),
      ...truncated ? { truncated: true } : {},
    }
  }
  const folderNode = (folder: ConnectionFolder): WorksetTreeNode => {
    const own = byFolder.get(folder.id) ?? []
    const nested = (childFolders.get(folder.id) ?? []).filter(child => reachable.has(child.id))
    const count = folderConnectionCount(folder.id, childFolders, byFolder)
    return {
      value: `${WORKSET_FOLDER_PREFIX}${folder.id}`,
      label: count === 0 ? `${folder.name} · 空` : `${folder.name} · ${count} 个连接`,
      promptLabel: folder.name,
      // 目录习惯：先子文件夹、后直属连接。
      children: [...nested.map(folderNode), ...own.map(nodeOf)],
    }
  }
  const tree = rootFolders.map(folderNode)
  if (ungrouped.length > 0) {
    tree.push({ value: WORKSET_UNGROUPED_VALUE, label: `未分组 · ${ungrouped.length} 个连接`, promptLabel: '未分组', children: ungrouped.map(nodeOf) })
  }
  return tree
}

/** 工作集字段的选项来源：现枚举连接与文件夹，离线连接不带下一级。 */
export async function worksetTreeOf(service: ConnectionService): Promise<readonly WorksetTreeNode[]> {
  let snapshot
  try { snapshot = service.snapshot(false) } catch { return [] }
  return assembleWorksetTree(snapshot.connections, snapshot.folders ?? [], connection => withTreeTimeout(
    readTreeChildren(service, connection, AbortSignal.timeout(WORKSET_TREE_QUERY_MS)),
    { children: [], truncated: false },
    WORKSET_TREE_QUERY_MS,
  ))
}
