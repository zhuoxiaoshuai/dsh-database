/** SQL 转储导出（结构 + 数据）的共享契约与上限。 */
export const SQL_DUMP_MAX_ROWS = 50_000
export const SQL_DUMP_MAX_BYTES = 100 * 1024 * 1024
/** 单次 worker 响应携带的 SQL 片段上限。 */
export const SQL_DUMP_CHUNK_BYTES = 512 * 1024
/** 单个字段超过 256 KiB 时默认跳过所在行。 */
export const SQL_DUMP_SKIP_CELL_BYTES = 256 * 1024
export const SQL_DUMP_PAGE_ROWS = 500

export type SqlDumpDialect = 'mysql' | 'oceanbase-mysql' | 'oracle' | 'oceanbase-oracle' | 'postgresql' | 'sqlserver' | 'sqlite'

export interface SqlDumpOptions {
  structure: boolean
  data: boolean
  /** 每条 INSERT 多行（Oracle 族不支持，固定单行）。 */
  multiRow: boolean
  /** 结构前加 DROP TABLE IF EXISTS（SQL Server 为 DROP TABLE 存在时）。 */
  dropTable: boolean
  /** 跳过超过 256 KiB 的单值所在行。 */
  skipLarge: boolean
}

export interface SqlDumpChunkRequest {
  schema: string
  table: string
  offset: number
  limit?: number
  options: SqlDumpOptions
  /** 是否在首块附带结构定义。 */
  includeStructure?: boolean
}

export interface SqlDumpChunkReply {
  table: string
  schema: string
  /** 本次片段 SQL（结构 + 若干 INSERT）。 */
  sql: string
  columns: string[]
  /** 实际从数据库读取的行数（含因大值跳过的行）。 */
  rowsRead: number
  /** 实际写出 INSERT 的行数。 */
  rowsWritten: number
  skippedLarge: number
  nextOffset: number
  done: boolean
  /** 首块结构 DDL 是否为生成（数据库未提供原文）。 */
  ddlKind?: 'actual' | 'generated'
  warning?: string
}

export const emptyDumpOptions = (): SqlDumpOptions => ({
  structure: true, data: true, multiRow: true, dropTable: true, skipLarge: true,
})