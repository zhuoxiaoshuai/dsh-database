import type { Connection, ConnectionFolder, ConnectionMoveInput } from '../../../shared/workbench.ts'
import { connectionFolderDepth, folderAncestorIds, CONNECTION_FOLDER_DEPTH_LIMIT, CONNECTION_FOLDER_LIMIT, CONNECTION_FOLDER_NAME_LIMIT } from '../../../shared/connection-folders.ts'

/** 拖放目标：连接前/后、文件夹前/内/后、根级空白区。 */
export type ConnectionDropTarget =
  | { kind: 'connection'; id: string; position: 'before' | 'after' }
  | { kind: 'folder'; id: string; position?: 'before' | 'into' | 'after' }
  | { kind: 'root' }

/** 拖动源标识；字符串按连接行处理，兼容既有调用。 */
export type DraggedRow = string | { kind: 'connection' | 'folder'; id: string }

/** 文件夹行的上/下 25% 为排序区，中间 50% 才是移入。 */
export const FOLDER_DROP_ZONE = 0.25

/** 指针位移达到该值立即拿起；不使用任何长按计时器。 */
export const DRAG_THRESHOLD = 4
/** 插入线外框固定高度；不随行高变化，避免撑开大块空白。 */
export const DRAG_INSERT_HEIGHT = 10
/** 这些元素上的按下不参与拖拽：行内按钮、输入框与链接。 */
export const DRAG_EXCLUDE = 'button, input, textarea, select, a, [contenteditable="true"]'
/** 拖到容器上/下边缘时触发自动滚动的感应区高度。 */
export const EDGE_SCROLL = 32
/** 自动滚动每帧的位移像素。 */
export const EDGE_SCROLL_STEP = 8

/** 指针进入容器上/下感应区时返回滚动方向；容器外同样按最近边缘处理。 */
export function edgeScrollDirection(top: number, bottom: number, y: number): -1 | 0 | 1 {
  if (y < top + EDGE_SCROLL) return -1
  if (y > bottom - EDGE_SCROLL) return 1
  return 0
}

/** 拖拽命中用的行矩形；坐标相对树根内容区。 */
export type DragRowRect = {
  kind: 'connection' | 'folder'
  id: string
  depth: number
  top: number
  height: number
}

/** 带层级的投放目标；depth 用于插入线缩进。 */
export type DragTarget = ConnectionDropTarget & { depth: number }

/** 插入线位置：top 相对树根内容区，depth 为目标层级。 */
export type DragPlacement = { top: number; depth: number }

/**
 * 按下→拿起状态机：只认位移，不认时间。
 * 真实鼠标按下即移动，任何长按门槛都会让拖拽 100% 失效。
 */
export class RowDragHold {
  private state: 'idle' | 'pending' | 'dragging' = 'idle'
  private startX = 0
  private startY = 0

  /** 记录按下原点；非主键按下直接拒绝。 */
  begin(event: { button: number; clientX: number; clientY: number }): boolean {
    if (event.button !== 0) return false
    this.state = 'pending'
    this.startX = event.clientX
    this.startY = event.clientY
    return true
  }

  /** 位移达到门限即进入 dragging，之后保持不动。 */
  moved(clientX: number, clientY: number): 'idle' | 'pending' | 'dragging' {
    if (this.state === 'pending' && Math.hypot(clientX - this.startX, clientY - this.startY) >= DRAG_THRESHOLD) this.state = 'dragging'
    return this.state
  }

  end(): void {
    this.state = 'idle'
  }
}

/** 根据指针纵坐标命中拖拽目标；低于最后一行视为根级末尾。 */
export function dropTargetAt(rows: DragRowRect[], dragged: DraggedRow, y: number): DragTarget | undefined {
  if (!rows.length || y < rows[0].top) return undefined
  const source = typeof dragged === 'string' ? { kind: 'connection' as const, id: dragged } : dragged
  const sourceIndex = rows.findIndex(row => row.kind === source.kind && row.id === source.id)
  // 拖文件夹时整棵子树一起移动：指针落在自己的后代上不算命中。
  const subtreeDepth = source.kind === 'folder' && sourceIndex >= 0 ? rows[sourceIndex].depth : undefined
  const hit = rows.find((row, index) => {
    if (row.kind === source.kind && row.id === source.id) return false
    if (subtreeDepth !== undefined && index > sourceIndex && row.depth > subtreeDepth) return false
    // 含下边界：源行带外边距被隐藏时，后续行上移量可能大于行高，
    // 指针正好落在下一行下沿时归给该行，而不是误判成根级末尾。
    return y <= row.top + row.height
  })
  if (!hit) return { kind: 'root', depth: 0 }
  if (hit.kind === 'folder') {
    // 连接拖到文件夹仍保持「整行移入」的既有语义。
    if (source.kind !== 'folder') return { kind: 'folder', id: hit.id, depth: hit.depth + 1 }
    const zone = (y - hit.top) / hit.height
    if (zone < FOLDER_DROP_ZONE) return { kind: 'folder', id: hit.id, position: 'before', depth: hit.depth }
    if (zone > 1 - FOLDER_DROP_ZONE) return { kind: 'folder', id: hit.id, position: 'after', depth: hit.depth }
    return { kind: 'folder', id: hit.id, position: 'into', depth: hit.depth + 1 }
  }
  return { kind: 'connection', id: hit.id, position: y < hit.top + hit.height / 2 ? 'before' : 'after', depth: hit.depth }
}

