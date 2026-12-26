export interface TableInfoSection {
  status?: string
  values?: readonly Record<string, unknown>[]
  reason?: string
}

export interface TableInformationStructure {
  loading?: boolean
  primaryKeys?: readonly string[]
  indexes?: TableInfoSection
  constraints?: TableInfoSection
}

export interface TableStorageSummary {
  dataBytes: number | null
  indexBytes: number | null
  totalBytes: number | null
}

export interface TableStructureSummary {
  loading: boolean
  primaryKeys: string[]
  primaryKeyTitle: string
  indexCount: number | null
  uniqueIndexCount: number | null
  indexTitle: string
  constraintCount: number | null
  foreignKeyCount: number | null
  constraintTitle: string
}

function finiteByte(value: unknown): number | null {
  if (value == null || value === '') return null
  const number = Number(value)
  return Number.isFinite(number) && number >= 0 ? number : null
}

export function tableStorageSummary(record: Record<string, unknown>): TableStorageSummary {
  const dataBytes = finiteByte(record.dataBytes)
  const indexBytes = finiteByte(record.indexBytes)
  const totalBytes = dataBytes != null || indexBytes != null ? (dataBytes ?? 0) + (indexBytes ?? 0) : null
  return { dataBytes, indexBytes, totalBytes }
}

export function tableStorageTitle(record: Record<string, unknown>, formatBytes: (value: unknown) => string): string {
  const { dataBytes, indexBytes } = tableStorageSummary(record)
  const parts: string[] = []
  if (dataBytes != null) parts.push(`数据 ${formatBytes(dataBytes)}`)
  if (indexBytes != null) parts.push(`索引 ${formatBytes(indexBytes)}`)
  return parts.join(' · ')
}

export function charsetFromCollation(collation: unknown): string | null {
  const text = typeof collation === 'string' ? collation.trim() : ''
  if (!text) return null
  const prefix = text.split('_')[0]
  return /^[A-Za-z0-9]+$/.test(prefix) ? prefix.toLowerCase() : null
}

function readyValues(section: TableInfoSection | undefined): readonly Record<string, unknown>[] | null {
  if (!section) return null
  const ready = section.status === 'actual' || section.status === 'partial' || (!section.status && Array.isArray(section.values))
  return ready && Array.isArray(section.values) ? section.values : null
}

function indexIsUnique(index: Record<string, unknown>): boolean {
  if (index.unique === true) return true
  if (typeof index.unique === 'string' && /^(?:1|true|yes)$/i.test(index.unique)) return true
  return /^(?:PRIMARY|UNIQUE)$/i.test(String(index.type || ''))
}

function constraintIsForeign(constraint: Record<string, unknown>): boolean {
  return /foreign/i.test(String(constraint.type || ''))
}

function namesTitle(rows: readonly Record<string, unknown>[]): string {
  return rows.map(row => String(row.name || '')).filter(Boolean).join(', ')
}

export function summarizeTableStructure(structure?: TableInformationStructure): TableStructureSummary {
  const primaryKeys = (structure?.primaryKeys || []).map(String).filter(Boolean)
  const indexes = readyValues(structure?.indexes)
  const constraints = readyValues(structure?.constraints)
  const uniqueIndexCount = indexes ? indexes.filter(indexIsUnique).length : null
  const foreignKeyCount = constraints ? constraints.filter(constraintIsForeign).length : null
  return {
    loading: !!structure?.loading,
    primaryKeys,
    primaryKeyTitle: primaryKeys.join(', '),
    indexCount: indexes ? indexes.length : null,
    uniqueIndexCount,
    indexTitle: indexes ? namesTitle(indexes) : String(structure?.indexes?.reason || ''),
    constraintCount: constraints ? constraints.length : null,
    foreignKeyCount,
    constraintTitle: constraints ? namesTitle(constraints) : String(structure?.constraints?.reason || ''),
  }
}