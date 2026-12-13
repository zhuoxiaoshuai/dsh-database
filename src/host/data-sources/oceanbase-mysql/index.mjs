import { sqlProviderCapabilities } from '../../../shared/data-sources/sql-capabilities.ts'
import { oceanbaseMysqlDialect } from './driver.mjs'
import * as connection from './connection.mjs'
import * as catalog from '../mysql/catalog.mjs'
import * as policy from './policy.mjs'
import * as maintenance from './maintenance.mjs'
import { oceanbaseMysqlRuntime } from './runtime.mjs'
import { mysqlProvider } from '../mysql/index.mjs'

export const oceanbaseMysqlProvider = Object.freeze({
  id: 'oceanbase-mysql', family: 'sql',
  runtime: oceanbaseMysqlRuntime,
  // 结构维护在真实实例验证前不开放；数据维护沿用 MySQL。
  capabilities: Object.freeze({ ...sqlProviderCapabilities('oceanbase-mysql'), showStatement: true }),
  connection, driver: oceanbaseMysqlDialect, catalog, policy, maintenance,
  // 超时与丢连判定与 MySQL 完全一致，复用同一份冻结对象。
  recovery: mysqlProvider.recovery,
})
