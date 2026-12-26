/** 转储读取：流式收集原始行数组（mssql arrayRowMode）。 */
export function readSqlServerDumpRows(pool, sql, signal) {
  return new Promise((resolve, reject) => {
    const request = pool.request()
    request.arrayRowMode = true
    request.stream = true
    let metadata = [], rows = [], done = false
    const finish = error => {
      if (done) return
      done = true
      signal?.removeEventListener?.('abort', onAbort)
      if (error) reject(error)
      else resolve(rows)
    }
    const onAbort = () => {
      try { request.cancel() } catch { /* ignore */ }
      finish(Object.assign(new Error('已取消。'), { cancelled: true }))
    }
    if (signal?.aborted) return onAbort()
    signal?.addEventListener?.('abort', onAbort, { once: true })
    request.on('recordset', columns => { metadata = columns || [] })
    request.on('row', row => {
      if (done) return
      rows.push(Array.isArray(row) ? row : metadata.map(column => row?.[column.name]))
    })
    request.on('error', error => finish(error))
    request.on('done', () => finish())
    request.query(String(sql))
  })
}