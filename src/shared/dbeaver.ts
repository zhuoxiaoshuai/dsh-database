import { mysqlText, postgresText, sqlserverText } from './connection-text.ts'
import { importHostValid, importPortOf, importText } from './navicat.ts'
import type { NavicatImportItem, NavicatScanResult, NavicatSkipped } from './navicat.ts'

export type DbeaverDialect = 'mysql' | 'postgresql' | 'sqlserver'
export type DbeaverScanResult = NavicatScanResult

const PROVIDER_DIALECT: Record<string, DbeaverDialect> = { mysql: 'mysql', postgresql: 'postgresql', sqlserver: 'sqlserver' }
const DEFAULT_PORT: Record<DbeaverDialect, number> = { mysql: 3306, postgresql: 5432, sqlserver: 1433 }
const URL_PARSER: Record<DbeaverDialect, (text: string) => { fields: { host?: string; port?: number; username?: string; database?: string } }> = {
  mysql: mysqlText.parse, postgresql: postgresText.parse, sqlserver: sqlserverText.parse,
}

const NAME_LIMIT = 80
const HOST_LIMIT = 253
const DATABASE_LIMIT = 128
const USER_LIMIT = 128
const FOLDER_LIMIT = 40

function folderNameOf(value: unknown, folders: Record<string, unknown>): string {
  const raw = importText(value, NAME_LIMIT)
  if (!raw) return ''
  const entry = folders[raw]
  const mapped = entry && typeof entry === 'object' ? importText((entry as Record<string, unknown>).name, FOLDER_LIMIT) : ''
  return (mapped || raw).replace(/[\\/]+/g, ' ').trim().slice(0, FOLDER_LIMIT)
}

export function mapDbeaverDataSources(parsed: unknown): { items: NavicatImportItem[]; skipped: NavicatSkipped[] } {
  const items: NavicatImportItem[] = []
  const skipped: NavicatSkipped[] = []
  const document = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as { connections?: unknown; folders?: unknown } : {}
  const connections = document.connections && typeof document.connections === 'object' && !Array.isArray(document.connections)
    ? document.connections as Record<string, unknown> : {}
  const folders = document.folders && typeof document.folders === 'object' && !Array.isArray(document.folders)
    ? document.folders as Record<string, unknown> : {}
  const seen = new Set<string>()
  for (const [id, value] of Object.entries(connections)) {
    const record = value && typeof value === 'object' ? value as Record<string, unknown> : {}
    const rawName = importText(record.name, NAME_LIMIT)
    const label = rawName || '未命名连接'
    const provider = importText(record.provider, 32).toLowerCase()
    if (provider === 'oracle') {
      skipped.push({ name: label, reason: 'unsupported', message: '暂不支持导入 DBeaver 的 Oracle 连接。' })
      continue
    }
    const dialect = PROVIDER_DIALECT[provider]
    if (!dialect) {
      skipped.push({ name: label, reason: 'unsupported', message: '插件不支持这个 DBeaver 连接类型。' })
      continue
    }
    const config = record.configuration && typeof record.configuration === 'object' ? record.configuration as Record<string, unknown> : {}
    const portGiven = !(config.port === undefined || config.port === null || config.port === '')
    const configPort = importPortOf(config.port, DEFAULT_PORT[dialect])
    if (portGiven && configPort === undefined) {
      skipped.push({ name: label, reason: 'invalid', message: '端口不在 1–65535 范围内。' })
      continue
    }
    let host = importText(config.host, HOST_LIMIT)
    let port = configPort
    let database = importText(config.database, DATABASE_LIMIT)
    let username = importText(config.user, USER_LIMIT)
    if (!host && typeof config.url === 'string' && config.url.trim()) {
      try {
        const fields = URL_PARSER[dialect](config.url.trim()).fields
        if (fields.host) host = importText(fields.host, HOST_LIMIT)
        if (!portGiven && typeof fields.port === 'number') port = fields.port
        if (!database && fields.database) database = importText(fields.database, DATABASE_LIMIT)
        if (!username && fields.username) username = importText(fields.username, USER_LIMIT)
      } catch (error) {
        skipped.push({ name: label, reason: 'invalid', message: error instanceof Error ? error.message.slice(0, 120) : '连接地址无法解析。' })
        continue
      }
    }
    if (!importHostValid(host)) {
      skipped.push({ name: label, reason: 'invalid', message: '主机为空或格式不正确。' })
      continue
    }
    if (port === undefined) port = DEFAULT_PORT[dialect]
    if (dialect !== 'mysql' && !database) {
      skipped.push({ name: label, reason: 'invalid', message: '缺少数据库名。' })
      continue
    }
    if (!username) {
      skipped.push({ name: label, reason: 'invalid', message: '缺少用户名。' })
      continue
    }
    const key = [dialect, host.toLowerCase(), port, username, database].join('\0')
    if (seen.has(key)) {
      skipped.push({ name: label, reason: 'invalid', message: '与本次扫描到的另一条连接重复。' })
      continue
    }
    seen.add(key)
    const folder = folderNameOf(record.folder, folders)
    const safeId = importText(id, 128)
    if (!safeId) {
      skipped.push({ name: label, reason: 'invalid', message: '连接缺少标识。' })
      continue
    }
    items.push({
      name: rawName || `${host}:${port}`,
      dialect,
      host,
      port,
      username,
      database,
      sourceKey: `dbeaver:${safeId}`,
      ...(folder ? { groupPath: folder } : {}),
    })
  }
  return { items, skipped }
}