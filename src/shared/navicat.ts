/**
 * Navicat 连接配置的导入映射。
 *
 * 只接收扫描器登记过的字段（主机、端口、用户名、库名、TLS），密码类字段不在白名单内，
 * 因此这里产出的候选项永远不含凭据；真正的落盘由 Host 的 importConnections 统一校验去重。
 */

export type NavicatDialect = 'mysql' | 'oracle' | 'postgresql' | 'sqlserver'
export type NavicatQueryDialect = 'mysql' | 'oracle'

/** 对账结论：新增、配置/内容有变更、与上次一致、插件内已手改、配置本身无效。 */
export type NavicatChangeStatus = 'new' | 'updated' | 'unchanged' | 'conflict' | 'invalid'

export type NavicatImportItem = {
  name: string
  dialect: NavicatDialect
  host: string
  port: number
  username: string
  database: string
  oracleMode?: 'service' | 'sid'
  tls?: boolean
  /** 由导入界面的批次选择决定；未提供时按只读处理。 */
  environment?: string
  /** Navicat 侧的稳定身份（方言 + CreateTime）；改名或改地址都不变。 */
  sourceKey?: string
  /** Navicat 虚拟分组路径，如 `其它/子组`；用于还原连接树层级。 */
  groupPath?: string
  /** 扫描时的对账结论与差异摘要。 */
  status?: NavicatChangeStatus
  detail?: string
}

/** Navicat 虚拟分组：按路径保留层级，映射到插件文件夹。 */
export type NavicatGroupItem = {
  sourceKey: string
  name: string
  path: string
  parentKey?: string
}

/** Navicat「查询」：保存的 .sql 文件或自动保存的编辑器内容。 */
export type NavicatQueryItem = {
  /** Navicat 里所属连接的名称，用于与已导入连接对应。 */
  connectionName: string
  dialect: NavicatQueryDialect
  /** 查询所属库；文件直接放在连接目录下时为空。 */
  schema: string
  /** 查询名，默认取文件名。 */
  name: string
  sql: string
  host?: string
  port?: number
  username?: string
  /** Navicat 侧的稳定身份（连接身份 + 查询文件路径或自动保存键）。 */
  sourceKey?: string
  status?: NavicatChangeStatus
  detail?: string
}

export type NavicatQueryRow = {
  connectionName?: unknown
  dialect?: unknown
  schema?: unknown
  name?: unknown
  sql?: unknown
  host?: unknown
  port?: unknown
  username?: unknown
  sourceKey?: unknown
}

/** Navicat 里已删除、但插件内仍保留的条目；只提示，不自动删除。 */
export type NavicatRemoved = {
  kind: 'connection' | 'query'
  name: string
  detail: string
}

export type NavicatSkipped = {
  name: string
  reason: 'unsupported' | 'invalid'
  message: string
}

export type NavicatScanResult = {
  platform: string
  supported: boolean
  items: NavicatImportItem[]
  queries: NavicatQueryItem[]
  /** Navicat 分组层级；导入时按路径创建/复用插件文件夹。 */
  groups: NavicatGroupItem[]
  skipped: NavicatSkipped[]
  querySkipped: NavicatSkipped[]
  /** Navicat 中已删除、插件里仍保留的条目（只提示）。 */
  removed: NavicatRemoved[]
  message: string
}

/** 扫描器读取的原始行；字段名与注册表值名一致，未登记的值不会被读出。 */
export type NavicatRegistryRow = {
  product?: unknown
  name?: unknown
  host?: unknown
  port?: unknown
  username?: unknown
  database?: unknown
  serviceName?: unknown
  sid?: unknown
  /** Navicat 的 Oracle 字段：初始库、TNS 别名、服务名/SID 类型。 */
  initialDatabase?: unknown
  tns?: unknown
  oraServiceNameType?: unknown
  tls?: unknown
  /** Navicat 的连接创建时间戳（秒），作为改名/改地址后仍稳定的身份。 */
  createTime?: unknown
}

const DIALECT_BY_PRODUCT: Record<string, NavicatDialect> = {
  mysql: 'mysql',
  oracle: 'oracle',
}

