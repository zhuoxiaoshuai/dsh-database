import { defineTool } from '@deepseek-ai/dsh-tools'
import type { AiToolContext } from './ai-tool-registration.ts'
import { clipName, queryDraft } from './ai-tool-display.ts'
import { isSqlDataSourceId, clientWorkspaceDescriptor, supportedAllDataSources } from '../shared/data-sources/registry.ts'
import {toolOwner, type ToolExecution} from './ai-tool-context.ts'
import { redactQueryResult, type RedactionRule } from './ai-redaction.ts'
import type { SqlAiPort } from './ai-service-ports.ts'
import type { ConnectionRef } from './connection-view.ts'
import type { ExecutionStore } from './execution-store.ts'
import { canAiWrite } from '../shared/connection-permission.ts'
import { runLocalAiOperation } from './local-ai-operation.ts'
import { defaultExecutionSchema, executionTargetSchema, type Connection, type Result, sharedQuerySurface } from '../shared/workbench.ts'
import { databaseGuideTopics, lookupDatabaseGuide } from './ai-tool-guides.ts'
import { workbenchEditorViews } from './workbench-editors.ts'
import { resolveAiConnection } from './ai-connection-resolve.ts'
import { AI_EXECUTE_MAX_STATEMENTS, AI_RESULT_MAX_BYTES, DEFAULT_QUERY_ROW_LIMIT } from '../shared/limits.ts'
import { isIP } from 'node:net'
import { hostModules } from './data-sources/modules.ts'
import type { DataSourceId } from '../shared/data-sources/types.ts'
import { optionalTaskId, resolveTaskId } from './task-id.ts'
import { folderPathOf } from './connection-folder-view.ts'
import { assertDataExpectShape, evaluateExecutionExpect } from '../shared/expect.ts'
import { resultCsvExceedsBytes, writeResultFile, type ResultCell } from './result-file.ts'
import { createHash } from 'node:crypto'
import { sqlTextWrites, classifyManualSql } from '../shared/sql-text.ts'
import { appendAudit, type AuditEvent } from './audit-log.ts'

// 构建时由 build.mjs 从 package.json 注入；源码直跑（测试）时回落 'dev'
declare const __PLUGIN_VERSION__: string
const PLUGIN_VERSION = typeof __PLUGIN_VERSION__ === 'string' ? __PLUGIN_VERSION__ : 'dev'

const sessionId = toolOwner

/** 测试替身可能只实现 snapshot()；真实宿主走 refs()，不读执行记录。 */
function lastActiveIdOf(service: SqlAiPort): string | undefined {
  if (service.refs) return service.refs().find(item => item.lastActive)?.id
  return service.snapshot?.().lastActiveId
}

/** 测试替身可能只实现 list()；真实宿主始终有 refs()。 */
function connectionRefs(service: SqlAiPort): ConnectionRef[] {
  if (service.refs) return service.refs()
  return service.list().map(item => ({ ...item, family: isSqlDataSourceId(item.dialect) ? 'sql' as const : item.dialect as ConnectionRef['family'], live: !!item.live, database: item.database || '', version: item.version || '', health: item.health || (item.live ? 'ready' : 'offline'), lastActive: false, hasPassword: false, readOnly: item.readOnly === true }))
}

function resolveSql<Live extends boolean = true>(service: SqlAiPort, connectionId: unknown, generation: unknown, requireLive: Live = true as Live, lastActiveId?: unknown) {
  return resolveAiConnection({
    connections: service.list(),
    family: 'sql',
    connectionId,
    generation,
    requireLive,
    lastActiveId,
  })
}

function resolveKnowledge(service: SqlAiPort, connectionId: unknown, generation?: unknown) {
  const connections = service.list()
  if (typeof connectionId === 'string' && connectionId.trim()) {
    const hinted = connections.find(item => item.id === connectionId)
    if (hinted?.dialect === 'nacos') throw new Error('Nacos 没有经验库。')
    const family = hinted?.dialect === 'redis' ? 'redis' : hinted?.dialect === 'kafka' ? 'kafka' : 'sql'
    return resolveAiConnection({ connections, family, connectionId, generation, requireLive: false })
  }
  for (const family of ['sql', 'redis', 'kafka'] as const) {
    const resolved = resolveAiConnection({ connections, family, connectionId, generation, requireLive: false })
    if (resolved.ok) return resolved
  }
  return resolveSql(service, connectionId, generation, false)
}

function isCommandKnowledge(dialect: Connection['dialect']): dialect is 'redis' | 'kafka' {
  return dialect === 'redis' || dialect === 'kafka'
}

export type AiSchemaSource = 'explicit' | 'connection-default' | 'legacy-required'
export type AiExecutionTarget = { schema: string; schemaSource: AiSchemaSource }

/**
 * AI 入口与人工页共用同一目标解析：显式 schema 优先，否则按方言默认值推导。
 * 回滚开关关闭时退回旧契约（只认显式 schema），用于线上快速降级。
 */
export const AI_RESOLVE_DEFAULT_SCHEMA = true

export function resolveAiExecutionTarget(
  connection: Connection,
  explicit: unknown,
  resolveDefault = AI_RESOLVE_DEFAULT_SCHEMA,
): AiExecutionTarget {
  const declared = typeof explicit === 'string' ? explicit.trim() : ''
  if (!resolveDefault) return { schema: declared, schemaSource: declared ? 'explicit' : 'legacy-required' }
  return {
    schema: executionTargetSchema(connection, declared),
    schemaSource: declared ? 'explicit' : 'connection-default',
  }
}

/** SQL 写操作审计事件的输入：字段与 AuditEvent 白名单一一对应，不含 SQL 原文与参数。 */
type SqlWriteAuditInput = {
  kind: 'write-allowed' | 'write-unknown' | 'write-error'
  outcome: 'allowed' | 'unknown' | 'failed'
  action: string
  connection: Connection
  target: AiExecutionTarget
  sql: string
  session: string
  executionId?: string
  tables?: readonly string[]
  statementKind?: string
  errorCode?: string
  reason?: string
}

/** 构造 SQL 写操作审计事件；sha256 只用于定位语句，绝不写入 SQL 原文。 */
function sqlWriteAuditEvent(input: SqlWriteAuditInput): AuditEvent {
  const target = auditTarget(input.target.schema, input.sql)
  return {
    kind: input.kind,
    source: 'sql',
    action: input.action,
    outcome: input.outcome,
    connectionId: input.connection.id,
    connectionName: input.connection.name,
    environment: input.connection.environment,
    schema: input.target.schema,
    ...(target === undefined ? {} : { target }),
    ...(input.statementKind === undefined ? {} : { statementKind: input.statementKind }),
    ...(input.tables === undefined ? {} : { tables: input.tables }),
    sqlSha256: createHash('sha256').update(input.sql).digest('hex'),
    ...(input.executionId === undefined ? {} : { executionId: input.executionId }),
    sessionId: input.session,
    ...(input.errorCode === undefined ? {} : { errorCode: input.errorCode }),
    ...(input.reason === undefined ? {} : { reason: input.reason }),
  }
}

/** 语句类型分类失败时兜底 WRITE：审计字段异常不得影响执行。 */
function auditStatementKind(sql: string): string {
  try {
    return classifyManualSql(sql)
  } catch {
    return 'WRITE'
  }
}

/**
 * 审计 target：优先用执行目标 schema；schema 为空时退回语句类型（如 UPDATE）。
 * 写入前 trim，空串视为无值，避免落一个空字段。
 */
function auditTarget(schema: string, sql: string): string | undefined {
  const declared = schema.trim()
  if (declared) return declared
  const kind = auditStatementKind(sql).trim()
  return kind === '' ? undefined : kind
}

/** 仅当元素全为字符串时记录表名，避免把非结构化值写进审计。 */
function auditTableNames(tables: unknown[]): readonly string[] | undefined {
  if (tables.length === 0) return undefined
  if (!tables.every(item => typeof item === 'string')) return undefined
  return tables as string[]
}

