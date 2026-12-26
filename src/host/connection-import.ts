/**
 * 连接导入 / Navicat 对账 / 文件夹组织的纯计算层。
 *
 * 边界约定：这里只做「快照进、快照出」的对账与校验，不碰 store / worker / 运行时。
 * 配置提交、来源映射和断开旧会话由 ConnectionImport 协调。
 * 唯一的外部函数端口是模板查找（ImportLookup）与查询发布（publish），其余全是值进值出。
 */
import { randomUUID, createHash } from 'node:crypto'
import { normalizeSourceConnection, sourceFingerprint, withoutCredentials, SAVED_CONNECTION_LIMIT } from './connection-settings.ts'
import type { ConnectionFolder, ImportConnectionSkip, ImportPreviewItem, SourceConnectionInput, SourceConnectionSettings } from '../shared/workbench.ts'
import type { StoredDatabaseConnection } from './saved-connections.ts'
import type { NavicatSourceFile } from './navicat-sources.ts'
import type { SqlTemplate } from './sql-template-store.ts'
import type { NavicatImportItem, NavicatRemoved, NavicatScanResult } from '../shared/navicat.ts'
import { folderIdSet, validateConnectionFolders, CONNECTION_FOLDER_DEPTH_LIMIT, CONNECTION_FOLDER_LIMIT, CONNECTION_FOLDER_NAME_LIMIT } from '../shared/connection-folders.ts'
import { SQL_FIELD_MAX_LENGTH } from '../shared/limits.ts'
import { folderPathOf } from './connection-folder-view.ts'

export { folderPathOf }

export function sha256RawText(text: string): string { return createHash('sha256').update(text).digest('hex') }
/** 导入/同步共用的拒绝条目摘要；extra 的 reason 字面量类型经交叉保留，调用方窄类型数组不受影响。 */
export function summarizeImportEntry<E extends { reason: string; message?: string }>(value: Record<string, unknown>, extra: E): { name: string; host: string; port?: number; username: string; database: string } & E {
  return {
    name: typeof value.name === 'string' ? value.name.slice(0, 80) : '',
    host: typeof value.host === 'string' ? value.host.slice(0, 253) : '',
    ...(typeof value.port === 'number' ? { port: value.port } : {}),
    username: typeof value.username === 'string' ? value.username.slice(0, 128) : '',
    database: typeof value.database === 'string' ? value.database.slice(0, 128) : '',
    ...extra,
  } as { name: string; host: string; port?: number; username: string; database: string } & E
}
/** 列出 Navicat 与插件之间的可同步字段差异；environment 不在其中。 */
export function navicatChanges(stored: SourceConnectionSettings, input: SourceConnectionInput): string[] {
  const a = stored as unknown as Record<string, unknown>, b = input as unknown as Record<string, unknown>
  const changes: string[] = []
  if (a.name !== b.name) changes.push(`名称 ${String(a.name ?? '')} → ${String(b.name ?? '')}`)
  if (a.host !== b.host) changes.push(`主机 ${String(a.host ?? '')} → ${String(b.host ?? '')}`)
  if (a.port !== b.port) changes.push(`端口 ${String(a.port ?? '')} → ${String(b.port ?? '')}`)
  if (a.username !== b.username) changes.push(`用户名 ${String(a.username ?? '')} → ${String(b.username ?? '')}`)
  if (String(a.database ?? '') !== String(b.database ?? '')) changes.push(`库 ${String(a.database || '空')} → ${String(b.database || '空')}`)
  if (a.dialect === 'oracle' && String(a.oracleMode ?? 'service') !== String(b.oracleMode ?? 'service')) changes.push(`连接方式 ${String(a.oracleMode ?? 'service')} → ${String(b.oracleMode ?? 'service')}`)
  if (!!a.tls !== !!b.tls) changes.push(`TLS ${a.tls ? '开' : '关'} → ${b.tls ? '开' : '关'}`)
  return changes
}
/** 登录要素变化后旧密码不可复用，需要清空凭据并重新登录。 */
export function navicatLoginChanged(stored: SourceConnectionSettings, input: SourceConnectionInput): boolean {
  const a = stored as unknown as Record<string, unknown>, b = input as unknown as Record<string, unknown>
  return a.host !== b.host || a.port !== b.port || a.username !== b.username
    || String(a.database ?? '') !== String(b.database ?? '')
    || (a.dialect === 'oracle' && String(a.oracleMode ?? 'service') !== String(b.oracleMode ?? 'service'))
    || !!a.tls !== !!b.tls
}
export function navicatInput(item: NavicatImportItem): SourceConnectionInput {
  return normalizeSourceConnection({
    name: item.name, dialect: item.dialect, host: item.host, port: item.port,
    database: item.database, oracleMode: item.oracleMode, username: item.username,
    password: '', environment: item.environment, tls: item.tls,
  }, { passwordOptional: true })
}
/** 文件夹路径的实现在 `connection-folder-view.ts`：导入对账与 AI 连接查询共用同一份。 */
/** 模板查找端口：对账只读模板，不写。 */
export type ImportLookup = {
  templateGet: (id: string) => SqlTemplate | undefined
  queryEntry: (connectionId: string, dialect: 'mysql' | 'oracle', title: string, schema: string) => SqlTemplate | undefined
}
/** 查询发布端口：把一条查询写入知识/模板存储，返回回执。 */
export type ImportPublish = (dialect: 'mysql' | 'oracle', connectionId: string, body: Record<string, unknown>) => Promise<{ id?: unknown; title?: unknown; merged?: unknown; version?: unknown }>

