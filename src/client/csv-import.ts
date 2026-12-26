import type { CsvDelimiter, CsvTable } from '../shared/csv.ts'
import { createFieldResolver } from '../shared/field-resolver.ts'
import { DEFAULT_BATCH_PARAMETER_LIMIT, MAINTENANCE_BATCH_ROW_LIMIT } from '../shared/data-sources/sql-capabilities.ts'
import {
  decodeScriptBytes, formatByteSize, formatClock,
  SCRIPT_ENCODING_LABEL, SCRIPT_ENCODING_OPTIONS,
  type ScriptEncoding, type ScriptEncodingChoice,
} from './sql-file-import.ts'

/** 单批行数：与 host 的 100 行上限保持一致。 */
export const CSV_IMPORT_BATCH_SIZE = MAINTENANCE_BATCH_ROW_LIMIT

export type CsvEncoding = ScriptEncoding
export type CsvEncodingChoice = ScriptEncodingChoice
export type CsvDecodedBytes = { text: string; encoding: CsvEncoding }
export const CSV_ENCODING_LABEL = SCRIPT_ENCODING_LABEL
export const CSV_ENCODING_OPTIONS = SCRIPT_ENCODING_OPTIONS
export { formatByteSize, formatClock }

export interface CsvImportColumn {
  name: string
  /** 是否允许写入；生成列、二进制列、非 insertColumns 一律 false。 */
  allowed?: boolean
  /** 无默认值且 NOT NULL、非自增/Identity 的列。 */
  required?: boolean
  /** 数据库列类型原文（如 varchar(64)、decimal(10,2)、datetime），用于预检。 */
  type?: string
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

/** 解码 CSV 文件字节：自动先看 BOM，否则严格 UTF-8，再回退 GB18030；手动选择时严格按所选编码。 */
export function decodeCsvBytes(bytes: Uint8Array, choice: CsvEncodingChoice): CsvDecodedBytes {
  return decodeScriptBytes(bytes, choice)
}

let gb18030Reverse: Map<string, number[]> | undefined
/** GB18030 双字节反查表按需构建：只覆盖常用汉字与符号，足够「另存剩余行」保持原编码。 */
function gb18030ReverseMap(): Map<string, number[]> {
  if (gb18030Reverse) return gb18030Reverse
  const map = new Map<string, number[]>()
  const decoder = new TextDecoder('gb18030', { fatal: true })
  for (let lead = 0x81; lead <= 0xFE; lead += 1) {
    for (let trail = 0x40; trail <= 0xFE; trail += 1) {
      if (trail === 0x7F) continue
      try {
        const decoded = decoder.decode(new Uint8Array([lead, trail]))
        if (decoded.length === 1 && !map.has(decoded)) map.set(decoded, [lead, trail])
      } catch { /* 非法字节组合跳过 */ }
    }
  }
  gb18030Reverse = map
  return map
}

function encodeGb18030(text: string): Uint8Array {
  const table = gb18030ReverseMap()
  const out: number[] = []
  for (const char of text) {
    const code = char.codePointAt(0)!
    if (code < 0x80) { out.push(code); continue }
    const bytes = table.get(char)
    if (!bytes) throw new Error(`存在 GB18030 无法表示的字符“${char}”，请改用 UTF-8 另存。`)
    out.push(...bytes)
  }
  return Uint8Array.from(out)
}

/** 把 CSV 文本按指定编码写成字节：UTF-16 带 BOM，GB18030 走内置双字节反查表。 */
export function encodeCsvText(text: string, encoding: CsvEncoding): Uint8Array {
  if (encoding === 'utf-8') return new TextEncoder().encode(text)
  if (encoding === 'gb18030') return encodeGb18030(text)
  const little = encoding === 'utf-16le'
  const bytes = new Uint8Array(2 + text.length * 2)
  bytes[0] = little ? 0xFF : 0xFE
  bytes[1] = little ? 0xFE : 0xFF
  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charCodeAt(index)
    const at = 2 + index * 2
    if (little) { bytes[at] = unit & 0xFF; bytes[at + 1] = unit >> 8 }
    else { bytes[at] = unit >> 8; bytes[at + 1] = unit & 0xFF }
  }
  return bytes
}

export function serializeCsv(header: readonly string[], rows: readonly (readonly string[])[], delimiter: CsvDelimiter): string {
  const cell = (value: string) => /["\r\n]/.test(value) || value.includes(delimiter)
    ? `"${value.replaceAll('"', '""')}"`
    : value
  return `${[header, ...rows].map(row => row.map(cell).join(delimiter)).join('\r\n')}\r\n`
}

/** 另存从 startRow 起尚未提交的数据行（含表头），编码沿用文件当前编码。 */
export function remainingCsvBytes(table: Pick<CsvTable, 'header' | 'rows' | 'delimiter'>, startRow: number, encoding: CsvEncoding): Uint8Array {
  const rows = table.rows.slice(Math.max(0, startRow))
  return encodeCsvText(serializeCsv(table.header, rows, table.delimiter), encoding)
}

export function remainingCsvName(name: string): string {
  const base = name.replace(/\.csv$/i, '').trim() || 'import'
  return `${base}-remaining.csv`
}

export const CSV_PRECHECK_MAX_ERRORS = 100
export interface CsvPrecheckError { row: number; column: string; message: string }
export interface CsvPrecheckResult { errors: CsvPrecheckError[]; totalErrors: number; rowCount: number }
export interface CsvColumnRule { kind: 'integer' | 'decimal' | 'date' | 'datetime' | 'text'; maxLength?: number }

/** 从列类型原文推出保守预检规则：整数/数值/日期与字符长度。 */
export function csvColumnRule(type?: string): CsvColumnRule {
  const raw = String(type || '').trim().toLowerCase()
  const paren = /^([^()]+?)\(([^)]*)\)/.exec(raw)
  const name = (paren ? paren[1] : raw.split(/\s+/)[0] || '').trim().replace(/\s+/g, ' ')
  const args = paren ? paren[2] : ''
  const base = name.split(' ')[0]
  let kind: CsvColumnRule['kind'] = 'text'
  if (/^(?:tinyint|smallint|mediumint|int|integer|bigint|int2|int4|int8|serial|smallserial|bigserial)$/.test(base)) kind = 'integer'
  else if (/^(?:decimal|numeric|number|dec|fixed|float|double|real|money|smallmoney|float4|float8)$/.test(base)) kind = 'decimal'
  else if (base === 'date') kind = 'date'
  else if (/^(?:datetime|datetime2|smalldatetime|datetimeoffset|timestamp|timestamptz)$/.test(base)) kind = 'datetime'
  let maxLength: number | undefined
  if (/^(?:char|character|varchar|nvarchar|nchar|varchar2|nvarchar2)$/.test(base)) {
    const match = /^\s*(\d+)/.exec(args)
    if (match) maxLength = Number(match[1])
  }
  return { kind, ...(maxLength ? { maxLength } : {}) }
}

