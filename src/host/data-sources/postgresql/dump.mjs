/** 转储读取：rowMode=array 获取原始行值（pg 对 numeric 给字符串、bytea 给 Buffer，直接可转字面量）。 */
export async function readPostgresDumpRows(connection, sql) {
  const result = await connection.query({ text: String(sql), rowMode: 'array' })
  return Array.isArray(result?.rows) ? result.rows : []
}