const IMPORT_BATCH_LIMIT = 50
const CREDENTIAL_KEY = /(password|passwd|passphrase|secret|token|accesskey|privatekey|private_key|jaas|capem|ca_cert|cacert|clientcert|client_cert|certificate)/i
const CONFLICT_FIELDS = [
  'host', 'port', 'database', 'tenant', 'cluster', 'oracleMode', 'username', 'tls', 'redisMode', 'sentinelMaster',
  'brokers', 'saslMechanism', 'protocol', 'contextPath', 'sslmode', 'instanceName', 'authentication', 'domain', 'encrypt', 'trustServerCertificate',
] as const
const FIELD_LABELS: Record<string, string> = {
  host: '主机', port: '端口', database: '库', tenant: '租户', cluster: '集群', oracleMode: '连接方式', username: '用户名',
  tls: 'TLS', redisMode: 'Redis 模式', sentinelMaster: '哨兵主节点', brokers: 'Broker 列表', saslMechanism: 'SASL 机制',
  protocol: '协议', contextPath: '上下文路径', sslmode: 'SSL 模式', instanceName: '实例名', authentication: '认证方式',
  domain: '域', encrypt: '加密连接', trustServerCertificate: '信任服务器证书',
}

function rejectsImportCredential(raw: Record<string, unknown>): boolean {
  return Object.entries(raw).some(([key, value]) =>
    key !== 'trustServerCertificate' && CREDENTIAL_KEY.test(key) && value !== undefined && value !== null && value !== '' && value !== false)
}

function importInput(raw: Record<string, unknown>): SourceConnectionInput {
  return normalizeSourceConnection({
    name: typeof raw.name === 'string' ? raw.name : '',
    dialect: raw.dialect,
    host: raw.host,
    port: raw.port,
    database: typeof raw.database === 'string' ? raw.database : '',
    tenant: raw.tenant,
    cluster: raw.cluster,
    oracleMode: raw.oracleMode === 'sid' ? 'sid' : 'service',
    username: typeof raw.username === 'string' ? raw.username : '',
    password: '',
    environment: raw.environment,
    tls: raw.tls,
    redisMode: raw.redisMode,
    sentinelMaster: raw.sentinelMaster,
    brokers: raw.brokers,
    saslMechanism: raw.saslMechanism,
    protocol: raw.protocol,
    contextPath: raw.contextPath,
    sslmode: raw.sslmode,
    instanceName: raw.instanceName,
    authentication: raw.authentication,
    domain: raw.domain,
    encrypt: raw.encrypt,
    trustServerCertificate: raw.trustServerCertificate,
  }, { passwordOptional: true })
}

function compareField(settings: SourceConnectionSettings, field: typeof CONFLICT_FIELDS[number]): unknown {
  const value = (settings as unknown as Record<string, unknown>)[field]
  if (field === 'brokers') return Array.isArray(value) ? [...value].sort().join(',') : ''
  if (field === 'tls') return value === true
  if (field === 'encrypt' || field === 'trustServerCertificate') return value !== false
  if (field === 'oracleMode') return value === 'sid' ? 'sid' : 'service'
  if (field === 'redisMode') return value === 'sentinel' || value === 'cluster' ? value : 'standalone'
  if (field === 'protocol') return value ?? 'http'
  if (field === 'contextPath') return value ?? '/nacos'
  if (field === 'authentication') return value === 'ntlm' ? 'ntlm' : 'sql'
  if (field === 'sslmode') return value ?? 'disable'
  if (field === 'port') return Number.isFinite(Number(value)) ? Number(value) : 0
  if (field === 'saslMechanism') return value ?? 'none'
  return String(value ?? '').trim()
}

function conflictFields(stored: SourceConnectionSettings, input: SourceConnectionInput): string[] {
  return CONFLICT_FIELDS.filter(field => compareField(stored, field) !== compareField(input, field)).map(field => FIELD_LABELS[field])
}

