import { displayBytes } from '../../shared/redis-bytes.ts'

export type KeyFolder = { label: string; path: string; key?: string; children: KeyFolder[]; count: number }
type MutableFolder = { label: string; key?: string; kids: Map<string, MutableFolder>; count: number }

/** 按 ":" 归组已加载的 Key；count 为该前缀下已加载 Key 的数量。 */
export function buildKeyTree(names: string[]): { folders: KeyFolder[]; leaves: string[] } {
  const root = new Map<string, MutableFolder>()
  const leaves: string[] = []
  const seen = new Set<string>()
  for (const name of names) {
    if (seen.has(name)) continue
    seen.add(name)
    if (!name.includes(':')) { leaves.push(name); continue }
    let kids = root
    let node: MutableFolder | undefined
    for (const part of name.split(':')) {
      node = kids.get(part)
      if (!node) { node = { label: part, kids: new Map(), count: 0 }; kids.set(part, node) }
      node.count += 1
      kids = node.kids
    }
    if (node) node.key = name
  }
  const freeze = (node: MutableFolder, prefix: string): KeyFolder => {
    // 原值用于拼接上一级路径（字节层面切分），展示值再转义，避免二进制段造成路径碰撞。
    const rawPath = prefix ? `${prefix}:${node.label}` : node.label
    const children = [...node.kids.values()].map(child => freeze(child, rawPath))
    return { label: displayBytes(node.label), path: displayBytes(rawPath), ...(node.key ? { key: node.key } : {}), children, count: node.count }
  }
  return { folders: [...root.values()].map(node => freeze(node, '')), leaves }
}

/** 默认自动展开的可见行预算；超过后只展开顶层，避免“加载全部”一次挂载上万行。 */
export const KEY_TREE_AUTO_EXPAND_BUDGET = 500

/** 仅含 Key 本身的末端目录在树里直接渲染成 Key 行，不参与展开。 */
const isKeyLeaf = (folder: KeyFolder): boolean => !folder.children.length && folder.key !== undefined

const subtreeRows = (folder: KeyFolder): number =>
  isKeyLeaf(folder) ? 1 : 1 + (folder.key ? 1 : 0) + folder.children.reduce((sum, child) => sum + subtreeRows(child), 0)

/** 默认展开的目录路径：预算内全部展开到 Key 层；超预算只展开顶层目录。 */
export function defaultExpandedFolders(folders: readonly KeyFolder[], budget = KEY_TREE_AUTO_EXPAND_BUDGET): Set<string> {
  const paths = new Set<string>()
  const total = folders.reduce((sum, folder) => sum + subtreeRows(folder), 0)
  const collect = (folder: KeyFolder) => {
    if (isKeyLeaf(folder)) return
    paths.add(folder.path)
    folder.children.forEach(collect)
  }
  if (total <= budget) folders.forEach(collect)
  else folders.forEach(folder => { if (!isKeyLeaf(folder)) paths.add(folder.path) })
  return paths
}

/** 目录下包含的全部 Key（含目录本身对应的 Key）。 */
export function folderKeys(folder: KeyFolder): string[] {
  const keys: string[] = folder.key ? [folder.key] : []
  for (const child of folder.children) keys.push(...folderKeys(child))
  return keys
}

/** 指定 Key 的目录链（顶层到直接父目录）；顶层平铺 Key 返回空数组。 */
export function keyFolderPaths(folders: readonly KeyFolder[], key: string): string[] {
  const find = (folder: KeyFolder): string[] | undefined => {
    if (folder.key === key) return isKeyLeaf(folder) ? [] : [folder.path]
    for (const child of folder.children) {
      const found = find(child)
      if (found) return [folder.path, ...found]
    }
    return undefined
  }
  for (const folder of folders) {
    const found = find(folder)
    if (found) return found
  }
  return []
}