/**
 * 计算插入线位置。
 * 文件夹“移入”必须落在该文件夹最后一个可见后代之后，才能与 arrangementForDrop
 * “追加到文件夹末尾”的真实落位一致。
 */
export function insertionPlacement(rows: DragRowRect[], target: DragTarget): DragPlacement | undefined {
  const last = rows[rows.length - 1]
  if (target.kind === 'root') return { top: last ? last.top + last.height : 0, depth: 0 }
  const index = rows.findIndex(row => row.kind === target.kind && row.id === target.id)
  if (index < 0) return undefined
  const anchor = rows[index]
  if (target.kind === 'connection') {
    return { top: target.position === 'after' ? anchor.top + anchor.height : anchor.top, depth: anchor.depth }
  }
  if (target.position === 'before' || target.position === 'after') {
    return { top: target.position === 'after' ? anchor.top + anchor.height : anchor.top, depth: anchor.depth }
  }
  let top = anchor.top + anchor.height
  for (let cursor = index + 1; cursor < rows.length && rows[cursor].depth > anchor.depth; cursor += 1) {
    top = rows[cursor].top + rows[cursor].height
  }
  return { top, depth: anchor.depth + 1 }
}

/** 新建草稿在兄弟节点中的插入位：第一个连接之前（文件夹恒排在连接之前）。 */
export function outlineDraftIndex(nodes: OutlineNode[]): number {
  const index = nodes.findIndex(node => node.kind === 'connection')
  return index < 0 ? nodes.length : index
}

export type OutlineConnectionNode = { kind: 'connection'; connection: Connection }
export type OutlineFolderNode = { kind: 'folder'; folder: ConnectionFolder; count: number; children: OutlineNode[] }
export type OutlineNode = OutlineConnectionNode | OutlineFolderNode

export type FolderChoice = { id?: string; name: string; depth: number }

const ROOT_KEY = '\0root'

function parentKey(parentId: string | undefined): string {
  return parentId || ROOT_KEY
}

/** 按 folders / connections 的数组顺序组装树：同层子文件夹在连接之前。 */
export function buildConnectionOutline(
  connections: Connection[],
  folders: ConnectionFolder[],
  options: { search?: string; keepId?: string; keepIds?: ReadonlySet<string> } = {},
): OutlineNode[] {
  const search = (options.search || '').trim().toLowerCase()
  const keep = (id: string) => id === options.keepId || !!options.keepIds?.has(id)
  const byParent = new Map<string, ConnectionFolder[]>()
  for (const folder of folders) {
    const key = parentKey(folder.parentId)
    const list = byParent.get(key)
    if (list) list.push(folder)
    else byParent.set(key, [folder])
  }
  const byFolder = new Map<string, Connection[]>()
  for (const connection of connections) {
    const key = parentKey(connection.folderId)
    const list = byFolder.get(key)
    if (list) list.push(connection)
    else byFolder.set(key, [connection])
  }
  const matches = (text: string) => text.toLowerCase().includes(search)
  // 文件夹名命中时整棵子树保留；否则只保留命中连接所在的祖先链。
  const fullKeep = new Set<string>()
  const keptFolders = new Set<string>()
  const markAncestors = (startId: string | undefined) => {
    const seen = new Set<string>()
    let cursor = startId
    while (cursor && !seen.has(cursor)) {
      keptFolders.add(cursor)
      seen.add(cursor)
      cursor = folders.find(folder => folder.id === cursor)?.parentId
    }
  }
  if (!search) for (const folder of folders) keptFolders.add(folder.id)
  else {
    const keepSubtree = (id: string, seen = new Set<string>()) => {
      if (seen.has(id)) return
      seen.add(id)
      fullKeep.add(id)
      keptFolders.add(id)
      for (const child of byParent.get(id) || []) keepSubtree(child.id, seen)
    }
    for (const folder of folders) {
      if (!matches(folder.name)) continue
      markAncestors(folder.id)
      keepSubtree(folder.id)
    }
    for (const connection of connections) {
      if (!matches(connection.name) && !keep(connection.id)) continue
      markAncestors(connection.folderId)
    }
  }
  const countCache = new Map<string, number>()
  const countAll = (folderId: string, seen = new Set<string>()): number => {
    const cached = countCache.get(folderId)
    if (cached !== undefined) return cached
    let total = (byFolder.get(folderId) || []).length
    if (!seen.has(folderId)) {
      seen.add(folderId)
      for (const child of byParent.get(folderId) || []) total += countAll(child.id, seen)
    }
    countCache.set(folderId, total)
    return total
  }
  const build = (parentKeyValue: string): OutlineNode[] => {
    const nodes: OutlineNode[] = []
    for (const folder of byParent.get(parentKeyValue) || []) {
      if (!keptFolders.has(folder.id)) continue
      nodes.push({ kind: 'folder', folder, count: countAll(folder.id), children: build(folder.id) })
    }
    for (const connection of byFolder.get(parentKeyValue) || []) {
      if (search && !fullKeep.has(parentKeyValue) && !matches(connection.name) && !keep(connection.id)) continue
      nodes.push({ kind: 'connection', connection })
    }
    return nodes
  }
  return build(ROOT_KEY)
}