type ImportResolution =
  | { status: 'importable'; input: SourceConnectionInput; settings: SourceConnectionSettings }
  | { status: 'existing' | 'conflict' | 'invalid'; message: string }

function resolveImportItem(raw: Record<string, unknown>, buckets: Map<string, SourceConnectionSettings[]>, state: { count: number }): ImportResolution {
  try {
    if (rejectsImportCredential(raw)) throw new Error('导入不接收密码或凭据，请在连接时输入。')
    const input = importInput(raw)
    const key = sourceFingerprint(input)
    const matches = buckets.get(key) || []
    if (matches.length) {
      if (matches.some(settings => conflictFields(settings, input).length === 0)) return { status: 'existing', message: '已存在相同连接。' }
      const diff = conflictFields(matches[0], input)
      const message = `已存在相同端点的连接，但 ${diff.join('、')} 不同，未覆盖。`
      return { status: 'conflict', message: message.length > 120 ? `${message.slice(0, 119)}…` : message }
    }
    if (state.count >= SAVED_CONNECTION_LIMIT) return { status: 'invalid', message: '保存的数据库连接数量已达上限。' }
    const settings = withoutCredentials(input)
    buckets.set(key, [settings])
    state.count += 1
    return { status: 'importable', input, settings }
  } catch (error) {
    return { status: 'invalid', message: error instanceof Error ? error.message : '连接字段无效。' }
  }
}

function importBuckets(rows: Iterable<StoredDatabaseConnection>): Map<string, SourceConnectionSettings[]> {
  const buckets = new Map<string, SourceConnectionSettings[]>()
  for (const row of rows) {
    const key = sourceFingerprint(row.settings)
    const list = buckets.get(key)
    if (list) list.push(row.settings)
    else buckets.set(key, [row.settings])
  }
  return buckets
}

export function previewImportConnections(items: unknown, rows: Map<string, StoredDatabaseConnection> | Iterable<StoredDatabaseConnection>): ImportPreviewItem[] {
  if (!Array.isArray(items)) throw new Error('请提供要导入的连接列表。')
  const existing = rows instanceof Map ? [...rows.values()] : [...rows]
  const buckets = importBuckets(existing)
  const state = { count: existing.length }
  return items.map((item, index) => {
    if (index >= IMPORT_BATCH_LIMIT) return { index, status: 'invalid', message: '单次最多导入 50 条。' }
    const raw = item && typeof item === 'object' ? item as Record<string, unknown> : {}
    const result = resolveImportItem(raw, buckets, state)
    return { index, status: result.status, ...('message' in result ? { message: result.message } : {}) }
  })
}

/** 批量导入连接：去重 / 冲突 / 上限 / 凭据拒绝。rows 为工作副本，会被原地更新。 */
export function reconcileImportConnections(items: unknown, rows: Map<string, StoredDatabaseConnection>): {
  nextRows: Map<string, StoredDatabaseConnection>
  created: StoredDatabaseConnection[]
  skipped: ImportConnectionSkip[]
} {
  if (!Array.isArray(items)) throw new Error('请提供要导入的连接列表。')
  const buckets = importBuckets(rows.values())
  const state = { count: rows.size }
  const created: StoredDatabaseConnection[] = []
  const skipped: ImportConnectionSkip[] = []
  for (const [index, item] of items.entries()) {
    const raw = item && typeof item === 'object' ? item as Record<string, unknown> : {}
    if (index >= IMPORT_BATCH_LIMIT) {
      skipped.push(summarizeImportEntry(raw, { reason: 'invalid', message: '单次最多导入 50 条。' }))
      continue
    }
    const result = resolveImportItem(raw, buckets, state)
    if (result.status === 'importable') {
      const stored: StoredDatabaseConnection = { id: randomUUID(), settings: result.settings, desiredState: 'offline' }
      rows.set(stored.id, stored)
      created.push(stored)
      continue
    }
    const reason = result.status === 'existing' ? 'duplicate' : result.status
    skipped.push(summarizeImportEntry(raw, { reason, message: result.message }))
  }
  return { nextRows: rows, created, skipped }
}

