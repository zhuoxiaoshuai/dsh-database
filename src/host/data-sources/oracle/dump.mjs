import { oracleFetchTypeHandler } from './temporal.mjs'

/** 转储读取：数字/日期按字符串取回（与会话 NLS 格式一致），逐批拉取后统一转字面量。 */
export async function readOracleDumpRows(connection, sql) {
  const oracle = (await import('oracledb')).default
  const result = await connection.execute(String(sql), [], { resultSet: true, prefetchRows: 200, fetchArraySize: 200, fetchTypeHandler: oracleFetchTypeHandler(oracle) })
  if (!result?.resultSet) return []
  const rows = []
  try {
    while (true) {
      const page = await result.resultSet.getRows(200)
      if (!page.length) break
      for (const row of page) rows.push(row)
    }
  } finally {
    await result.resultSet.close()
  }
  return rows
}