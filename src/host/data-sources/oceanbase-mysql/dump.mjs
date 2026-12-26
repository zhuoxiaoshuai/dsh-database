import { readMysqlDumpRows } from '../mysql/dump.mjs'

/** OceanBase MySQL 与 MySQL 连接句柄一致，直接复用 mysql2 的原始行读取。 */
export async function readOceanbaseMysqlDumpRows(connection, sql) {
  return readMysqlDumpRows(connection, sql)
}