/** 扫描 Navicat 并对账：标注新增/更新/未变化/冲突，以及源已移除的条目。只读，不改快照。 */
export function reconcileNavicatScan(scan: NavicatScanResult, rows: readonly StoredDatabaseConnection[], folders: readonly ConnectionFolder[], mapping: NavicatSourceFile, lookup: ImportLookup): NavicatScanResult {
  const byId = new Map(rows.map(row => [row.id, row]))
  const itemInputs = new Map<string, SourceConnectionInput>()
  const items = scan.items.map(item => {
    try {
      const input = navicatInput(item)
      if (item.sourceKey) itemInputs.set(item.sourceKey, input)
      const rec = item.sourceKey ? mapping.connections[item.sourceKey] : undefined
      const row = rec ? byId.get(rec.connectionId) : undefined
      if (row) {
        const current = sourceFingerprint(row.settings), next = sourceFingerprint(input)
        // 插件内被手改过（既不是上次导入的指纹，也不等于 Navicat 当前值）时不覆盖。
        if (current !== rec!.fingerprint && current !== next) return { ...item, status: 'conflict' as const, detail: '插件内已手动修改，本次不覆盖。' }
        const changes = navicatChanges(row.settings, input)
        const currentPath = folderPathOf(folders, row.folderId)
        if (item.groupPath && currentPath !== item.groupPath) changes.push(`文件夹 ${currentPath || '根目录'} → ${item.groupPath}`)
        return changes.length
          ? { ...item, status: 'updated' as const, detail: changes.join('；') }
          : { ...item, status: 'unchanged' as const }
      }
      const existing = rows.find(candidate => sourceFingerprint(candidate.settings) === sourceFingerprint(input))
      if (!existing) return { ...item, status: 'new' as const }
      const existingPath = folderPathOf(folders, existing.folderId)
      return item.groupPath && existingPath !== item.groupPath
        ? { ...item, status: 'updated' as const, detail: `文件夹 ${existingPath || '根目录'} → ${item.groupPath}` }
        : { ...item, status: 'unchanged' as const }
    } catch (error) {
      // 单条配置不合法（如 Oracle 缺 Service Name/SID）只标注问题，不中断整个列表。
      return { ...item, status: 'invalid' as const, detail: error instanceof Error ? error.message : '连接配置无效。' }
    }
  })
  const connectionIds = new Map<string, string>()
  for (const [key, rec] of Object.entries(mapping.connections)) if (byId.has(rec.connectionId)) connectionIds.set(key, rec.connectionId)
  for (const item of scan.items) {
    if (!item.sourceKey || connectionIds.has(item.sourceKey)) continue
    const input = itemInputs.get(item.sourceKey)
    if (!input) continue
    const row = rows.find(candidate => sourceFingerprint(candidate.settings) === sourceFingerprint(input))
    if (row) connectionIds.set(item.sourceKey, row.id)
  }
  const queries = scan.queries.map(query => {
    try {
      const connKey = query.sourceKey ? query.sourceKey.split('|')[0] : ''
      const inBatch = !!connKey && scan.items.some(item => item.sourceKey === connKey)
      const connId = connKey ? connectionIds.get(connKey) : undefined
      if (!connId) return { ...query, status: 'new' as const, detail: inBatch ? '随连接一并导入' : '需先导入对应连接' }
      const rec = query.sourceKey ? mapping.queries[query.sourceKey] : undefined
      const entry = rec ? lookup.templateGet(rec.entryId) : undefined
      if (entry) {
        if (entry.version !== rec!.version || sha256RawText(entry.originalSql) !== rec!.sqlHash) {
          return { ...query, status: 'conflict' as const, detail: `插件内已修改到 v${entry.version}，本次不覆盖。` }
        }
        if (sha256RawText(query.sql) === rec!.sqlHash) return { ...query, status: 'unchanged' as const }
        return { ...query, status: 'updated' as const, detail: `SQL v${entry.version} → v${entry.version + 1}` }
      }
      const existing = lookup.queryEntry(connId, query.dialect, query.name, query.schema)
      if (!existing) return { ...query, status: 'new' as const }
      return sha256RawText(existing.originalSql) === sha256RawText(query.sql)
        ? { ...query, status: 'unchanged' as const }
        : { ...query, status: 'updated' as const, detail: `SQL v${existing.version} → v${existing.version + 1}` }
    } catch (error) {
      return { ...query, status: 'invalid' as const, detail: error instanceof Error ? error.message : '查询配置无效。' }
    }
  })
  const seenConnections = new Set(scan.items.map(item => item.sourceKey).filter((key): key is string => !!key))
  const seenQueries = new Set(scan.queries.map(query => query.sourceKey).filter((key): key is string => !!key))
  const removed: NavicatRemoved[] = []
  for (const [key, rec] of Object.entries(mapping.connections)) {
    if (seenConnections.has(key)) continue
    const row = byId.get(rec.connectionId)
    if (row) removed.push({ kind: 'connection', name: row.settings.name, detail: 'Navicat 中已不存在，插件内保留。' })
  }
  for (const [key, rec] of Object.entries(mapping.queries)) {
    if (seenQueries.has(key)) continue
    const entry = lookup.templateGet(rec.entryId)
    if (entry) removed.push({ kind: 'query', name: entry.title, detail: 'Navicat 中已不存在或已改名，插件内保留。' })
  }
  return { ...scan, items, queries, removed }
}

