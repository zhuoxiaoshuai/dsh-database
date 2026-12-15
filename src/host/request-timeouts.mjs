// Host 外层 deadline 略长于驱动超时，避免统一落到连接层的 30 秒错误。
export const HOST_TIMEOUTS = Object.freeze({
  connect: 15_000,
  connectTest: 10_000,
  // 远端/高延迟 Oracle 上字典查询（尤其 DDL、存储、类型上下文）10 秒级预算不够用；
  // Host 兜底放宽到 25 秒，仍小于 query 的 32 秒。
  catalog: 25_000,
  query: 32_000,
  maintenance: 45_000,
  queue: 30_000,
  redisKeySuggest: 5_000,
  // 后台表统计要容纳「字段探测 + SHOW + 字典回退」三段：任一超时都降级到字典而不是整批丢弃。
  tableStats: 10_000,
})

export const DRIVER_TIMEOUTS = Object.freeze({
  connect: 10_000,
  connectProbe: 5_000,
  connectTransportSec: 8,
  // 单条字典 SQL 的驱动超时；高延迟链路上 10 秒会先于总预算触发 DPI-1067。
  metadata: 15_000,
  // SHOW TABLE STATUS 是全库扫描，与「只查指定表」的字典回退分开计时，避免慢库吃掉整批预算。
  tableStatsShow: 3_500,
  // SHOW 能力探测失败后单项回退字典的预算：只补缺的字段，不允许把十几秒的慢路径搬回来。
  fallback: 2_500,
  queryConnect: 10_000,
  query: 25_000,
  // 服务端 MAX_EXECUTION_TIME 必须小于驱动超时，否则驱动会先报 Query inactivity timeout。
  queryServer: 20_000,
  write: 30_000,
  maintenanceConnect: 10_000,
  maintenanceCall: 10_000,
})

export function hostDeadlineFor(action) {
  if (action === 'manual-query') return Infinity
  if (action === 'connect' || action === 'reconnect' || action === 'revive') return HOST_TIMEOUTS.connect
  if (action === 'connectTest') return HOST_TIMEOUTS.connectTest
  if (action === 'catalog') return HOST_TIMEOUTS.catalog
  if (action === 'redis-key-suggest') return HOST_TIMEOUTS.redisKeySuggest
  if (action === 'maintenance') return HOST_TIMEOUTS.maintenance
  if (action === 'table-stats') return HOST_TIMEOUTS.tableStats
  if (action === 'query' || action === 'browse') return HOST_TIMEOUTS.query
  return HOST_TIMEOUTS.query
}

export function hostTimeoutMessage(action, ms = hostDeadlineFor(action)) {
  const seconds = Math.round(ms / 1000)
  if (action === 'maintenance') return '维护超时，结果未知；正在取消对应请求，请核验实际状态，不要直接重试。'
  if (action === 'catalog') return `读取元数据超过 ${seconds} 秒，正在取消对应请求。`
  if (action === 'browse') return `表数据执行超过 ${seconds} 秒，正在取消对应请求。`
  if (action === 'redis-key-suggest') return `Key 补全查询超过 ${seconds} 秒，正在取消对应请求。`
  if (action === 'table-stats') return `表统计读取超过 ${seconds} 秒，已跳过本批后台统计。`
  return `查询超过 ${seconds} 秒，已超时；正在取消对应请求，写入结果须先核验。`
}

export function connectTimeoutMessage(testOnly) {
  const seconds = Math.round((testOnly ? HOST_TIMEOUTS.connectTest : HOST_TIMEOUTS.connect) / 1000)
  return `连接超时（${seconds} 秒），已终止本次连接，请检查网络及数据库地址。`
}
