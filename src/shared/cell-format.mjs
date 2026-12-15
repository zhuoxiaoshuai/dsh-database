const BLOB_PLACEHOLDER = /^\[BLOB \d+ bytes\]$/
const GRID_CELL_LIMIT = 80

export function isBinaryCell(result, column, value) {
  return Array.isArray(result?.binaryColumns) ? result.binaryColumns.includes(column) : isBinaryPlaceholder(value)
}

export const isBinaryColumnType = type => /^(?:(?:tiny|medium|long)?blob|binary|varbinary|bit|geometry|point|linestring|polygon|multi(?:point|linestring|polygon)|geometrycollection|raw|long raw)(?:\b|\()/i.test(String(type || ''))

/** @param {string | null | undefined} value */
export function isBinaryPlaceholder(value) {
  return typeof value === 'string' && BLOB_PLACEHOLDER.test(value)
}

/** @param {string | null | undefined} value */
export function looksLikeJson(value) {
  if (typeof value !== 'string') return false
  const text = value.trim()
  if (!text || (text[0] !== '{' && text[0] !== '[')) return false
  try {
    JSON.parse(text)
    return true
  } catch {
    return false
  }
}

/** @param {string | null | undefined} value */
export function isLongCell(value) {
  if (value == null || value === '') return false
  if (isBinaryPlaceholder(value)) return true
  return value.length > GRID_CELL_LIMIT || value.includes('\n') || looksLikeJson(value)
}

/**
 * @param {string | null} value
 * @param {number} [limit]
 */
export function formatPreview(value, limit = 100) {
  if (value === null) return 'NULL'
  if (value === '') return '""'
  return value.length > limit ? value.slice(0, limit) + '…' : value
}

/**
 * 与 formatGridCell 相同的显示文本，同时返回是否在 limit 处被截断，避免调用方重复格式化。
 * @param {string | null} value
 * @param {number} [limit]
 * @returns {{ text: string, truncated: boolean }}
 */
export function formatGridCellDetail(value, limit = GRID_CELL_LIMIT) {
  if (value === null) return { text: 'NULL', truncated: false }
  if (value === '') return { text: '""', truncated: false }
  if (isBinaryPlaceholder(value)) return { text: value, truncated: false }
  const compact = value.replace(/\s+/g, ' ').trim()
  const truncated = compact.length > limit
  return { text: truncated ? compact.slice(0, limit) + '…' : compact, truncated }
}

/**
 * @param {string | null} value
 * @param {number} [limit]
 */
export function formatGridCell(value, limit = GRID_CELL_LIMIT) {
  return formatGridCellDetail(value, limit).text
}
