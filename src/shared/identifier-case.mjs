// 标识符引号与大小写折叠的纯函数；供查询结果维护与后续方言复用。
/** @param {string} value @returns {string} */
export function unquoteIdentifier(value) {
  if (typeof value !== 'string' || value.length < 2) return value
  const open = value[0]
  const close = value[value.length - 1]
  if (open === '[') return close === ']' ? value.slice(1, -1).replaceAll(']]', ']') : value
  if (open !== '"' && open !== '`') return value
  if (close !== open) return value
  return value.slice(1, -1).replaceAll(open + open, open)
}

/** @param {'upper' | 'lower' | 'preserve'} casePolicy @param {string} value @returns {string} */
export function foldIdentifier(casePolicy, value) {
  if (typeof value !== 'string' || !value) return value
  const open = value[0]
  const close = value[value.length - 1]
  const quoted = value.length >= 2
    && ((open === '"' && close === '"') || (open === '`' && close === '`') || (open === '[' && close === ']'))
  if (quoted) return unquoteIdentifier(value)
  if (casePolicy === 'upper') return value.toUpperCase()
  if (casePolicy === 'lower') return value.toLowerCase()
  return value
}
