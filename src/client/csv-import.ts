import type { CsvTable } from '../shared/csv.ts'

/** 单批行数：与 host 的 100 行上限保持一致。 */
export const CSV_IMPORT_BATCH_SIZE = 100

export interface CsvImportColumn {
  name: string
  /** 是否允许写入；生成列、二进制列、非 insertColumns 一律 false。 */
  allowed?: boolean
  /** 无默认值且 NOT NULL、非自增/Identity 的列。 */
  required?: boolean
}

/** 与 CSV 表头等长：每项是目标字段名或 null（忽略该列）。 */
export type CsvMapping = (string | null)[]

export interface CsvImportRows {
  rows: Record<string, string | null>[]
  error?: string
}

export function normalizeHeader(value: string): string {
  // 不用 toLocaleLowerCase：土耳其语等区域会把 I 映射成 ı，导致同名列对不上。
  return value.trim().toLowerCase()
}

/** 只做去空格、忽略大小写的精确匹配；不做模糊匹配，避免把同名列悄悄写错。 */
export function autoMapColumns(header: string[], columns: readonly CsvImportColumn[]): CsvMapping {
  const byName = new Map(columns.map(column => [normalizeHeader(column.name), column.name]))
  return header.map(name => byName.get(normalizeHeader(name)) ?? null)
}

export function chunkRows<T>(rows: readonly T[], size = CSV_IMPORT_BATCH_SIZE): T[][] {
  if (!Number.isInteger(size) || size <= 0) throw new Error('批次大小必须是正整数。')
  const chunks: T[][] = []
  for (let index = 0; index < rows.length; index += size) chunks.push(rows.slice(index, index + size))
  return chunks
}

/**
 * 行数上限之外还要守住单条语句的绑定参数上限（SQL Server 2100）。
 * 按「可导入列数」保守估算，不依赖用户当前实际映射了几列。
 */
export function batchSizeFor(columnCount: number, parameterLimit = 65535): number {
  const columns = Math.max(1, Math.floor(columnCount))
  const limit = Math.max(1, Math.floor(parameterLimit))
  return Math.max(1, Math.min(CSV_IMPORT_BATCH_SIZE, Math.floor(limit / columns)))
}

/**
 * 把 CSV 行按映射转成待插入对象。只做结构/必填校验，类型转换交给数据库绑定；
 * 返回 error 时 rows 为空，调用方不得发送任何批次。
 */
export function buildCsvImportRows(
  table: Pick<CsvTable, 'header' | 'rows'>,
  mapping: CsvMapping,
  columns: readonly CsvImportColumn[],
  options: { emptyAsNull: boolean },
): CsvImportRows {
  if (!table.header.length) return { rows: [], error: 'CSV 没有表头，无法确定字段映射。' }
  if (mapping.length !== table.header.length) return { rows: [], error: '列映射与表头列数不一致。' }
  const seenHeaders = new Set<string>()
  for (const name of table.header) {
    const normalized = normalizeHeader(name)
    if (!normalized) return { rows: [], error: 'CSV 表头存在空列名。' }
    if (seenHeaders.has(normalized)) return { rows: [], error: `CSV 表头重复：${name.trim()}` }
    seenHeaders.add(normalized)
  }
  const targets = new Set<string>()
  for (const target of mapping) {
    if (!target) continue
    if (targets.has(target)) return { rows: [], error: `映射重复：同一字段被指定多次（${target}）` }
    const column = columns.find(item => item.name === target)
    if (!column || column.allowed === false) return { rows: [], error: `字段 ${target} 不存在或不可写。` }
    targets.add(target)
  }
  const missing = columns.filter(column => column.required && column.allowed !== false && !targets.has(column.name)).map(column => column.name)
  if (missing.length) return { rows: [], error: `缺少必填列：${missing.join('、')}` }
  if (!targets.size) return { rows: [], error: '至少映射一个字段。' }
  const rows: Record<string, string | null>[] = []
  for (let index = 0; index < table.rows.length; index += 1) {
    const source = table.rows[index]
    const line = index + 2
    if (source.length !== table.header.length) {
      return { rows: [], error: `第 ${line} 行有 ${source.length} 个值，表头是 ${table.header.length} 列。` }
    }
    const row: Record<string, string | null> = {}
    for (let column = 0; column < mapping.length; column += 1) {
      const target = mapping[column]
      if (!target) continue
      const value = source[column] === '' && options.emptyAsNull ? null : source[column]
      const definition = columns.find(item => item.name === target)
      if (value === null && definition?.required) return { rows: [], error: `第 ${line} 行“${target}”为空，但该列不允许空值。` }
      row[target] = value
    }
    rows.push(row)
  }
  return { rows }
}