function validDateParts(year: number, month: number, day: number): boolean {
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31) return false
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

function validDateValue(value: string): boolean {
  const match = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/.exec(value)
  if (!match) return false
  if (!validDateParts(Number(match[1]), Number(match[2]), Number(match[3]))) return false
  if (match[4] !== undefined) {
    if (Number(match[4]) > 23 || Number(match[5]) > 59) return false
    if (match[6] !== undefined && Number(match[6]) > 59) return false
  }
  return true
}

function previewValue(value: string): string {
  return value.length > 16 ? `${value.slice(0, 16)}…` : value
}

/**
 * 导入前预检：结构、必填、明确非法的数值/日期与超长文本，收集前 N 条「行号 列名 消息」。
 * 保守原则：只拦明确错误，拿不准的格式（如自由文本、方言特有写法）不报错。
 */
export function precheckCsvRows(
  table: Pick<CsvTable, 'header' | 'rows'>,
  mapping: CsvMapping,
  columns: readonly CsvImportColumn[],
  options: { emptyAsNull: boolean },
): CsvPrecheckResult {
  const errors: CsvPrecheckError[] = []
  let totalErrors = 0
  const add = (row: number, column: string, message: string) => {
    totalErrors += 1
    if (errors.length < CSV_PRECHECK_MAX_ERRORS) errors.push({ row, column, message })
  }
  const done = (): CsvPrecheckResult => ({ errors, totalErrors, rowCount: table.rows.length })
  if (!table.header.length) { add(0, '', 'CSV 没有表头，无法确定字段映射。'); return done() }
  if (mapping.length !== table.header.length) { add(0, '', '列映射与表头列数不一致。'); return done() }
  const seenHeaders = new Set<string>()
  for (const name of table.header) {
    if (!name.trim()) { add(0, '', 'CSV 表头存在空列名。'); return done() }
    if (seenHeaders.has(name)) { add(0, '', `CSV 表头重复：${name.trim()}`); return done() }
    seenHeaders.add(name)
  }
  const unresolved = mapping.indexOf(undefined)
  if (unresolved !== -1) { add(0, '', `请选择“${table.header[unresolved].trim()}”的目标字段或设为忽略。`); return done() }
  const byName = new Map(columns.map(column => [column.name, column]))
  const targets = new Set<string>()
  for (const target of mapping) {
    if (!target) continue
    if (targets.has(target)) { add(0, target, `映射重复：同一字段被指定多次（${target}）`); return done() }
    const column = byName.get(target)
    if (!column || column.allowed === false) { add(0, target, `字段 ${target} 不存在或不可写。`); return done() }
    targets.add(target)
  }
  const missing = columns.filter(column => column.required && column.allowed !== false && !targets.has(column.name)).map(column => column.name)
  if (missing.length) { add(0, missing[0], `缺少必填列：${missing.join('、')}`); return done() }
  if (!targets.size) { add(0, '', '至少映射一个字段。'); return done() }

  for (let index = 0; index < table.rows.length; index += 1) {
    const source = table.rows[index]
    const line = index + 2
    if (source.length !== table.header.length) {
      add(line, '', `有 ${source.length} 个值，表头是 ${table.header.length} 列`)
      continue
    }
    for (let columnIndex = 0; columnIndex < mapping.length; columnIndex += 1) {
      const target = mapping[columnIndex]
      if (!target) continue
      const definition = byName.get(target)!
      const raw = source[columnIndex]
      const value = raw === '' && options.emptyAsNull ? null : raw
      if (value === null) {
        if (definition.required) add(line, target, '必填值为空')
        continue
      }
      const trimmed = value.trim()
      if (!trimmed) continue
      const rule = csvColumnRule(definition.type)
      if (rule.kind === 'integer' && !/^[+-]?\d+$/.test(trimmed)) add(line, target, `不是有效整数（"${previewValue(value)}"）`)
      else if (rule.kind === 'decimal' && !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed)) add(line, target, `不是有效数值（"${previewValue(value)}"）`)
      else if (rule.kind === 'date' && !validDateValue(trimmed)) add(line, target, `不是有效日期（"${previewValue(value)}"）`)
      else if (rule.kind === 'datetime' && !validDateValue(trimmed)) add(line, target, `不是有效日期时间（"${previewValue(value)}"）`)
      if (rule.maxLength && [...value].length > rule.maxLength) add(line, target, `长度超过 ${rule.maxLength}（"${previewValue(value)}"）`)
    }
  }
  return done()
}
