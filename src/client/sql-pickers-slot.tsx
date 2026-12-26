import { SqlSchemaPicker, SqlTablePicker } from './sql-toolbar-schema-table.tsx'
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
 * 数据库选择器：放在卡头运行按钮之后，与右侧表结构选择器分离。
 * 连接成功前也保留显示，只是禁用不可点击；连接成功后恢复可选。
 */
export function SqlSchemaSlot({
  connection, schema, schemas, onSchemaChange,
}: {
  connection: Connection
  schema: string
  schemas: string[]
  onSchemaChange(schema: string): void
}) {
  if (connection.live && !schema) return null
  const disabled = !connection.live
  return <span className={`db-scope-capsule db-schema-capsule${disabled ? ' is-disabled' : ''}`}>
    <SqlSchemaPicker schema={schema} schemas={schemas} onSchemaChange={onSchemaChange} disabled={disabled} />
  </span>
}

/**
 * 卡头右端上下文组的目标槽位（V8）：
 * - 已连接且有库：表结构选择器胶囊（仅表段，数据库选择器已移至运行按钮后）；
 * - 未连接：`● 未连接 类型 · 地址 ｜ 连接` 胶囊，「连接」只触发 onConnect，整块不可点；
 * - 已连接但尚未选库：保持缺省，不渲染占位。
 */
export function SqlTableSlot({
  connection, schema, cache, picked, onPickTable, onConnect,
}: {
  connection: Connection
  schema: string
  cache: SchemaCache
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
  return <span className="db-scope-capsule db-table-capsule">
    <SqlTablePicker
      connection={connection}
      schema={schema}
      cache={cache}
      picked={picked}
      onPickTable={onPickTable}
    />
  </span>
}