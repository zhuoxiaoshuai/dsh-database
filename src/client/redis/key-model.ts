import type { RedisValue } from '../../shared/redis-result.ts'
import { formatValue } from '../workspace/parts/formatted-cell-value.ts'
import { displayBytes, encodeTextBytes, isBytesString, toBytesString } from '../../shared/redis-bytes.ts'
import { base64FromBytes, bytesFromBase64 } from '../../shared/base64-bytes.ts'
import { redisTypeFamily } from './type-model.ts'

export type ViewKind = 'string' | 'table' | 'stream' | 'bitmap' | 'card' | 'raw'
export type StringEncoding = 'text' | 'json' | 'hex' | 'binary'
export interface KeyColumn { key: string; label: string }
export interface KeyRow { id: string; cells: Record<string, string> }
export interface KeyCard { count?: string; lines: { label: string; value: string }[] }

const TABLE_TYPES = new Set(['hash', 'list', 'set', 'zset', 'geo', 'timeseries'])
const LABELS: Record<string, string> = {
  string: 'String', hash: 'Hash', list: 'List', set: 'Set', zset: 'ZSet', json: 'Json', geo: 'Geo',
  stream: 'Stream', bitmap: 'Bit', hyperloglog: 'HyperLogLog', bloom: 'Bloom', timeseries: 'TimeSeries', none: 'none',
}

export function viewKind(keyType: string, encoding: string): ViewKind {
  if ((keyType === 'string' || keyType === 'bitmap') && encoding === 'bit') return 'bitmap'
  if (keyType === 'bitmap') return 'bitmap'
  if (keyType === 'string' || keyType === 'json') return 'string'
  if (keyType === 'stream') return 'stream'
  if (keyType === 'hyperloglog' || keyType === 'bloom') return 'card'
  if (TABLE_TYPES.has(keyType)) return 'table'
  return 'raw'
}

export function typeLabel(keyType: string): string {
  if (!keyType) return 'none'
  return LABELS[keyType] || keyType[0].toUpperCase() + keyType.slice(1)
}

/** 集合类类型的默认排序列：SCAN 顺序不稳定，默认按字段/成员升序展示。 */
export function defaultSortKey(keyType: string, scoreSort: boolean): string | undefined {
  if (scoreSort) return 'score'
  if (keyType === 'hash') return 'field'
  if (keyType === 'set' || keyType === 'geo') return 'member'
  return undefined
}

export function tableColumns(keyType: string): KeyColumn[] {
  if (keyType === 'hash') return [{ key: 'field', label: 'Key' }, { key: 'value', label: 'Value' }, { key: 'ttl', label: 'TTL' }]
  if (keyType === 'list') return [{ key: 'value', label: 'Value' }]
  if (keyType === 'set') return [{ key: 'member', label: 'Member' }]
  if (keyType === 'zset') return [{ key: 'score', label: 'Score' }, { key: 'member', label: 'Member' }]
  if (keyType === 'geo') return [{ key: 'member', label: 'Member' }, { key: 'lon', label: 'Lon' }, { key: 'lat', label: 'Lat' }]
  if (keyType === 'timeseries') return [{ key: 'time', label: 'Time' }, { key: 'value', label: 'Value' }]
  if (keyType === 'stream') return [{ key: 'id', label: 'ID' }, { key: 'fields', label: 'Fields' }]
  if (keyType === 'bitmap') return [{ key: 'offset', label: 'Offset' }, { key: 'bit', label: 'Bit' }]
  return []
}

export function filterRows(rows: KeyRow[], columns: KeyColumn[], keyword: string): KeyRow[] {
  const needle = keyword.trim().toLocaleLowerCase()
  if (!needle) return rows
  return rows.filter(row => [row.id, ...columns.map(column => displayCell(row.cells[column.key]))].join('\n').toLocaleLowerCase().includes(needle))
}

/** 单元格渲染：driver 返回的是 latin1 字节串，编码值回退路径可能已是普通文本，两种都兼容。 */
export function displayCell(value: string | undefined, options?: { keepNewlines?: boolean }): string {
  const text = value ?? ''
  return isBytesString(text) ? displayBytes(text, options) : text
}