const DEFAULT_PORT: Record<NavicatDialect, number> = { mysql: 3306, oracle: 1521, postgresql: 5432, sqlserver: 1433 }

const NAME_LIMIT = 80
const HOST_LIMIT = 253
const USER_LIMIT = 128
const DATABASE_LIMIT = 128
const PRODUCT_LIMIT = 32
/** 与 SQL_FIELD_MAX_LENGTH 对齐：超过上限的查询无法作为一条经验保存。 */
export const NAVICAT_QUERY_SQL_LIMIT = 32768
/** 单次迁移的查询条数与总字节上限，避免一次请求超过 512 KiB。 */
export const NAVICAT_QUERY_LIMIT = 60
export const NAVICAT_QUERY_TOTAL_BYTES = 256 * 1024

const UTF8_ENCODER = new TextEncoder()
function utf8Bytes(value: string): number {
  return UTF8_ENCODER.encode(value).byteLength
}

export function importText(value: unknown, limit: number): string {
  if (typeof value === 'number') return String(value).slice(0, limit)
  return typeof value === 'string' ? value.trim().slice(0, limit) : ''
}

export function importPortOf(value: unknown, fallback: number): number | undefined {
  if (value === undefined || value === null || value === '') return fallback
  const port = typeof value === 'number' ? value : /^\d+$/.test(String(value)) ? Number(value) : Number.NaN
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : undefined
}

/** 与连接表单同源的主机校验：支持域名、IPv4 与方括号 IPv6。 */
export function importHostValid(host: string): boolean {
  return /^[a-zA-Z0-9._:\-]+$/.test(host) || /^\[(?=[^\]]*:)[0-9a-fA-F:.]+\]$/.test(host)
}

/** 兼容旧宿主：缺失或非数组的集合字段回落为空，避免新版客户端读旧回执时整页崩掉。 */
export function normalizeNavicatScan(value: Partial<NavicatScanResult> | undefined): NavicatScanResult {
  return {
    platform: typeof value?.platform === 'string' ? value.platform : '',
    supported: value?.supported === true,
    items: Array.isArray(value?.items) ? value.items : [],
    queries: Array.isArray(value?.queries) ? value.queries : [],
    groups: Array.isArray(value?.groups) ? value.groups : [],
    skipped: Array.isArray(value?.skipped) ? value.skipped : [],
    querySkipped: Array.isArray(value?.querySkipped) ? value.querySkipped : [],
    removed: Array.isArray(value?.removed) ? value.removed : [],
    message: typeof value?.message === 'string' ? value.message : '',
  }
}

const SERVER_TYPE_DIALECT: Record<string, NavicatQueryDialect> = { MYSQL: 'mysql', MARIADB: 'mysql', ORACLE: 'oracle' }

/**
 * Navicat vgroup.json → 分组路径与成员。
 * 支持两种层级写法：vgroup 内 type=VGROUP 的子组引用，以及平铺分组。
 */
