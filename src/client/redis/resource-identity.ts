/** Redis 资源身份键：连接 id、代次与 database 的唯一拼接口径（消费者只做等值比较）。 */
export function redisResourceIdentity(connection: { id: string; generation?: string }, database: string): string {
  return `${connection.id}\0${connection.generation || ''}\0${database}`
}
