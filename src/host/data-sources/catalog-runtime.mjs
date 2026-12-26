import { connectionFailure } from '../connection-failure.mjs'
import { METADATA_BUDGET_MS, OPTIONAL_METADATA_BUDGET_MS, sourceContext } from '../source-runtime.mjs'

/**
 * 目录/表统计失败的统一分类：
 * - fatal：取消、连接中断、认证、配置错误，必须原样上抛并触发连接恢复；
 * - permission：权限不足，只作为 unavailable 返回，不隐式降级到另一条 SQL；
 * - unavailable：语句超时、字典缺失等可降级错误。
 * 方言通过谓词补充自己的错误码集合，公共层不感知方言码值。
 */
export function catalogErrorKind(error, { isFatal, isStatementTimeout, isPermission } = {}) {
  if (error?.cancelled || error?.code === 'request_cancelled' || error?.name === 'AbortError') return 'fatal'
  if (typeof isStatementTimeout === 'function' && isStatementTimeout(error)) return 'unavailable'
  if (typeof isFatal === 'function' && isFatal(error)) return 'fatal'
  const category = connectionFailure(error)
  if (['cancelled', 'network', 'authentication', 'configuration'].includes(category)) return 'fatal'
  if (category === 'permission' || (typeof isPermission === 'function' && isPermission(error))) return 'permission'
  return 'unavailable'
}

/**
 * 元数据预算：读取请求上下文中的 deadline / optionalDeadline，没有上下文时按公共常量计算。
 * 预算耗尽统一抛 METADATA_BUDGET（operation 失败域），避免被连接恢复策略误判为网络超时。
 */
export function createMetadataBudget({
  signal,
  context = sourceContext(signal),
  now = () => Date.now(),
  message = '元数据读取预算已用完。',
  optionalMessage = message,
} = {}) {
  const started = now()
  const deadline = context?.deadline ?? started + METADATA_BUDGET_MS
  const optionalDeadline = Math.min(deadline, context?.optionalDeadline ?? started + OPTIONAL_METADATA_BUDGET_MS)
  const target = optional => (optional ? optionalDeadline : deadline)
  const remaining = (optional = false) => Math.max(0, target(optional) - now())
  const check = (optional = false) => {
    const left = target(optional) - now()
    if (left <= 0) throw Object.assign(new Error(optional ? optionalMessage : message), { code: 'METADATA_BUDGET' })
  }
  const timeout = (cap, optional = false) => {
    check(optional)
    return Math.max(1, Math.min(cap, target(optional) - now()))
  }
  return { deadline, optionalDeadline, remaining, check, timeout }
}

/**
 * 连接级缓存：WeakMap<connection, Map<key, { value, storedAt }>>。
 * 连接对象被替换（重连）后缓存自然失效；支持 TTL、条数上限与 refresh 立即失效。
 */
export function createConnectionMemo({ ttlMs = Infinity, maxEntries = Infinity, now = () => Date.now() } = {}) {
  const stores = new WeakMap()
  const bucket = connection => {
    let map = stores.get(connection)
    if (!map) { map = new Map(); stores.set(connection, map) }
    return map
  }
  const fresh = entry => entry && !(ttlMs !== Infinity && now() - entry.storedAt >= ttlMs)
  return {
    read(connection, key, { refresh = false } = {}) {
      const map = bucket(connection)
      if (refresh) { map.delete(key); return undefined }
      const entry = map.get(key)
      if (!fresh(entry)) { if (entry) map.delete(key); return undefined }
      return entry.value
    },
    write(connection, key, value) {
      const map = bucket(connection)
      if (maxEntries !== Infinity && !map.has(key) && map.size >= maxEntries) map.delete(map.keys().next().value)
      map.set(key, { value, storedAt: now() })
      return value
    },
    take(connection, key, { refresh = false } = {}) {
      const value = this.read(connection, key, { refresh })
      if (value !== undefined) bucket(connection).delete(key)
      return value
    },
    delete(connection, key) { bucket(connection).delete(key) },
    clear(connection) { bucket(connection).clear() },
  }
}