export function filterTime(rows: KeyRow[], from: string, to: string): KeyRow[] {
  const start = from.trim() === '' ? undefined : Number(from)
  const end = to.trim() === '' ? undefined : Number(to)
  if (start === undefined && end === undefined) return rows
  return rows.filter(row => {
    const time = Number(row.cells.time)
    if (!Number.isFinite(time)) return false
    if (start !== undefined && Number.isFinite(start) && time < start) return false
    if (end !== undefined && Number.isFinite(end) && time > end) return false
    return true
  })
}

export function sortRows(rows: KeyRow[], key: string, direction: 'asc' | 'desc'): KeyRow[] {
  const factor = direction === 'asc' ? 1 : -1
  return [...rows].sort((left, right) => {
    const a = left.cells[key] ?? (key === 'id' ? left.id : '')
    const b = right.cells[key] ?? (key === 'id' ? right.id : '')
    const an = Number(a), bn = Number(b)
    if (a !== '' && b !== '' && Number.isFinite(an) && Number.isFinite(bn)) return (an - bn) * factor
    return a.localeCompare(b) * factor
  })
}

export function rowSubmittable(keyType: string, values: Record<string, string>): boolean {
  const filled = (key: string) => (values[key] ?? '').trim() !== ''
  if (keyType === 'hash' || keyType === 'stream') return filled('field')
  if (keyType === 'list') return filled('value')
  if (keyType === 'set') return filled('member')
  if (keyType === 'zset') return filled('member') && filled('score') && Number.isFinite(Number(values.score))
  if (keyType === 'geo') return filled('member') && filled('lon') && filled('lat') && Number.isFinite(Number(values.lon)) && Number.isFinite(Number(values.lat))
  if (keyType === 'timeseries') return filled('value') && /^\d+$/.test((values.time ?? '').trim())
  if (keyType === 'bitmap') return /^\d+$/.test((values.offset ?? '').trim()) && (values.bit === '0' || values.bit === '1')
  return false
}

const COPY_COLUMN: Record<string, string> = {
  hash: 'value', list: 'value', set: 'member', zset: 'member', geo: 'member', timeseries: 'value', stream: 'fields', bitmap: 'bit',
}

export function rowCopyText(keyType: string, row: KeyRow): string {
  const key = COPY_COLUMN[keyType]
  return displayCell(key ? row.cells[key] : Object.values(row.cells).join('\t'))
}

export function rowPreview(row: KeyRow): string {
  return Object.entries(row.cells).map(([key, value]) => `${key}: ${displayCell(value)}`).join('\n')
}

export function presentEncoding(encoding: StringEncoding, value: string, binary?: { base64: string; length: number }): { text: string; editable: boolean; invalidJson: boolean } {
  if (encoding === 'hex') return { text: formatHex(binary ? bytesFromBase64(binary.base64) : utf8(value)), editable: false, invalidJson: false }
  if (encoding === 'binary') {
    const length = binary?.length ?? utf8(value).length
    const encoded = binary?.base64 ?? base64Text(value)
    return { text: `长度 ${length} 字节\n${encoded}`, editable: false, invalidJson: false }
  }
  if (encoding === 'json') {
    let invalidJson = false
    try { JSON.parse(value) } catch { invalidJson = true }
    return { text: invalidJson ? value : formatValue(value, 'json'), editable: true, invalidJson }
  }
  return { text: value, editable: true, invalidJson: false }
}

export function rejectStringSave(encoding: StringEncoding, value: string): string | undefined {
  if (encoding === 'hex' || encoding === 'binary') return '当前编码只读。'
  if (encoding === 'json') {
    try { JSON.parse(value) } catch { return 'JSON 无效，未写入。' }
  }
  return undefined
}

export function nextPage(keyType: string, cursor: string, offset: number): { cursor: string; offset: number } {
  if (keyType === 'list' || keyType === 'bitmap') return { cursor: '0', offset: offset + 100 }
  return { cursor: cursor || '0', offset: 0 }
}

