const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

export function formatByteValue(value) {
  const bytes = Buffer.from(value.buffer, value.byteOffset, value.byteLength)
  try {
    const text = utf8.decode(bytes)
    if (!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(text)) return text
  } catch { /* non-text bytes use an exact hexadecimal representation */ }
  return '0x' + bytes.toString('hex')
}

export function mysqlBinaryField(field) {
  return field?.columnType === 16 || field?.columnType === 255
    || field?.characterSet === 63 && [15, 249, 250, 251, 252, 253, 254].includes(field.columnType)
}

export function formatMysqlValue(value, field) {
  if (value == null) return null
  if (field?.columnType === 16 && value instanceof Uint8Array) {
    return '0b' + Array.from(value, byte => byte.toString(2).padStart(8, '0')).join('')
  }
  return formatFetchedValue(value, 'mysql')
}

/**
 * @param {unknown} value
 * @param {string} _dialect
 * @param {((value: string) => string) | undefined} normalizeOracle
 * @returns {string | null}
 */
export function formatFetchedValue(value, _dialect, normalizeOracle) {
  if (value === null || value === undefined) return null
  if (value instanceof Uint8Array) return formatByteValue(value)
  if (typeof value === 'string') return normalizeOracle ? normalizeOracle(value) : value
  if (normalizeOracle) return normalizeOracle(String(value))
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}


export { isBinaryCell, isBinaryColumnType, isBinaryPlaceholder, looksLikeJson, isLongCell, formatPreview, formatGridCell } from '../shared/cell-format.mjs'
