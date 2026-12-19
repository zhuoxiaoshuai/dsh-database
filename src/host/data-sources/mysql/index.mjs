import { sqlProviderCapabilities } from '../../../shared/data-sources/sql-capabilities.ts'
import { mysqlDialect } from './driver.mjs'
import * as connection from './connection.mjs'
import * as catalog from './catalog.mjs'
import * as policy from './policy.mjs'
import * as maintenance from './maintenance.mjs'
import { mysqlRuntime } from './runtime.mjs'

const TIMEOUT_CODES = new Set(['ETIMEDOUT', 'PROTOCOL_SEQUENCE_TIMEOUT'])
// 语句超时（PROTOCOL_SEQUENCE_TIMEOUT）只说明这条会话的协议状态不确定，要丢弃会话；
// 它不代表连接已丢失，判成 lost 会把一次可重试的超时升级成降级 + 重连。
const LOST_CODES = new Set(['ECONNRESET', 'EPIPE', 'ECONNREFUSED', 'ETIMEDOUT', 'PROTOCOL_CONNECTION_LOST', 'PROTOCOL_ENQUEUE_AFTER_FATAL_ERROR', 'PROTOCOL_ENQUEUE_AFTER_QUIT', 'PROTOCOL_ENQUEUE_AFTER_DESTROY'])
const isTimeout = error => TIMEOUT_CODES.has(error?.code)
const isLost = error => error?.fatal === true || LOST_CODES.has(error?.code)
const isFatalQuery = (error, flags = {}) => {
  if (flags.aborted || flags.truncated || flags.cancelled || error?.cancelled) return true
  return isLost(error)
}
const isFatalCatalog = error => !error?.cancelled && isLost(error)

export const mysqlProvider = Object.freeze({
  id: 'mysql', family: 'sql',
  runtime: mysqlRuntime,
  capabilities: Object.freeze({ ...sqlProviderCapabilities('mysql'), showStatement: true }),
  connection,
  driver: mysqlDialect,
  catalog,
  policy,
  maintenance,
  recovery: Object.freeze({
    discardOnCancel: true,
    discardOnTimeout: isTimeout,
    isFatalCatalog,
    isFatalQuery,
  }),
})
