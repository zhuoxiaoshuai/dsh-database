import { catalogSchemaName, coerceVisibleSchemas, pickDefaultSchema, type Connection } from '../../../shared/workbench.ts'
import type { SchemaCache } from '../../schema/schema-cache.ts'

/** 连接的可执行库：控制器当前库 → 上次保存的库 → 目录里的默认库。 */
export function resolveConnectionSchema(target: Connection, controllers: Record<string, { schema?: string }>, cache: Pick<SchemaCache, 'schemasSnapshot'>): string {
  const live = controllers[target.id]?.schema
  if (live) return live
  if (target.workbench?.schema) return target.workbench.schema
  const names = (cache.schemasSnapshot(target) || []).map(row => catalogSchemaName(row)).filter(Boolean)
  if (!names.length) return ''
  const visible = coerceVisibleSchemas(target.workbench?.visibleSchemas)
  const usable = visible.length ? names.filter(name => visible.includes(name)) : names
  return pickDefaultSchema({
    dialect: target.dialect, schemas: usable.length ? usable : names,
    savedSchema: target.workbench?.schema, database: target.database,
  })
}
