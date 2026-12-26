import type { Connection } from '../../../shared/workbench.ts'

/** 「最近使用过的」的类型历史：只记方言 id，最近使用在前。 */
export const RECENT_DIALECTS_KEY = 'dsh.database.recent-dialects'
/** 本地历史最多留 8 个类型，够覆盖常用组合又不至于让列表膨胀。 */
export const RECENT_DIALECTS_LIMIT = 8
/** 选择页只展示 4 张卡片。 */
export const RECENT_DIALECTS_VISIBLE = 4

type DialectId = Connection['dialect']

const isDialectId = (value: unknown): value is DialectId => typeof value === 'string' && value.length > 0

/** 读取本地历史；坏数据或非数组一律当空历史，不影响选择页可用。 */
export function parseRecentDialects(raw: string | null): DialectId[] {
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter(isDialectId).slice(0, RECENT_DIALECTS_LIMIT) : []
  } catch { return [] }
}

/** 把一次使用提到最前：已在首位时返回原数组，供 React 跳过重渲染。 */
export function pushRecentDialect(previous: readonly DialectId[], dialect: DialectId): DialectId[] {
  if (previous[0] === dialect) return previous as DialectId[]
  return [dialect, ...previous.filter(item => item !== dialect)].slice(0, RECENT_DIALECTS_LIMIT)
}

/**
 * 选择页要展示的类型：真实使用历史在前，再用连接列表倒序补位，
 * 这样没有历史记录时也不会空着，且新建的连接类型能立刻进榜。
 */
export function mergeRecentDialects(used: readonly DialectId[], connections: readonly Pick<Connection, 'dialect'>[], visible = RECENT_DIALECTS_VISIBLE): DialectId[] {
  const seen = new Set<DialectId>()
  const list: DialectId[] = []
  for (const dialect of [...used, ...[...connections].reverse().map(row => row.dialect)]) {
    if (seen.has(dialect)) continue
    seen.add(dialect)
    list.push(dialect)
    if (list.length >= visible) break
  }
  return list
}
