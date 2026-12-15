import type { Dialect } from '../../../shared/workbench.ts'

export const CONNECTION_GROUPS = [
  { id: 'structured', title: '结构化', hint: '关系型数据库' },
  { id: 'unstructured', title: '非结构化', hint: 'Key-Value / 缓存' },
  { id: 'middleware', title: '中间件', hint: '消息与配置中心' },
] as const
export type ConnectionGroupId = typeof CONNECTION_GROUPS[number]['id']

/** 连接类型分组只跟随数据源 family，避免在界面里硬编码方言清单。 */
export function connectionGroupOf(family: string): ConnectionGroupId {
  if (family === 'sql') return 'structured'
  if (family === 'redis') return 'unstructured'
  return 'middleware'
}

/** 按分组过滤可选类型；没有命中的分组不返回，避免渲染空块。 */
export function groupConnectionTypes<T extends Dialect>(
  dialects: readonly T[],
  familyOf: (dialect: T) => string,
  matches: (dialect: T) => boolean = () => true,
) {
  return CONNECTION_GROUPS.map(group => ({
    ...group,
    dialects: dialects.filter(dialect => connectionGroupOf(familyOf(dialect)) === group.id && matches(dialect)),
  })).filter(group => group.dialects.length > 0)
}

/** 搜索只匹配类型显示名与方言 id，空查询视为全部命中。 */
export function matchesConnectionType(query: string, name: string, id: string): boolean {
  const needle = query.trim().toLowerCase()
  return !needle || name.toLowerCase().includes(needle) || id.toLowerCase().includes(needle)
}
