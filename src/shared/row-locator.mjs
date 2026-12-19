import { resolvePrimaryKeys } from './primary-keys.mjs'

const completeValues = section => section?.status === 'partial' || section?.truncated === true ? [] : (section?.values || [])

function addCandidate(list, seen, columns, name, kind = 'unique') {
  if (!columns.length || columns.some(column => !column)) return
  const signature = columns.join('\0')
  if (seen.has(signature)) return
  seen.add(signature)
  list.push({ kind, ...(name ? { name } : {}), columns })
}

function constraintCandidates(metadata, names) {
  const grouped = new Map()
  completeValues(metadata.constraints).forEach((row, index) => {
    const rawType = String(row.type ?? row.CONSTRAINT_TYPE ?? row.constraint_type ?? '').replaceAll('_', ' ').toUpperCase()
    if (!(rawType === 'U' || rawType === 'UNIQUE' || rawType === 'UNIQUE KEY')) return
    const status = String(row.status ?? row.STATUS ?? '').toUpperCase()
    if (status === 'DISABLED') return
    const name = String(row.name ?? row.CONSTRAINT_NAME ?? row.constraint_name ?? '')
    const id = name || `#${index}`
    const item = grouped.get(id) || { name, columns: [] }
    if (Array.isArray(row.columns)) item.columns = row.columns.map(String)
    else {
      const column = String(row.COLUMN_NAME ?? row.column_name ?? '')
      item.columns.push({ column, position: Number(row.ORDINAL_POSITION ?? row.ordinal_position ?? row.POSITION ?? row.position ?? 0) })
    }
    grouped.set(id, item)
  })
  return [...grouped.values()].flatMap(item => {
    const columns = item.columns
      .sort((a, b) => (typeof a === 'object' ? a.position - b.position : 0) - (typeof b === 'object' ? b.position - a.position : 0))
      .map(entry => typeof entry === 'string' ? entry : entry.column)
    if (!columns.length || columns.some(column => !column || !names.has(column))) return []
    return [{ name: item.name || undefined, columns }]
  })
}

function indexCandidates(metadata, names) {
  const rows = completeValues(metadata.indexes)
  const list = []
  for (const row of rows) {
    const type = String(row.type ?? row.INDEX_TYPE ?? row.index_type ?? '').toUpperCase()
    const name = String(row.name ?? row.INDEX_NAME ?? row.index_name ?? '')
    if (name === 'PRIMARY' || type === 'PRIMARY') continue
    const unique = row.unique === true || type === 'UNIQUE' || String(row.NON_UNIQUE ?? row.non_unique ?? '') === '0'
    if (!unique) continue
    if (row.partial === true) continue
    if (row.status !== undefined && /partial|unavailable|omitted/i.test(String(row.status))) continue
    const columns = Array.isArray(row.columns) ? row.columns.map(String) : []
    if (!columns.length || columns.some(column => !column || !names.has(column))) continue
    list.push({ name: name || undefined, columns })
  }
  return list
}

/** 解析唯一键（唯一约束优先，其次非部分/非前缀唯一索引）；只用完整元数据，来源不可靠时返回空。 */
export function resolveUniqueKeys(_dialect, metadata) {
  if (!metadata || !Array.isArray(metadata.columns)) return []
  const names = new Set(metadata.columns.map(column => String(column?.name || '')).filter(Boolean))
  if (!names.size) return []
  const primary = resolvePrimaryKeys(_dialect, metadata)
  const primarySignature = primary.join('\0')
  const seen = new Set(primary.length ? [primarySignature] : [])
  const result = []
  for (const candidate of [...constraintCandidates(metadata, names), ...indexCandidates(metadata, names)]) {
    addCandidate(result, seen, candidate.columns, candidate.name)
  }
  return result
}

/** 行定位键：主键优先；否则用第一个完整唯一键。返回值列出所有候选，调用方按行值是否完整非空选择。 */
export function resolveRowLocatorKeys(dialect, metadata) {
  const primary = resolvePrimaryKeys(dialect, metadata)
  const keys = primary.length ? [{ kind: 'primary', columns: primary }] : []
  for (const unique of resolveUniqueKeys(dialect, metadata)) keys.push({ kind: 'unique', ...(unique.name ? { name: unique.name } : {}), columns: unique.columns })
  return keys
}