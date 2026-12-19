import { isRecord, type ConnectionFolder } from './workbench.ts'

export const CONNECTION_FOLDER_LIMIT = 50
export const CONNECTION_FOLDER_DEPTH_LIMIT = 5
export const CONNECTION_FOLDER_NAME_LIMIT = 40
export const CONNECTION_FOLDER_ID_LIMIT = 160

/** 读取磁盘/旧数据里的文件夹：非法项丢弃，绝不抛错。 */
export function readConnectionFolders(value: unknown): ConnectionFolder[] {
  if (!Array.isArray(value)) return []
  const folders: ConnectionFolder[] = []
  const ids = new Set<string>()
  for (const item of value) {
    if (folders.length >= CONNECTION_FOLDER_LIMIT) break
    if (!isRecord(item)) continue
    const id = typeof item.id === 'string' ? item.id.trim() : ''
    if (!id || id.length > CONNECTION_FOLDER_ID_LIMIT || ids.has(id)) continue
    const name = typeof item.name === 'string' ? item.name.trim() : ''
    if (!name) continue
    const parentId = typeof item.parentId === 'string' ? item.parentId.trim() : ''
    ids.add(id)
    folders.push({
      id,
      name: name.slice(0, CONNECTION_FOLDER_NAME_LIMIT),
      ...(parentId && parentId !== id ? { parentId } : {}),
    })
  }
  // 未知父级与自引用统一提升为根级，避免渲染时出现悬挂节点。
  for (const folder of folders) {
    if (folder.parentId && !ids.has(folder.parentId)) delete folder.parentId
  }
  breakFolderCycles(folders)
  enforceFolderDepth(folders)
  return folders
}

/** 严格校验（organize 请求）：任何异常数据都拒绝，不做静默修正。 */
export function validateConnectionFolders(value: unknown): ConnectionFolder[] {
  if (!Array.isArray(value)) throw new Error('文件夹列表格式不正确')
  if (value.length > CONNECTION_FOLDER_LIMIT) throw new Error(`文件夹数量不能超过 ${CONNECTION_FOLDER_LIMIT} 个`)
  const folders: ConnectionFolder[] = []
  const ids = new Set<string>()
  for (const item of value) {
    if (!isRecord(item)) throw new Error('文件夹项格式不正确')
    const id = typeof item.id === 'string' ? item.id.trim() : ''
    if (!id) throw new Error('文件夹 id 不能为空')
    if (id.length > CONNECTION_FOLDER_ID_LIMIT) throw new Error('文件夹 id 过长')
    if (ids.has(id)) throw new Error('文件夹 id 重复')
    const name = typeof item.name === 'string' ? item.name.trim() : ''
    if (!name) throw new Error('文件夹名称不能为空')
    if (name.length > CONNECTION_FOLDER_NAME_LIMIT) throw new Error(`文件夹名称不能超过 ${CONNECTION_FOLDER_NAME_LIMIT} 个字符`)
    const rawParent = item.parentId
    let parentId: string | undefined
    if (rawParent !== undefined && rawParent !== null) {
      if (typeof rawParent !== 'string') throw new Error('文件夹上级格式不正确')
      parentId = rawParent.trim()
      if (!parentId) throw new Error('文件夹上级不能为空')
      if (parentId === id) throw new Error('文件夹不能以自身为上级')
    }
    ids.add(id)
    folders.push({ id, name, ...(parentId ? { parentId } : {}) })
  }
  for (const folder of folders) {
    if (folder.parentId && !ids.has(folder.parentId)) throw new Error('文件夹上级不存在')
  }
  // 环检测：沿父链向上，命中访问过节点即视为环。
  for (const folder of folders) {
    const seen = new Set<string>([folder.id])
    let cursor = folder.parentId
    while (cursor) {
      if (seen.has(cursor)) throw new Error('文件夹层级存在循环引用')
      seen.add(cursor)
      cursor = folders.find(item => item.id === cursor)?.parentId
    }
  }
  for (const folder of folders) {
    if (connectionFolderDepth(folders, folder.id) > CONNECTION_FOLDER_DEPTH_LIMIT) {
      throw new Error(`文件夹层级不能超过 ${CONNECTION_FOLDER_DEPTH_LIMIT} 层`)
    }
  }
  return folders
}

/** 从文件夹列表提取 id 集合；3 处同形调用统一复用。 */
export function folderIdSet(folders: readonly { id: string }[]): Set<string> {
  return new Set(folders.map(folder => folder.id))
}

/** 祖先文件夹 id，从最外层到直接父级；根级返回空数组。 */
export function folderAncestorIds(folders: readonly ConnectionFolder[], id: string): string[] {
  const byId = new Map(folders.map(folder => [folder.id, folder]))
  const chain: string[] = []
  const seen = new Set<string>([id])
  let cursor = byId.get(id)?.parentId
  while (cursor && byId.has(cursor) && !seen.has(cursor)) {
    chain.unshift(cursor)
    seen.add(cursor)
    cursor = byId.get(cursor)?.parentId
  }
  return chain
}

/** 文件夹深度：根级文件夹为 1；缺省 id（根目录）为 0。 */
export function connectionFolderDepth(folders: readonly ConnectionFolder[], id?: string): number {
  if (!id) return 0
  return folderAncestorIds(folders, id).length + 1
}

function breakFolderCycles(folders: ConnectionFolder[]): void {
  const byId = new Map(folders.map(folder => [folder.id, folder]))
  for (const folder of folders) {
    const seen = new Set<string>([folder.id])
    let cursor = folder.parentId
    while (cursor) {
      if (seen.has(cursor)) {
        delete folder.parentId
        break
      }
      seen.add(cursor)
      cursor = byId.get(cursor)?.parentId
    }
  }
}

function enforceFolderDepth(folders: ConnectionFolder[]): void {
  // 按浅到深处理，父级被提升后子级深度随之变浅。
  const ordered = [...folders].sort((a, b) => connectionFolderDepth(folders, a.id) - connectionFolderDepth(folders, b.id))
  for (const folder of ordered) {
    if (connectionFolderDepth(folders, folder.id) > CONNECTION_FOLDER_DEPTH_LIMIT) delete folder.parentId
  }
}