export function detailRows(detail: { keyType?: unknown; rows?: unknown; value?: unknown; offset?: unknown }): KeyRow[] {
  if (Array.isArray(detail.rows)) {
    return detail.rows.flatMap(row => {
      if (!row || typeof row !== 'object' || !('id' in row)) return []
      const id = String((row as { id: unknown }).id)
      const source = 'cells' in row && (row as { cells?: unknown }).cells && typeof (row as { cells?: unknown }).cells === 'object' ? (row as { cells: Record<string, unknown> }).cells : {}
      const cells = Object.fromEntries(Object.entries(source).map(([key, value]) => [key, value == null ? '' : String(value)]))
      return id ? [{ id, cells }] : []
    })
  }
  return rowsFromEncoded(String(detail.keyType || ''), (detail.value as { result?: RedisValue } | undefined)?.result, Number(detail.offset) || 0)
}

export function detailCard(detail: { card?: unknown }): KeyCard | undefined {
  const card = detail.card
  if (!card || typeof card !== 'object') return undefined
  const count = 'count' in card && (card as { count?: unknown }).count != null ? String((card as { count: unknown }).count) : undefined
  const lines = Array.isArray((card as { lines?: unknown }).lines)
    ? (card as { lines: { label?: unknown; value?: unknown }[] }).lines.map(line => ({ label: String(line?.label ?? ''), value: String(line?.value ?? '') }))
    : []
  return { count, lines }
}

export function stringFromDetail(detail: { value?: unknown }): { text: string; binary?: { base64: string; length: number }; truncated: boolean } {
  const encoded = detail.value as { result?: RedisValue; truncated?: boolean } | undefined
  const value = encoded?.result
  const truncated = encoded?.truncated === true
  if (value?.type === 'binary') {
    // 非 UTF-8 字节无法直接当文本显示：Text 视图用 \xNN 转义串（可读、可核验），
    // 原始字节仍通过 Hex / Binary 视图查看。转义串不能回写，因此该视图只读。
    return { text: displayBytes(toBytesString(bytesFromBase64(value.value))), binary: { base64: String(value.value), length: value.length }, truncated }
  }
  if (value && 'value' in value && (value.type === 'string' || value.type === 'integer')) return { text: String(value.value ?? ''), truncated }
  return { text: '', truncated }
}

function rowsFromEncoded(keyType: string, value: RedisValue | undefined, offset: number): KeyRow[] {
  if (!value || !('value' in value) || !Array.isArray(value.value)) return []
  if (keyType === 'list' && value.type === 'array') return value.value.map((item, index) => ({ id: String(offset + index + 1), cells: { index: String(offset + index), value: redisText(item) } }))
  if (keyType === 'set' && (value.type === 'set' || value.type === 'array')) return value.value.map((item, index) => ({ id: String(index + 1), cells: { member: redisText(item) } }))
  if (keyType === 'hash' && value.type === 'map') {
    return value.value.map((pair, index) => {
      const [left, right] = Array.isArray(pair) ? pair : []
      return { id: String(index + 1), cells: { field: redisText(left), value: redisText(right), ttl: '-1' } }
    })
  }
  if (keyType === 'zset' && value.type === 'map') {
    return value.value.map((pair, index) => {
      const [left, right] = Array.isArray(pair) ? pair : []
      return { id: String(index + 1), cells: { member: redisText(left), score: redisText(right) } }
    })
  }
  return []
}

function redisText(value: RedisValue | undefined): string {
  if (!value || value.type === 'nil' || value.type === 'truncated') return ''
  // 二进制值转成 \xNN 展示，既看得见字节也能原样回写（旧写法 "(binary, N bytes)" 无法回写）。
  if (value.type === 'binary') return displayBytes(toBytesString(bytesFromBase64(value.value)))
  if ('value' in value && typeof value.value === 'string') return value.value
  return ''
}

function utf8(value: string): Uint8Array {
  return new TextEncoder().encode(value)
}
function base64Text(value: string): string {
  return base64FromBytes(utf8(value))
}
function formatHex(bytes: Uint8Array): string {
  return [...bytes].map(byte => byte.toString(16).padStart(2, '0').toUpperCase()).join(' ')
}