/** 重复导入的对账落盘：新增、原地更新；冲突与源已移除只提示。rows/folders/mapping 为工作副本，会被原地更新。 */
export function reconcileSyncNavicat(items: unknown, rows: Map<string, StoredDatabaseConnection>, folders: ConnectionFolder[], mapping: NavicatSourceFile): {
  nextRows: Map<string, StoredDatabaseConnection>
  nextFolders: ConnectionFolder[]
  nextMapping: NavicatSourceFile
  created: StoredDatabaseConnection[]
  updated: StoredDatabaseConnection[]
  unchanged: number
  foldersCreated: number
  skipped: ImportConnectionSkip[]
  loginChangedIds: string[]
} {
  if (!Array.isArray(items)) throw new Error('请提供要导入的连接列表。')
  const created: StoredDatabaseConnection[] = []
  const updated: StoredDatabaseConnection[] = []
  const skipped: ImportConnectionSkip[] = []
  const loginChangedIds: string[] = []
  let unchanged = 0
  // 文件夹：按 Navicat 分组路径创建/复用，连接落到对应层级。
  let foldersCreated = 0
  const folderPaths = new Map<string, string>()
  for (const [key, rec] of Object.entries(mapping.groups)) {
    const path = rec.path || key.replace(/^group:/, '')
    if (path && folders.some(folder => folder.id === rec.folderId)) folderPaths.set(path, rec.folderId)
  }
  const rememberFolder = (path: string, folderId: string) => {
    mapping.groups[`group:${path}`] = { folderId, path, updatedAt: new Date().toISOString() }
  }
  const depthOf = (id?: string): number => {
    let depth = 0, cursor = id
    const seen = new Set<string>()
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor)
      depth += 1
      cursor = folders.find(folder => folder.id === cursor)?.parentId
    }
    return depth
  }
  const ensureFolder = (path: string): string | undefined => {
    const segments = path.split('/').filter(Boolean).slice(0, CONNECTION_FOLDER_DEPTH_LIMIT)
    let parentId: string | undefined
    let current = ''
    for (const segment of segments) {
      current = current ? `${current}/${segment}` : segment
      const known = folderPaths.get(current)
      if (known && folders.some(folder => folder.id === known)) { parentId = known; continue }
      const name = segment.slice(0, CONNECTION_FOLDER_NAME_LIMIT)
      const adopted = folders.find(folder => folder.name === name && (folder.parentId || '') === (parentId || ''))
      if (adopted) {
        folderPaths.set(current, adopted.id)
        rememberFolder(current, adopted.id)
        parentId = adopted.id
        continue
      }
      if (folders.length >= CONNECTION_FOLDER_LIMIT || depthOf(parentId) >= CONNECTION_FOLDER_DEPTH_LIMIT) return parentId
      const folder: ConnectionFolder = { id: randomUUID(), name, ...(parentId ? { parentId } : {}) }
      folders.push(folder)
      folderPaths.set(current, folder.id)
      rememberFolder(current, folder.id)
      parentId = folder.id
      foldersCreated += 1
    }
    return parentId
  }
  const summarize = summarizeImportEntry
  for (const extra of items.slice(IMPORT_BATCH_LIMIT)) {
    skipped.push(summarize(extra && typeof extra === 'object' ? extra as Record<string, unknown> : {}, { reason: 'invalid', message: '单次最多导入 50 条。' }))
  }
  for (const value of items.slice(0, IMPORT_BATCH_LIMIT)) {
    const raw = value && typeof value === 'object' ? value as Record<string, unknown> : {}
    try {
      if (['password', 'caPem', 'rememberPassword', 'useSavedPassword'].some(key => raw[key] !== undefined && raw[key] !== '' && raw[key] !== false)) throw new Error('导入不接收密码或凭据，请在连接时输入。')
      const input = normalizeSourceConnection({
        name: typeof raw.name === 'string' ? raw.name : '', dialect: raw.dialect, host: raw.host, port: raw.port,
        database: typeof raw.database === 'string' ? raw.database : '', oracleMode: raw.oracleMode === 'sid' ? 'sid' : 'service',
        username: raw.username, password: '', environment: raw.environment, tls: raw.tls,
      }, { passwordOptional: true })
      const sourceKey = typeof raw.sourceKey === 'string' ? raw.sourceKey.slice(0, 512) : ''
      const groupPath = typeof raw.groupPath === 'string' ? raw.groupPath.trim().slice(0, 200) : ''
      const targetFolder = groupPath ? ensureFolder(groupPath) : undefined
      const rec = sourceKey ? mapping.connections[sourceKey] : undefined
      const row = rec ? rows.get(rec.connectionId) : undefined
      if (row) {
        const current = sourceFingerprint(row.settings), next = sourceFingerprint(input)
        if (current !== rec!.fingerprint && current !== next) {
          skipped.push(summarize(raw, { reason: 'conflict', message: '插件内已手动修改，本次不覆盖。' }))
          continue
        }
        const folderChanged = !!groupPath && (row.folderId || undefined) !== (targetFolder || undefined)
        if (!navicatChanges(row.settings, input).length && !folderChanged) {
          unchanged++
          mapping.connections[sourceKey] = { connectionId: row.id, fingerprint: current, name: input.name, updatedAt: new Date().toISOString() }
          continue
        }
        const { name: inputName, environment: _environment, ...settings } = withoutCredentials(input)
        // 插件内改过名就保留原名，其余字段同步 Navicat。
        const nextName = row.settings.name === rec!.name ? inputName : row.settings.name
        const nextRow: StoredDatabaseConnection = { ...row, settings: { ...row.settings, ...settings, name: nextName } }
        if (groupPath) {
          if (targetFolder) nextRow.folderId = targetFolder
          else delete nextRow.folderId
        }
        const loginChanged = navicatLoginChanged(row.settings, input)
        if (loginChanged) {
          delete nextRow.protectedPassword
          delete nextRow.protectedCa
          nextRow.desiredState = 'offline'
          loginChangedIds.push(row.id)
        }
        rows.set(row.id, nextRow)
        updated.push(nextRow)
        mapping.connections[sourceKey] = { connectionId: row.id, fingerprint: next, name: input.name, updatedAt: new Date().toISOString() }
        continue
      }
      const fingerprint = sourceFingerprint(input)
      const existing = [...rows.values()].find(candidate => sourceFingerprint(candidate.settings) === fingerprint)
      if (existing) {
        const folderChanged = !!groupPath && (existing.folderId || undefined) !== (targetFolder || undefined)
        if (folderChanged) {
          const nextRow: StoredDatabaseConnection = { ...existing }
          if (targetFolder) nextRow.folderId = targetFolder
          else delete nextRow.folderId
          rows.set(existing.id, nextRow)
          updated.push(nextRow)
        } else unchanged++
        if (sourceKey) mapping.connections[sourceKey] = { connectionId: existing.id, fingerprint, name: input.name, updatedAt: new Date().toISOString() }
        continue
      }
      if (rows.size >= SAVED_CONNECTION_LIMIT) { skipped.push(summarize(raw, { reason: 'invalid', message: '保存的数据库连接数量已达上限。' })); continue }
      const settings = withoutCredentials(input)
      const id = randomUUID()
      const stored: StoredDatabaseConnection = { id, settings, desiredState: 'offline', ...(targetFolder ? { folderId: targetFolder } : {}) }
      rows.set(id, stored)
      created.push(stored)
      if (sourceKey) mapping.connections[sourceKey] = { connectionId: id, fingerprint, name: input.name, updatedAt: new Date().toISOString() }
    } catch (error) {
      skipped.push(summarize(raw, { reason: 'invalid', message: error instanceof Error ? error.message : '连接字段无效。' }))
    }
  }
  return { nextRows: rows, nextFolders: folders, nextMapping: mapping, created, updated, unchanged, foldersCreated, skipped, loginChangedIds }
}

