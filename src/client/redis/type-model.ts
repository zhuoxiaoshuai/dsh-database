/** Redis TYPE 原始值 → 图标族。模块类型（ReJSON-RL / TSDB-TYPE / MBbloom-- 等）在此收敛。 */
export type RedisTypeFamily =
  | 'string' | 'list' | 'hash' | 'set' | 'zset' | 'stream'
  | 'bitmap' | 'hyperloglog' | 'geo' | 'json' | 'timeseries' | 'bloom'

const FAMILIES = new Set<string>([
  'string', 'list', 'hash', 'set', 'zset', 'stream', 'bitmap', 'hyperloglog', 'geo', 'json', 'timeseries', 'bloom',
])

/** 展示用短名：未知类型原样返回（小写），空值返回空串。 */
export function redisTypeLabel(type: string | undefined): string {
  if (!type) return ''
  const value = type.toLowerCase()
  if (value === 'rejson-rl' || value === 'json') return 'json'
  if (value === 'tsdb-type' || value === 'timeseries') return 'timeseries'
  if (value.includes('bloom')) return 'bloom'
  if (value === 'geospatial' || value === 'geohash') return 'geo'
  return value
}

/** 认不出的类型（含 TYPE 返回空、加载中）返回 undefined，由调用方回退到中性图标。 */
export function redisTypeFamily(type: string | undefined): RedisTypeFamily | undefined {
  const label = redisTypeLabel(type)
  return FAMILIES.has(label) ? label as RedisTypeFamily : undefined
}

/** Key 树类型筛选里“其他”的哨兵值（匹配未知/空类型）。 */
export const REDIS_KEY_TYPE_FILTER_OTHER = '__other__'

/** 类型筛选判定：空筛选全部通过；其他只匹配无法识别出类型的 Key。 */
export function redisKeyTypeMatches(type: string | undefined, filter: string): boolean {
  if (!filter) return true
  const family = redisTypeFamily(type)
  return filter === REDIS_KEY_TYPE_FILTER_OTHER ? !family : family === filter
}
