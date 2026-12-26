export const MANUAL_READ_MAX_BYTES = 8 * 1024 * 1024
export const MANUAL_READ_MAX_MB = Math.round(MANUAL_READ_MAX_BYTES / 1024 / 1024)
export const MANUAL_TRUNCATED_MESSAGE = `结果超过 ${MANUAL_READ_MAX_MB} MB 内存上限，已截断；请加 LIMIT 或缩小查询范围。`

export function appendManualRow(rows, bytes, _limit, values) {
  const size = Buffer.byteLength(JSON.stringify(values))
  if (bytes + size > MANUAL_READ_MAX_BYTES) return { rows, bytes, truncated: true }
  rows.push(values)
  return { rows, bytes: bytes + size, truncated: false }
}
