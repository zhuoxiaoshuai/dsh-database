import type { ConnectionInput } from './workbench.ts'
import { normalizeEnvironment } from './connection-permission.ts'
import { clientWorkspaceDescriptor, isDataSourceId } from './data-sources/registry.ts'
import { requireRedactionRules } from './redaction.ts'
import { requireTableLocks } from './sql-locks.ts'
import { requireTableNotes } from './table-notes.ts'

export function validateConnection(value: unknown, options?: { passwordOptional?: boolean }): ConnectionInput {
  if (!value || typeof value !== 'object') throw new Error('请填写连接信息。')
  const v = value as Record<string, unknown>
  const str = (key: string, max: number) => { if (typeof v[key] !== 'string' || v[key].length > max) throw new Error('连接字段格式或长度不正确。'); return v[key] as string }
  const dialect = v.dialect
  if (!isDataSourceId(dialect)) throw new Error('请选择 MySQL、Oracle、Redis 或 Nacos。')
  const source = clientWorkspaceDescriptor(dialect)
  if (source.family === 'kafka') throw new Error('请选择 MySQL、Oracle、Redis 或 Nacos。')
  // 文件型连接（SQLite）没有主机/端口/用户名：只校验文件路径，其余用固定占位。
  const fileBased = source.connection.kind === 'file'
  const host = fileBased ? '' : str('host', 253).trim()
  const database = fileBased ? 'main' : str('database', 128).trim()
  const username = fileBased ? '' : str('username', 128).trim()
  const validHost = /^[a-zA-Z0-9._:\-]+$/.test(host) || /^\[(?=[^\]]*:)[0-9a-fA-F:.]+\]$/.test(host)
  if (!fileBased && (!validHost || (source.connection.requiresUsername && !username) || !Number.isInteger(v.port) || Number(v.port) < 1 || Number(v.port) > 65535)) throw new Error('请填写有效的主机、端口和用户名。')
  const environment = normalizeEnvironment(v.environment)
  source.connection.validateConnectionTarget(database, v)
  const filePath = typeof v.filePath === 'string' ? v.filePath.trim() : ''
  const defaultName = fileBased ? `${source.displayName} · ${filePath.split(/[\\/]/).pop() || filePath}` : `${source.displayName} · ${host}:${v.port}`
  if (v.rememberPassword !== undefined && typeof v.rememberPassword !== 'boolean') throw new Error('记住密码选项不正确。')
  if (v.useSavedPassword !== undefined && typeof v.useSavedPassword !== 'boolean') throw new Error('已保存密码选项不正确。')
  const password = typeof v.password === 'string' && v.password.length <= 4096 ? v.password : ''
  if (passwordRequired(dialect) && !password && !v.useSavedPassword && !options?.passwordOptional) throw new Error('请输入密码。')
  // 保存路径的脱敏规则校验：非法规则抛字段级错误；未提供时保持字段缺省。
  const redactionRules = requireRedactionRules(v.redactionRules)
  const tableLocks = requireTableLocks(v.tableLocks)
  const tableNotes = requireTableNotes(v.tableNotes)
  return {
    name: str('name', 80).trim() || defaultName,
    dialect: source.id, host, port: fileBased ? 0 : Number(v.port), database, username, password,
    oracleMode: v.oracleMode === 'sid' ? 'sid' : 'service',
    ...source.connection.connectionExtras(v),
    environment,
    ...(v.readOnly === true ? { readOnly: true } : {}),
    ...(redactionRules !== undefined ? { redactionRules } : {}),
    ...(tableLocks !== undefined ? { tableLocks } : {}),
    ...(tableNotes !== undefined ? { tableNotes } : {}),
    rememberPassword: v.rememberPassword === true,
    useSavedPassword: v.useSavedPassword === true,
    ...(v.resetSavedCa === true ? {resetSavedCa:true} : {}),
  }
}

export function passwordRequired(dialect: string): boolean {
  const source = clientWorkspaceDescriptor(dialect as ConnectionInput['dialect'])
  return source.family !== 'kafka' && source.connection.requiresPassword
}

/** Reopen without the form when a password is stored, or when this source has no password. */
export function canReuseSavedLogin(connection: { dialect: string; hasPassword?: boolean }): boolean {
  return !!connection.hasPassword || !passwordRequired(connection.dialect)
}

/** 导入去重与 sameLogin 共用：有库名才把库名算进身份；Oracle 另含 service/SID；Redis 另含连接方式。 */
export function connectionFingerprint(input: {
  dialect: string
  host?: string
  port?: number
  database?: string
  username: string
  tenant?: string
  cluster?: string
  oracleMode?: string
  oracleDriverMode?: string
  oracleClientPath?: string
  filePath?: string
  tls?: boolean
  caPem?: string
  redisMode?: 'standalone' | 'sentinel' | 'cluster'
  sentinelMaster?: string
  protocol?: string
  contextPath?: string
  instanceName?: string
  authentication?: 'sql' | 'ntlm'
  domain?: string
  encrypt?: boolean
  trustServerCertificate?: boolean
}): string {
  const host = String(input.host || '').trim().toLowerCase()
  const username = String(input.username || '').trim()
  const database = String(input.database || '').trim()
  const parts = [input.dialect, host, String(input.port), username]
  if (database) parts.push(database)
  const source = clientWorkspaceDescriptor(input.dialect as ConnectionInput['dialect'])
  if (source.family === 'kafka') throw new Error('Kafka 连接指纹必须由 Host 模块生成。')
  parts.push(...source.connection.connectionFingerprintSuffix(input))
  return parts.join('\0')
}