/** 把 Navicat 查询写入当前连接的「查询」列表；内容变化时新增版本而不是覆盖。mapping 为工作副本。 */
export async function reconcileImportQueries(items: unknown, rows: readonly StoredDatabaseConnection[], mapping: NavicatSourceFile, publish: ImportPublish, lookup: ImportLookup): Promise<{
  nextMapping: NavicatSourceFile
  mappingChanged: boolean
  imported: { name: string; connectionName: string; merged: boolean; version: number }[]
  unchanged: { name: string; connectionName: string; version: number }[]
  skipped: { name: string; connectionName: string; message: string }[]
}> {
  if (!Array.isArray(items)) throw new Error('请提供要导入的查询列表。')
  let mappingChanged = false
  const imported: { name: string; connectionName: string; merged: boolean; version: number }[] = []
  const unchanged: { name: string; connectionName: string; version: number }[] = []
  const skipped: { name: string; connectionName: string; message: string }[] = []
  for (const extra of items.slice(100)) {
    const raw = extra && typeof extra === 'object' ? extra as Record<string, unknown> : {}
    skipped.push({ name: typeof raw.name === 'string' ? raw.name.slice(0, 80) : '未命名查询', connectionName: '', message: '单次最多导入 100 条查询。' })
  }
  for (const item of items.slice(0, 100)) {
    const raw = item && typeof item === 'object' ? item as Record<string, unknown> : {}
    const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 80) : '未命名查询'
    const connectionName = typeof raw.connectionName === 'string' ? raw.connectionName.trim() : ''
    const dialect = raw.dialect === 'mysql' || raw.dialect === 'oracle' ? raw.dialect : ''
    const sql = typeof raw.sql === 'string' ? raw.sql : ''
    const schema = typeof raw.schema === 'string' ? raw.schema.trim().slice(0, 128) : ''
    const sourceKey = typeof raw.sourceKey === 'string' ? raw.sourceKey.slice(0, 512) : ''
    try {
      if (!connectionName) throw new Error('缺少所属连接。')
      if (!dialect) throw new Error('插件不支持此查询类型。')
      if (!sql.trim()) throw new Error('查询内容为空。')
      if (Buffer.byteLength(sql, 'utf8') > SQL_FIELD_MAX_LENGTH) throw new Error('查询超过 32 KB，未导入。')
      const host = typeof raw.host === 'string' ? raw.host.trim() : ''
      const port = typeof raw.port === 'number' ? raw.port : 0
      const username = typeof raw.username === 'string' ? raw.username.trim() : ''
      // 有稳定来源时只认对账映射；映射缺失或目标已删除都不能退回坐标猜测。
      const separator = sourceKey.indexOf('|')
      const connectionKey = separator > 0 ? sourceKey.slice(0, separator) : sourceKey
      const mapped = connectionKey ? mapping.connections[connectionKey] : undefined
      let target: StoredDatabaseConnection | undefined
      if (sourceKey) {
        target = mapped ? rows.find(row => row.id === mapped.connectionId && row.settings.dialect === dialect) : undefined
        if (!target) throw new Error(`未找到 ${connectionName} 的稳定连接映射，请先重新导入对应连接。`)
      } else {
        // 仅旧数据没有稳定身份时保留坐标/名称回退。
        target = rows.find(row => row.settings.dialect === dialect && (host
          ? row.settings.host === host && row.settings.port === port && row.settings.username === username
          : row.settings.name === connectionName))
      }
      if (!target) throw new Error(`未找到对应的 ${connectionName} 连接，请先导入连接。`)
      const remember = (entryId: string, version: number, title: string) => {
        if (!sourceKey) return
        mapping.queries[sourceKey] = { entryId, version, sqlHash: sha256RawText(sql), title, schema, updatedAt: new Date().toISOString() }
        mappingChanged = true
      }
      const rec = sourceKey ? mapping.queries[sourceKey] : undefined
      const entry = rec ? lookup.templateGet(rec.entryId) : undefined
      if (entry) {
        if (entry.version !== rec!.version || sha256RawText(entry.originalSql) !== rec!.sqlHash) {
          throw new Error(`插件内已修改到 v${entry.version}，本次不覆盖。`)
        }
        if (sha256RawText(sql) === rec!.sqlHash) {
          unchanged.push({ name: entry.title, connectionName: target.settings.name, version: entry.version })
          continue
        }
        const receipt = await publish(dialect, target.id, {
          action: 'template-publish', publishAction: 'newVersion', targetId: entry.id, expectedVersion: entry.version,
          sql, schema, title: entry.title || name, titleSource: 'user',
        })
        const version = typeof receipt?.version === 'number' ? receipt.version : entry.version + 1
        imported.push({ name: typeof receipt?.title === 'string' ? receipt.title : entry.title, connectionName: target.settings.name, merged: false, version })
        remember(entry.id, version, entry.title)
        continue
      }
      // 旧版本没有对账记录：先按「连接 + 库 + 标题」认领已有条目，避免重复建。
      const existing = lookup.queryEntry(target.id, dialect, name, schema)
      if (existing) {
        if (sha256RawText(existing.originalSql) === sha256RawText(sql)) {
          unchanged.push({ name: existing.title, connectionName: target.settings.name, version: existing.version })
          remember(existing.id, existing.version, existing.title)
          continue
        }
        const receipt = await publish(dialect, target.id, {
          action: 'template-publish', publishAction: 'newVersion', targetId: existing.id, expectedVersion: existing.version,
          sql, schema, title: existing.title || name, titleSource: 'user',
        })
        const version = typeof receipt?.version === 'number' ? receipt.version : existing.version + 1
        imported.push({ name: typeof receipt?.title === 'string' ? receipt.title : existing.title, connectionName: target.settings.name, merged: false, version })
        remember(existing.id, version, existing.title)
        continue
      }
      const receipt = await publish(dialect, target.id, {
        action: 'template-publish', publishAction: 'fromSql', sql, schema, title: name, titleSource: 'user',
      })
      const entryId = typeof receipt?.id === 'string' ? receipt.id : ''
      if (!entryId) throw new Error('保存查询失败。')
      const version = typeof receipt?.version === 'number' ? receipt.version : 1
      const title = typeof receipt?.title === 'string' && receipt.title ? receipt.title : name
      imported.push({ name: title, connectionName: target.settings.name, merged: receipt?.merged === true, version })
      remember(entryId, version, title)
    } catch (error) {
      skipped.push({ name, connectionName, message: error instanceof Error ? error.message : '导入失败。' })
    }
  }
  return { nextMapping: mapping, mappingChanged, imported, unchanged, skipped }
}

