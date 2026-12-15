import { sqlDriverCapabilities } from '../../../shared/data-sources/sql-capabilities.ts'
import { sql as mysqlSql } from '../mysql/driver.mjs'

/** MySQL 兼容模式沿用 MySQL 的 SQL 钩子。 */
export const sql = Object.freeze({ ...mysqlSql, id: 'oceanbase-mysql', ...sqlDriverCapabilities('oceanbase-mysql') })