/**
 * 用 SQL 查结构时直接给出替代调用。
 * 带上 category/code/next：这些回执以前只有 ok/error/help，字段集合与其它失败形状不一致。
 *
 * 只拦「整句就是在读数据字典」的写法：SHOW / DESC / FROM 系统目录。
 * 不做无条件的 `information_schema`、`sys` 关键词拦截——业务 SQL 里出现这些词是合法的。
 */
function catalogInsteadOfSql(sql: string, connection?: Connection, declaredSchema?: string): Record<string, unknown> | undefined {
  const text = sql.replace(/^\s+/, '')
  // next 建议钉住本次已解析的目标，避免照抄后按「最近活跃」换连接。
  const target: Record<string, unknown> = connection === undefined
    ? {}
    : { connectionId: connection.id, generation: connection.generation }
  const defaultSchema = connection === undefined ? '' : executionTargetSchema(connection, undefined)
  // schema 优先级：SQL 里明确限定的库 > 调用方传入的 schema > 方言默认目标。
  const fallbackSchema = (declaredSchema || '').trim() || defaultSchema
  const withSchema = (extra: Record<string, unknown>, schema = fallbackSchema) => ({
    ...target, ...(schema ? { schema } : {}), ...extra,
  })
  const guidance = (error: string, help: string, nextArgs: Record<string, unknown>, note: string) => ({
    ok: false,
    category: 'validation',
    code: 'USE_CATALOG_TOOL',
    retryable: false,
    error,
    help,
    next: [{ tool: 'database_catalog', args: nextArgs, note }],
  })
  // SHOW TABLES [FROM db]
  const showTables = /^show\s+(full\s+)?tables(?:\s+(?:from|in)\s+([^\s;]+))?\s*;?\s*$/i.exec(text)
  if (showTables) {
    const schema = showTables[2]?.replace(/[`"[\]]/g, '') || fallbackSchema
    return guidance('列表用 database_catalog，不要 SHOW TABLES。', 'database_catalog kind=tables；要结构再 kind=table 加 table。',
      withSchema({ kind: 'tables' }, schema), '列表用 kind=tables；列结构用 kind=table。')
  }
  if (/^show\s+(databases|schemas)\b/i.test(text)) {
    return guidance('列库用 database_catalog，不要 SHOW DATABASES。', 'database_catalog kind=schemas。',
      withSchema({ kind: 'schemas' }, ''), '列库用 kind=schemas。')
  }
  const declared = describeTableOf(text)
  if (declared !== undefined) {
    // 表名能直接看出：schema 优先取语句里的限定名，否则用传入值/默认目标。
    const dot = declared.lastIndexOf('.')
    const table = dot >= 0 ? declared.slice(dot + 1) : declared
    const schema = dot >= 0 ? declared.slice(0, dot) : fallbackSchema
    return guidance('表结构用 database_catalog，不要 DESC / SHOW COLUMNS。',
      'database_catalog kind=table，传 schema 和 table。', withSchema({ kind: 'table', table }, schema),
      `已按语句里的表名填好目标表：${table}。`)
  }
  if (/^show\s+(full\s+)?columns\b/i.test(text) || /\bfrom\s+(?:information_schema\.|pg_catalog\.|sys\.)/i.test(text)) {
    // 看不出具体表名：给列表入口，不生成缺 table 的 describe。
    return guidance('表结构用 database_catalog，不要 DESC / SHOW COLUMNS / 系统目录查询。',
      'database_catalog kind=table，传 schema 和 table；不确定表名先用 kind=tables。',
      withSchema({ kind: 'tables' }), '不确定表名时先用 kind=tables 列表，再按真实表名查结构。')
  }
}

/** 从 DESC / SHOW COLUMNS 里取表名；取不到返回 undefined。 */
function describeTableOf(text: string): string | undefined {
  const describe = /^desc(?:ribe)?\s+([^\s;]+)/i.exec(text)?.[1]
  if (describe) return describe.replace(/[`"[\]]/g, '')
  // MySQL 的第二个 FROM/IN 才是库名：只取第一个对象名会错用默认库。
  const columns = /^show\s+(?:full\s+)?columns\s+(?:from|in)\s+([^\s;]+)(?:\s+(?:from|in)\s+([^\s;]+))?/i.exec(text)
  if (!columns) return undefined
  const table = columns[1].replace(/[`"[\]]/g, '')
  const schema = columns[2]?.replace(/[`"[\]]/g, '')
  return schema ? `${schema}.${table}` : table
}

/** 文件回执：只给模型路径与摘要，行内容在文件里。 */
interface ResultFileReceipt {
  path: string
  format: 'csv'
  rowCount: number
  bytes: number
}

/**
 * 非 SIT：文件内容与模型可见结果同源——omit 列不落盘，mask 单元格保留
 * masked 对象由写入器统一写成固定标记；全部列都被 omit 时没有可交付内容。
 */
function redactedFileData(redacted: Record<string, unknown>): { columns: string[]; rows: ResultCell[][] } | undefined {
  const columns = Array.isArray(redacted.columns) ? redacted.columns as string[] : []
  const actions = Array.isArray(redacted.redaction) ? redacted.redaction as unknown[] : []
  const rows = Array.isArray(redacted.rows) ? redacted.rows as ResultCell[][] : []
  const keep = columns.map((_, index) => actions[index] !== 'omit')
  if (!keep.includes(true)) return undefined
  return {
    columns: columns.filter((_, index) => keep[index]),
    rows: rows.map(row => row.filter((_, index) => keep[index])),
  }
}

/** 超阈值时写文件；任何失败只返回警告，查询本身不受影响。 */
async function deliverResultFile(input: {
  context: AiToolContext
  owner: string
  executionId: string
  columns: string[]
  rows: readonly (readonly ResultCell[])[]
}): Promise<{ file: ResultFileReceipt } | { warning: string }> {
  const written = await writeResultFile({
    fs: input.context.fs?.(),
    cwd: input.context.sessionCwd?.(input.owner),
    executionId: input.executionId,
    columns: input.columns,
    rows: input.rows,
  })
  if (written.ok) {
    return { file: { path: written.path, format: written.format, rowCount: written.rowCount, bytes: written.bytes } }
  }
  return { warning: `完整结果未能写入：${written.reason}` }
}

const MAX_STATUS_CONNECTIONS = 20
const MAX_STATUS_NEXT = 6

type ImportSkip = { name: string; host: string; port?: number; username: string; database: string; reason: string; message?: string }
/** AI 导入只登记 host/port 形态的来源：文件型（SQLite）与 Nacos 资源发现不在名单内。 */
export const AI_IMPORT_DIALECTS: readonly DataSourceId[] = supportedAllDataSources.filter(id => {
  if (id === 'nacos') return false
  const source = clientWorkspaceDescriptor(id)
  return !('connection' in source) || source.connection.kind !== 'file'
})
const SKIP_FIELDS: [RegExp, string, string][] = [
  [/密码|凭据|password|caPem/i, 'password', '不要传 password、caPem、rememberPassword、useSavedPassword'],
  [/已存在|duplicate/i, 'connection', '方言+主机+端口+用户名唯一，有库名再比库名'],
  [/50 条|导入条数/, 'connections', '单次最多 50 条'],
  [/保存连接数|上限/, 'connections', '释放部分已保存连接后再导入'],
  [/主机|host/i, 'host', '主机名或 IP'],
  [/端口|port/i, 'port', '1-65535 的整数'],
  [/用户名|username/i, 'username', '数据库用户名'],
  [/库名|database/i, 'database', '数据库名'],
  [/Service Name|SID|oracleMode/i, 'oracleMode', 'service|sid'],
  [/broker/i, 'brokers', 'Kafka broker 数组'],
  [/sentinel/i, 'sentinelMaster', '哨兵主节点名'],
  [/environment|环境/i, 'environment', 'AI 导入固定为 unset，请由人工在表单里选择环境'],
  [/方言|dialect/i, 'dialect', AI_IMPORT_DIALECTS.join('|')],
]

export type AiImportConnectionError = { index: number; field: string; code: 'invalid' | 'missing'; message: string }
type AiImportValidation = { ok: true; connections: Record<string, unknown>[] } | { ok: false; errors: AiImportConnectionError[] }

const AI_IMPORT_FIELDS = new Set(['name', 'dialect', 'host', 'port', 'database', 'tenant', 'cluster', 'oracleMode', 'redisMode', 'brokers', 'tls', 'saslMechanism', 'sentinelMaster', 'username', 'environment'])
const AI_IMPORT_DIALECT_SET = new Set<string>(AI_IMPORT_DIALECTS)
const AI_IMPORT_CREDENTIAL_FIELDS = ['password', 'caPem', 'rememberPassword', 'useSavedPassword']
const AI_IMPORT_BLOCKED_HOSTS = new Set(['0.0.0.0', '::', 'metadata', 'metadata.google.internal', 'instance-data', '169.254.169.254', '169.254.170.2', '100.100.100.200'])

function aiImportHost(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const host = value.trim()
  if (!host || host.length > 253 || /[\s/@\\\0-\x1f\x7f]/.test(host) || host.includes('://')) return undefined
  const raw = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host
  if (AI_IMPORT_BLOCKED_HOSTS.has(raw.toLowerCase())) return undefined
  if (isIP(raw)) return host
  if (/^[0-9.]+$/.test(raw) || raw.includes(':')) return undefined
  const labels = raw.split('.')
  return labels.every(label => /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(label)) ? host : undefined
}

function aiImportBroker(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const match = /^(\[[^\]]+\]|[^:]+):(\d{1,5})$/.exec(value.trim())
  if (!match || Number(match[2]) < 1 || Number(match[2]) > 65535 || !aiImportHost(match[1])) return undefined
  return `${match[1].toLowerCase()}:${Number(match[2])}`
}

/** Validate the complete AI import batch before ConnectionService can create any row. */
export function validateAiImportConnections(value: unknown): AiImportValidation {
  if (!Array.isArray(value)) return { ok: false, errors: [{ index: 0, field: 'connections', code: 'missing', message: '请提供要导入的连接列表。' }] }
  if (value.length > 50) return { ok: false, errors: [{ index: 50, field: 'connections', code: 'invalid', message: '单次最多导入 50 条。' }] }
  const errors: AiImportConnectionError[] = []
  const connections: Record<string, unknown>[] = []
  const invalid = (index: number, field: string, code: 'invalid' | 'missing', message: string) => errors.push({ index, field, code, message })
  for (let index = 0; index < value.length; index += 1) {
    const item = value[index]
    if (!item || typeof item !== 'object' || Array.isArray(item)) { invalid(index, 'connection', 'invalid', '连接信息必须是对象。'); continue }
    const raw = item as Record<string, unknown>
    const itemErrorsBefore = errors.length
    for (const field of AI_IMPORT_CREDENTIAL_FIELDS) if (raw[field] !== undefined && raw[field] !== '' && raw[field] !== false) invalid(index, field, 'invalid', '导入不接收密码或凭据，请在连接时输入。')
    for (const field of Object.keys(raw)) if (!AI_IMPORT_FIELDS.has(field) && !AI_IMPORT_CREDENTIAL_FIELDS.includes(field)) invalid(index, field, 'invalid', '包含不支持的导入字段。')
    const dialect = raw.dialect
    if (typeof dialect !== 'string' || !AI_IMPORT_DIALECT_SET.has(dialect)) { invalid(index, 'dialect', 'invalid', '不支持的数据库方言。'); continue }
    // 环境标签是写权限的唯一闸门，只能由人工在表单里设置；AI 导入的连接一律 unset（只读）。
    if (raw.environment !== undefined && raw.environment !== '') invalid(index, 'environment', 'invalid', 'AI 导入不接受 environment，连接登记后为 unset；请由人工在表单里选择环境。')
    if (dialect === 'kafka') {
      if (!Array.isArray(raw.brokers) || raw.brokers.length < 1 || raw.brokers.length > 16) invalid(index, 'brokers', 'missing', '请填写 1 到 16 个 Broker 地址。')
      else for (const broker of raw.brokers) if (!aiImportBroker(broker)) invalid(index, 'brokers', 'invalid', 'Broker 地址无效或指向元数据/未指定地址。')
      if (raw.host !== undefined && !aiImportHost(raw.host)) invalid(index, 'host', 'invalid', '主机名或 IP 无效。')
    } else {
      if (!aiImportHost(raw.host)) invalid(index, 'host', raw.host === undefined || raw.host === '' ? 'missing' : 'invalid', '主机名或 IP 无效或指向元数据/未指定地址。')
      if (!Number.isInteger(raw.port) || Number(raw.port) < 1 || Number(raw.port) > 65535) invalid(index, 'port', raw.port === undefined ? 'missing' : 'invalid', '端口必须是 1-65535 的整数。')
    }
    try {
      const candidate = {
        ...raw,
        name: typeof raw.name === 'string' ? raw.name : '',
        database: typeof raw.database === 'string' ? raw.database : '',
        username: typeof raw.username === 'string' ? raw.username : '',
      }
      hostModules.get(dialect as DataSourceId).connection.validate(candidate, { passwordOptional: true })
    }
    catch (error) {
      if (errors.length === itemErrorsBefore) invalid(index, 'connection', 'invalid', error instanceof Error ? error.message : '连接字段无效。')
    }
    connections.push({ ...raw })
  }
  return errors.length ? { ok: false, errors } : { ok: true, connections }
}

/** 跳过项给出 field/code/expected，模型才能自助修正而不是只看到一句原因。 */
function describeSkipped(item: ImportSkip, index: number) {
  const message = String(item.message || '')
  const matched = SKIP_FIELDS.find(([pattern]) => pattern.test(message))
  return {
    index,
    name: item.name,
    host: item.host,
    ...(item.port === undefined ? {} : { port: item.port }),
    username: item.username,
    database: item.database,
    field: matched?.[1] ?? 'connection',
    code: /不能为空|缺失|请填写|请选择|需要|未提供/.test(message) ? 'missing' : 'invalid',
    expected: matched?.[2] ?? message,
    reason: item.reason,
    message,
  }
}

/** 回执统一用 JSON 字符串：模型可见内容只有一个通道。 */
const json = (value: unknown) => JSON.stringify(value)

/** database_execute_sql / db_execute 的参数面（v1 与 v2 共用）。 */
export type SqlToolArgs = { connectionId?: string; generation?: string; schema?: string; sql?: string; action?: string; scope?: string; publish?: string; limit?: number; taskId?: string; expect?: unknown }

/**
 * SQL 执行的可复用依赖：只收窄到本工具真正要用的五项。
 * 认证、登录、目录网关、队列、取消、审计、审批都仍在 service/context 的既有链路里，不由这里重造。
 */
export interface SqlCommandDeps {
  context: AiToolContext
  service: SqlAiPort
  executions: ExecutionStore
  validOwner: (id: string) => boolean
  redactionRules: () => RedactionRule[]
}

/** 工作台编辑器视图：只读连接列表与编辑器文档，不触发任何数据库请求。 */
export function editorViewsOf(service: SqlAiPort) {
  return workbenchEditorViews({ connections: service.list(), lastActiveId: lastActiveIdOf(service) })
}

/**
 * action=read + scope=tabs：读查询页页签。
 * 只读本地工作台，零数据库请求；v1 的 database_execute_sql 与 v2 的 db_editor 共用。
 */
export async function readEditorTabs(deps: SqlCommandDeps, execution: ToolExecution): Promise<string> {
  const service = deps.service
  const executions = deps.executions
  const session = sessionId(execution, deps.validOwner)
  return await runLocalAiOperation(executions, execution, session, undefined, 'database_read_collab', {
    title: '读取查询页页签',
    reason: '用户可能已改过语句或接管控制权。',
  }, async context => {
    const id = context.executionId
    context.markChecked()
    context.markRunning()
    const items = editorViewsOf(service)
    context.annotate({ sql: items[0]?.activeQuery?.sql || items[0]?.aiQuery?.sql, draft: queryDraft(items[0]?.activeQuery?.sql || items[0]?.aiQuery?.sql) })
    const message = items.length ? `已读取 ${items.length} 个连接上的当前 SQL。` : '工作台还没有 SQL。'
    return { message, conclusion: message, value: json({
      executionId: id,
      note: 'activeQuery 是查询页当前页签。aiQuery 是 AI Query。lastRun 无单元格。',
      items,
    }) }
  })
}

/**
 * action=read：读工作台当前语句。空文档明确返回 empty，不触发执行或登录。
 */
export async function readEditorCurrent(deps: SqlCommandDeps, args: SqlToolArgs): Promise<string> {
  const service = deps.service
  const taskId = resolveTaskId(args.taskId)
  const lastActiveId = lastActiveIdOf(service)
  const resolved = resolveSql(service, args.connectionId, args.generation, true, lastActiveId)
  if (!resolved.ok) return json({ ...resolved, taskId })
  const item = resolved.connection
  const current = service.getSharedQuery(item.id)
  const text = typeof current.sql === 'string' ? current.sql.trim() : ''
  if (!text) {
    return json({
      action: 'read',
      taskId,
      empty: true,
      connectionId: item.id,
      generation: item.generation,
      name: item.name,
      help: '工作台没有当前语句。查库请省略 action，直接传 sql；schema 可省略。',
    })
  }
  return json({
    action: 'read',
    taskId,
    connectionId: item.id,
    generation: item.generation,
    name: item.name,
    schema: current.schema || item.workbench?.schema || defaultExecutionSchema(item),
    sql: current.sql || '',
    controller: current.controller || 'ai',
    revision: current.revision || 1,
    lastRun: current.lastRun,
    help: '这是工作台当前语句。要执行请省略 action，传 sql；connectionId/generation/schema 均可省略。',
  })
}

/**
 * database_execute_sql 的完整处理函数：参数校验、目标判定、目录纠正、写审批、审计、
 * 脱敏、文件交付、判据回写都在这条链上。
 *
 * 抽出来是为了让后续 v2 的 db_execute 直接复用同一条写路径，而不是「新工具再经宿主调一次旧工具」。
 * 行为与抽取前逐字一致：只把闭包变量换成 deps，逻辑与分支顺序未改。
 */
export async function runSqlCommand(deps: SqlCommandDeps, execution: ToolExecution, args: SqlToolArgs, options: { beforeDispatch?(): void } = {}): Promise<string> {
  const service = deps.service
  const executions = deps.executions
  const ctx = deps.context
  const session = sessionId(execution, deps.validOwner)
  const taskId = resolveTaskId(args.taskId)
  const sql = typeof args.sql === 'string' ? args.sql.trim() : ''
  // 只读意图先分流：与抽取前同一判断顺序，v1 行为不变。
  if (args.action === 'read' && args.scope === 'tabs') return await readEditorTabs(deps, execution)
  if (args.action === 'read' && !sql) return await readEditorCurrent(deps, args)
  if (!sql) throw new Error('看当前 SQL 请传 action=read；执行请提供 sql。')
  assertDataExpectShape(args.expect)
  const resolved = resolveSql(service, args.connectionId, args.generation)
  if (!resolved.ok) return json({ ...resolved, taskId })
  const connection = resolved.connection
  // 目录用法纠正放在目标解析之后：这样回执里的 next 能钉住同一条连接（解析本身不派发）。
  const listed = catalogInsteadOfSql(sql, connection, args.schema)
  if (listed) return json({ ...listed, taskId })
  const target = resolveAiExecutionTarget(connection, args.schema)
  if (target.schema === '') {
    // 连接没有可推导的默认目标（MySQL 空库 / Oracle 无登录用户）时才要求显式 schema。
    return json({
      ok: false,
      taskId,
      category: 'validation',
      code: 'SCHEMA_REQUIRED',
      retryable: false,
      error: '连接未声明默认库，执行 SQL 需要显式 schema。',
      message: '连接未声明默认库，执行 SQL 需要显式 schema。',
      missing: 'schema',
      connections: [{
        connectionId: connection.id,
        generation: connection.generation,
        name: connection.name,
        dialect: connection.dialect,
      }],
      example: { connectionId: connection.id, generation: connection.generation, schema: '<库名>', sql: args.sql },
      next: [{
        tool: 'database_catalog',
        args: { kind: 'schemas', connectionId: connection.id, generation: connection.generation },
        note: '先取库名清单，再带上 schema 重试。',
      }],
    })
  }
  const current = service.getSharedQuery(connection.id)
  const publish = args.publish === 'workbench' || args.publish === 'model' ? args.publish : undefined
  const published = publish ? publish === 'workbench' : sharedQuerySurface(sql) === 'result'
  let outcome: Record<string, unknown>
  // 开关关闭时工厂返回 undefined，写入路径与以前完全一致。
  const confirmWrite = ctx.writeApproval?.(execution)
  // 写语句判定只算一次：成功与异常两条审计路径共用；只读 SELECT 不记审计。
  const isWriteStatement = sqlTextWrites(sql, connection.dialect)
  try { outcome = await service.runSharedQuery({
    owner: session,
    connectionId: connection.id,
    generation: connection.generation,
    schema: target.schema,
    sql,
    revision: current.revision,
    ...(confirmWrite ? { confirmWrite } : {}),
    purpose: publish === 'workbench' ? 'result' : publish === 'model' ? 'verify' : undefined,
    initiator: 'ai',
    taskId,
    callId: execution.callId,
    rootCallId: execution.rootCallId,
    limit: args.limit,
    // 派发前复核（工作集方案版本）按调用下传：v1 无工作集时不传，行为不变。
    ...(options.beforeDispatch === undefined ? {} : { beforeDispatch: options.beforeDispatch }),
  }, execution.signal) } catch (caught) {
    const receipt = caught as { steps?: Result['steps']; batch?: Result[]; effect?: string; phase?: string; executionId?: string; executionStatus?: string; message?: string }
    // 失败的执行同样要留下“说不清”；放在分支之前，单语句与部分成功两条路都覆盖。
    if (typeof receipt.executionId === 'string' && receipt.executionId && executions.get(receipt.executionId)?.status !== 'succeeded') {
      executions.annotate(receipt.executionId, { verdict: 'unknown', checks: [] })
    }
    // 只有写语句的失败才记审计；effect 未知与普通异常分开标记，便于事后核验。
    if (isWriteStatement) {
      const failedExecutionId = typeof receipt.executionId === 'string' && receipt.executionId ? receipt.executionId : undefined
      const unknown = receipt.effect === 'unknown' || receipt.executionStatus === 'unknown'
      appendAudit(ctx.audit, sqlWriteAuditEvent({
        kind: unknown ? 'write-unknown' : 'write-error',
        outcome: unknown ? 'unknown' : 'failed',
        action: '执行 SQL 写操作',
        connection,
        target,
        sql,
        session,
        ...(failedExecutionId === undefined ? {} : { executionId: failedExecutionId }),
        ...(unknown
          ? { reason: 'effect-unknown' }
          : { errorCode: receipt.executionStatus || receipt.phase || 'execution-failed' }),
      }))
    }
    if (!receipt.steps) throw caught
    const statements = (receipt.batch || []).slice(0, AI_EXECUTE_MAX_STATEMENTS).map(result => {
      const data = { ...result, rows: result.rows.slice(0, DEFAULT_QUERY_ROW_LIMIT), ...(result.cellStates?{cellStates:result.cellStates.map(({ref,group,...state})=>({...state,nested:state.nested?.map(({ref,group,...nested})=>nested)}))}:{}) }
      if (canAiWrite(connection.environment)) return data
      const { rows: _rows, ...rest } = data
      return { ...rest, ...redactQueryResult({ sql: result.sql || sql, tables: [], schema: target.schema, connectionId: connection.id,
        columns: result.columns, rows: data.rows, truncated: result.truncated, elapsedMs: result.elapsedMs, executionId: receipt.executionId || '', rules: deps.redactionRules() }) }
    })
    return json({
      ok: false,
      taskId,
      category: 'execution-failed',
      code: 'PARTIAL_EXECUTION',
      retryable: false,
      status: receipt.executionStatus || (receipt.effect === 'unknown' ? 'unknown' : 'failed'),
      executionId: receipt.executionId,
      resolvedSchema: target.schema,
      schemaSource: target.schemaSource,
      error: receipt.message || '多语句执行中断。',
      message: receipt.message || '多语句执行中断。',
      phase: receipt.phase,
      steps: receipt.steps,
      statements,
      help: '成功步骤已经提交，不得重复执行；未知步骤须先核验。',
      // 有执行记录就用 executionId 回看（带结果才能拿到逐步状态）；否则按任务回看；两者都没有则不给假建议。
      next: typeof receipt.executionId === 'string' && receipt.executionId
        ? [{ tool: 'database_history', args: { executionId: receipt.executionId, includeResult: true }, note: '成功步骤已提交：用执行记录核验逐步结果，不要重放整批语句。' }]
        : taskId ? [{ tool: 'database_history', args: { taskId }, note: '按任务回看本次步骤状态；不要重放整批语句。' }] : [],
    })
  }
  const model = outcome.model && typeof outcome.model === 'object' ? { ...outcome.model as Record<string, unknown> } : {}
  const tables = Array.isArray(outcome.tables) ? outcome.tables : []
  const sit = canAiWrite(connection.environment)
  const redactRows = (sql: string, columns: string[], rows: (string | null)[][], truncated: boolean, elapsedMs: number) => redactQueryResult({
    sql, tables, schema: target.schema, connectionId: connection.id, columns, rows: rows.slice(0, DEFAULT_QUERY_ROW_LIMIT), truncated, elapsedMs, executionId: String(outcome.executionId || ''), rules: deps.redactionRules(),
  })
  // 完整行只存在于 outcome.result；model.rows 已被预览预算二次裁剪，不能拿来判阈值或落盘。
  const result = outcome.result && typeof outcome.result === 'object'
    ? outcome.result as { columns?: string[]; rows?: (string | null)[][]; truncated?: boolean; elapsedMs?: number }
    : undefined
  let redactedResult: Record<string, unknown> | undefined
  if (!sit && Array.isArray(model.rows) && result) {
    redactedResult = redactRows(String(outcome.sql || args.sql), Array.isArray(result.columns) ? result.columns : [], result.rows || [], !!result.truncated, Number(result.elapsedMs || 0))
    delete model.rows
    Object.assign(model, redactedResult)
  }
  if (!sit && Array.isArray(model.statements)) {
    model.statements = model.statements.map(item => {
      if (!item || typeof item !== 'object') return item
      const row = item as { sql?: string; columns?: string[]; rows?: (string | null)[][]; truncated?: boolean; elapsedMs?: number }
      if (!Array.isArray(row.rows)) return item
      const redacted = redactRows(String(row.sql || outcome.sql || args.sql), Array.isArray(row.columns) ? row.columns : [], row.rows, !!row.truncated, Number(row.elapsedMs || 0))
      const { rows: _rows, ...rest } = row
      return { ...rest, ...redacted }
    })
  }
  // 多语句本轮不接入文件交付：只对单结果主路径在完整行上判阈值、写文件。
  const fullRows = result && Array.isArray(result.rows) ? result.rows : []
  const fileData = sit
    ? { columns: Array.isArray(result?.columns) ? result.columns : [], rows: fullRows }
    : redactedResult ? redactedFileData(redactedResult) : undefined
  const fileSettings = ctx.resultFiles
  const rowLimit = fileSettings?.maxRows ?? 0
  // 服务端单条查询硬封顶 DEFAULT_QUERY_ROW_LIMIT(500)，等于阈值时必须交付：
  // 默认阈值也是 500，用 `>` 会让默认配置永远不触发，文件交付成为死代码。
  // 字节阈值（AI_RESULT_MAX_BYTES）与行阈值任一满足即交付。
  const fileDelivery = fileSettings?.enabled === true && !Array.isArray(model.statements) && fileData
    && ((rowLimit > 0 && fullRows.length >= rowLimit)
      || resultCsvExceedsBytes(fileData.columns, fileData.rows, AI_RESULT_MAX_BYTES))
    ? await deliverResultFile({ context: ctx, owner: session, executionId: String(outcome.executionId || ''), columns: fileData.columns, rows: fileData.rows })
    : undefined
  // 回执里的人称固定为“人工”，对 AI 调用方是误导，改写为 AI 口吻。
  const aiText = (text: unknown) => typeof text === 'string'
    ? text.replace(' · 人工直接提交 · 未发送 AI', ' · 由 AI 发起').replace(' · 未发送 AI', '')
    : text
  if ('message' in model) model.message = aiText(model.message)
  if (Array.isArray(model.statements)) {
    model.statements = model.statements.map(item => {
      if (!item || typeof item !== 'object' || !('message' in item)) return item
      const row = item as Record<string, unknown>
      return { ...row, message: aiText(row.message) }
    })
  }
  const executionStatus = typeof (outcome as { status?: unknown }).status === 'string'
    ? (outcome as { status: string }).status
    : 'succeeded'
  const succeeded = executionStatus === 'succeeded'
  // 取消/失败的结果不能拿来做判据，否则空结果可能被判成 pass。
  const evaluation = evaluateExecutionExpect(executionStatus, args.expect, {
    columns: model.columns,
    rows: model.rows,
    rowCount: model.rowCount,
  })
  if (succeeded && typeof outcome.executionId === 'string' && outcome.executionId) {
    const record = executions.get(outcome.executionId)
    // 只给真正成功的执行写判定：终态已被取消/失败改写时，不能补一个 pass 上去。
    // 没有判据时 verdict 恒为 unknown 且 checks 为空，与记录缺省同义——不再为此多触发一次全量落盘。
    if (record?.status === 'succeeded' && (evaluation.verdict !== 'unknown' || evaluation.checks.length > 0)) {
      executions.annotate(outcome.executionId, { verdict: evaluation.verdict, checks: evaluation.checks })
    }
  }
  // 落文件后回执只留摘要与路径；写入失败则保留内联结果并附警告。
  const receiptModel = fileDelivery === undefined
    ? model
    : 'file' in fileDelivery
      ? (() => {
        const { rows: _rows, ...rest } = model
        // 结果在上限处被截断时，文件只是已返回部分，不能说成「完整结果」。
        const summary = result?.truncated === true
          ? `已返回的前 ${fileDelivery.file.rowCount} 行已写入 ${fileDelivery.file.path}（结果在上限处被截断）。`
          : `完整结果共 ${fileDelivery.file.rowCount} 行，已写入 ${fileDelivery.file.path}。`
        return { ...rest, file: fileDelivery.file, message: summary }
      })()
      : { ...model, warning: fileDelivery.warning }
  // 写成功才记 allowed；只读 SELECT 成功不产生审计。
  if (succeeded && isWriteStatement) {
    appendAudit(ctx.audit, sqlWriteAuditEvent({
      kind: 'write-allowed',
      outcome: 'allowed',
      action: '执行 SQL 写操作',
      connection,
      target,
      sql,
      session,
      statementKind: auditStatementKind(sql),
      tables: auditTableNames(tables),
      executionId: typeof outcome.executionId === 'string' && outcome.executionId ? outcome.executionId : undefined,
    }))
  }
  return json({
    ok: succeeded,
    taskId,
    status: executionStatus,
    executed: true,
    published,
    publish: publish || 'auto',
    sql: outcome.sql,
    tables,
    ...receiptModel,
    schema: target.schema,
    resolvedSchema: target.schema,
    schemaSource: target.schemaSource,
    connectionId: connection.id,
    executionId: outcome.executionId,
    controlLost: !!outcome.controlLost,
    initiator: 'ai',
    verdict: evaluation.verdict,
    checks: evaluation.checks,
  })
}

/**
 * database_history / db_history 的共用处理：按 executionId 或 taskId 回看，不重跑。
 * 只读执行记录，不解析连接、不登录；会话隔离沿用记录里的 conversationId。
 */
export function runHistoryQuery(
  executions: ExecutionStore,
  session: string,
  args: { taskId?: string; executionId?: string; limit?: number; includeResult?: boolean },
): string {
  const taskId = optionalTaskId(args.taskId)
  const executionId = typeof args.executionId === 'string' ? args.executionId.trim() : ''
  if (!taskId && !executionId) return json({ ok: false, code: 'TASK_OR_EXECUTION_REQUIRED', error: 'taskId 或 executionId 至少给一个。' })
  if (executionId) {
    const entry = executions.get(executionId, args.includeResult === true)
    if (!entry) return json({ ok: false, code: 'NOT_FOUND', executionId, error: '没有这条执行记录。' })
    if (entry.conversationId && entry.conversationId !== session) return json({ ok: false, code: 'NOT_FOUND', executionId, error: '没有这条执行记录。' })
    // 历史按存档原样返回：不再二次脱敏、不再封顶行数。
    // 单条只保留一份负载：resultEnvelope 与 result 内容重复，去掉前者避免接近 128KB 的冗余。
    const entryFields = { ...entry }
    delete entryFields.resultEnvelope
    return json({ ok: true, taskId: entry.taskId ?? taskId ?? null, entry: entryFields })
  }
  const limit = Math.max(1, Math.min(50, Number.isInteger(args.limit) ? args.limit! : 20))
  const all = executions.list(session, taskId)
  return json({
    ok: true,
    taskId,
    total: all.length,
    ...(all.length > limit ? { omitted: all.length - limit } : {}),
    entries: all.slice(0, limit).map(entry => ({
      executionId: entry.executionId,
      taskId: entry.taskId ?? null,
      callId: entry.callId,
      connectionId: entry.connectionId,
      schema: entry.schema,
      operation: entry.operation,
      type: entry.type,
      status: entry.status,
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
      sql: entry.sql ? entry.sql.slice(0, 2000) : undefined,
      title: entry.title,
      reason: entry.reason,
      message: entry.message,
      resultMeta: entry.resultMeta,
      initiator: entry.initiator,
      verdict: entry.verdict ?? null,
    })),
  })
}

export function registerAiTools(ctx: AiToolContext, service: SqlAiPort, executions: ExecutionStore, validOwner: (id: string) => boolean, redactionRules: () => RedactionRule[] = () => []): void {
  const liveSummaries = () => {
    // 文件夹只用于展示归属：从快照取一次，不额外读工作台或对象；嵌入替身可能不实现 snapshot。
    const folders = service.snapshot?.().folders ?? []
    return service.list().filter(item =>
      isSqlDataSourceId(item.dialect)
    ).map(item => {
      // 内部真相是执行文档；sharedQuery 只是公共兼容投影，不再读取。
      const document = item.workbench?.aiDocument
      const folderPath = folderPathOf(folders, item.folderId)
      return {
        connectionId: item.id,
        generation: item.generation,
        name: item.name,
        dialect: item.dialect,
        environment: item.environment,
        live: item.live,
        database: item.database,
        version: item.version,
        controller: document?.controller || 'ai',
        sharedQueryRevision: document?.revision || 1,
        ...(item.folderId ? { folderId: item.folderId } : {}),
        ...(folderPath ? { folderPath } : {}),
      }
    })
  }
  ctx.tools.register(defineTool({
    name: 'database_status',
    description: '可选：查看已登录连接与实时状态；查库用 database_*。执行、目录、经验库工具会按当前会话自动解析连接，只有需要连接清单、多连接选择或排障时再调。',
    parameters: {
      topic: { type: 'string', description: '工具名或 workflow。省略则只返回状态。' },
    },
    output: { schema: { type: 'string' }, render: (_args: unknown, value: string) => [{ type: 'text', text: value }] },
    isConcurrencySafe: () => true,
    async execute(args: { topic?: string }, execution: ToolExecution) {
      const session = sessionId(execution, validOwner)
      const loaded = lookupDatabaseGuide(args?.topic)
      if (typeof args?.topic === 'string' && args.topic.trim()) {
        if (!loaded) return json({ error: '未知 topic。', topics: databaseGuideTopics() })
        return json(loaded)
      }
      const allConnections = liveSummaries()
      const connections = allConnections.slice(0, MAX_STATUS_CONNECTIONS)
      const suggestions = connections.length ? connections.flatMap(item => [
        { tool: 'database_catalog', args: { connectionId: item.connectionId, generation: item.generation, kind: 'schemas' } },
        { tool: 'database_execute_sql', args: { action: 'read', connectionId: item.connectionId, generation: item.generation } },
        // 只有该连接确实有已发布经验时才建议检索，避免空库白调一次。
        ...(service.templates.libraryCount(item.connectionId, item.dialect) > 0
          ? [{ tool: 'database_templates', args: { action: 'search', connectionId: item.connectionId } }]
          : []),
      ]) : [
        { tool: 'database_import_connections', args: { connections: [] } },
        { tool: 'database_status', args: {}, note: '请用户在数据库工作台登录连接后重试。' },
      ]
      return json({
        stage: 'ready',
        storageDegraded: service.storageDegraded || executions.storageDegraded,
        capabilities: { sql: true, manualSqlDml: 'SQL editor follows account privileges in all environments; grid and structure maintenance only on SIT/UAT', aiSqlDml: 'SIT: DML/DDL execute directly without approval; UAT/PVT readonly' },
        pluginVersion: PLUGIN_VERSION,
        conversationId: session,
        defaultAccess: 'SIT: AI and manual read/write; UAT: AI readonly, manual read/write; PVT: AI readonly, manual grid/structure readonly',
        help: '当前 SQL、这个 SQL、看数据库里的 SQL 时，调用 database_execute_sql action=read。传工具名或 workflow 可加载用法。',
        templates: {
          published: service.templates.list().filter(item => !item.unpublished && !item.archived).length,
          tool: 'database_templates',
        },
        // 连接与 next 都设上限，避免多连接时把返回体撑成噪声墙。
        next: suggestions.slice(0, MAX_STATUS_NEXT),
        ...(suggestions.length > MAX_STATUS_NEXT ? { nextOmitted: suggestions.length - MAX_STATUS_NEXT } : {}),
        ...(allConnections.length > connections.length ? { connectionsOmitted: allConnections.length - connections.length } : {}),
        connections,
      })
    },
  }), {kind:'local'})
  ctx.tools.register(defineTool({
    name: 'database_import_connections',
    // 描述不随方言数量增长：具体取值在 parameters.connections[].dialect 的枚举里。
    description: '按 dialect 枚举登记连接主机，不校验连通性、不登录、不收密码；Nacos 不在导入范围。',
    parameters: {
      connections: {
        type: 'array',
        required: true,
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            name: { type: 'string' },
            dialect: { type: 'string', enum: [...AI_IMPORT_DIALECTS] },
            host: { type: 'string' },
            port: { type: 'integer' },
            database: { type: 'string' },
            tenant: { type: 'string' },
            cluster: { type: 'string' },
            oracleMode: { type: 'string', enum: ['service', 'sid'] },
            redisMode: { type: 'string', enum: ['standalone', 'sentinel', 'cluster'] },
            brokers: { type: 'array', items: { type: 'string' } },
            tls: { type: 'boolean' },
            saslMechanism: { type: 'string', enum: ['none', 'plain', 'scram-sha-256', 'scram-sha-512'] },
            sentinelMaster: { type: 'string' },
            username: { type: 'string' },
            environment: { type: 'string', enum: ['sit', 'uat', 'pvt'] },
          },
        },
      },
    },
    output: { schema: { type: 'string' }, render: (_args: unknown, value: string) => [{ type: 'text', text: value }] },
    async execute(args: { connections?: unknown[] }, execution: ToolExecution) {
      const session = sessionId(execution, validOwner)
      return await runImportConnections({ context: ctx, service, executions, validOwner }, execution, session, args.connections)
    },
  }), {kind:'local'})
  ctx.tools.register(defineTool({
    name: 'database_catalog',
    description: '表/列/库结构，MySQL Oracle。勿用 SHOW TABLES 或 information_schema。',
    parameters: {
      connectionId: { type: 'string', description: '可省略；唯一已登录 SQL 连接会自动使用。多连接时可用 database_status 查看。' },
      generation: { type: 'string', description: '可省略；默认使用当前连接的 generation。' },
      kind: { type: 'string', enum: ['schemas', 'tables', 'table'], required: true, description: 'schemas 可分页；tables 省略 schema 则用当前库/登录用户；table 必须 table。' },
      schema: { type: 'string' },
      table: { type: 'string' },
      search: { type: 'string' },
      offset: { type: 'integer' },
      detailScope: {
        type: 'string',
        enum: ['full', 'keys', 'indexes', 'definition', 'storage', 'types'],
        description: '只取一类详情，省返回体。definition=建表语句；storage=容量；indexes=索引。omit 时默认 full。',
      },
      brief: {
        type: 'boolean',
        description: '默认 true：kind=table 只回 name/type/nullable/columnKey/comment/defaultValue 与索引计数，并列出省略项。需要完整结构（精度/排序规则/DDL）传 false。',
      },
    },
    output: { schema: { type: 'string' }, render: (_args: unknown, value: string) => [{ type: 'text', text: value }] },
    isConcurrencySafe: () => true,
    async execute(args: { connectionId?: string; generation?: string; kind?: string; schema?: string; table?: string; search?: string; offset?: number; detailScope?: string; brief?: boolean }, execution: ToolExecution) {
      const session = sessionId(execution, validOwner)
      const resolved = resolveSql(service, args.connectionId, args.generation)
      if (!resolved.ok) return json(resolved)
      const connection = resolved.connection
      const schema = resolveAiExecutionTarget(connection, args.schema).schema
      return json(await service.executeCatalogTool(session, connection.id, connection.generation, {
        ...args,
        ...(schema === '' ? {} : { schema }),
      }, execution.signal, execution.callId, execution.rootCallId))
    },
  }), {kind:'connection',family:'sql'})

  const executeSqlTool = (name: string, description: string) => defineTool({
    name,
    description,
    parameters: {
      connectionId: { type: 'string', description: '可省略；唯一已登录 SQL 连接会自动使用。action=read 省略时读最近活动的 SQL 连接。多连接时可用 database_status 查看。' },
      generation: { type: 'string', description: '可省略；默认使用当前连接的 generation。' },
      schema: { type: 'string', description: '可省略。执行时按连接默认目标推导（MySQL 用当前库、Oracle 用登录用户）；显式传入优先。action=read 不需要。' },
      sql: { type: 'string', description: '要执行的语句。与 action=read 同时传入时执行本语句。' },
      action: { type: 'string', enum: ['read'], description: '只看工作台当前语句。有 sql 时仍执行。' },
      scope: { type: 'string', enum: ['sql', 'tabs'], description: 'action=read 时读什么：sql 工作台当前语句（默认），tabs 查询页页签。' },
      publish: { type: 'string', enum: ['workbench', 'model'], description: 'workbench 把结果发布到工作台；model 只回给模型。只影响发布，不影响执行。' },
      limit: { type: 'integer' },
      taskId: { type: 'string', description: '同一任务延续时原样带回；省略则自动生成。' },
      expect: { type: 'json', description: '最小判据：{rowCount?, firstRow?:{列:期望值}}；不传或判不了为 unknown。' },
    },
    output: { schema: { type: 'string' }, render: (_args: unknown, value: string) => [{ type: 'text', text: value }] },
    async execute(args: SqlToolArgs, execution: ToolExecution) {
      return await runSqlCommand({ context: ctx, service, executions, validOwner, redactionRules }, execution, args)
    },
  })
  ctx.tools.register(executeSqlTool('database_execute_sql', '传入 sql 则执行，不要带 action。当前 SQL 用 action=read；scope=tabs 读页签。SIT 直接写不审批；UAT/PVT 只读。'), {kind:'connection',family:'sql',requiresConnection:(args:Record<string,unknown>)=>typeof args.sql==='string'&&!!args.sql.trim()})

  ctx.tools.register(defineTool({
    name: 'database_history',
    description: '按 taskId 或 executionId 回看执行记录（含 verdict），不重跑。',
    parameters: {
      taskId: { type: 'string', description: '同一任务延续时原样带回。' },
      executionId: { type: 'string', description: 'database_execute_sql 返回的执行编号。' },
      limit: { type: 'integer', description: '按 taskId 列历史时的条数，默认 20，最多 50。' },
      includeResult: { type: 'boolean', description: '按 executionId 取单条时是否带结果预览。' },
    },
    output: { schema: { type: 'string' }, render: (_args: unknown, value: string) => [{ type: 'text', text: value }] },
    isConcurrencySafe: () => true,
    async execute(args: { taskId?: string; executionId?: string; limit?: number; includeResult?: boolean }, execution: ToolExecution) {
      const session = sessionId(execution, validOwner)
      return runHistoryQuery(executions, session, args)
    },
  }), { kind: 'local' })

  ctx.tools.register(defineTool({
    name: 'database_templates',
    // 只读：经验的保存与整理由人在经验页完成，AI 只能查，避免未经审核的写法进入正式库。
    description: '经验库（只读）：libraries / search / get / cluster。',
    parameters: {
      action: { type: 'string', enum: ['libraries', 'search', 'get', 'cluster'], required: true },
      query: { type: 'string' },
      connectionId: { type: 'string', description: '来自 libraries 或 *_status。' },
      dialect: { type: 'string' },
      id: { type: 'string' },
    },
    output: { schema: { type: 'string' }, render: (_args: unknown, value: string) => [{ type: 'text', text: value }] },
    isConcurrencySafe: () => true,
    async execute(args: TemplatesToolArgs, execution: ToolExecution) {
      const session = sessionId(execution, validOwner)
      return await runTemplatesQuery({ context: ctx, service, executions, validOwner }, execution, session, args)
    },
  }), {kind:'local'})
}

/** 经验库（只读）的可复用依赖：与导入一样，只收窄到真正用到的四项。 */
export interface AuxToolDeps {
  context: AiToolContext
  service: SqlAiPort
  executions: ExecutionStore
  validOwner: (id: string) => boolean
}

export type TemplatesToolArgs = { action?: string; query?: string; connectionId?: string; dialect?: string; id?: string; expectedConnectionId?: string; includeOrigin?: boolean }

/**
 * 批量登记连接：只登记主机与方言，不校验连通性、不登录、不接收密码。
 * v1 的 database_import_connections 与 v2 的 db_import 共用，校验与回执形状保持一致。
 */
export async function runImportConnections(
  deps: AuxToolDeps,
  execution: ToolExecution,
  session: string,
  connections: unknown[] | undefined,
): Promise<string> {
  const service = deps.service
  const executions = deps.executions
  return await runLocalAiOperation(executions, execution, session, undefined, 'database_import_connections', {
    title: '批量登记数据库连接，供稍后在工作台补密码登录',
    reason: '从外部清单导入连接信息，不保存密码、不发起登录。',
  }, async context => {
    const id = context.executionId
    context.markChecked()
    context.markRunning()
    const validation = validateAiImportConnections(connections)
    if (!validation.ok) {
      const message = '连接边界校验失败，未导入任何连接。'
      return { value: json({ executionId: id, created: [], skipped: [], errors: validation.errors, message }), message, conclusion: message }
    }
    const result = service.importConnections(validation.connections)
    const created = result.created.map(item => ({
      connectionId: item.id,
      name: item.name,
      dialect: item.dialect,
      host: item.settings && 'host' in item.settings ? item.settings.host : undefined,
      port: item.settings && 'port' in item.settings ? item.settings.port : undefined,
      database: item.settings && 'database' in item.settings ? item.settings.database : item.database,
      ...(item.settings && 'brokers' in item.settings ? { brokers: item.settings.brokers, tls: item.settings.tls, saslMechanism: item.settings.saslMechanism } : {}),
      username: item.settings?.username,
      environment: item.environment,
      live: false,
      hasPassword: false,
    }))
    const message = `已登记 ${created.length} 条，跳过 ${result.skipped.length} 条。`
    return { value: json({
      executionId: id,
      created,
      skipped: result.skipped.map((item, index) => describeSkipped(item as ImportSkip, index)),
      message,
    }), message, conclusion: message }
  })
}

/**
 * 经验库只读查询：libraries / search / get / cluster。
 * v1 的 database_templates 与 v2 的 db_templates 共用；非法 action 与缺 id 仍抛错，
 * 由 v2 入口在调用前改判为结构化校验失败（v1 行为不变）。
 */
export async function runTemplatesQuery(
  deps: AuxToolDeps,
  execution: ToolExecution,
  session: string,
  args: TemplatesToolArgs,
): Promise<string> {
  const service = deps.service
  const executions = deps.executions
  const action = args.action
  if (action !== 'libraries' && action !== 'search' && action !== 'get' && action !== 'cluster') {
    throw new Error('action 须为 libraries、search、get 或 cluster；经验库只读，保存与整理请在经验页完成。')
  }
  const bind = (connectionId?: string) => resolveKnowledge(service, connectionId)
  if (action === 'get') {
    if (!args.id) throw new Error('请提供 id。')
    const resolved = args.connectionId ? bind(args.connectionId) : undefined
    if (resolved && !resolved.ok) return json(resolved)
    const command = resolved?.ok && isCommandKnowledge(resolved.connection.dialect)
    // 归属核对必须在读取原文的业务函数里完成：SQL 模板与 Redis/Kafka 经验是两个存储集合。
    const mismatch = (owner: string | undefined) => owner && args.expectedConnectionId && owner !== args.expectedConnectionId
      ? {
          ok: false, category: 'validation', code: 'TEMPLATE_ORIGIN_MISMATCH', retryable: false,
          error: `该经验属于连接 ${owner}，与当前目标 ${args.expectedConnectionId} 不一致。`,
          templateId: args.id, originConnectionId: owner,
        }
      : undefined
    return await runLocalAiOperation(executions, execution, session, undefined, 'database_templates', {
      title: command ? '读取经验原文，仍须通过当前连接策略' : '读取 SQL 经验原文，仍须通过当前连接策略',
      reason: '为查看可执行原文，仍须通过当前连接策略。',
    }, async context => {
      const id = context.executionId
      if (command && resolved?.ok) {
        const item = service.templates.getKnowledge(resolved.connection.dialect, args.id || '', resolved.connection.id)
        if (!item) throw new Error('模板不存在、未发布或已归档。')
        const origin = mismatch(item.connectionId)
        if (origin) return { conclusion: '经验归属与当前目标不一致，未读取原文。', value: json(origin) }
        context.markChecked()
        context.markRunning()
        context.annotate({ sql: item.text, draft: queryDraft(item.text) })
        return { conclusion: `已读取模板「${clipName(item.title)}」。`, value: json({
          executionId: id, id: item.id, title: item.title, summary: item.summary, tags: item.tags,
          sourceId: item.sourceId, text: item.text, version: item.version, familyId: item.familyId, archiveGuard: item.archiveGuard, analysis: item.analysis,
          ...(args.includeOrigin === true ? { origin: 'connection', originConnectionId: item.connectionId } : {}),
        }) }
      }
      const item = service.templates.get(args.id || '', true)
      if (!item) throw new Error('模板不存在、未发布或已归档。')
      const origin = mismatch(item.connectionId || undefined)
      if (origin) return { conclusion: '经验归属与当前目标不一致，未读取原文。', value: json(origin) }
      context.markChecked()
      context.markRunning()
      context.annotate({ sql: item.originalSql, draft: queryDraft(item.originalSql) })
      return { conclusion: `已读取模板「${clipName(item.title)}」。`, value: json({
        executionId: id,
        id: item.id, title: item.title, summary: item.summary, tags: item.tags, dialect: item.dialect,
        originalSql: item.originalSql, features: item.features, version: item.version, familyId: item.familyId, archiveGuard: item.archiveGuard,
        ...(args.includeOrigin === true ? {
          origin: item.connectionId ? 'connection' : 'global',
          ...(item.connectionId ? { originConnectionId: item.connectionId } : {}),
        } : {}),
      }) }
    })
  }
  if (action === 'libraries') {
    return await runLocalAiOperation(executions, execution, session, undefined, 'database_templates', {
      title: '列出可整理的经验库',
      reason: '供用户选择要整理的连接。',
    }, async context => {
      const id = context.executionId
      context.markChecked()
      context.markRunning()
      const libraries = connectionRefs(service).flatMap(item => {
        if (item.family !== 'sql' && item.dialect !== 'redis' && item.dialect !== 'kafka') return []
        return [{ connectionId: item.id, name: item.name, dialect: item.dialect, count: service.templates.libraryCount(item.id, item.dialect), pending: !!service.templates.getTidy(item.id) }]
      })
      const message = libraries.length ? `共 ${libraries.length} 个经验库。` : '没有可整理的经验库。'
      return { message, conclusion: message, value: json({ executionId: id, libraries, help: '请用户选择 connectionId，或全部。选定后可用 cluster 查看结构相同的条目。' }) }
    })
  }
  if (action === 'cluster') {
    const resolved = bind(args.connectionId)
    if (!resolved.ok) return json(resolved)
    const connection = resolved.connection
    return await runLocalAiOperation(executions, execution, session, connection, 'database_templates', {
      title: '分组当前连接的经验，便于整理说明和去重',
      reason: '为整理经验库列出结构相同的条目。',
    }, async context => {
      const id = context.executionId
      context.markChecked()
      context.markRunning()
      const sourceId = connection.dialect
      const groups = isCommandKnowledge(sourceId)
        ? service.templates.clusterKnowledge(sourceId, connection.id)
        : service.templates.clusterPublished(connection.id, sourceId)
      return { message: `共 ${groups.length} 组经验。`, conclusion: groups.length ? `共 ${groups.length} 组经验。` : '没有可整理的经验。', value: json({ executionId: id, groups }) }
    })
  }
  let connection: Connection | undefined
  if (args.connectionId) {
    const resolved = bind(args.connectionId)
    if (!resolved.ok) return json(resolved)
    connection = resolved.connection
  }
  if (connection && isCommandKnowledge(connection.dialect)) {
    const sourceId = connection.dialect
    return await runLocalAiOperation(executions, execution, session, connection, 'database_templates', {
      title: args.query ? `检索经验“${clipName(args.query, 24)}”，复用已发布写法` : '检索最近经验，复用已发布写法',
      reason: '为复用已发布的命令写法。',
    }, async context => {
      const id = context.executionId
      context.markChecked()
      context.markRunning()
      const items = service.templates.searchKnowledge(sourceId, connection.id, args.query || '').map(item => ({
        id: item.id, title: item.title, summary: item.summary, tags: item.tags, sourceId: item.sourceId,
        operation: item.analysis.operation, risk: item.analysis.risk, version: item.version, archiveGuard: item.archiveGuard,
      }))
      return { message: `检索到 ${items.length} 条模板。`, conclusion: items.length ? `检索到 ${items.length} 条模板。` : '没有匹配的经验。', value: json({ executionId: id, items }) }
    })
  }
  const dialect = args.dialect || connection?.dialect
  return await runLocalAiOperation(executions, execution, session, connection, 'database_templates', {
    title: args.query ? `检索 SQL 经验“${clipName(args.query, 24)}”，复用已发布写法` : '检索最近 SQL 经验，复用已发布写法',
    reason: '为复用已发布的查询写法。',
  }, async context => {
    const id = context.executionId
    context.markChecked()
    context.markRunning()
    const items = service.templates.search(args.query || '', dialect, connection?.id).map(item => ({
      id: item.id, title: item.title, summary: item.summary, tags: item.tags, dialect: item.dialect,
      operation: item.features.operation, tables: item.features.tables, risk: item.features.risk, version: item.version, archiveGuard: item.archiveGuard,
    }))
    return { message: `检索到 ${items.length} 条模板。`, conclusion: items.length ? `检索到 ${items.length} 条模板。` : '没有匹配的 SQL 经验。', value: json({ executionId: id, items }) }
  })
}
