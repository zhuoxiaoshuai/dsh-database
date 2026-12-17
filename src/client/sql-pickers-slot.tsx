import { SqlToolbarSchemaTable } from './sql-toolbar-schema-table.tsx'
import type { SchemaCache } from './schema/schema-cache.ts'
import type { Connection } from '../shared/workbench.ts'
import { connectionTypeTag } from './workspace/shell/connection-meta.ts'

function connectionEndpoint(connection: Connection): string {
  const settings = connection.settings as unknown as Record<string, unknown> | undefined
  const host = typeof settings?.host === 'string' ? settings.host.trim() : ''
  const rawPort = settings?.port
  const port = typeof rawPort === 'number' && Number.isFinite(rawPort)
    ? String(rawPort)
    : typeof rawPort === 'string' && rawPort.trim() ? rawPort.trim() : ''
  if (host) return port ? `${host}:${port}` : host
  return connection.name || ''
}

/**
 * 卡头右端上下文组的目标槽位（V8）：
 * - 已连接且有库：`库 › 表` scope 胶囊（两段真实 SearchSelect）；
 * - 未连接：`● 未连接 类型 · 地址 ｜ 连接` 胶囊，「连接」只触发 onConnect，整块不可点；
 * - 已连接但尚未选库：保持缺省，不渲染占位。
 */
export function SqlPickersSlot({
  connection, schema, schemas, cache, onSchemaChange, picked, onPickTable, onConnect,
}: {
  connection: Connection
  schema: string
  schemas: string[]
  cache: SchemaCache
  onSchemaChange(schema: string): void
  picked: string
  onPickTable(name: string): void
  onConnect?(): void
}) {
  if (!connection.live) {
    const type = connectionTypeTag(connection)
    const address = connectionEndpoint(connection)
    const meta = address ? `${type.code} · ${address}` : type.code
    return <span className="db-target-pill" title={`未连接 ${type.label}${address ? ` · ${address}` : ''}`}>
      <i className="db-target-dot" aria-hidden="true" />
      <span className="db-target-state">未连接</span>
      <span className="db-target-meta">{meta}</span>
      <span className="db-target-sep" aria-hidden="true" />
      {onConnect
        ? <button type="button" className="db-target-connect" onClick={onConnect}>连接</button>
        : <span className="db-target-connect is-disabled">连接</span>}
    </span>
  }
  if (!schema) return null
  return <span className="db-scope-capsule">
    <SqlToolbarSchemaTable
      connection={connection}
      schema={schema}
      schemas={schemas}
      cache={cache}
      onSchemaChange={onSchemaChange}
      picked={picked}
      onPickTable={onPickTable}
    />
  </span>
}