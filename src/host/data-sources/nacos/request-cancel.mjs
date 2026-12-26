/** Nacos 配置读取/发现共用的取消检查。 */
export function ensureActive(signal) {
  if (signal?.aborted) throw Object.assign(new Error('Nacos 请求已取消。'), { code: 'cancelled' })
}
