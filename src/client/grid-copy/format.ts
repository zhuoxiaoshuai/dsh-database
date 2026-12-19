import {oracleLiteral} from '../../shared/oracle-literal.ts'
import { rowKey } from '../editable-grid-state.ts'
import { quoteIdentifier, type Dialect, type Result } from '../../shared/workbench.ts'
import { selectionColumns, selectionRows, type GridSelection } from './selection.ts'
import { copyText } from '../workspace/parts/feedback/clipboard.ts'

export type CopyShape = 'fields' | 'values' | 'both'
export type CopyGrid = { columns: string[]; rows: (string | null)[][]; types: string[] }

const NUMERIC_TYPE = /^(?:tinyint|smallint|mediumint|int|integer|bigint|decimal|numeric|number|money|smallmoney|float|double|real|bit|bool|boolean)\b/i
const BOOL_TYPE = /^(?:bool|boolean|bit)\b/i
const PLAIN_NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/

export function cellsInSelection(
  result: Pick<Result, 'columns' | 'rows'>,
  drafts: { values: Record<string, string | null> }[],
  changed: Record<string, Record<string, string | null>>,
  primaryKeys: string[],
  selection: GridSelection,
  columnTypes: string[] = [],
  mode: 'range' | 'rows' = 'range',
  /** 列置顶后的显示顺序：只影响复制出来的列序，不传则沿用下标顺序。 */
  order?: readonly number[],
): CopyGrid {
  const columns = result.columns
  const picked = mode === 'rows' ? columns.map((_, index) => index) : selectionColumns(selection, columns.length)
  const indices = order && order.length === columns.length ? [...picked].sort((a, b) => order.indexOf(a) - order.indexOf(b)) : picked
  const pickedColumns = indices.map(index => ({ name: columns[index], index, type: columnTypes[index] || '' }))
  const rows = selectionRows(selection, drafts.length, result.rows.length)
    .filter(row => row < 0 ? drafts[-row - 1] : result.rows[row])
    .map(row => pickedColumns.map(column => cellValue(result, drafts, changed, primaryKeys, row, column.index)))
  return { columns: pickedColumns.map(column => column.name), rows, types: pickedColumns.map(column => column.type) }
}

export function formatTsv(columns: string[], rows: (string | null)[][], shape: CopyShape): string {
  const lines: string[] = []
  if (shape !== 'values') lines.push(columns.map(tsvCell).join('\t'))
  if (shape !== 'fields') lines.push(...rows.map(row => row.map(tsvCell).join('\t')))
  return lines.join('\n')
}

export function formatCommaList(columns: string[], rows: (string | null)[][], shape: CopyShape, types: string[] = [], dialect?: Dialect): string {
  const lines: string[] = []
  if (shape !== 'values') lines.push(columns.join(','))
  if (shape !== 'fields') lines.push(rows.flatMap(row => row.map((value, index) => gridSqlLiteral(value, types[index], dialect))).join(','))
  return lines.join('\n')
}

export function formatInsert(dialect: Dialect, table: string, columns: string[], rows: (string | null)[][], types: string[] = [], schema = ''): string {
  const fields = columns.map(column => quoteIdentifier(dialect, column)).join(', ')
  return rows.map(row => `INSERT INTO ${qualified(dialect, schema, table)} (${fields}) VALUES (${row.map((value, index) => gridSqlLiteral(value, types[index], dialect)).join(', ')});`).join('\n')
}

/**
 * 整行复制为 UPDATE（Navicat 同构）：SET 取选中字段，WHERE 优先主键，没有主键就退化成「按选中字段定位」。
 *
 * 入参用「下标」而不是字段名：行内位置来自 selectionRows/selectionColumns 的全表投影，
 * 写出用的字段名由调用方另行给出（单表可解析时是原始字段名，别名场景由 sqlSource 映射提供），
 * 两者在下标上对齐，避免再按名字回查一次。
 */
