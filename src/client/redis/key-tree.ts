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
