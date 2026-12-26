/** 转储读取：数组行 + BigInt 读数，保留整数精度。 */
export function readSqliteDumpRows(connection, sql) {
  const prepared = connection.prepare(String(sql))
  if (typeof prepared.setReturnArrays === 'function') prepared.setReturnArrays(true)
  if (typeof prepared.setReadBigInts === 'function') prepared.setReadBigInts(true)
  return prepared.all()
}