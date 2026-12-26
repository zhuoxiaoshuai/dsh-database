import type { SqlDataSourceId } from './types.ts'

export const MAINTENANCE_BATCH_ROW_LIMIT = 100
export const DEFAULT_BATCH_PARAMETER_LIMIT = 65535

type StaticSqlCapabilities = {
  identifierCase: 'upper' | 'lower' | 'preserve'
  dataMaintenance: boolean
  structureMaintenance: boolean
  showIndex: boolean
  supportsColumnComment: boolean
  inlineColumnComment: boolean
  supportsColumnDefaultEdit?: boolean
  supportsColumnExtra?: boolean
  supportsColumnRename?: boolean
} & (
  { supportsBatchInsert: true; batchParameterLimit: number }
  | { supportsBatchInsert: false; batchParameterLimit?: never }
)

const sqlCapabilities: Record<SqlDataSourceId, StaticSqlCapabilities> = {
  mysql: {
    identifierCase: 'preserve', dataMaintenance: true, structureMaintenance: true, showIndex: true,
    supportsColumnComment: false, inlineColumnComment: true, supportsColumnDefaultEdit: true, supportsColumnExtra: true, supportsColumnRename: true,
    supportsBatchInsert: true, batchParameterLimit: DEFAULT_BATCH_PARAMETER_LIMIT,
  },
  'oceanbase-mysql': {
    identifierCase: 'preserve', dataMaintenance: true, structureMaintenance: false, showIndex: true,
    supportsColumnComment: false, inlineColumnComment: true,
    supportsBatchInsert: true, batchParameterLimit: DEFAULT_BATCH_PARAMETER_LIMIT,
  },
  oracle: {
    identifierCase: 'upper', dataMaintenance: true, structureMaintenance: true, showIndex: false,
    supportsColumnComment: true, inlineColumnComment: false, supportsColumnRename: true,
    supportsBatchInsert: true, batchParameterLimit: DEFAULT_BATCH_PARAMETER_LIMIT,
  },
  'oceanbase-oracle': {
    identifierCase: 'upper', dataMaintenance: true, structureMaintenance: false, showIndex: false,
    supportsColumnComment: true, inlineColumnComment: false,
    supportsBatchInsert: true, batchParameterLimit: DEFAULT_BATCH_PARAMETER_LIMIT,
  },
  sqlite: {
    identifierCase: 'preserve', dataMaintenance: true, structureMaintenance: true, showIndex: true,
    supportsColumnComment: false, inlineColumnComment: false, supportsBatchInsert: true, batchParameterLimit: 32766,
  },
  sqlserver: {
    identifierCase: 'preserve', dataMaintenance: true, structureMaintenance: true, showIndex: true,
    supportsColumnComment: true, inlineColumnComment: false, supportsColumnRename: true, supportsBatchInsert: true, batchParameterLimit: 2000,
  },
  postgresql: {
    identifierCase: 'lower', dataMaintenance: true, structureMaintenance: true, showIndex: false,
    supportsColumnComment: true, inlineColumnComment: false, supportsColumnDefaultEdit: true, supportsColumnRename: true,
    supportsBatchInsert: true, batchParameterLimit: DEFAULT_BATCH_PARAMETER_LIMIT,
  },
}

export function hasStaticSqlCapabilities(id: string): id is SqlDataSourceId {
  return Object.hasOwn(sqlCapabilities, id)
}

export function sqlClientCapabilities(id: SqlDataSourceId) {
  const { identifierCase, structureMaintenance, showIndex, supportsColumnComment, inlineColumnComment, supportsColumnDefaultEdit, supportsColumnExtra, supportsColumnRename, supportsBatchInsert, batchParameterLimit } = sqlCapabilities[id]
  return {
    identifierCase, supportsStructureMaintenance: structureMaintenance, supportsShowIndex: showIndex,
    supportsColumnComment, inlineColumnComment,
    ...(supportsColumnDefaultEdit ? { supportsColumnDefaultEdit } : {}),
    ...(supportsColumnExtra ? { supportsColumnExtra } : {}),
    ...(supportsColumnRename ? { supportsColumnRename } : {}),
    ...(supportsBatchInsert ? { supportsBatchInsert, batchParameterLimit } : {}),
  }
}

export function sqlProviderCapabilities(id: SqlDataSourceId) {
  const { showIndex, supportsColumnComment, dataMaintenance, structureMaintenance, supportsBatchInsert } = sqlCapabilities[id]
  return {
    showIndex, columnComment: supportsColumnComment, dataMaintenance, structureMaintenance,
    ...(supportsBatchInsert ? { batchInsert: supportsBatchInsert } : {}),
  }
}

export function sqlDriverCapabilities(id: SqlDataSourceId) {
  const { identifierCase, supportsBatchInsert, batchParameterLimit, supportsColumnComment, inlineColumnComment } = sqlCapabilities[id]
  return {
    identifierCase, supportsBatchInsert, ...(supportsBatchInsert ? { batchParameterLimit } : {}),
    // OceanBase Oracle only exposes data-maintenance SQL hooks.
    ...(id === 'oceanbase-oracle' ? {} : { supportsColumnComment, inlineColumnComment }),
  }
}
