import { parseRedisCommand } from '../shared/redis-command.ts'

type Rule = string | [string, string]
const configuredRules = (): Rule[] => {
  try {
    const value: unknown = JSON.parse(process.env.DSH_REDIS_COMMAND_BLACKLIST || '[]')
    if (!Array.isArray(value) || value.some(rule => typeof rule === 'string' ? !rule.trim() : !Array.isArray(rule) || rule.length !== 2 || rule.some(part => typeof part !== 'string' || !part.trim()))) throw new Error()
    return value as Rule[]
  } catch { throw new Error('Host Redis 命令黑名单配置无效。') }
}

/** Only Host configuration controls the blacklist. Empty by default. */
export function authorizeRedisCommand(command: string, rules: Rule[] = configuredRules()): string[] {
  const args = parseRedisCommand(command)
  const name = args[0].toUpperCase(), sub = args[1]?.toUpperCase()
  if (rules.some(rule => typeof rule === 'string' ? rule.toUpperCase() === name : rule[0].toUpperCase() === name && rule[1].toUpperCase() === sub)) throw new Error('此 Redis 命令被 Host 配置禁止。')
  return args
}

/** 明确的只读命令集合；未列出的命令（含新版本命令）按写入处理。 */
const READ_ONLY_COMMANDS = new Set([
  'GET', 'MGET', 'STRLEN', 'GETRANGE', 'SUBSTR', 'GETBIT', 'BITCOUNT', 'BITPOS', 'BITFIELD_RO',
  'EXISTS', 'TYPE', 'TTL', 'PTTL', 'EXPIRETIME', 'PEXPIRETIME', 'KEYS', 'SCAN', 'RANDOMKEY', 'DBSIZE',
  'HGET', 'HMGET', 'HGETALL', 'HEXISTS', 'HKEYS', 'HVALS', 'HLEN', 'HSTRLEN', 'HRANDFIELD', 'HSCAN',
  'LLEN', 'LRANGE', 'LINDEX', 'LPOS',
  'SCARD', 'SMEMBERS', 'SISMEMBER', 'SMISMEMBER', 'SRANDMEMBER', 'SSCAN', 'SINTER', 'SUNION', 'SDIFF', 'SINTERCARD',
  'ZCARD', 'ZCOUNT', 'ZSCORE', 'ZMSCORE', 'ZRANGE', 'ZRANGEBYSCORE', 'ZREVRANGE', 'ZREVRANGEBYSCORE',
  'ZRANGEBYLEX', 'ZREVRANGEBYLEX', 'ZRANK', 'ZREVRANK', 'ZRANDMEMBER', 'ZSCAN', 'ZINTER', 'ZUNION', 'ZDIFF', 'ZINTERCARD', 'ZLEXCOUNT',
  'XLEN', 'XRANGE', 'XREVRANGE', 'XREAD', 'XPENDING',
  'GEOPOS', 'GEODIST', 'GEOHASH', 'GEOSEARCH', 'GEORADIUS_RO', 'GEORADIUSBYMEMBER_RO',
  'PFCOUNT', 'INFO', 'PING', 'ECHO', 'TIME', 'LASTSAVE', 'ROLE', 'LOLWUT', 'WAIT', 'EVAL_RO', 'EVALSHA_RO',
])

/** 只读锁判定：明确只读才放行，其余（含未知命令）一律按写入处理。 */
export function isRedisReadOnlyCommand(command: string): boolean {
  const args = parseRedisCommand(command)
  const name = args[0].toUpperCase(), sub = (args[1] || '').toUpperCase()
  if (name === 'CONFIG') return sub === 'GET'
  if (name === 'CLIENT') return ['LIST', 'INFO', 'GETNAME', 'ID'].includes(sub)
  if (name === 'ACL') return ['WHOAMI', 'LIST', 'GETUSER', 'CAT'].includes(sub)
  if (name === 'CLUSTER') return ['INFO', 'NODES', 'SLOTS', 'SHARDS', 'COUNTKEYSINSLOT', 'KEYSLOT', 'MYID', 'MYSHARDID', 'LINKS', 'REPLICAS'].includes(sub)
  if (name === 'MEMORY') return ['USAGE', 'STATS', 'DOCTOR'].includes(sub)
  if (name === 'OBJECT') return ['ENCODING', 'FREQ', 'IDLETIME', 'REFCOUNT', 'HELP'].includes(sub)
  if (name === 'SLOWLOG') return ['GET', 'LEN', 'HELP'].includes(sub)
  if (name === 'LATENCY') return ['LATEST', 'HISTORY', 'HELP'].includes(sub)
  if (name === 'SCRIPT') return sub === 'EXISTS'
  if (name === 'PUBSUB') return ['CHANNELS', 'NUMSUB', 'NUMPAT', 'SHARDCHANNELS', 'SHARDNUMSUB'].includes(sub)
  return READ_ONLY_COMMANDS.has(name)
}