/** 只基于当前已加载（且经搜索过滤）的 Key 统计，不发起新请求、不代表全库。 */
export function redisLoadedStats(names: readonly string[], keyTypes: Readonly<Record<string, string>>): {
  total: number
  byType: { label: string; count: number }[]
  prefixes: { prefix: string; count: number }[]
} {
  const typeCounts = new Map<string, number>()
  const prefixCounts = new Map<string, number>()
  for (const name of names) {
    const family = redisTypeFamily(keyTypes[name])
    const label = family ? typeLabel(family) : '其他'
    typeCounts.set(label, (typeCounts.get(label) ?? 0) + 1)
    const raw = isBytesString(name) ? name : encodeTextBytes(name)
    const colon = raw.indexOf(':')
    const prefix = colon > 0 ? displayBytes(raw.slice(0, colon)) : '（无前缀）'
    prefixCounts.set(prefix, (prefixCounts.get(prefix) ?? 0) + 1)
  }
  const byType = [...typeCounts.entries()].map(([label, count]) => ({ label, count }))
    .sort((left, right) => right.count - left.count || left.label.localeCompare(right.label))
  const prefixes = [...prefixCounts.entries()].map(([prefix, count]) => ({ prefix, count }))
    .sort((left, right) => right.count - left.count || left.prefix.localeCompare(right.prefix)).slice(0, 5)
  return { total: names.length, byType, prefixes }
}

export interface RedisKeyMeta { memoryBytes?: number; encoding?: string; idleSeconds?: number }

/** 从 redis-key read 的 detail 里取宿主附带的元信息；缺失/非法字段直接忽略。 */
export function redisKeyMeta(detail: unknown): RedisKeyMeta | undefined {
  if (!detail || typeof detail !== 'object') return undefined
  const raw = (detail as { meta?: unknown }).meta
  if (!raw || typeof raw !== 'object') return undefined
  const record = raw as Record<string, unknown>
  const meta: RedisKeyMeta = {}
  if (typeof record.memoryBytes === 'number' && Number.isFinite(record.memoryBytes) && record.memoryBytes >= 0) meta.memoryBytes = record.memoryBytes
  if (typeof record.encoding === 'string' && record.encoding) meta.encoding = record.encoding
  if (typeof record.idleSeconds === 'number' && Number.isFinite(record.idleSeconds) && record.idleSeconds >= 0) meta.idleSeconds = record.idleSeconds
  return Object.keys(meta).length ? meta : undefined
}

export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return ''
  if (bytes < 1024) return `${Math.round(bytes)} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1 }
  const fixed = value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2)
  return `${fixed.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')} ${units[unit]}`
}

export function formatIdleSeconds(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return ''
  const total = Math.floor(seconds)
  if (total < 60) return `${total} 秒`
  const minutes = Math.floor(total / 60)
  if (minutes < 60) return `${minutes} 分钟`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} 小时`
  return `${Math.floor(hours / 24)} 天`
}

/** 详情头元信息行：按「内存 / 编码 / 空闲」顺序，缺失项省略。 */
export function redisKeyMetaItems(detail: unknown): { label: string; value: string }[] {
  const meta = redisKeyMeta(detail)
  if (!meta) return []
  const items: { label: string; value: string }[] = []
  if (meta.memoryBytes !== undefined) items.push({ label: '内存', value: formatByteSize(meta.memoryBytes) })
  if (meta.encoding) items.push({ label: '编码', value: meta.encoding })
  if (meta.idleSeconds !== undefined) items.push({ label: '空闲', value: formatIdleSeconds(meta.idleSeconds) })
  return items
}

export type HashFieldTtlChange =
  | { kind: 'none' }
  | { kind: 'persist' }
  | { kind: 'seconds'; seconds: number }
  | { kind: 'invalid'; message: string }

/** Hash 字段 TTL 编辑意图：空或 -1 表示永久（需要 HPERSIST 清除旧 TTL），正整数表示剩余秒数。 */
export function hashFieldTtlChange(input: string | undefined, previous: string | undefined): HashFieldTtlChange {
  const next = (input ?? '').trim()
  const before = (previous ?? '').trim()
  if (next === '' || next === '-1') return before === '' || before === '-1' ? { kind: 'none' } : { kind: 'persist' }
  if (next === before) return { kind: 'none' }
  if (!/^\d+$/.test(next)) return { kind: 'invalid', message: '字段 TTL 秒数无效。' }
  const seconds = Number(next)
  if (!Number.isSafeInteger(seconds) || seconds < 1 || seconds > 2147483647) return { kind: 'invalid', message: '字段 TTL 秒数无效。' }
  return { kind: 'seconds', seconds }
}