/** 整理文件夹结构与连接顺序：先完整校验，再产出下一份快照（不落盘）。 */
export function applyOrganize(input: unknown, rows: Map<string, StoredDatabaseConnection>): { nextRows: Map<string, StoredDatabaseConnection>; nextFolders: ConnectionFolder[] } {
  const raw = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : undefined
  if (!raw) throw new Error('整理参数格式不正确。')
  const folders = validateConnectionFolders(raw.folders)
  const knownFolders = folderIdSet(folders)
  if (!Array.isArray(raw.connections)) throw new Error('连接顺序格式不正确。')
  if (raw.connections.length !== rows.size) throw new Error('连接顺序必须包含全部连接。')
  const order: { id: string; folderId?: string }[] = []
  const seen = new Set<string>()
  for (const item of raw.connections) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('连接顺序项格式不正确。')
    const entry = item as Record<string, unknown>
    const id = typeof entry.id === 'string' ? entry.id : ''
    if (!id || seen.has(id) || !rows.has(id)) throw new Error('连接顺序包含未知或重复的连接。')
    const rawFolder = entry.folderId
    let folderId: string | undefined
    if (rawFolder !== undefined && rawFolder !== null) {
      if (typeof rawFolder !== 'string' || !rawFolder) throw new Error('连接所属文件夹格式不正确。')
      if (!knownFolders.has(rawFolder)) throw new Error('连接所属文件夹不存在。')
      folderId = rawFolder
    }
    seen.add(id)
    order.push({ id, ...(folderId ? { folderId } : {}) })
  }
  const next = new Map<string, StoredDatabaseConnection>()
  for (const item of order) {
    const row = rows.get(item.id)
    if (!row) throw new Error('连接顺序包含未知或重复的连接。')
    const { folderId: _previous, ...rest } = row
    next.set(item.id, { ...rest, ...(item.folderId ? { folderId: item.folderId } : {}) })
  }
  return { nextRows: next, nextFolders: folders }
}