export function mapNavicatGroups(value: unknown): {
  groups: NavicatGroupItem[]
  members: { dialect: NavicatQueryDialect; connectionName: string; path: string }[]
} {
  const empty = { groups: [] as NavicatGroupItem[], members: [] as { dialect: NavicatQueryDialect; connectionName: string; path: string }[] }
  if (!value || typeof value !== 'object') return empty
  const rawGroups = (value as { vgroups?: unknown }).vgroups
  if (!Array.isArray(rawGroups)) return empty
  const defs = new Map<string, { name: string; items: unknown[] }>()
  for (const raw of rawGroups) {
    if (!raw || typeof raw !== 'object') continue
    const record = raw as Record<string, unknown>
    const name = typeof record.vgroup_name === 'string' ? record.vgroup_name.trim() : ''
    if (!name) continue
    defs.set(name, { name, items: Array.isArray(record.items) ? record.items : [] })
  }
  const parents = new Map<string, string>()
  for (const [name, def] of defs) {
    for (const item of def.items) {
      if (!item || typeof item !== 'object') continue
      const record = item as Record<string, unknown>
      const type = String(record.type || '').toUpperCase()
      const child = typeof record.name === 'string' ? record.name.trim() : ''
      if ((type === 'VGROUP' || type === 'GROUP') && child && child !== name && defs.has(child)) parents.set(child, name)
    }
  }
  const chainOf = (name: string): string[] | undefined => {
    const chain: string[] = []
    const seen = new Set<string>()
    let cursor: string | undefined = name
    while (cursor) {
      if (seen.has(cursor) || chain.length > 10) return undefined
      seen.add(cursor)
      chain.unshift(cursor)
      cursor = parents.get(cursor)
    }
    return chain
  }
  const groups: NavicatGroupItem[] = []
  const members: { dialect: NavicatQueryDialect; connectionName: string; path: string }[] = []
  for (const name of defs.keys()) {
    const chain = chainOf(name)
    if (!chain || chain.length > 5) continue
    const path = chain.join('/')
    groups.push({
      sourceKey: `group:${path}`,
      name: chain[chain.length - 1].slice(0, 40),
      path,
      ...(chain.length > 1 ? { parentKey: `group:${chain.slice(0, -1).join('/')}` } : {}),
    })
    for (const item of defs.get(name)!.items) {
      if (!item || typeof item !== 'object') continue
      const record = item as Record<string, unknown>
      if (String(record.type || '').toUpperCase() !== 'CONNECTION') continue
      const connectionName = typeof record.name === 'string' ? record.name.trim().slice(0, 80) : ''
      const dialect = SERVER_TYPE_DIALECT[String(record.server_type || '').toUpperCase()]
      if (connectionName && dialect) members.push({ dialect, connectionName, path })
    }
  }
  // 只保留有受支持连接的分组及它们的祖先，避免把纯 PG/SQLite 分组搬进来。
  const active = new Set(members.map(row => row.path))
  const kept = groups
    .filter(group => [...active].some(path => path === group.path || path.startsWith(`${group.path}/`)))
    .sort((left, right) => left.path.split('/').length - right.path.split('/').length)
    .slice(0, 50)
  const allowed = new Set(kept.map(group => group.path))
  return { groups: kept, members: members.filter(row => allowed.has(row.path)) }
}

