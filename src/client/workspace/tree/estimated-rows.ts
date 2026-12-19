/**
 * 表统计的紧凑展示：估算值只用于扫视，不是精确行数。
 * < 1000 原样；1000–999999 一位小数 + k；>= 1000000 一位小数 + m；去掉多余的 .0。
 * 无效值（非数字、负数、非有限数）返回 null，由调用方决定不渲染。
 */
export function formatEstimatedRows(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  if (!Number.isFinite(n) || n < 0) return null
  const rounded = Math.round(n)
  if (rounded < 1000) return String(rounded)
  const scaled = rounded < 1_000_000 ? rounded / 1000 : rounded / 1_000_000
  const unit = rounded < 1_000_000 ? 'k' : 'm'
  const text = (Math.round(scaled * 10) / 10).toFixed(1).replace(/\.0$/, '')
  return `${text}${unit}`
}

/** 悬停时的完整数值：千分位 + 估算声明。 */
export function estimatedRowsTitle(value: unknown): string {
  const n = Number(value)
  const full = Number.isFinite(n) && n >= 0 ? Math.round(n).toLocaleString('en-US') : ''
  const base = full ? `估算约 ${full} 行（统计估算，非精确行数；精确值请 COUNT(*)）` : '统计估算，非精确行数；精确值请 COUNT(*)'
  return base
}