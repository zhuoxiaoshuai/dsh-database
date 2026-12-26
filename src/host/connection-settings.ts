import type { DataSourceId } from '../shared/data-sources/types.ts'
import type { SourceConnectionInput, SourceConnectionSettings } from '../shared/workbench.ts'
import { hostModules } from './data-sources/modules.ts'
import type { StoredDatabaseConnection } from './saved-connections.ts'

export const SAVED_CONNECTION_LIMIT = 100

export function normalizeSourceConnection(raw: unknown, options?: { passwordOptional?: boolean }): SourceConnectionInput {
  const id = raw && typeof raw === 'object' ? (raw as { dialect?: unknown }).dialect : undefined
  return hostModules.get(id as DataSourceId).connection.validate(raw, options)
}

export function sourceFingerprint(input: SourceConnectionSettings | SourceConnectionInput): string {
  return hostModules.get(input.dialect).connection.fingerprint(input)
}

export function sameLogin(saved: SourceConnectionSettings, input: SourceConnectionInput): boolean {
  if (saved.dialect !== input.dialect) return false
  const source = hostModules.get(saved.dialect).connection
  return source.sameLogin ? source.sameLogin(saved, input) : source.fingerprint(saved) === source.fingerprint(input)
}

/** 继续沿用当前会话的条件比复用密码严格。换端点可以复用密码，但必须重新握手。 */
export function canEditWithoutReconnect(saved: SourceConnectionSettings, input: SourceConnectionInput): boolean {
  return sameLogin(saved, input) && !input.password && !input.caPem && !input.resetSavedCa && !!input.useSavedPassword
}

/** 导入和普通配置共用。凭据由存储层单独保护，不能混进 settings。 */
export function withoutCredentials(input: SourceConnectionInput): SourceConnectionSettings {
  const { password, caPem, rememberPassword, useSavedPassword, ...settings } = input
  return settings
}

export function initialSettings(input: SourceConnectionInput, caPem: string): SourceConnectionSettings {
  const source = hostModules.get(input.dialect).connection
  return source.toSavedSettings?.(input, caPem) ?? withoutCredentials(input)
}

/** 兼容旧客户端。缺省规则保留，显式空数组清空。Kafka 输入没有表级字段。 */
function ruleChanges(input: SourceConnectionInput, previous?: SourceConnectionSettings) {
  const rules = input.redactionRules ?? (previous?.redactionRules?.length ? previous.redactionRules : undefined)
  const common = rules === undefined ? {} : { redactionRules: rules }
  if (input.dialect === 'kafka') return common
  const saved = previous?.dialect === 'kafka' ? undefined : previous
  const locks = input.tableLocks ?? (saved?.tableLocks?.length ? saved.tableLocks : undefined)
  const notes = input.tableNotes ?? (saved?.tableNotes?.length ? saved.tableNotes : undefined)
  return {
    ...common,
    ...(locks !== undefined ? { tableLocks: locks } : {}),
    ...(notes !== undefined ? { tableNotes: notes } : {}),
  }
}

/** 在线编辑只更新显示和规则，端点、文件夹及凭据仍取已保存的行。 */
export function editMetadata(row: StoredDatabaseConnection, input: SourceConnectionInput): StoredDatabaseConnection {
  const settings = {
    ...row.settings, name: input.name, environment: input.environment,
    readOnly: input.readOnly === true, ...ruleChanges(input),
  }
  return { ...row, settings }
}

/** 握手后只继承缺省规则，不把旧端点字段带入新配置。 */
export function connectedSettings(input: SourceConnectionInput, caPem: string, previous?: SourceConnectionSettings): SourceConnectionSettings {
  const { resetSavedCa, ...settings } = initialSettings(input, caPem)
  return { ...settings, ...ruleChanges(input, previous) }
}
