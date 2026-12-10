import { sanitizeTableLocks, type TableLock, type TableLockAction, type TableLocksResult } from '../../../shared/sql-locks.ts'
import { sanitizeTableNotes, type TableNote, type TableNotesResult } from '../../../shared/table-notes.ts'

/** 数据锁动作下拉顺序：只读限制写操作，禁止访问完全拦截，后者风险更高放在后面。 */
export const TABLE_LOCK_ACTION_OPTIONS: readonly { value: TableLockAction; label: string }[] = [
  { value: 'readonly', label: '只读' },
  { value: 'deny', label: '禁止访问' },
]

/**
 * 编辑回填：无字段返回 undefined（表示未配置），有则复制一份，避免改到已保存设置对象。
 */
export function tableLocksFromSettings(settings: { tableLocks?: readonly TableLock[] } | undefined): TableLock[] | undefined {
  if (settings?.tableLocks === undefined) return undefined
  return settings.tableLocks.map(lock => ({ ...lock }))
}

/** 编辑回填：无字段返回 undefined（表示未配置），有则复制一份。 */
export function tableNotesFromSettings(settings: { tableNotes?: readonly TableNote[] } | undefined): TableNote[] | undefined {
  if (settings?.tableNotes === undefined) return undefined
  return settings.tableNotes.map(note => ({ ...note }))
}

/** 提交前校验：undefined 按空数组处理，调用方据此决定是否写入该字段。 */
export function tableLocksForSave(locks: readonly TableLock[] | undefined): TableLocksResult {
  return sanitizeTableLocks(locks ?? [])
}

/** 提交前校验：undefined 按空数组处理，调用方据此决定是否写入该字段。 */
export function tableNotesForSave(notes: readonly TableNote[] | undefined): TableNotesResult {
  return sanitizeTableNotes(notes ?? [])
}