/** 单连接移动：校验操作前修订，只替换目标行，其他连接与文件夹原样保留（不落盘）。 */
export function applyMove(input: unknown, rows: Map<string, StoredDatabaseConnection>, folders: readonly ConnectionFolder[], structureRevision: number): { id: string; nextRows: Map<string, StoredDatabaseConnection>; unchanged: boolean } {
  const raw = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : undefined
  if (!raw) throw new Error('单连接移动参数不正确。')
  if (Object.keys(raw).some(key => !['id', 'revision', 'beforeId', 'folderId'].includes(key))) throw new Error('单连接移动不接受其它节点或整树数据。')
  const id = typeof raw.id === 'string' ? raw.id : ''
  const moved = rows.get(id)
  if (!moved) throw new Error('连接不存在。')
  if (!Number.isSafeInteger(raw.revision) || raw.revision !== structureRevision) throw new Error('连接树已变化，请刷新后重试。')
  let folderId: string | undefined
  if (raw.folderId !== undefined && raw.folderId !== null && raw.folderId !== '') {
    if (typeof raw.folderId !== 'string' || !folders.some(folder => folder.id === raw.folderId)) throw new Error('目标文件夹不存在。')
    folderId = raw.folderId
  }
  let beforeId: string | null
  if (raw.beforeId === undefined || raw.beforeId === null) beforeId = null
  else if (typeof raw.beforeId === 'string' && raw.beforeId) beforeId = raw.beforeId
  else throw new Error('移动锚点不正确。')
  if (beforeId === id) throw new Error('移动锚点不能是连接自身。')
  if (beforeId && !rows.has(beforeId)) throw new Error('移动锚点连接不存在。')
  const rest = [...rows].filter(([key]) => key !== id)
  const index = beforeId ? rest.findIndex(([key]) => key === beforeId) : rest.length
  if (index < 0) throw new Error('移动锚点连接不存在。')
  const { folderId: _previous, ...fields } = moved
  const nextRow: StoredDatabaseConnection = { ...fields, ...(folderId ? { folderId } : {}) }
  const next = new Map([...rest.slice(0, index), [id, nextRow] as const, ...rest.slice(index)])
  const currentIndex = [...rows.keys()].indexOf(id)
  const unchanged = currentIndex === index && (moved.folderId || '') === (folderId || '')
  return { id, nextRows: next, unchanged }
}