/** 计算拖放后的连接顺序与所属文件夹；无变化时返回 undefined。 */
export function arrangementForDrop(
  connections: Connection[],
  folders: ConnectionFolder[],
  movedId: string,
  target: ConnectionDropTarget,
): { connections: Connection[]; folders: ConnectionFolder[] } | undefined {
  const moved = connections.find(connection => connection.id === movedId)
  if (!moved) return undefined
  if (target.kind === 'connection' && target.id === movedId) return undefined
  const rest = connections.filter(connection => connection.id !== movedId)
  let index: number
  let folderId: string | undefined
  if (target.kind === 'connection') {
    const anchor = rest.find(connection => connection.id === target.id)
    if (!anchor) return undefined
    index = rest.indexOf(anchor) + (target.position === 'after' ? 1 : 0)
    folderId = anchor.folderId
  } else if (target.kind === 'folder') {
    if (!folders.some(folder => folder.id === target.id)) return undefined
    folderId = target.id
    index = lastIndexIn(rest, c => c.folderId, target.id)
  } else {
    folderId = undefined
    index = lastIndexIn(rest, c => c.folderId, undefined)
  }
  const next = [...rest.slice(0, index), { ...moved, ...(folderId ? { folderId } : {}) }, ...rest.slice(index)]
  if (!folderId) delete next[index].folderId
  return sameArrangementBy(connections, next, c => c.folderId) ? undefined : { connections: next, folders }
}

/** 从本地拖放结果提取单节点意图；不把其他节点或文件夹序列化进请求。 */
export function connectionMoveFromArrangement(connections: Connection[], next: Connection[], id: string, revision: number): ConnectionMoveInput | undefined {
  const moved = next.find(row => row.id === id)
  if (!moved || next.length !== connections.length) return undefined
  const index = next.findIndex(row => row.id === id)
  return {id, revision, beforeId:next[index + 1]?.id ?? null, ...(moved.folderId ? {folderId:moved.folderId} : {})}
}

/** 多选拖放：把 movedIds 按现有相对顺序整体插到目标位置；无变化时返回 undefined。 */
export function arrangementForDropMany(
  connections: Connection[],
  folders: ConnectionFolder[],
  movedIds: readonly string[],
  target: ConnectionDropTarget,
): { connections: Connection[]; folders: ConnectionFolder[] } | undefined {
  const ids = new Set(movedIds)
  const moving = connections.filter(connection => ids.has(connection.id))
  if (!moving.length) return undefined
  if (target.kind === 'connection' && ids.has(target.id)) return undefined
  const rest = connections.filter(connection => !ids.has(connection.id))
  let index: number
  let folderId: string | undefined
  if (target.kind === 'connection') {
    const anchor = rest.find(connection => connection.id === target.id)
    if (!anchor) return undefined
    index = rest.indexOf(anchor) + (target.position === 'after' ? 1 : 0)
    folderId = anchor.folderId
  } else if (target.kind === 'folder') {
    if (!folders.some(folder => folder.id === target.id)) return undefined
    folderId = target.id
    index = lastIndexIn(rest, c => c.folderId, target.id)
  } else {
    folderId = undefined
    index = lastIndexIn(rest, c => c.folderId, undefined)
  }
  const placed = moving.map(connection => {
    const next = { ...connection, ...(folderId ? { folderId } : {}) }
    if (!folderId) delete next.folderId
    return next
  })
  const next = [...rest.slice(0, index), ...placed, ...rest.slice(index)]
  return sameArrangementBy(connections, next, c => c.folderId) ? undefined : { connections: next, folders }
}

