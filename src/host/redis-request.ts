
const REDIS_DB = /^(0|[1-9]\d{0,4})$/

/** Shared Redis reads multiplex on the connection and cancel without quarantining it. */
export function redisWorkerInterruption(action: string, operation: unknown) {
  const sharedRead = action === 'redis-scan' || action === 'redis-key-suggest' || action === 'redis-metadata'
    || (action === 'redis-key' && (operation === undefined || operation === 'read'))
  const unknown = action === 'redis-command' || (action === 'redis-key' && !sharedRead)
  return {
    sharedRead,
    cancelMessage: unknown ? 'Redis 操作已取消，执行结果未知，请核验。' : undefined,
    closedMessage: unknown ? 'Redis 连接已关闭，执行结果未知，请核验。' : undefined,
  }
}

export function assertRedisDatabaseId(database: string): string {
  if (!REDIS_DB.test(database) || Number(database) > 65535) throw new Error('Redis DB 编号必须为 0–65535。')
  return database
}

export function assertRedisClusterDatabase(database: string | undefined, mode: unknown): void {
  if (mode === 'cluster' && database !== undefined && database !== '' && database !== '0') throw new Error('Redis 集群只使用 DB 0。')
}

const REDIS_STRUCTURED_ACTIONS = ['redis-scan', 'redis-key-suggest', 'redis-key', 'redis-metadata'] as const
type RedisAction = typeof REDIS_STRUCTURED_ACTIONS[number]

export function isRedisStructuredAction(action: string): action is RedisAction {
  return (REDIS_STRUCTURED_ACTIONS as readonly string[]).includes(action)
}

export function redisRequestDatabase(raw: unknown, mode: unknown): string | undefined {
  const database = raw === undefined || raw === '' ? undefined : assertRedisDatabaseId(String(raw))
  assertRedisClusterDatabase(database, mode)
  return database
}

/** 结构化浏览请求保留已校验的目标库号。命令由标准文本入口处理。 */
export function redisPreparedInput(action: RedisAction, input: Record<string, unknown>, database: string | undefined): Record<string, unknown> {
  const scope = database === undefined || database === '' ? {} : { database: assertRedisDatabaseId(database) }
  // withTypes 决定该页是否补 TYPE：只接受布尔 true，其余值一律不带，避免把任意对象透传给 worker。
  if (action === 'redis-scan') return { cursor: input.cursor, match: input.match, ...(input.withTypes === true ? { withTypes: true } : {}), ...scope }
  if (action === 'redis-key-suggest') return { prefix: input.prefix, ...scope }
  if (action === 'redis-metadata') return { ...(typeof input.command === 'string' ? { command: input.command } : {}), ...scope }
  // key 是 latin1 字节串，这里原样透传：驱动层负责还原字节，二次解析会把 \\x41 变成 A。
  const { command: _command, args: _args, ...rest } = input
  return { ...rest, ...scope }
}
