import type { Connection, WorkspaceBridge } from '../shared/workbench.ts'
import {
  SQL_DUMP_MAX_BYTES, SQL_DUMP_MAX_ROWS, SQL_DUMP_PAGE_ROWS,
  type SqlDumpChunkReply, type SqlDumpOptions,
} from '../shared/sql-dump.ts'

export interface SqlDumpTableItem {
  name: string
  rows?: number
  sizeBytes?: number
}

export interface SqlDumpProgress {
  tableIndex: number
  tableCount: number
  table: string
  rows: number
  bytes: number
}

export interface SqlDumpResult {
  file: string
  blob: Blob
  tables: number
  rows: number
  bytes: number
  truncated?: 'rows' | 'bytes'
}

function pad(value: number, size = 2): string { return String(value).padStart(size, '0') }

export function dumpFileName(schema: string, now: Date): string {
  const base = (schema || 'database').replace(/[^\w.-]+/g, '_').replace(/^_+|_+$/g, '') || 'database'
  const date = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  return `${base}-dump-${date}-${time}.sql`
}

/**
 * 循环拉取分片并拼接为单个 UTF-8（无 BOM、LF）转储文件；触达 50,000 行或 100 MiB 上限时停止并在文件头注明。
 */
export async function runSqlDump({ bridge, connection, schema, tables, options, signal, onProgress }: {
  bridge: WorkspaceBridge
  connection: Connection
  schema: string
  tables: SqlDumpTableItem[]
  options: SqlDumpOptions
  signal: AbortSignal
  onProgress?(progress: SqlDumpProgress): void
}): Promise<SqlDumpResult> {
  if (!bridge.sourceRequest) throw new Error('当前连接不支持导出 SQL。')
  const now = new Date()
  const encoder = new TextEncoder()
  const parts: string[] = []
  let bytes = 0
  const push = (text: string) => {
    if (!text) return
    parts.push(text)
    bytes += encoder.encode(text).length
  }
  const header = [
    '-- dsh-db-suite SQL dump',
    `-- schema: ${schema || ''}`,
    `-- generated: ${now.toISOString()}`,
    '',
  ]
  push(header.join('\n') + '\n')
  let rows = 0, tablesDone = 0, truncated: 'rows' | 'bytes' | undefined
  outer: for (let index = 0; index < tables.length; index += 1) {
    const table = tables[index].name
    if (rows >= SQL_DUMP_MAX_ROWS) { truncated = 'rows'; break }
    let offset = 0, includeStructure = true, first = true
    while (true) {
      if (signal.aborted) throw Object.assign(new Error('已取消导出。'), { name: 'AbortError' })
      const remaining = SQL_DUMP_MAX_ROWS - rows
      const reply = await bridge.sourceRequest(connection, 'sql-dump', {
        schema, table, offset, limit: Math.min(SQL_DUMP_PAGE_ROWS, Math.max(1, remaining)), options, includeStructure,
      }, signal) as SqlDumpChunkReply
      if (!reply || typeof reply.sql !== 'string' || typeof reply.rowsRead !== 'number') throw new Error('导出结果无效。')
      if (first) push(`-- table: ${schema ? `${schema}.` : ''}${table}\n`)
      push(reply.sql)
      rows += reply.rowsWritten ?? 0
      offset = reply.nextOffset
      first = false
      includeStructure = false
      onProgress?.({ tableIndex: index, tableCount: tables.length, table, rows, bytes })
      if (bytes > SQL_DUMP_MAX_BYTES) { truncated = 'bytes'; break outer }
      if (rows >= SQL_DUMP_MAX_ROWS && !reply.done) { truncated = 'rows'; break outer }
      if (reply.done) { tablesDone += 1; break }
      if (reply.rowsRead === 0) throw new Error('导出分片没有进展，已停止。')
    }
  }
  if (truncated) {
    push(`\n-- truncated: reached ${truncated === 'rows' ? `${SQL_DUMP_MAX_ROWS} rows` : '100 MiB'} limit\n`)
  }
  return {
    file: dumpFileName(schema, now),
    blob: new Blob(parts, { type: 'application/sql;charset=utf-8' }),
    tables: tablesDone, rows, bytes,
    ...(truncated ? { truncated } : {}),
  }
}

export function downloadDumpBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  link.rel = 'noopener'
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}