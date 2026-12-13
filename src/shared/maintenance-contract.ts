import type { MaintenanceCapability } from './maintenance-capability.ts'
import type { CatalogResult } from './workbench.ts'

type TableTarget = { schema?: string; table?: string }
type WriteOperation = {
  kind: 'insert' | 'update' | 'delete'
  values?: Record<string, unknown>
  original?: Record<string, unknown>
  rows?: Record<string, string | null>[]
}
type RequestByKind = {
  capability: TableTarget & { source?: 'table' | 'query'; sql?: string; resultColumns?: string[]; structureRevision?: string }
  enable: { enabled: boolean; capabilityId?: string }
  preview: TableTarget & { operation: WriteOperation }
  'ddl-preview': TableTarget & { operations: Record<string, unknown>[]; executionId?: string }
  execute: { id?: string; confirmed: boolean; targetName?: string; executionId?: string }
  reject: { id?: string }
}

export type MaintenanceRequest = {
  [K in keyof RequestByKind]: { kind: K } & RequestByKind[K]
}[keyof RequestByKind]

export type MaintenanceStep = { sql: string; kind: string; state: string; error?: string }
type PreviewFields = { id: string; expiresAt: number; revision: string; executionId?: string; environment?: string }
export type DmlPreviewReceipt = PreviewFields & { sql: string; params: (string | null)[]; expectedRows: number }
export type DdlPreviewReceipt = PreviewFields & { sql?: string; steps?: MaintenanceStep[]; before?: CatalogResult; destructive?: boolean }
export type MaintenanceExecuteReceipt = {
  status: 'success' | 'partial' | 'failed' | 'unknown' | 'cancelled'
  message?: string
  steps?: MaintenanceStep[]
  affectedRows?: number
}

type ReceiptByKind = {
  capability: MaintenanceCapability
  enable: { enabled: boolean }
  preview: DmlPreviewReceipt
  'ddl-preview': DdlPreviewReceipt
  execute: MaintenanceExecuteReceipt
  reject: { rejected: boolean }
}
export type MaintenanceReceipt<R extends MaintenanceRequest> = ReceiptByKind[R['kind']]
