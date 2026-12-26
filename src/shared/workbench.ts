import type { Environment } from './connection-permission.ts'
import type { ExecutionApiAction } from './database-actions.ts'
import { DEFAULT_QUERY_PAGE_SIZE, RESULT_PREVIEW_MAX_COLUMNS, SQL_FIELD_MAX_LENGTH } from './limits.ts'
import { dialectCapabilities } from './dialect-capabilities.ts'
import { clientWorkspaceDescriptor, isDataSourceId } from './data-sources/registry.ts'
import type { DataSourceId } from './data-sources/types.ts'
import type { MaintenanceReceipt, MaintenanceRequest } from './maintenance-contract.ts'
import type { RedisResponse } from './redis-result.ts'
import type { ExplorerListInput, ExplorerReadInput, ExplorerPage } from './explorer.ts'
import { sanitizeExecutionDocument, type ExecutionDocument } from './execution-document.ts'
import type { NavicatImportItem, NavicatQueryItem, NavicatScanResult } from './navicat.ts'
import type { PersistedWorkbenchTab } from './workbench-tabs.ts'
import type { RedactionRule } from './redaction.ts'
import type { TableLock } from './sql-locks.ts'
import type { TableNote } from './table-notes.ts'
export type { Environment } from './connection-permission.ts'
export { environmentLabel, canManualWrite, canAiWrite, normalizeEnvironment } from './connection-permission.ts'
export type SqlDialect = import('./data-sources/types.ts').SqlDataSourceId
export type Dialect = SqlDialect | 'redis' | 'kafka' | 'nacos'
export type QueryController = 'ai' | 'user'
export type QueryEditSource = 'ai' | 'user' | 'system' | 'format'
export type SharedQueryLastRun = { columns: string[]; rowCount: number; truncated: boolean; elapsedMs: number; message?: string; at: string; executionId?: string }
export interface SharedQuery {
  schema?: string
  sql: string
  controller: QueryController
  controllerReason?: string
  revision: number
  /** @deprecated UI 不以 lastExecutionId 作为结果主路径 */
  lastExecutionId?: string
  lastRun?: SharedQueryLastRun
}

export type SharedQueryPurpose = 'verify' | 'result'

