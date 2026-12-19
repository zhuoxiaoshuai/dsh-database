import type { ConnectionFolder } from '../shared/workbench.ts'

/**
 * 连接树的只读视图（连接查询用）。
 *
 * 只做三件事：拼文件夹路径、按路径段模糊匹配、按连接名/ID 模糊匹配。
 * 不读工作台、不登录、不参与目标解析——文件夹只用于「列连接」的筛选。
 */

/** 文件夹的完整路径（用 / 连接）；根级返回空串。 */
export function folderPathOf(folders: readonly ConnectionFolder[], id?: string): string {
  const names: string[] = []
  const seen = new Set<string>()
  let cursor = id
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor)
    const folder = folders.find(item => item.id === cursor)
    if (!folder) break
    names.unshift(folder.name)
    cursor = folder.parentId
  }
  return names.join('/')
}

const normalize = (value: string): string => value.trim().toLocaleLowerCase()

const segments = (value: string): string[] =>
  value.split(/[\\/]+/).map(part => normalize(part)).filter(Boolean)

/**
 * 路径逐段匹配：查询段必须**连续**出现在路径段中，段内按包含匹配、大小写不敏感。
 *
 * - `dev` 命中 `dev`、`dev/a`、`dev/b`
 * - `dev/a` 命中 `dev/a` 及其子层，不会命中 `dev/b/a`
 * - `a` 命中任意层级的 `a`
 */
export function matchFolderPath(path: string, query: string): boolean {
  const needle = segments(query)
  if (needle.length === 0) return true
  const hay = path.split('/').map(normalize).filter(Boolean)
  for (let start = 0; start + needle.length <= hay.length; start += 1) {
    if (needle.every((part, offset) => hay[start + offset].includes(part))) return true
  }
  return false
}

/** 连接名/ID 模糊匹配：ID 精确命中优先，名称按包含匹配。 */
export function matchConnectionTarget(input: { id: string; name: string }, query: string): boolean {
  const needle = normalize(query)
  if (!needle) return true
  return normalize(input.id) === needle || normalize(input.name).includes(needle)
}
