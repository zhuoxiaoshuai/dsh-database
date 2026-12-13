import { sqlProviderCapabilities } from '../../../shared/data-sources/sql-capabilities.ts'
import { postgresqlDialect } from './driver.mjs'
import * as connection from './connection.mjs'
import * as catalog from './catalog.mjs'
import * as policy from './policy.mjs'
import * as maintenance from './maintenance.mjs'
import { postgresqlRuntime } from './runtime.mjs'

/** 管理性关停与网络层错误才判为会话不可继续；语句超时（57014）不算连接丢失。 */
const LOST_CODES = /^(?:0800[0-6]|08006|57P0[123])$/
const LOST_TEXT = /ECONNRESET|EPIPE|ECONNREFUSED|ETIMEDOUT|Connection terminated|Client has encountered a connection error/i

const isLost = error => LOST_CODES.test(String(error?.code || '')) || LOST_TEXT.test(String(error?.message || ''))
const isFatalQuery = (error, flags = {}) => {
  if (flags.aborted || flags.truncated || flags.cancelled || error?.cancelled) return true
  return isLost(error)
}
const isFatalCatalog = error => !error?.cancelled && isLost(error)

export const postgresqlProvider = Object.freeze({
  id: 'postgresql', family: 'sql',
  runtime: postgresqlRuntime,
  capabilities: Object.freeze({ ...sqlProviderCapabilities('postgresql'), showStatement: false }),
  connection,
  driver: postgresqlDialect,
  catalog,
  policy,
  maintenance,
  recovery: Object.freeze({
    discardOnCancel: true,
    // statement_timeout 命中后会话仍可用，但未完成的事务状态不可信，按需丢弃。
    discardOnTimeout: error => String(error?.code || '') === '57014',
    isFatalCatalog,
    isFatalQuery,
  }),
})
