import { sqlProviderCapabilities } from '../../../shared/data-sources/sql-capabilities.ts'
import { sqliteDialect } from './driver.mjs'
import * as connection from './connection.mjs'
import * as catalog from './catalog.mjs'
import * as policy from './policy.mjs'
import * as maintenance from './maintenance.mjs'
import { sqliteRuntime } from './runtime.mjs'

// 人工维护全开放（结构 + 网格改数）；SQL 页写入仍由连接级只读锁控制，AI 通道按环境分级。
const isFatalCatalog = error => !error?.cancelled && /database disk image is malformed|file is not a database|disk I\/O error/i.test(String(error?.message || ''))
const isFatalQuery = (error, flags = {}) => !!flags.aborted || !!flags.cancelled || !!error?.cancelled

export const sqliteProvider = Object.freeze({
  id: 'sqlite', family: 'sql',
  runtime: sqliteRuntime,
  capabilities: Object.freeze({ ...sqlProviderCapabilities('sqlite'), showStatement: false }),
  connection,
  driver: sqliteDialect,
  catalog,
  policy,
  maintenance,
  recovery: Object.freeze({
    discardOnCancel: true,
    // 超时由宿主终止进程处理；普通 SQL 错误不应该被当成超时退役会话。
    discardOnTimeout: () => false,
    isFatalCatalog,
    isFatalQuery,
  }),
})