/** 文件夹拖放是否合法：不能放进自身或后代，且移动后子树不得突破层级上限。 */
export function folderDropAllowed(folders: ConnectionFolder[], movedId: string, target: ConnectionDropTarget): boolean {
  if (!folders.some(folder => folder.id === movedId)) return false
  if (target.kind === 'root') return true
  if (target.kind !== 'folder') return false
  if (target.id === movedId || folderAncestorIds(folders, target.id).includes(movedId)) return false
  const anchor = folders.find(folder => folder.id === target.id)
  if (!anchor) return false
  const parentId = target.position === 'before' || target.position === 'after' ? anchor.parentId : anchor.id
  return connectionFolderDepth(folders, parentId) + folderSubtreeHeight(folders, movedId) <= CONNECTION_FOLDER_DEPTH_LIMIT
}

/**
 * 计算文件夹拖放后的数组顺序与所属父级；连接本身不动，只改 folders。
 * 拖动文件夹时其子树通过 parentId 整体跟随，不会拆散。
 */
export function arrangementForFolderDrop(
  connections: Connection[],
  folders: ConnectionFolder[],
  movedId: string,
  target: ConnectionDropTarget,
): { connections: Connection[]; folders: ConnectionFolder[] } | undefined {
  const moved = folders.find(folder => folder.id === movedId)
  if (!moved || target.kind === 'connection') return undefined
  if (!folderDropAllowed(folders, movedId, target)) return undefined
  const rest = folders.filter(folder => folder.id !== movedId)
  let parentId: string | undefined
  let index: number
  if (target.kind === 'root') {
    parentId = undefined
    index = lastIndexIn(rest, f => f.parentId, undefined)
  } else {
    const anchor = rest.find(folder => folder.id === target.id)
    if (!anchor) return undefined
    if (target.position === 'before' || target.position === 'after') {
      parentId = anchor.parentId
      index = rest.indexOf(anchor) + (target.position === 'after' ? 1 : 0)
    } else {
      parentId = anchor.id
      index = lastIndexIn(rest, f => f.parentId, anchor.id)
    }
  }
  const next: ConnectionFolder = { id: moved.id, name: moved.name }
  if (parentId) next.parentId = parentId
  const ordered = [...rest.slice(0, index), next, ...rest.slice(index)]
  return sameArrangementBy(folders, ordered, f => f.parentId) ? undefined : { connections, folders: ordered }
}

/** 文件夹子树高度（自身算 1 层）。 */
function folderSubtreeHeight(folders: ConnectionFolder[], id: string, seen = new Set<string>()): number {
  if (seen.has(id)) return 1
  seen.add(id)
  let height = 1
  for (const folder of folders) {
    if (folder.parentId !== id) continue
    height = Math.max(height, 1 + folderSubtreeHeight(folders, folder.id, seen))
  }
  return height
}

/** 在 items 中找最后一个 idOf(item) === targetId 的下标，返回其后插入位；无匹配则追加到末尾。 */
function lastIndexIn<T>(items: T[], idOf: (item: T) => string | undefined, targetId: string | undefined): number {
  let index = -1
  for (let cursor = 0; cursor < items.length; cursor += 1) {
    if ((idOf(items[cursor]) || '') === (targetId || '')) index = cursor
  }
  return index + 1 || items.length
}

/** 比较两组同类型节点的 id 与父级引用是否逐对一致。 */
function sameArrangementBy<T extends { id: string }>(before: T[], after: T[], parentOf: (item: T) => string | undefined): boolean {
  if (before.length !== after.length) return false
  return before.every((row, index) => row.id === after[index].id && (parentOf(row) || '') === (parentOf(after[index]) || ''))
}

/** `新建文件夹`、`新建文件夹 2`…（仅在同级内去重）。 */
export function nextFolderName(folders: ConnectionFolder[], parentId?: string): string {
  const taken = new Set(folders.filter(folder => (folder.parentId || '') === (parentId || '')).map(folder => folder.name))
  if (!taken.has('新建文件夹')) return '新建文件夹'
  let n = 2
  while (taken.has(`新建文件夹 ${n}`) && n < 999) n += 1
  return `新建文件夹 ${n}`.slice(0, CONNECTION_FOLDER_NAME_LIMIT)
}

