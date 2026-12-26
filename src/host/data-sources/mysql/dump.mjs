import { DRIVER_TIMEOUTS } from '../../request-timeouts.mjs'

/** 转储读取：保留驱动原始值（Date / Buffer / 数字 / 字符串），不做展示层格式化。 */
export async function readMysqlDumpRows(connection, sql) {
  const [rows] = await connection.promise().query({ sql: String(sql), timeout: DRIVER_TIMEOUTS.query, rowsAsArray: true })
  return Array.isArray(rows) ? rows : []
}