export const catalogLabels: Record<string, string> = { objects: '对象数量', dataBytes: '数据大小', indexBytes: '索引大小', charset: '字符集', collation: '排序规则', name: '字段名', type: '类型', nullable: '允许空值', defaultValue: '默认值', defaultvalue: '默认值', comment: '注释', extra: '自增 / Identity', key: '键', precision: '精度', scale: '小数位', length: '长度' }
export const catalogValue = (v: unknown) => v === null || v === undefined ? '未提供' : typeof v === 'object' ? JSON.stringify(v) : String(v)
export type FormattedQuantity = { value: string; unit?: string }
const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const
function finiteNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? n : null
}
/** 字节自动进位：B/KB 取整，MB 及以上固定 1 位小数；未知返回 null。 */
export function formatBytes(value: unknown): FormattedQuantity | null {
  const n = finiteNumber(value)
  if (n === null) return null
  let scaled = n, index = 0
  while (scaled >= 1024 && index < BYTE_UNITS.length - 1) { scaled /= 1024; index += 1 }
  return { value: index >= 2 ? scaled.toFixed(1) : String(Math.round(scaled)), unit: BYTE_UNITS[index] }
}
/** 列表等纯文本场景：值与单位拼成一行，未知显示 —。 */
export function formatBytesText(value: unknown): string {
  const parts = formatBytes(value)
  return parts ? `${parts.value} ${parts.unit}` : '—'
}
/** 计数千分位；未知返回 null。 */
export function formatCount(value: unknown): FormattedQuantity | null {
  const n = finiteNumber(value)
  return n === null ? null : { value: Math.round(n).toLocaleString('en-US') }
}
