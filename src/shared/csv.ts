/**
 * RFC4180 风格的 CSV 解析。
 *
 * 只做文本到表格的机械转换，不猜测列含义；表头与行数上限由导入器负责。
 * 解析器同时运行在浏览器与 Node 单测里，不依赖任何宿主 API。
 */

export const CSV_MAX_BYTES = 5 * 1024 * 1024
export const CSV_MAX_ROWS = 5000

export type CsvDelimiter = ',' | '\t' | ';'

export interface CsvTable {
  header: string[]
  rows: string[][]
  delimiter: CsvDelimiter
}

export class CsvError extends Error {
  readonly line?: number
  constructor(message: string, line?: number) {
    super(line === undefined ? message : `${message}（第 ${line} 行）`)
    this.name = 'CsvError'
    this.line = line
  }
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength
}

/** 用首个逻辑行（引号外的换行之前）的计数判断分隔符；计数相同按逗号。 */
export function detectDelimiter(text: string): CsvDelimiter {
  const source = text.replace(/^\uFEFF/, '')
  const counts: Record<CsvDelimiter, number> = { ',': 0, '\t': 0, ';': 0 }
  let quoted = false
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]
    if (char === '"') {
      if (quoted && source[index + 1] === '"') { index += 1; continue }
      quoted = !quoted
      continue
    }
    if (quoted) continue
    if (char === '\n' || char === '\r') break
    if (char === ',' || char === '\t' || char === ';') counts[char] += 1
  }
  const ranked = (Object.entries(counts) as [CsvDelimiter, number][]).sort((left, right) => right[1] - left[1])
  return ranked[0][1] > 0 ? ranked[0][0] : ','
}

/**
 * @throws {CsvError} 超限、含 NUL、引号未闭合或字段结构非法。
 */
export function parseCsv(text: string, options: { delimiter?: CsvDelimiter } = {}): CsvTable {
  if (typeof text !== 'string') throw new CsvError('CSV 内容必须是文本。')
  const source = text.replace(/^\uFEFF/, '')
  if (/\0/.test(source)) throw new CsvError('CSV 含 NUL 空字节，不是有效文本。')
  if (byteLength(source) > CSV_MAX_BYTES) throw new CsvError(`CSV 超过 ${CSV_MAX_BYTES / 1024 / 1024} MiB 上限。`)
  const delimiter = options.delimiter ?? detectDelimiter(source)
  const parsed: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  let line = 1
  let rowLine = 1
  const pushRow = () => {
    row.push(field)
    field = ''
    // 纯空行（单个空字段）跳过；单列 CSV 的真空值行因此也不保留。
    if (!(row.length === 1 && row[0] === '')) parsed.push(row)
    row = []
  }
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]
    if (quoted) {
      if (char === '"') {
        if (source[index + 1] === '"') { field += '"'; index += 1; continue }
        quoted = false
        continue
      }
      if (char === '\n') line += 1
      field += char
      continue
    }
    if (char === '"') { quoted = true; continue }
    if (char === delimiter) { row.push(field); field = ''; continue }
    if (char === '\n' || char === '\r') {
      pushRow()
      if (char === '\r' && source[index + 1] === '\n') index += 1
      line += 1
      rowLine = line
      continue
    }
    field += char
  }
  if (quoted) throw new CsvError('引号未闭合', rowLine)
  if (field !== '' || row.length) pushRow()
  if (!parsed.length) return { header: [], rows: [], delimiter }
  const [header, ...rows] = parsed
  if (rows.length > CSV_MAX_ROWS) throw new CsvError(`CSV 数据超过 ${CSV_MAX_ROWS} 行上限。`)
  return { header, rows, delimiter }
}
