import { SqlToolbarSchemaTable } from './sql-toolbar-schema-table.tsx'
import { SqlToolbarTemplatePicker } from './sql-toolbar-template-picker.tsx'
import { SearchSelect } from './workspace/parts/controls/search-select.tsx'
import { ChevronDown, Server } from 'lucide-react'
import type { SchemaCache } from './schema/schema-cache.ts'
import type { Connection, WorkspaceBridge } from '../shared/workbench.ts'

/**
 * 工具栏的库/表选择器与模板选择器（m04）。
 *
 * S2 seam：从 sql-workspace-tab.tsx 的 toolbarExtra 里抽出这两个 picker。
 * 「Pin 保留上次结果」按钮（.db-sql-keep-result）仍留在 sql-workspace-tab.tsx，
 * 不随本组件搬迁，外层 fragment 也留在调用方。
 */
export function SqlPickersSlot({
  bridge, connection, connections, onConnectionChange, schema, schemas, cache, onSchemaChange, picked, onPickTable, templateReloadKey, onInsert,
}: {
  bridge: WorkspaceBridge
  connection: Connection
  /** 可切换的连接集合：页签目标连接，建立后与左侧树无关。 */
  connections?: readonly Connection[]
  onConnectionChange?(connectionId: string): void
  schema: string
  schemas: string[]
  cache: SchemaCache
  onSchemaChange(schema: string): void
  picked: string
  onPickTable(name: string): void
  templateReloadKey?: number
  onInsert(text: string): void
}) {
  const switchable = (connections || []).filter(item => item.live)
  const connectionPicker = onConnectionChange && switchable.length > 1 ? <SearchSelect
    value={connection.name}
    options={switchable.map(item => item.name)}
    onPick={name => {
      const next = switchable.find(item => item.name === name)
      if (next && next.id !== connection.id) onConnectionChange(next.id)
    }}
    placeholder="连接"
    ariaLabel="切换连接"
    className="db-connection-picker"
    menuWidth={186}
    keysHint={`${switchable.length} 个连接 · 输入可过滤`}
    leadingIcon={<Server className="db-picker-icon" size={11} aria-hidden="true" />}
    trailingIcon={<ChevronDown className="db-picker-caret" size={10} aria-hidden="true" />}
  /> : null
  const schemaTablePicker = connection.live && schema ? <SqlToolbarSchemaTable
    connection={connection}
    schema={schema}
    schemas={schemas}
    cache={cache}
    onSchemaChange={onSchemaChange}
    picked={picked}
    onPickTable={onPickTable}
  /> : null
  return <>
    {/* 连接 › 库 › 表 共用一层边框：三段是一条路径，不是三个并列控件（设计 2026-12-12）。 */}
    {connectionPicker || schemaTablePicker
      ? <span className="db-scope-capsule">{connectionPicker}{schemaTablePicker}</span>
      : null}
    {bridge.templates ? <SqlToolbarTemplatePicker
      bridge={bridge}
      connectionId={connection.id}
      dialect={connection.dialect}
      reloadKey={templateReloadKey}
      onInsert={onInsert}
    /> : null}
  </>
}
