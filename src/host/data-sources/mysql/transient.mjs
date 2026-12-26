/**
 * TiDB 4.0 集群在 PD 短暂不可用时返回 `[tikv:9001]PD server timeout`。
 * 这类错误只影响当前语句（语句没有执行），连接本身仍然可用，重试一次即可，
 * 不能当成连接丢失，更不能因此把表列表渲染成空。
 */
const PD_TIMEOUT_TEXT = /PD server timeout|tikv:9001/i

export function isPdTimeout(error) {
  if (!error || typeof error !== 'object') return false
  if (Number(error.errno) === 9001) return true
  return PD_TIMEOUT_TEXT.test(String(error.message || error.sqlMessage || ''))
}

/**
 * 只对 PD 超时做一次立即重试；取消、连接中断、业务拒绝都不重试。
 * work 每次调用都要重新计算自己的超时预算。
 */
export async function retryPdTimeout(work, attempts = 2) {
  let last
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try { return await work() }
    catch (error) {
      last = error
      if (attempt === attempts - 1 || error?.cancelled || !isPdTimeout(error)) throw error
    }
  }
  throw last
}

/** 权限类：换一条语句同样没有权限，降级只会掩盖真实原因。 */
export const PERMISSION_ERRNOS = new Set([1044, 1045, 1142, 1143, 1227, 1370, 1410, 1698])
const PERMISSION_CODES = new Set([
  'ER_DBACCESS_DENIED_ERROR', 'ER_ACCESS_DENIED_ERROR', 'ER_TABLEACCESS_DENIED_ERROR',
  'ER_COLUMNACCESS_DENIED_ERROR', 'ER_SPECIFIC_ACCESS_DENIED_ERROR', 'ER_PROCACCESS_DENIED_ERROR',
  'ER_HOST_NOT_PRIVILEGED',
])
const PERMISSION_TEXT = /command denied|access denied|not allowed to|没有.*权限/i

export function isPermissionError(error) {
  if (!error || typeof error !== 'object') return false
  if (PERMISSION_ERRNOS.has(Number(error.errno))) return true
  if (PERMISSION_CODES.has(String(error.code || ''))) return true
  return PERMISSION_TEXT.test(String(error.sqlMessage || error.message || ''))
}

/** 连接中断：换语句也一样失败，必须如实报，不能拿降级结果冒充。 */
export const CONNECTION_ERRNOS = new Set([2002, 2003, 2006, 2013, 2055])
export const CONNECTION_CODES = new Set([
  'ECONNRESET', 'ECONNREFUSED', 'ECONNABORTED', 'EPIPE',
  'PROTOCOL_CONNECTION_LOST', 'PROTOCOL_ENQUEUE_AFTER_FATAL_ERROR',
  'PROTOCOL_ENQUEUE_AFTER_QUIT', 'PROTOCOL_ENQUEUE_AFTER_DESTROY',
  'ER_CONNECTION_KILLED', 'ER_SERVER_SHUTDOWN', 'ER_CLIENT_INTERACTION_TIMEOUT',
])

export function isConnectionLostError(error) {
  if (!error || typeof error !== 'object') return false
  if (error.fatal === true) return true
  if (CONNECTION_ERRNOS.has(Number(error.errno))) return true
  return CONNECTION_CODES.has(String(error.code || ''))
}

/**
 * 语句级超时：mysql2 的 `Query inactivity timeout`（PROTOCOL_SEQUENCE_TIMEOUT）
 * 与服务端 ER_QUERY_TIMEOUT。字典算不出来（TiDB 上 PD 超时前驱动就会先超时），
 * 属于“字典不可用”，可以降级到 SHOW；它与连接中断要分开判定。
 */
export const STATEMENT_TIMEOUT_CODES = new Set(['PROTOCOL_SEQUENCE_TIMEOUT'])

/** 瞬时语句超时（含 TiDB PD 超时）：只影响当前批次，不应永久熔断能力或字典路径。 */
export function isStatementTimeoutError(error) {
  if (!error || typeof error !== 'object') return false
  if (isPdTimeout(error)) return true
  const code = String(error.code || '')
  return STATEMENT_TIMEOUT_CODES.has(code) || code === 'ER_QUERY_TIMEOUT'
}

/** 字典本身不可用：表/列不存在、被服务端拒绝计算等。 */
export const DICTIONARY_ERRNOS = new Set([1051, 1054, 1105, 1109, 1146, 3024])
const DICTIONARY_CODES = new Set([
  'ER_BAD_TABLE_ERROR', 'ER_BAD_FIELD_ERROR', 'ER_UNKNOWN_ERROR', 'ER_UNKNOWN_TABLE',
  'ER_NO_SUCH_TABLE', 'ER_QUERY_TIMEOUT', 'ER_INTERNAL_ERROR',
])
const DICTIONARY_TEXT = /information_schema|doesn't exist|does not exist|unknown (table|column)/i

/**
 * 是否允许把“字典查询失败”降级成 SHOW 系列。
 * 权限 / 连接中断 / 取消一律不降级；其余只认明确的字典类错误与语句超时，避免掩盖其它失败。
 */
export function canFallbackToShow(error) {
  if (!error || typeof error !== 'object' || error.cancelled) return false
  if (isPermissionError(error) || isConnectionLostError(error)) return false
  if (isPdTimeout(error)) return true
  if (STATEMENT_TIMEOUT_CODES.has(String(error.code || ''))) return true
  if (DICTIONARY_ERRNOS.has(Number(error.errno))) return true
  if (DICTIONARY_CODES.has(String(error.code || ''))) return true
  return DICTIONARY_TEXT.test(String(error.sqlMessage || error.message || ''))
}

/** 确定性字典不可用：只有这类错误才允许熔断字典路径；瞬时超时/权限/断连不在其中。 */
export function isDictionaryUnavailableError(error) {
  if (!error || typeof error !== 'object' || error.cancelled) return false
  if (isPermissionError(error) || isConnectionLostError(error) || isStatementTimeoutError(error)) return false
  if (DICTIONARY_ERRNOS.has(Number(error.errno))) return true
  if (DICTIONARY_CODES.has(String(error.code || ''))) return true
  return DICTIONARY_TEXT.test(String(error.sqlMessage || error.message || ''))
}
