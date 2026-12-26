/** 转储读取：OceanBase Oracle 驱动走 resultSet 分批取原始行数组。 */
export async function readOceanbaseOracleDumpRows(connection, sql) {
  const result = await connection.execute(String(sql), [], { resultSet: true })
  if (!result?.resultSet) return Array.isArray(result?.rows) ? result.rows : []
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