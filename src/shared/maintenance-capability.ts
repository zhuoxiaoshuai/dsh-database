import { unavailableMaintenanceCapability as unavailable } from './maintenance-capability.mjs'
import type { RowLocatorKey } from './row-locator.ts'

export type MaintenanceColumnCapability = {
  resultColumn: string
  sourceColumn?: string
  editable: boolean
  reason?: string
}

export type MaintenanceCapability = {
  id?: string
  source: 'table' | 'query'
  schema?: string
  table?: string
  canEnable: boolean
  canInsert: boolean
  canUpdate: boolean
  canDelete: boolean
  reason: string
  insertReason?: string
  updateReason?: string
  deleteReason?: string
  primaryKeys: string[]
  resultPrimaryKeys: string[]
  /** 可用于安全定位行的键：主键优先，其次完整唯一键；列名为来源表列名。 */
  locatorKeys: RowLocatorKey[]
  /** 结果集中完整且可直接映射的定位键；为空表示只能新增、不能修改或删除。 */
  resultLocatorKeys: RowLocatorKey[]
  identityColumns: string[]
  /** 宿主判定可插入/可更新的来源列，界面必须复用同一份结果。 */
  insertColumns: string[]
  updateColumns: string[]
  columns: MaintenanceColumnCapability[]
}

/** 每次生成独立数组，调用方可以安全追加字段能力。 */
export const unavailableMaintenanceCapability: (source: MaintenanceCapability['source'], reason: string) => MaintenanceCapability = unavailable
