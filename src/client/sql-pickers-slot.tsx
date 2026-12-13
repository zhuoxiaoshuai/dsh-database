import { SqlToolbarSchemaTable } from './sql-toolbar-schema-table.tsx'
import type { SchemaCache } from './schema/schema-cache.ts'
import type { Connection } from '../shared/workbench.ts'

/**
 * 工具栏的「库 › 表」作用域胶囊（m04）。
 *
 * 2026-12-13 裁决：
 * 1. 命令条右端的「查询」模板搜索框撤掉（编辑器右下角已有查找入口）；
 * 2. 命令条不再有「连接」下拉——连接身份只在左侧树与底部状态栏出现，hover 出预览卡片
 *    （`workspace/parts/controls/connection-preview.tsx`），页签也不再切连接。
 * 胶囊由调用方放在命令条左侧动作组之后。
 */
export function SqlPickersSlot({
  connection, schema, schemas, cache, onSchemaChange, picked, onPickTable,
}: {
  connection: Connection
  schema: string
  schemas: string[]
  cache: SchemaCache
  onSchemaChange(schema: string): void
  picked: string
  onPickTable(name: string): void
}) {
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
    {/* 库 › 表 共用一层边框：两段是一条路径，不是两个并列控件（设计 2026-12-12）。 */}
    {schemaTablePicker ? <span className="db-scope-capsule">{schemaTablePicker}</span> : null}
  </>
}
