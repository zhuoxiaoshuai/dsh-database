import { sql as mysqlSql } from '../mysql/driver.mjs'

/** MySQL 兼容模式：除 id 外全部继承 MySQL 的 SQL 钩子，不复制实现。 */
export const sql = Object.freeze({ ...mysqlSql, id: 'oceanbase-mysql' })