/** AI 验证查询不得覆盖工作台结果网格；未声明 purpose 时按 SQL 形态推断。 */
export function sharedQuerySurface(sql: string, purpose?: string): SharedQueryPurpose {
  if (purpose === 'verify' || purpose === 'result') return purpose
  const text = String(sql || '')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/;+\s*$/, '')
  if (!text) return 'result'
  if (/^SELECT\s+(?:[\d.]+|'[^']*'|NULL)(?:\s+AS\s+[A-Za-z_][\w$]*)?$/i.test(text)) return 'verify'
  if (/^SELECT\s+EXISTS\s*\(/i.test(text)) return 'verify'
  if (/^SELECT\s+COUNT\s*\(\s*(?:\*|1|[A-Za-z_`"[\].]+)\s*\)(?:\s+AS\s+[A-Za-z_][\w$]*)?(?:\s+FROM\b[\s\S]*)?$/i.test(text)
    && !/\bGROUP\s+BY\b/i.test(text)) return 'verify'
  return 'result'
}

/** SQL 页签与经验条目的绑定；title/version 是条目的镜像，权威仍在条目。 */
export interface KnowledgeTabBinding {
  entryId: string
  version: number
  title: string
}

export interface ConnectionWorkbench {
  aiDocument?: ExecutionDocument
  schema?: string
  view?: 'objects' | 'query' | 'browse' | 'ai'
  queryTabs?: { id: string; name: string; sql: string; binding?: KnowledgeTabBinding }[]
  activeTabId?: string
  templates?: string[]
  history?: string[]
  /** 连接树下一级要显示的 id；未配置或为空表示显示全部 */
  visibleSchemas?: string[]
  sharedQuery?: SharedQuery
  /** @deprecated migrated to sharedQuery */
  aiCollab?: { sql: string; lastRun?: SharedQueryLastRun }
}

/** 客户端/宿主共用的 visibleSchemas 归一化，避免非数组写入导致 UI 崩溃。 */
export function coerceVisibleSchemas(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return [...new Set(value.filter((item): item is string => typeof item === 'string' && !!item.trim()).map(item => item.trim().slice(0, 128)))].slice(0, 200)
}

/** 过滤名单是否包含该库名。Oracle schema 大小写不敏感。 */
export function schemaNameListed(filter: string[], name: string, caseInsensitive = false): boolean {
  if (!name) return false
  if (caseInsensitive) {
    const needle = name.toLowerCase()
    return filter.some(item => item.toLowerCase() === needle)
  }
  return filter.includes(name)
}

/** 通用 JSON 对象守卫：排除 null、数组与函数等非记录值。 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function catalogSchemaName(row: Record<string, unknown>): string {
  const raw = row.name ?? row.NAME ?? row.schema ?? row.SCHEMA_NAME ?? row.Database
  return typeof raw === 'string' && raw.trim() ? raw.trim() : ''
}

export type CatalogChild = { id: string; label: string }

/** 连接树下一级。空名单表示全部；当前选中项始终留下；搜索只匹配 label。 */
export function visibleCatalogChildren<T extends CatalogChild>(children: readonly T[], visibleIds: unknown, options?: { currentId?: string; search?: string; caseInsensitive?: boolean }): T[] {
  const filter = coerceVisibleSchemas(visibleIds)
  const caseInsensitive = !!options?.caseInsensitive
  const currentId = options?.currentId || ''
  const needle = (options?.search || '').trim().toLocaleLowerCase()
  return children.filter(child => {
    if (!child.id) return false
    const current = !!currentId && (caseInsensitive ? child.id.toLowerCase() === currentId.toLowerCase() : child.id === currentId)
    if (filter.length && !schemaNameListed(filter, child.id, caseInsensitive) && !current) return false
    return !needle || child.label.toLocaleLowerCase().includes(needle) || current
  })
}

/** 当前 id 仍在子节点里就保留（即使被隐藏也会继续显示）；否则用第一个可见子节点。 */
export function preferredCatalogRoot(children: readonly CatalogChild[], current: string, visibleIds: unknown): string {
  if (current && children.some(child => child.id === current)) return current
  return visibleCatalogChildren(children, visibleIds)[0]?.id || ''
}

/** 对话框里的库名：去重并按名称排序。树本身仍按目录返回顺序。 */
export function schemaCatalogChildren(rows: readonly Record<string, unknown>[]): CatalogChild[] {
  const seen = new Set<string>()
  const list: CatalogChild[] = []
  for (const row of rows) {
    const name = catalogSchemaName(row)
    if (!name || seen.has(name)) continue
    seen.add(name)
    list.push({ id: name, label: name })
  }
  return list.sort((a, b) => a.label.localeCompare(b.label))
}
export type { ConnectionLifecycle, ConnectionStart } from './connection-lifecycle.ts'
/** 连接文件夹：parentId 缺省表示根级，必须指向同一列表内已存在的文件夹。 */
export interface ConnectionFolder {
  id: string
  name: string
  parentId?: string
}
/** 整理请求：folders 决定同级文件夹顺序，connections 决定全局连接顺序。 */
export interface WorkspaceOrganizeInput {
  folders: ConnectionFolder[]
  connections: { id: string; folderId?: string }[]
}
/** 单连接移动只描述落点；revision 是结构修订，连接生命周期变化不会使其失效。 */
export interface ConnectionMoveInput {
  id: string
  revision: number
  beforeId?: string | null
  folderId?: string
}
export interface ConnectionFault {
  stage: 'resource' | 'carrier'
  resource?: string
  resourceEpoch?: number
  generation?: string
  reason: string
  at: number
}

export interface Connection {
  recoveryPaused?: boolean
  closing?: boolean
  recentFault?: ConnectionFault
  id: string
  generation?: string
  configRevision?: number
  name: string
  dialect: Dialect
  environment: Environment
  database: string
  version: string
  live?: boolean
  /** 所属文件夹 id；缺省表示根级 */
  folderId?: string
  desiredState?: 'online' | 'offline'
  resources?: import('./worker-protocol.ts').ResourceState[]
  lifecycle?: import('./connection-lifecycle.ts').ConnectionLifecycle
  health?: 'connecting' | 'ready' | 'degraded' | 'offline'
  databases?: string[]
  /** Redis 各 DB 的 Key 数量（连接时由 INFO keyspace 统计，供目录树展示）。 */
  databaseKeyCounts?: Record<string, number>
  settings?: SourceConnectionSettings
  /** 连接级只读锁（由 settings.readOnly 派生）：AI 工具与 UI 读这个快照，避免再取整份设置。 */
  readOnly?: boolean
  hasPassword?: boolean
  hasCa?: boolean
  passwordWarning?: string
  workbench?: ConnectionWorkbench
}
export interface ConnectionInput {
  name: string
  dialect: Exclude<Dialect, 'kafka'>
  host: string
  port: number
  database: string
  protocol?: 'http' | 'https'
  contextPath?: string
  tenant?: string
  cluster?: string
  /** SQL Server 命名实例；缺省走 host:port 直连。 */
  instanceName?: string
  /** SQL Server 认证方式：SQL 认证或 NTLM（需要 domain）。 */
  authentication?: 'sql' | 'ntlm'
  domain?: string
  /** 传输加密与服务器证书校验；缺省加密开启、信任自签证书。 */
  encrypt?: boolean
  trustServerCertificate?: boolean
  /** PostgreSQL SSL 语义（libpq）：disable / require / verify-ca / verify-full。 */
  sslmode?: 'disable' | 'require' | 'verify-ca' | 'verify-full'
  oracleMode: 'service' | 'sid'
  oracleDriverMode?: 'thin' | 'thick'
  oracleClientPath?: string
  /** 文件型连接（SQLite）的唯一端点；host/port/username 对它只是占位值。 */
  filePath?: string
  redisMode?: 'standalone' | 'sentinel' | 'cluster'
  sentinelMaster?: string
  tls?: boolean
  caPem?: string
  username: string
  password: string
  environment: Environment
  /** 连接级只读锁：独立于环境分级，开启后所有写入通道拒绝；缺省 false。 */
  readOnly?: boolean
  /** 连接级敏感列脱敏规则；缺省表示无规则。 */
  redactionRules?: RedactionRule[]
  /** 连接级表数据锁规则；缺省表示无规则。 */
  tableLocks?: TableLock[]
  /** 连接级表业务释义；缺省表示无释义。 */
  tableNotes?: TableNote[]
  rememberPassword?: boolean
  useSavedPassword?: boolean
  resetSavedCa?: boolean
}
export interface KafkaConnectionInput {
  name: string
  dialect: 'kafka'
  brokers: string[]
  tls: boolean
  caPem?: string
  caDigest?: string
  saslMechanism: 'none' | 'plain' | 'scram-sha-256' | 'scram-sha-512'
  username: string
  password: string
  environment: Environment
  /** 连接级只读锁：独立于环境分级，开启后所有写入通道拒绝；缺省 false。 */
  readOnly?: boolean
  /** 连接级敏感列脱敏规则；缺省表示无规则。 */
  redactionRules?: RedactionRule[]
  rememberPassword?: boolean
  useSavedPassword?: boolean
  resetSavedCa?: boolean
}
export type SourceConnectionInput = ConnectionInput | KafkaConnectionInput
export type SourceConnectionSettings = Omit<ConnectionInput, 'password' | 'rememberPassword' | 'useSavedPassword'> | Omit<KafkaConnectionInput, 'password' | 'rememberPassword' | 'useSavedPassword'>
export type WorkspaceStorageStatus = {
  executionHistory?: { degraded: boolean; retrying: boolean }
  workspace?: { degraded: boolean }
}
export interface DatabaseWorkspaceSnapshot {
  storage?: WorkspaceStorageStatus
  connections: Connection[]
  folders?: ConnectionFolder[]
  lastActiveId?: string
  /** 工作台级查询页签：与连接无关，每项自带连接与库。 */
  tabs?: PersistedWorkbenchTab[]
  activeTabId?: string
  passwordStorage: boolean
  revision?: number
  structureRevision?: number
}
export interface ConnectionStateReceipt {
  connection?: Connection
  revision?: number
  structureRevision?: number
}
export interface VisibleSchemasReceipt extends ConnectionStateReceipt {
  workbench: ConnectionWorkbench
}
export interface ConnectionTest { version: string; elapsedMs: number; database: string }
export interface Column { name: string; type: string; nullable: boolean; key?: string; comment: string; sensitive?: boolean }
export interface Table { name: string; comment: string; columns: Column[] }
export type Cell = string | null
export type CellState = {row:number;column:number;status:'complete'|'partial'|'truncated'|'unavailable';kind?:string;encoding?:string;length?:number;unit?:string;ref?:string;group?:string;reason?:string;nested?:{path:string;ref?:string;group?:string;status:string;reason?:string;kind?:string}[]}
export type ColumnValueMeta = {name:string;type:string;kind:string;binary?:boolean;precision?:number;scale?:number;capabilities?:{writable:boolean;sortable:boolean;filters:string[]};reason?:string}
export type SqlColumnOrigin = { schema: string; table: string; column: string }
export type SqlResultSource = {
  dialect: SqlDialect
  columns: (SqlColumnOrigin | null)[]
  singleTable?: { schema: string; table: string }
}
export interface Result {
  sqlSource?: SqlResultSource
  resultMissing?: boolean
  valueProtocol?: number
  columnMeta?: ColumnValueMeta[]
  cellStates?: CellState[]
  columns: string[]
  binaryColumns?: number[]
  rows: Cell[][]
  truncated: boolean
  elapsedMs: number
  message?: string
  /** 人工 SQL 命中「窄口径自动分页」（单表 select *）时的页码（0 起）与分页标记。 */
  paged?: boolean
  page?: number
  affectedRows?: number
  timings?: Record<string, number>
  sql?: string
    stepIndex?: number
    batch?: Result[]
  steps?: { index: number; sql: string; status: 'succeeded' | 'failed' | 'unknown' | 'not-run'; affectedRows?: number; message?: string; scope?: 'statement' | 'script' }[]
}
export type ImportConnectionSkip = {
  name: string
  host: string
  port?: number
  username: string
  database: string
  reason: 'duplicate' | 'conflict' | 'invalid'
  message?: string
}
export type ImportConnectionItem = {
  name: string
  dialect: string
  host?: string
  port?: number
  database?: string
  tenant?: string
  cluster?: string
  username?: string
  oracleMode?: 'service' | 'sid'
  tls?: boolean
  redisMode?: 'standalone' | 'sentinel' | 'cluster'
  sentinelMaster?: string
  brokers?: string[]
  saslMechanism?: 'none' | 'plain' | 'scram-sha-256' | 'scram-sha-512'
  protocol?: 'http' | 'https'
  contextPath?: string
  sslmode?: string
  instanceName?: string
  authentication?: 'sql' | 'ntlm'
  domain?: string
  encrypt?: boolean
  trustServerCertificate?: boolean
  environment?: string
  [key: string]: unknown
}
export type ImportPreviewStatus = 'importable' | 'existing' | 'conflict' | 'invalid'
export type ImportPreviewItem = { index: number; status: ImportPreviewStatus; message?: string }
export type ImportPreviewResult = ImportPreviewItem[]

export type ImportQueryResult = {
  imported: { name: string; connectionName: string; merged: boolean; version: number }[]
  unchanged: { name: string; connectionName: string; version: number }[]
  skipped: { name: string; connectionName: string; message: string }[]
}

export type NavicatSyncResult = {
  created: Connection[]
  updated: Connection[]
  unchanged: number
  /** 按 Navicat 分组层级新建的文件夹数量。 */
  foldersCreated: number
  skipped: ImportConnectionSkip[]
}

export type SqlitePickMode = 'open' | 'new'
/** open = 选已有文件；new = 选目录并给出文件名；unsupported = 当前环境弹不出系统文件框。 */
export type SqlitePickResult = { path: string } | { cancelled: true } | { unsupported: true; message: string }

export interface WorkspaceBridge {
  conversationId?: string
  mode: 'preview' | 'host'
  tables(connection: Connection): Table[]
  execute(connection: Connection, sql: string, signal: AbortSignal): Promise<Result>
  /** schema 是工作区当前选中的目标；缺省时由连接按方言推导，不由调用方拼 connection.database。 */
  executeManual?(connection: Connection, sql: string, signal: AbortSignal, options?: { page?: number; schema?: string; commitEach?: boolean }): Promise<Result>
  executeKnowledge?(connection: Connection, sql: string, options: { signal: AbortSignal; stopSignal: AbortSignal }): Promise<Result & { executionStatus?: string; executionId?: string }>
  testConnection?(input: SourceConnectionInput, replaceId?: string, signal?: AbortSignal): Promise<ConnectionTest>
  /** 新建连接可带目标文件夹 folderId：Host 在首次写入时直接归位，避免先落根目录再二次移动。 */
  startConnection?(input: SourceConnectionInput, operationId: string, id?: string, folderId?: string): Promise<import('./connection-lifecycle.ts').ConnectionStart & { connection?: Connection; failure?: string; revision?: number; structureRevision?: number }>
  stopRecovery?(id: string): Promise<ConnectionStateReceipt | void>
  resumeRecovery?(id: string): Promise<ConnectionStateReceipt | void>
  cancelConnection?(id: string, operationId: string): Promise<ConnectionStateReceipt | void>
  connect?(input: SourceConnectionInput, folderId?: string): Promise<Connection>
  listWorkspace?(): Promise<DatabaseWorkspaceSnapshot>
  connectionState?(id: string): Promise<ConnectionStateReceipt>
  /** 整理文件夹与连接顺序；成功后返回最新快照 */
  organizeWorkspace?(input: WorkspaceOrganizeInput): Promise<DatabaseWorkspaceSnapshot>
  moveConnection?(input: ConnectionMoveInput): Promise<ConnectionStateReceipt>
  /** 弹出宿主系统文件框选择/新建 SQLite 文件；浏览器拿不到本机绝对路径，必须走宿主。 */
  pickSqliteFile?(input: { mode: SqlitePickMode; defaultPath?: string }): Promise<SqlitePickResult>
  /** 只读扫描本机 Navicat 连接配置，返回可导入候选；不读取密码。 */
  navicatScan?(): Promise<NavicatScanResult>
  /** 批量登记连接；不接收密码，去重与数量上限由 Host 负责。 */
  importConnections?(items: ImportConnectionItem[]): Promise<{ created: Connection[]; skipped: ImportConnectionSkip[] }>
  importPreview?(items: ImportConnectionItem[]): Promise<ImportPreviewResult>
  /** 重复导入对账：新增或原地更新，冲突只报告不覆盖。 */
  syncNavicat?(items: NavicatImportItem[]): Promise<NavicatSyncResult>
  dbeaverScan?(): Promise<NavicatScanResult>
  syncDbeaver?(items: NavicatImportItem[]): Promise<NavicatSyncResult>
  /** 把 Navicat 查询写入对应连接的「查询」列表；连接需已存在。 */
  importQueries?(items: NavicatQueryItem[]): Promise<ImportQueryResult>
  removeConnection?(id: string): Promise<ConnectionStateReceipt | void>
  disconnectConnection?(id: string): Promise<ConnectionStateReceipt | void>
  updateConnection?(id: string, input: SourceConnectionInput): Promise<Connection>
  saveVisibleSchemas?(id: string, visibleSchemas: string[]): Promise<VisibleSchemasReceipt>
  saveWorkbench?(id: string, workbench: ConnectionWorkbench): Promise<ConnectionWorkbench>
  /** 工作台级页签：不挂在任何连接下，删连接不影响页签正文。 */
  saveWorkbenchTabs?(input: { tabs: PersistedWorkbenchTab[]; activeTabId?: string }): Promise<{ tabs: PersistedWorkbenchTab[]; activeTabId?: string }>
  activate?(id?: string): Promise<void>
  catalog?(connection: Connection, input: CatalogRequest, signal?: AbortSignal): Promise<CatalogResult>
  /** 后台表统计；与 catalog 解耦，走查询池的 background 通道。 */
  tableStats?(connection: Connection, input: TableStatsRequest, signal?: AbortSignal): Promise<TableStatsResult>
  browse?(connection: Connection, input: BrowseRequest, signal?: AbortSignal): Promise<Result & { generatedSql: string; warning: string }>
  maintenance?<R extends MaintenanceRequest>(connection: Connection, input: R): Promise<MaintenanceReceipt<R>>
  executions?(action: ExecutionApiAction, body?: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>>
  templates?(action: string, body?: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>>
  redis?(connection: Connection, action: 'redis-command' | 'redis-scan' | 'redis-key-suggest' | 'redis-key' | 'redis-metadata', input: Record<string, unknown>, signal?: AbortSignal): Promise<RedisResponse>
  /** Source-neutral authenticated request; Host selects the provider from the saved connection. */
  sourceRequest?(connection: Connection, action: string, input: object, signal?: AbortSignal): Promise<unknown>
  executeText?(connection: Connection, text: string, context?: Record<string, string>, signal?: AbortSignal): Promise<unknown>
  explorer?(connection: Connection, action: 'list', input: ExplorerListInput, signal?: AbortSignal): Promise<ExplorerPage>
  explorer?(connection: Connection, action: 'read', input: ExplorerReadInput, signal?: AbortSignal): Promise<unknown>
}

export interface BrowseRequest { schema: string; table: string; page: number; filterSql?: string; filters?: { column: string; operator: string; value: string }[]; sort?: { column: string; direction: string } }
/**
 * 表统计是可选能力：方言在各自 catalog 模块实现 tableStats 后在此登记。
 * 共享层只读这份能力表，不写死方言分支；未登记的方言保持“未知”，不发请求。
 */
export const TABLE_STATS_DIALECTS: readonly string[] = Object.freeze(['mysql', 'oceanbase-mysql'])
export function supportsTableStats(dialect: string): boolean { return TABLE_STATS_DIALECTS.includes(dialect) }
export interface TableStatsRequest { schema: string; tables: string[] }
export interface TableStatsRow {
  name: string
  engine?: string | null
  tablespace?: string | null
  dataBytes?: number | null
  indexBytes?: number | null
  autoIncrement?: number | null
  createdAt?: string | null
  updatedAt?: string | null
  estimatedRows?: number | null
  comment?: string | null
  collation?: string | null
}
export interface TableStatsResult { items: TableStatsRow[]; collectedAt?: string; source?: string }
export interface CatalogRequest {
  kind: 'schemas' | 'schema' | 'tables' | 'columns' | 'table' | 'indexes'
  detailScope?: 'full' | 'keys' | 'indexes' | 'definition' | 'storage' | 'types' | 'preview'
  schema?: string
  /** 批量表列表：一次查询多个已核验的库/schema（仅 kind=tables 的内部批量目录请求）。 */
  schemas?: string[]
  table?: string
  search?: string
  offset?: number
  refresh?: boolean
  background?: boolean
  /** 能力探测结果：false 表示该连接上 SHOW FULL TABLES 不可用，需要回退字典。 */
  showTables?: boolean
}
export interface CatalogResult {
  items?: Record<string, unknown>[]
  more?: boolean
  columns?: Record<string, unknown>[]
  /** 字段段读取失败/不可用时的原因（keys 等部分详情按段降级时提供）。 */
  columnsUnavailable?: CatalogSection<unknown>
  indexes?: CatalogSection<CatalogIndex>
  constraints?: CatalogSection<CatalogConstraint>
  primaryKeys?: string[]
  collectedAt: string
  source: string
  /** 该回执来自本地持久快照而不是本次数据库查询：内容可先渲染，但可能已过期。 */
  stale?: boolean
  [key: string]: unknown
}
export interface CatalogSection<T> { status: 'actual' | 'partial' | 'omitted' | 'unavailable'; values: T[]; reason?: string; truncated?: boolean }
export interface CatalogIndex extends Record<string, unknown> { name: string; unique: boolean; type: string; columns: string[] }
export interface CatalogConstraint extends Record<string, unknown> { name: string; type: 'primary' | 'unique' | 'foreign' | 'check'; columns: string[]; status?: string; referencedOwner?: unknown; referencedConstraint?: unknown; referencedTable?: string; referencedColumn?: string; deleteRule?: unknown; expression?: unknown }

/** Quote only. Host-side identifier validation and driver quoting live in host/query-policy.mjs. */
/** 纯引号规则：方括号是成对定界符，只有右括号需要加倍；其余引号成对加倍。 */
export function quoteWith(quote: string, name: string): string {
  if (quote === '[]') return '[' + name.replaceAll(']', ']]') + ']'
  return quote + name.replaceAll(quote, quote + quote) + quote
}
export function quoteIdentifier(dialect: Dialect, name: string): string {
  return quoteWith(dialectCapabilities(dialect).identifierQuote, name)
}
export function isCatalogView(kind: unknown): boolean {
  return /VIEW/i.test(String(kind || ''))
}
/**
 * 列表分组口径：MySQL 把 INFORMATION_SCHEMA 下的对象报告为 SYSTEM VIEW，
 * 但它们应像表一样浏览（表列表、字段、结构），不能只出现在「视图」分类。
 * 视图语义仍由 isCatalogView 判断，只读/结构维护不受影响。
 */
export function catalogObjectKind(kind: unknown): 'table' | 'view' {
  const text = String(kind || '')
  if (/SYSTEM\s+VIEW/i.test(text)) return 'table'
  return isCatalogView(text) ? 'view' : 'table'
}

function schemaNameOf(item: string | { name?: unknown }): string {
  return typeof item === 'string' ? item : String(item?.name || '')
}
/** Whether this live connection may catalog/query the given schema. Empty schema means “use login default later”. */
export function connectionOwnsSchema(connection: {
  dialect: Dialect
  database?: string
  databases?: string[]
  settings?: { username?: string }
}, schema?: string): boolean {
  const name = schema?.trim()
  if (!name) return true
  const source = clientWorkspaceDescriptor(connection.dialect)
  if (source.family !== 'sql') return false
  // 库列表还没从数据库读回来（连接未指定默认库时握手只带回空列表）时无法判定归属：
  // 放行给数据源，由数据库返回真实的“无权限 / 对象不存在 / 连接错误”，避免把“还不知道”误报成“无权访问”。
  if (!connection.databases?.length) return true
  return source.ownsSchema(connection, name)
}

/** 未显式指定目标时的默认 Schema。Oracle 的 database 是 Service Name/SID，缺省只能落到登录用户。 */
export function defaultExecutionSchema(connection: { dialect: Dialect; database?: string; settings?: { username?: string } }): string {
  const source = clientWorkspaceDescriptor(connection.dialect)
  if (source.family !== 'sql') return ''
  return source.defaultSchema?.(connection) ?? (connection.database?.trim() || '')
}

/**
 * 执行目标的唯一解析入口：人工页、AI 页、知识库、执行文档都从这里取。
 *
 * 优先级：调用方显式给出的目标（工作区当前选中的 Schema）→ 方言默认目标。
 * 只做“取值来源”的统一，不做事后值猜测：调用方显式给的目标一律信任——
 * 无法从字面判断某个名字是 Service Name 还是同名 Schema（真实环境两者可能同名），
 * 猜错会静默打错库。错值必须由上游不产生（入口不再读 connection.database）来保证。
 * 空串表示“未指定”，交由数据库按自身语义处理（MySQL 会得到 1046，文案在驱动层转成可操作提示）。
 */
export function executionTargetSchema(connection: { dialect: Dialect; database?: string; settings?: { username?: string } }, explicit?: unknown): string {
  // 非 SQL 数据源没有 Schema 概念：Redis 的 database 是逻辑库序号，不能当 schema 下发。
  if (clientWorkspaceDescriptor(connection.dialect).family !== 'sql') return ''
  const declared = typeof explicit === 'string' ? explicit.trim() : ''
  return declared || defaultExecutionSchema(connection)
}

/** Saved workbench schema first, then login identity, then the first non-system schema. Never returns a name absent from the catalog list. */
export function pickDefaultSchema(input: {
  dialect: Dialect
  schemas: Array<string | { name?: unknown }>
  savedSchema?: string
  database?: string
  username?: string
}): string {
  const names = input.schemas.map(schemaNameOf).filter(Boolean)
  const source = clientWorkspaceDescriptor(input.dialect)
  return source.family === 'sql' ? source.pickDefaultSchema(names, input.savedSchema, input.database, input.username) : ''
}
/** OFFSET/FETCH 类方言必须带 ORDER BY；没有显式排序时补稳定占位，保证逐页结果一致。 */
export function pageOrderTail(caps: { pageClauseNeedsOrder?: boolean }, hasOrder: boolean): string {
  return caps.pageClauseNeedsOrder === true && !hasOrder ? '\nORDER BY (SELECT NULL)' : ''
}
/** MySQL 系用 database 当 owner；PostgreSQL/Snowflake/SQL Server 需要 schema 作 owner。 */
export function selectOwner(caps: { ownerFromSchema?: boolean }, schema: string | undefined, database: string): string {
  return caps.ownerFromSchema === true ? (schema || database) : database
}
export function composeTableSelect(dialect: Dialect, schema: string, table: string, input: { filter?: string; sortField?: string; sortOrder?: 'ASC' | 'DESC' | null; page?: number } = {}): string {
  const caps = dialectCapabilities(dialect)
  const q = (name: string) => quoteIdentifier(dialect, name)
  const page = Math.max(1, Number(input.page) || 1)
  const offset = (page - 1) * DEFAULT_QUERY_PAGE_SIZE
  const filter = input.filter?.trim()
  const order = input.sortField && (input.sortOrder === 'ASC' || input.sortOrder === 'DESC') ? `\nORDER BY ${q(input.sortField)} ${input.sortOrder}` : ''
  const where = filter ? `\nWHERE ${filter}` : ''
  const limit = `\n${caps.pageClause(DEFAULT_QUERY_PAGE_SIZE, offset)}`
  return `SELECT * FROM ${q(schema)}.${q(table)}${where}${order}${pageOrderTail(caps, !!order)}${limit}`
}
export function draftSelects(dialect: Dialect, schema: string, tables: string[]): string {
  const caps = dialectCapabilities(dialect)
  const q = (name: string) => quoteIdentifier(dialect, name)
  const limit = caps.pageClause(DEFAULT_QUERY_PAGE_SIZE, 0).replace(/^OFFSET 0 ROWS /, '')
  return tables.slice(0, 12).map(name => `-- ${name}\nSELECT * FROM ${q(schema)}.${q(name)}${pageOrderTail(caps, false)}\n${limit};`).join('\n\n')
}
export function selectTable(connection: Connection, table: Table, schema?: string): string {
  const caps = dialectCapabilities(connection.dialect)
  const q = (name: string) => quoteIdentifier(connection.dialect, name)
  const owner = selectOwner(caps, schema, connection.database)
  const limit = caps.pageClause(DEFAULT_QUERY_PAGE_SIZE, 0).replace(/^OFFSET 0 ROWS /, '')
  return `SELECT ${table.columns.map(c => q(c.name)).join(', ')}\nFROM ${q(owner)}.${q(table.name)}${pageOrderTail(caps, false)}\n${limit};`
}
/** Exports contain only already displayed values; never a fresh database query. */
export function exportResult(result: Result, format: 'csv' | 'json' | 'markdown'): string {
  if (format === 'json') return JSON.stringify({ truncated: result.truncated, columns: result.columns, rows: result.rows, ...(result.valueProtocol ? {valueProtocol:result.valueProtocol,columnMeta:result.columnMeta,cellStates:result.cellStates?.map(({ref,group,...state})=>({...state,nested:state.nested?.map(({ref,group,...nested})=>nested)}))} : {}) }, null, 2)
  const safe = (value: Cell) => value === null ? 'NULL' : value
  if (format === 'markdown') {
    const escape = (value: Cell) => safe(value).replaceAll('\\', '\\\\').replaceAll('|', '\\|').replaceAll('\r', '').replaceAll('\n', '<br>')
    return `| ${result.columns.map(escape).join(' | ')} |\n| ${result.columns.map(() => '---').join(' | ')} |\n` + result.rows.map(row => `| ${row.map(escape).join(' | ')} |`).join('\n') + (result.truncated ? '\n\n仅包含已加载结果，结果已截断。' : '')
  }
  const escape = (value: Cell) => {
    let text = safe(value)
    // Prevent exported cells becoming formulas when opened in a spreadsheet.
    if (/^[\s]*[=+\-@\t\r]/.test(text)) text = "'" + text
    return '"' + text.replaceAll('"', '""') + '"'
  }
  const typed=result.valueProtocol && result.columnMeta
  const columns=typed?[...result.columns,'__oracle_value_status']:result.columns
  const rows=typed?result.rows.map((row,index)=>[...row,result.columnMeta!.map((column,col)=>`${column.name}:${column.type}:${result.cellStates?.find(state=>state.row===index&&state.column===col)?.status || 'complete'}`).join('; ')]):result.rows
  return '\uFEFF' + [columns, ...rows].map(row => row.map(escape).join(',')).join('\r\n')
}


export { keepResultOnFailure, ConnectionRequestError, shouldMarkConnectionOffline, isAbortError } from './connection-errors.ts'



function clipSqlList(values: unknown, limit: number): string[] {
  if (!Array.isArray(values)) return []
  return values.filter((item): item is string => typeof item === 'string' && !!item.trim()).map(item => item.slice(0, SQL_FIELD_MAX_LENGTH)).slice(0, limit)
}


function sanitizeLastRun(value: unknown): SharedQueryLastRun | undefined {
  if (!value || typeof value !== 'object') return
  const run = value as SharedQueryLastRun
  if (!Array.isArray(run.columns)) return
  return {
    columns: run.columns.filter((name): name is string => typeof name === 'string').slice(0, RESULT_PREVIEW_MAX_COLUMNS),
    rowCount: Number.isFinite(Number(run.rowCount)) ? Math.max(0, Number(run.rowCount)) : 0,
    truncated: !!run.truncated,
    elapsedMs: Number.isFinite(Number(run.elapsedMs)) ? Math.max(0, Number(run.elapsedMs)) : 0,
    ...(typeof run.message === 'string' ? { message: run.message.slice(0, 500) } : {}),
    at: typeof run.at === 'string' ? run.at.slice(0, 40) : '',
    ...(typeof run.executionId === 'string' ? { executionId: run.executionId.slice(0, 160) } : {}),
  }
}

export function sanitizeSharedQuery(value: unknown): SharedQuery {
  const raw = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  const sql = typeof raw.sql === 'string' ? raw.sql : ''
  const schema = typeof raw.schema === 'string' ? raw.schema.slice(0, 128) : undefined
  const controller = raw.controller === 'user' ? 'user' : 'ai'
  const revision = Number.isInteger(Number(raw.revision)) && Number(raw.revision) > 0 ? Math.min(Number(raw.revision), 1_000_000_000) : 1
  const lastExecutionId = typeof raw.lastExecutionId === 'string' ? raw.lastExecutionId.slice(0, 160) : undefined
  const lastRun = sanitizeLastRun(raw.lastRun)
  const controllerReason = typeof raw.controllerReason === 'string' ? raw.controllerReason.slice(0, 40) : undefined
  return {
    sql,
    controller,
    revision,
    ...(schema ? { schema } : {}),
    ...(controllerReason ? { controllerReason } : {}),
    ...(lastExecutionId ? { lastExecutionId } : {}),
    ...(lastRun ? { lastRun } : {}),
  }
}

/**
 * 旧持久化数据的迁移输入：把 legacy SharedQuery 投影成执行文档。
 * sharedQuery 只剩两个身份——publicConnection 的公共兼容投影、旧持久化数据的迁移输入；
 * 内部真相一律是 aiDocument，此函数只允许迁移路径调用。
 */
export function legacySharedQueryDocument(workbench: ConnectionWorkbench | undefined, sourceId: DataSourceId, database: string): ExecutionDocument | undefined {
  const old = workbench?.sharedQuery
  if (!old) return
  return { sourceId, text: old.sql, context: { schema: old.schema || database }, revision: old.revision, controller: old.controller, controllerReason: old.controllerReason }
}

function migrateSharedQuery(input: ConnectionWorkbench): SharedQuery | undefined {
  if (input.sharedQuery && typeof input.sharedQuery === 'object') return sanitizeSharedQuery(input.sharedQuery)
  const collab = input.aiCollab
  if (!collab || typeof collab !== 'object') return
  const lastRun = sanitizeLastRun(collab.lastRun)
  const sql = typeof collab.sql === 'string' ? collab.sql.slice(0, SQL_FIELD_MAX_LENGTH) : ''
  if (!sql && !lastRun) return
  return sanitizeSharedQuery({ sql, controller: 'ai', revision: 1, lastRun })
}

/** 旧数据没有 binding，按普通 SQL 页签读；字段不合法时整体丢弃，不半信半疑。 */
export function sanitizeTabBinding(value: unknown): KnowledgeTabBinding | undefined {
  if (!value || typeof value !== 'object') return undefined
  const input = value as Partial<KnowledgeTabBinding>
  if (typeof input.entryId !== 'string' || !input.entryId.trim() || input.entryId.length > 160) return undefined
  if (typeof input.version !== 'number' || !Number.isInteger(input.version) || input.version < 0) return undefined
  const title = typeof input.title === 'string' && input.title.trim() ? input.title.slice(0, 80) : '未命名经验'
  return { entryId: input.entryId, version: input.version, title }
}

export function sanitizeConnectionWorkbench(value: unknown): ConnectionWorkbench {
  const input = value && typeof value === 'object' ? value as ConnectionWorkbench : {}
  const queryTabs = Array.isArray(input.queryTabs) ? input.queryTabs.slice(0, 8).flatMap(tab => {
    if (!tab || typeof tab !== 'object' || typeof tab.id !== 'string' || !tab.id || tab.id.length > 160) return []
    const sql = typeof tab.sql === 'string' ? tab.sql : ''
    const name = typeof tab.name === 'string' && tab.name.trim() ? tab.name.slice(0, 80) : '未命名查询'
    const binding = sanitizeTabBinding(tab.binding)
    return [{ id: tab.id, name, sql, ...(binding ? { binding } : {}) }]
  }) : []
  const view = input.view === 'query' || input.view === 'browse' || input.view === 'objects' || input.view === 'ai' ? input.view : undefined
  const schema = typeof input.schema === 'string' ? input.schema.slice(0, 128) : undefined
  const activeTabId = typeof input.activeTabId === 'string' && queryTabs.some(tab => tab.id === input.activeTabId) ? input.activeTabId : queryTabs[0]?.id
  const sharedQuery = migrateSharedQuery(input)
  const aiDocument = input.aiDocument && isDataSourceId(input.aiDocument.sourceId) && typeof input.aiDocument.text === 'string'
    && Number.isInteger(input.aiDocument.revision) && input.aiDocument.revision > 0
    && input.aiDocument.context && typeof input.aiDocument.context === 'object' && !Array.isArray(input.aiDocument.context)
    && Object.values(input.aiDocument.context).every(value => typeof value === 'string')
    ? sanitizeExecutionDocument(input.aiDocument, input.aiDocument.sourceId) : undefined
  return {
    ...(schema ? { schema } : {}),
    ...(view ? { view } : {}),
    ...(queryTabs.length ? { queryTabs, activeTabId } : {}),
    templates: clipSqlList(input.templates, 20),
    history: clipSqlList(input.history, 30),
    ...(sharedQuery ? { sharedQuery } : {}),
    ...(aiDocument ? { aiDocument } : {}),
  }
}

/** Offline fallback wrapped by connectionBridge. Live connections send SQL to the host HTTP API. */
export const unavailableBridge: WorkspaceBridge = {
  mode: 'host', tables: () => [],
  async execute() { throw new Error('当前连接未登录，未执行任何 SQL。') },
  async executeManual() { throw new Error('当前连接未登录，未执行任何 SQL。') },
}