export function createConnectionFolder(folders: ConnectionFolder[], parentId: string | undefined, name: string): { folders: ConnectionFolder[]; folder: ConnectionFolder } {
  const trimmed = normalizeName(name)
  if (folders.length >= CONNECTION_FOLDER_LIMIT) throw new Error(`文件夹数量不能超过 ${CONNECTION_FOLDER_LIMIT} 个`)
  if (connectionFolderDepth(folders, parentId) >= CONNECTION_FOLDER_DEPTH_LIMIT) throw new Error(`文件夹层级不能超过 ${CONNECTION_FOLDER_DEPTH_LIMIT} 层`)
  const folder: ConnectionFolder = { id: newFolderId(), name: trimmed, ...(parentId ? { parentId } : {}) }
  return { folders: [...folders, folder], folder }
}

export function renameConnectionFolder(folders: ConnectionFolder[], id: string, name: string): ConnectionFolder[] {
  if (!folders.some(folder => folder.id === id)) throw new Error('文件夹不存在')
  const trimmed = normalizeName(name)
  return folders.map(folder => folder.id === id ? { ...folder, name: trimmed } : folder)
}

/** 删除文件夹：子文件夹与其中的连接都上移一层，不删除连接。 */
export function removeConnectionFolder(connections: Connection[], folders: ConnectionFolder[], id: string): { connections: Connection[]; folders: ConnectionFolder[] } {
  const target = folders.find(folder => folder.id === id)
  if (!target) return { connections, folders }
  const nextFolders = folders
    .filter(folder => folder.id !== id)
    .map(folder => {
      if (folder.parentId !== id) return folder
      const promoted: ConnectionFolder = { id: folder.id, name: folder.name }
      if (target.parentId) promoted.parentId = target.parentId
      return promoted
    })
  const nextConnections = connections.map(connection => {
    if (connection.folderId !== id) return connection
    const next = { ...connection }
    if (target.parentId) next.folderId = target.parentId
    else delete next.folderId
    return next
  })
  return { connections: nextConnections, folders: nextFolders }
}

/** 仅把离线→在线的连接记为 newlyLive；自动恢复期间保留上次在线标记，避免恢复完成再判为首次上线。 */
export function advanceLiveConnections(
  previousLive: ReadonlySet<string>,
  connections: readonly Pick<Connection, 'id' | 'live' | 'lifecycle'>[],
): { newlyLive: string[]; nextLive: Set<string> } {
  const newlyLive: string[] = []
  const nextLive = new Set<string>()
  for (const item of connections) {
    if (item.live) {
      if (!previousLive.has(item.id)) newlyLive.push(item.id)
      nextLive.add(item.id)
      continue
    }
    // 自动恢复是短暂离线：保留上次在线标记，恢复完成不按「首次上线」再展开一次。
    const recovering = item.lifecycle?.kind === 'recover' || item.lifecycle?.status === 'queued' || item.lifecycle?.status === 'running'
    if (recovering && previousLive.has(item.id)) nextLive.add(item.id)
  }
  return { newlyLive, nextLive }
}

/** 移动对话框候选：根目录 + 多级文件夹的前序展开。 */
export function folderChoices(folders: ConnectionFolder[]): FolderChoice[] {
  const byParent = new Map<string, ConnectionFolder[]>()
  for (const folder of folders) {
    const key = parentKey(folder.parentId)
    const list = byParent.get(key)
    if (list) list.push(folder)
    else byParent.set(key, [folder])
  }
  const choices: FolderChoice[] = [{ name: '根目录', depth: 0 }]
  const walk = (parentId: string | undefined, depth: number, seen: Set<string>) => {
    for (const folder of byParent.get(parentKey(parentId)) || []) {
      if (seen.has(folder.id)) continue
      seen.add(folder.id)
      choices.push({ id: folder.id, name: folder.name, depth })
      walk(folder.id, depth + 1, seen)
    }
  }
  walk(undefined, 1, new Set<string>())
  return choices
}

function normalizeName(name: string): string {
  const trimmed = name.trim()
  if (!trimmed) throw new Error('文件夹名称不能为空')
  if (trimmed.length > CONNECTION_FOLDER_NAME_LIMIT) throw new Error(`文件夹名称不能超过 ${CONNECTION_FOLDER_NAME_LIMIT} 个字符`)
  return trimmed
}

function newFolderId(): string {
  const cryptoApi = globalThis.crypto as { randomUUID?: () => string } | undefined
  if (cryptoApi?.randomUUID) return cryptoApi.randomUUID()
  return `folder-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}