export function formatUpdate(
  dialect: Dialect,
  table: string,
  rows: (string | null)[][],
  names: string[],
  types: string[] = [],
  setIndices: number[] = [],
  keyIndices: number[] = [],
  schema = '',
): string {
  if (!setIndices.length) throw new Error('请先选中要更新的字段。')
  // 没有主键不是不给生成：用选中的字段当定位条件，粘出去至少是一份能改的草稿。
  const keys = keyIndices.length ? keyIndices : setIndices
  const target = qualified(dialect, schema, table)
  return rows.map(row => {
    const set = setIndices
      .map(index => `${quoteIdentifier(dialect, names[index] || '')} = ${gridSqlLiteral(row[index] ?? null, types[index], dialect)}`)
      .join(', ')
    // 定位值为 NULL 时不能写 `= NULL`（永远不成立），退化成 IS NULL。
    const where = keys.map(index => {
      const value = row[index] ?? null
      const name = quoteIdentifier(dialect, names[index] || '')
      return value === null ? `${name} IS NULL` : `${name} = ${gridSqlLiteral(value, types[index], dialect)}`
    }).join(' AND ')
    return `UPDATE ${target} SET ${set} WHERE ${where};`
  }).join('\n')
}

/**
 * 表名确认不了时用占位符，而不是拒绝生成：裸的 `<表名>` 不是合法标识符，
 * 粘进客户端会立刻报错，不会静默改到错误的表上。
 */
export const UNKNOWN_TABLE = '<表名>'

function qualified(dialect: Dialect, schema: string, table: string): string {
  if (!table) return UNKNOWN_TABLE
  return schema ? `${quoteIdentifier(dialect, schema)}.${quoteIdentifier(dialect, table)}` : quoteIdentifier(dialect, table)
}

function gridSqlLiteral(value: string | null, type: string | undefined, dialect: Dialect | undefined): string {
  if ((dialect === 'oracle' || dialect === 'oceanbase-oracle') && type) return oracleLiteral(value, type)
  if (dialect === 'sqlserver') return sqlServerLiteral(value, type)
  if (dialect === 'mysql' && value !== null && /[\\\u0000\u001a]/.test(value)) {
    const hex = Array.from(new TextEncoder().encode(value), byte => byte.toString(16).padStart(2, '0')).join('')
    return `CONVERT(X'${hex}' USING utf8mb4)`
  }
  return sqlLiteral(value, type)
}

/** SQL Server 复制字面量：Unicode 字符串带 N 前缀，bit 用 1/0，二进制保持 0x 原样。 */
function sqlServerLiteral(value: string | null, type = ''): string {
  if (value === null) return 'NULL'
  const normalized = type.trim()
  if (/^(?:varbinary|binary|image)\b/i.test(normalized) && /^0x[0-9a-f]*$/i.test(value)) return value
  if (/^bit\b/i.test(normalized) && /^(?:true|false)$/i.test(value)) return value.toLowerCase() === 'true' ? '1' : '0'
  if (NUMERIC_TYPE.test(normalized) && PLAIN_NUMBER.test(value)) return value
  if (!normalized && PLAIN_NUMBER.test(value)) return value
  return `N'${value.replaceAll("'", "''")}'`
}

export async function writeClipboard(text: string): Promise<void> {
  // 剪贴板写入统一走共享实现：失败（含无 clipboard 环境）在此转成异常，交给调用方提示。
  if (!await copyText(text)) throw new Error('复制失败')
}

export function plainCell(value: string | null): string {
  return value === null ? 'NULL' : value
}

function cellValue(
  result: Pick<Result, 'columns' | 'rows'>,
  drafts: { values: Record<string, string | null> }[],
  changed: Record<string, Record<string, string | null>>,
  primaryKeys: string[],
  row: number,
  col: number,
): string | null {
  const column = result.columns[col]
  if (!column) return null
  if (row < 0) return drafts[-row - 1]?.values[column] ?? null
  const values = result.rows[row]
  if (!values) return null
  const key = rowKey({ columns: result.columns, rows: result.rows, truncated: false, elapsedMs: 0 }, primaryKeys, values, row)
  if (Object.prototype.hasOwnProperty.call(changed[key] || {}, column)) return changed[key][column]
  return values[col] ?? null
}

function tsvCell(value: string | null): string {
  if (value === null) return 'NULL'
  if (value === '') return '""'
  return /[\t\r\n"]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value
}

export function sqlLiteral(value: string | null, type = ''): string {
  if (value === null) return 'NULL'
  if (NUMERIC_TYPE.test(type.trim())) {
    if (PLAIN_NUMBER.test(value)) return value
    if (BOOL_TYPE.test(type) && /^(?:true|false)$/i.test(value)) return value.toLowerCase()
  } else if (!type.trim() && PLAIN_NUMBER.test(value)) return value
  return `'${value.replaceAll("'", "''")}'`
}
