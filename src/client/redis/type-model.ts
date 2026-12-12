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
