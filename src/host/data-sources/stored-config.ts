import { validateConnection } from '../../shared/connection-input.ts'
import { sanitizeRedactionRules } from '../../shared/redaction.ts'
import { sanitizeTableLocks } from '../../shared/sql-locks.ts'
import { sanitizeTableNotes } from '../../shared/table-notes.ts'
import type { SourceConnectionSettings } from '../../shared/workbench.ts'

/** Retain the existing persisted shape for SQL and Redis connections. */
export function normalizeLegacyStoredSettings(raw: SourceConnectionSettings): SourceConnectionSettings {
  // 旧记录缺字段按无规则处理；损坏的规则丢弃而不让整条连接读不出来。
  const rules = sanitizeRedactionRules(raw.redactionRules)
  // 表级锁与释义只属于 SQL 连接；Kafka 记录不存在这两个字段。
  const locks = sanitizeTableLocks(raw.dialect === 'kafka' ? undefined : raw.tableLocks)
  const notes = sanitizeTableNotes(raw.dialect === 'kafka' ? undefined : raw.tableNotes)
  const { redactionRules: _rules, ...rest } = raw
  // 用归一后的值覆盖原始字段：损坏数据降级为空，而不是让整条连接校验失败。
  const input = validateConnection({
    ...rest,
    password: 'x',
    rememberPassword: false,
    useSavedPassword: false,
    tableLocks: locks.ok ? locks.locks : undefined,
    tableNotes: notes.ok ? notes.notes : undefined,
  })
  // 锁与释义由下面按「合法且非空」重新写入，先从校验结果中剔除，避免遗留显式空数组。
  const {
    password: _password,
    rememberPassword: _remember,
    useSavedPassword: _saved,
    resetSavedCa: _resetCa,
    caPem: _caPem,
    tableLocks: _locks,
    tableNotes: _notes,
    ...settings
  } = input
  return {
    ...settings,
    ...(rules.ok && rules.rules.length ? { redactionRules: rules.rules } : {}),
    ...(locks.ok && locks.locks.length ? { tableLocks: locks.locks } : {}),
    ...(notes.ok && notes.notes.length ? { tableNotes: notes.notes } : {}),
  } as SourceConnectionSettings
}
