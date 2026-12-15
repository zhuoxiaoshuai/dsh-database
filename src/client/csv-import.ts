import type { CsvTable } from '../shared/csv.ts'
import { createFieldResolver } from '../shared/field-resolver.ts'
import { DEFAULT_BATCH_PARAMETER_LIMIT, MAINTENANCE_BATCH_ROW_LIMIT } from '../shared/data-sources/sql-capabilities.ts'

/** 单批行数：与 host 的 100 行上限保持一致。 */
export const CSV_IMPORT_BATCH_SIZE = MAINTENANCE_BATCH_ROW_LIMIT

export interface CsvImportColumn {
  name: string
  /** 是否允许写入；生成列、二进制列、非 insertColumns 一律 false。 */
  allowed?: boolean
  /** 无默认值且 NOT NULL、非自增/Identity 的列。 */
  required?: boolean
}

/** 与 CSV 表头等长。null 表示忽略，undefined 表示歧义待选择。 */
export type CsvMapping = (string | null | undefined)[]

export interface CsvImportRows {
  rows: Record<string, string | null>[]
  error?: string
}

export function normalizeHeader(value: string): string {
  // 不用 toLocaleLowerCase：土耳其语等区域会把 I 映射成 ı，导致同名列对不上。
  return value.trim().toLowerCase()
}

/** 原名优先，去空格和忽略大小写后只有唯一候选才自动匹配。 */
export function autoMapColumns(header: string[], columns: readonly CsvImportColumn[]): CsvMapping {
  const fields = createFieldResolver(columns, column => column.name, normalizeHeader)
  return header.map(name => {
    const result = fields.resolve(name)
    if (result.status === 'matched') return result.field.name
    return result.status === 'ambiguous' ? undefined : null
  })
}

export function chunkRows<T>(rows: readonly T[], size = CSV_IMPORT_BATCH_SIZE): T[][] {
  if (!Number.isInteger(size) || size <= 0) throw new Error('批次大小必须是正整数。')
  const chunks: T[][] = []
  for (let index = 0; index < rows.length; index += size) chunks.push(rows.slice(index, index + size))
  return chunks
}

/**
 * 行数上限之外还要守住单条语句的绑定参数上限。
 * 按「可导入列数」保守估算，不依赖用户当前实际映射了几列。
 */
export function batchSizeFor(columnCount: number, parameterLimit = DEFAULT_BATCH_PARAMETER_LIMIT): number {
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
    if (!name.trim()) return { rows: [], error: 'CSV 表头存在空列名。' }
    if (seenHeaders.has(name)) return { rows: [], error: `CSV 表头重复：${name.trim()}` }
    seenHeaders.add(name)
  }
  const unresolved = mapping.indexOf(undefined)
  if (unresolved !== -1) {
    return { rows: [], error: `请选择“${table.header[unresolved].trim()}”的目标字段或设为忽略。` }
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