/** Navicat 可能把 Easy Connect（//host:port/service）存进 Oracle 库字段，只取最后一段服务名。 */
function normalizeOracleTarget(value: string): string {
  const trimmed = value.trim().replace(/^['"]+|['"]+$/g, '')
  const slash = trimmed.lastIndexOf('/')
  return (slash >= 0 ? trimmed.slice(slash + 1) : trimmed).trim().slice(0, DATABASE_LIMIT)
}

export function mapNavicatRows(rows: unknown): { items: NavicatImportItem[]; skipped: NavicatSkipped[] } {
  const items: NavicatImportItem[] = []
  const skipped: NavicatSkipped[] = []
  const seen = new Set<string>()
  if (!Array.isArray(rows)) return { items, skipped }
  for (const value of rows) {
    const row = value && typeof value === 'object' ? value as NavicatRegistryRow : {}
    const name = importText(row.name, NAME_LIMIT)
    const label = name || '未命名连接'
    const dialect = DIALECT_BY_PRODUCT[importText(row.product, PRODUCT_LIMIT)]
    if (!dialect) {
      skipped.push({ name: label, reason: 'unsupported', message: '插件不支持这个 Navicat 连接类型。' })
      continue
    }
    const host = importText(row.host, HOST_LIMIT)
    if (!importHostValid(host)) {
      skipped.push({ name: label, reason: 'invalid', message: '主机为空或格式不正确。' })
      continue
    }
    const port = importPortOf(row.port, DEFAULT_PORT[dialect])
    if (port === undefined) {
      skipped.push({ name: label, reason: 'invalid', message: '端口不在 1–65535 范围内。' })
      continue
    }
    const username = importText(row.username, USER_LIMIT)
    const service = importText(row.serviceName, DATABASE_LIMIT)
    const sid = importText(row.sid, DATABASE_LIMIT)
    // Navicat 17 把 Oracle 服务名放在 Database / InitialDatabase / TNS 之一，字段名随版本不同。
    const rawDatabase = importText(row.database, DATABASE_LIMIT)
      || importText(row.initialDatabase, DATABASE_LIMIT)
      || importText(row.tns, DATABASE_LIMIT)
    const database = dialect === 'oracle' ? normalizeOracleTarget(rawDatabase || service || sid) : rawDatabase
    const oraType = importText(row.oraServiceNameType, 40).toLowerCase()
    const oracleMode = oraType.includes('sid') || (!!sid && !service && !rawDatabase) ? 'sid' as const : 'service' as const
    const key = [dialect, host.toLowerCase(), port, username, database].join('\0')
    if (seen.has(key)) {
      skipped.push({ name: label, reason: 'invalid', message: '与本次扫描到的另一条连接重复。' })
      continue
    }
    seen.add(key)
    const createdAt = typeof row.createTime === 'number'
      ? row.createTime
      : /^\d+$/.test(String(row.createTime ?? '')) ? Number(row.createTime) : 0
    items.push({
      name: name || `${host}:${port}`,
      dialect,
      host,
      port,
      username,
      database,
      sourceKey: createdAt > 0 ? `${dialect}:${createdAt}` : `${dialect}:name:${name || host}`,
      ...(dialect === 'oracle' ? { oracleMode } : {}),
      ...(row.tls === true ? { tls: true } : {}),
    })
  }
  return { items, skipped }
}

/** Navicat 查询文件的清洗：去 BOM、限制单条与总量、按连接名+库+查询名+正文去重。 */
export function mapNavicatQueries(rows: unknown): { queries: NavicatQueryItem[]; skipped: NavicatSkipped[] } {
  const queries: NavicatQueryItem[] = []
  const skipped: NavicatSkipped[] = []
  const seen = new Set<string>()
  let total = 0
  if (!Array.isArray(rows)) return { queries, skipped }
  for (const value of rows) {
    const row = value && typeof value === 'object' ? value as NavicatQueryRow : {}
    const name = importText(row.name, NAME_LIMIT) || '未命名查询'
    const connectionName = importText(row.connectionName, NAME_LIMIT)
    const dialect = importText(row.dialect, PRODUCT_LIMIT)
    if (!connectionName || (dialect !== 'mysql' && dialect !== 'oracle')) {
      skipped.push({ name, reason: 'unsupported', message: '插件不支持这个 Navicat 查询类型。' })
      continue
    }
    const sql = typeof row.sql === 'string' ? row.sql.replace(/^\uFEFF/, '').trim() : ''
    if (!sql) {
      skipped.push({ name, reason: 'invalid', message: '查询内容为空。' })
      continue
    }
    const sqlBytes = utf8Bytes(sql)
    if (sqlBytes > NAVICAT_QUERY_SQL_LIMIT) {
      skipped.push({ name, reason: 'invalid', message: '查询超过 32 KB，未导入。' })
      continue
    }
    if (queries.length >= NAVICAT_QUERY_LIMIT) {
      skipped.push({ name, reason: 'invalid', message: `单次最多迁移 ${NAVICAT_QUERY_LIMIT} 条查询。` })
      continue
    }
    if (total + sqlBytes > NAVICAT_QUERY_TOTAL_BYTES) {
      skipped.push({ name, reason: 'invalid', message: '本次迁移的查询总量超过上限，请分批导入。' })
      continue
    }
    const schema = importText(row.schema, DATABASE_LIMIT)
    const sourceKey = importText(row.sourceKey, 512)
    const key = sourceKey ? `source:${sourceKey}` : [dialect, connectionName, schema, name, sql].join('\0')
    if (seen.has(key)) {
      skipped.push({ name, reason: 'invalid', message: '与本次扫描到的另一条查询重复。' })
      continue
    }
    seen.add(key)
    total += sqlBytes
    const host = importText(row.host, HOST_LIMIT)
    const port = importPortOf(row.port, 0)
    const username = importText(row.username, USER_LIMIT)
    queries.push({
      connectionName,
      dialect,
      schema,
      name,
      sql,
      ...(sourceKey ? { sourceKey } : {}),
      ...(host ? { host } : {}),
      ...(port ? { port } : {}),
      ...(username ? { username } : {}),
    })
  }
  return { queries, skipped }
}
