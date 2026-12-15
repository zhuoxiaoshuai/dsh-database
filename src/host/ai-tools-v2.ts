import { defineTool } from '@deepseek-ai/dsh-tools'
import type { AiToolContext } from './ai-tool-registration.ts'
import type { SqlAiPort } from './ai-service-ports.ts'
import type { ExecutionStore } from './execution-store.ts'
import type { ConnectionRef } from './connection-view.ts'
import type { RedactionRule } from './ai-redaction.ts'
import { toolOwner, type ToolExecution } from './ai-tool-context.ts'
import { readEditorCurrent, readEditorTabs, resolveAiExecutionTarget, runHistoryQuery, runImportConnections, runSqlCommand, runTemplatesQuery, AI_IMPORT_DIALECTS, type AuxToolDeps, type SqlCommandDeps, type TemplatesToolArgs } from './ai-tools.ts'
import { dialectCapabilities } from '../shared/dialect-capabilities.ts'
import { pageOrderTail, quoteIdentifier, type Connection, type Dialect } from '../shared/workbench.ts'
import { DEFAULT_QUERY_PAGE_SIZE, DEFAULT_QUERY_ROW_LIMIT, SQL_CATALOG_MAX_OFFSET } from '../shared/limits.ts'
import { canAiWrite } from '../shared/connection-permission.ts'
import { sqlTextWrites } from '../shared/sql-text.ts'
import { assertDataExpectShape } from '../shared/expect.ts'
import { isRedisReadOnlyCommand } from './redis-policy.ts'
import { buildAttempt } from './attempt.ts'
import { registerV2DedicatedTools } from './ai-tools-v2-dedicated.ts'
import {
  describeSourceObject,
  executeSourceCommand,
  listSourceObjects,
  precheckSourceArgs,
  readSourceObject,
  sourceFamilyOf,
  V2_SOURCE_KINDS,
  type SourceCall,
  type SourceV2Ports,
  type V2SourceKind,
  type V2SourceTool,
} from './ai-tools-v2-sources.ts'
import {
  ensureV2TargetLive,
  readV2Environment,
  readV2Family,
  readV2Text,
  rejectV2Args,
  attachAiTarget,
  resolveV2Target,
  v2Failure,
  v2Candidate,
  v2TargetMeta,
  type V2Family,
  type V2TargetOutcome,
} from './ai-v2-target.ts'

// 构建时由 build.mjs 从 package.json 注入；源码直跑（测试）时回落 'dev'
declare const __PLUGIN_VERSION__: string
const PLUGIN_VERSION = typeof __PLUGIN_VERSION__ === 'string' ? __PLUGIN_VERSION__ : 'dev'

/**
 * v2 候选工具（A1 目标与契约 + A2 跨源接入）。
 *
 * 只在测试装配入口注册，生产注册仍走 v1，切换在 A4 单独进行。
 * 路由标记为 `local`：目标判定（含按名称选目标、离线按需登录）必须一次完成，
 * 交给 connection 路由会先按家族默认目标登录一次，与「多候选不猜」冲突。
 */

/** 本批注册的公共入口（九个）：四个高频入口 + status/editor/history + templates/import。 */
export const V2_TOOL_NAMES = ['db_status', 'db_list', 'db_describe', 'db_read', 'db_execute', 'db_editor', 'db_history', 'db_templates', 'db_import'] as const

/** 六个专属入口保留原名与连接路由：公共入口不承担 Kafka/Nacos 的写动作。 */
export const V2_DEDICATED_TOOLS = ['kafka_scan', 'kafka_produce', 'kafka_tombstone', 'kafka_create_topic', 'kafka_set_group_offsets', 'nacos_config_write'] as const

/** 能力声明由注册清单派生，避免另维护一份「工具名 → 能力」的影子表。 */
export const V2_CAPABILITY = {
  families: ['sql', 'redis', 'kafka', 'nacos'],
  tools: [...V2_TOOL_NAMES],
  dedicated: [...V2_DEDICATED_TOOLS],
  kinds: {
    db_list: ['schema', 'table', ...V2_SOURCE_KINDS.list],
    db_describe: ['table', ...V2_SOURCE_KINDS.describe],
    db_read: ['table', ...V2_SOURCE_KINDS.read],
    db_execute: ['command', ...V2_SOURCE_KINDS.execute],
    db_editor: ['current', 'tabs'],
    db_templates: ['libraries', 'search', 'get', 'cluster'],
  },
  pending: 'A3 工作集（targets/describeTarget/prepare）与 A4 正式切换尚未接入；候选注册面已含九个公共入口与六个专属入口。',
}

const V2_GUIDES: Record<string, string> = {
  workflow: '先说目标再说对象：不确定有哪些连接或目标是否在线就调 db_status；对象模糊用 db_list，已知对象看属性用 db_describe，读内容用 db_read，写 SQL、复杂统计或明确 Redis 命令用 db_execute，回看记录用 db_history。目标省略时只有范围内唯一在线连接才会自动选中，多候选会返回 AMBIGUOUS_TARGET。',
  db_status: '列出可选目标与能力：可按 target/environment/family 过滤，topic 取单项用法。不查业务数据，也不登录离线连接。',
  db_list: 'kind=schema/table 针对 SQL；key 用 SCAN 列 Redis Key（空页也可能有非零游标）；topic/group 分页列 Kafka 名称；namespace/config/config_version/service 列 Nacos 资源。search 的语义随来源：SQL 按名称、Redis 是模式、Kafka 是名称搜索。',
  db_describe: 'SQL 用 kind=table + name 看结构（detail=full/definition/indexes/storage/keys/types）。Kafka 用 kind=topic 看分区与水位（detail=config/time_offsets，后者必带 timestamp），kind=group 看状态或积压（detail=lag 必带 topic）。Nacos 用 kind=config 看监听者、kind=service 看服务与实例分页。',
  db_read: 'SQL 用 kind=table + name 读前 N 行（columns 按元数据精确匹配、orderBy 只一项、limit≤500）。Redis 用 kind=key 读类型、TTL 和分页值。Kafka 用 kind=topic + partition/from（OFFSET 时 offset 传字符串）。Nacos 用 kind=config 读配置，kind=config_version 带 historyId 读历史版本。',
  db_execute: 'command 必填。SQL 可多语句（顺序执行、首错停止），schema 可省略：MySQL 用当前库、Oracle 用登录用户；publish=model 只回模型、workbench 发布到工作台；expect 提供最小判据。kind=redis 表示明确 Redis 命令（仅 SIT、受只读锁与审批约束）。Kafka 写操作与 Nacos 写配置仍走各自的专属工具。',
  db_editor: 'scope=current 读当前 SQL，scope=tabs 读查询页页签。只读工作台文本：不执行、不登录、不覆盖文档。',
  db_history: '按 executionId 或 taskId 回看执行记录（含 verdict），不重跑；limit 默认 20、最多 50。',
  db_templates: '经验库只读：libraries 列可整理的经验库；search 按 query/dialect 检索已发布写法；get 用 id 读原文（命令类经验按目标区分方言）；cluster 按目标连接分组成交条目。保存与整理请用户在经验页完成。',
  db_import: '按 connections 数组登记连接主机（dialect 白名单、单次 ≤50、不接收密码、不登录）。只登记，连通性由用户在工作台补密码后验证。',
}

function lookupV2Guide(topic: unknown): { topic: string; guide: string } | undefined {
  if (typeof topic !== 'string' || !topic.trim()) return undefined
  const key = topic.trim()
  const guide = V2_GUIDES[key]
  return guide ? { topic: key, guide } : undefined
}

const json = (value: unknown) => JSON.stringify(value)

type CatalogReceipt = Record<string, unknown> & { columns?: unknown; next?: unknown }

/** 每种目标工具可保留的字段：照抄不会因为多余/缺失字段被拒。 */
const NEXT_ARG_FIELDS: Record<string, readonly string[]> = {
  db_status: ['target', 'environment', 'family', 'topic'],
  'db_list/schema': ['connectionId', 'generation', 'target', 'environment', 'kind', 'offset', 'refresh'],
  'db_list/table': ['connectionId', 'generation', 'target', 'environment', 'kind', 'schema', 'search', 'offset', 'refresh'],
  db_describe: ['connectionId', 'generation', 'target', 'environment', 'kind', 'name', 'schema', 'detail', 'refresh'],
  db_history: ['executionId', 'taskId', 'limit', 'includeResult'],
  db_execute: ['connectionId', 'generation', 'target', 'environment', 'kind', 'command', 'schema', 'publish', 'limit', 'taskId', 'expect'],
  db_templates: ['action', 'target', 'connectionId', 'generation', 'environment', 'query', 'id', 'dialect'],
  db_import: ['connections'],
}

function pickArgs(args: Record<string, unknown>, allowed: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(args).filter(([key, value]) => allowed.includes(key) && value !== undefined))
}

/** 每个 action 允许的参数：多余的直接拒绝，避免拼错字段被静默忽略。 */
const TEMPLATE_ACTION_ARGS: Record<string, readonly string[]> = {
  libraries: ['action'],
  search: ['action', 'target', 'connectionId', 'generation', 'environment', 'query', 'dialect'],
  get: ['action', 'target', 'connectionId', 'generation', 'environment', 'id'],
  cluster: ['action', 'target', 'connectionId', 'generation', 'environment'],
}

/** 文字里的 v1 工具名与参数名必须一起换掉，否则 next 是 v2 而提示还在要求 v1。 */
function rewriteV2Text(record: Record<string, unknown>, catalogTool: string): Record<string, unknown> {
  const map = (text: string) => text
    .replace(/database_catalog kind=tables/g, 'db_list kind=table')
    .replace(/database_catalog kind=schemas/g, 'db_list kind=schema')
    .replace(/database_catalog kind=table/g, 'db_describe kind=table')
    .replace(/database_catalog/g, catalogTool)
    .replace(/database_execute_sql/g, 'db_execute')
    .replace(/database_status/g, 'db_status')
    .replace(/database_history/g, 'db_history')
    .replace(/database_templates/g, 'db_templates')
    .replace(/database_import_connections/g, 'db_import')
    .replace(/kind=tables/g, 'kind=table')
    .replace(/kind=schemas/g, 'kind=schema')
  for (const key of ['error', 'message', 'help', 'guidance', 'note']) {
    if (typeof record[key] === 'string') record[key] = map(record[key] as string)
  }
  return record
}

/**
 * 把 v1 建议换成 v2 入口与字段名，避免照抄后落到不存在的工具或无效参数。
 * 只映射本批已注册的入口；经验库/导入等仍是 v1 名称，保持原样。
 */
function rewriteV2Next(record: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(record.next)) return record
  let catalogTool = 'db_list'
  record.next = (record.next as Record<string, unknown>[]).map(entry => {
    if (!entry || typeof entry !== 'object') return entry
    const args = entry.args && typeof entry.args === 'object' ? { ...entry.args as Record<string, unknown> } : {}
    if (entry.tool === 'database_catalog') {
      const kind = typeof args.kind === 'string' ? args.kind : 'table'
      const table = typeof args.table === 'string' ? args.table : undefined
      // v1 目录详情用 detailScope/brief，v2 统一叫 detail；漏转会让照抄的建议被参数校验拒绝。
      const detail = typeof args.detailScope === 'string'
        ? args.detailScope
        : args.brief === false ? 'full' : undefined
      if (kind === 'table') {
        catalogTool = 'db_describe'
        return {
          ...entry,
          tool: 'db_describe',
          args: pickArgs({ ...args, kind: 'table', ...(table ? { name: table } : {}), ...(detail ? { detail } : {}) }, NEXT_ARG_FIELDS.db_describe),
          note: detail ? '需要 DDL 细节时再取；完整列字段用 detail=full。' : entry.note,
        }
      }
      const listKind = kind === 'schemas' ? 'schema' : 'table'
      return {
        ...entry,
        tool: 'db_list',
        args: pickArgs({ ...args, kind: listKind }, NEXT_ARG_FIELDS[`db_list/${listKind}`]),
      }
    }
    if (entry.tool === 'database_execute_sql') {
      const sql = typeof args.sql === 'string' ? args.sql : undefined
      return {
        ...entry,
        tool: 'db_execute',
        args: pickArgs({ ...args, ...(sql ? { command: sql } : {}) }, NEXT_ARG_FIELDS.db_execute),
      }
    }
    if (entry.tool === 'database_history') {
      return { ...entry, tool: 'db_history', args: pickArgs(args, NEXT_ARG_FIELDS.db_history) }
    }
    if (entry.tool === 'database_status') {
      // db_status 只认 target：把连接 id 映射到 target，不塞它不接受的 connectionId。
      const target = typeof args.connectionId === 'string' ? args.connectionId
        : typeof args.target === 'string' ? args.target : undefined
      return { ...entry, tool: 'db_status', args: pickArgs({ ...args, ...(target ? { target } : {}) }, NEXT_ARG_FIELDS.db_status) }
    }
    return entry
  })
  return rewriteV2Text(record, catalogTool)
}

function decorateCatalog(record: CatalogReceipt, extra: Record<string, unknown>): Record<string, unknown> {
  return { ...rewriteV2Next(record), ...extra }
}

/**
 * 回执里的 next 必须钉住**已解析**的目标。
 *
 * local 路由不会把解析结果写回外层 args，统一回执层拿到的仍是模型原始参数；
 * 这里显式补齐 connectionId/generation，否则连接状态变化后照抄建议会落到别的连接。
 */
function pinReceipt(record: Record<string, unknown>, connection: ConnectionRef): Record<string, unknown> {
  record.target = v2TargetMeta(connection)
  if (Array.isArray(record.next)) {
    record.next = (record.next as Record<string, unknown>[]).map(entry => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry
      const tool = typeof entry.tool === 'string' ? entry.tool : ''
      const args = entry.args && typeof entry.args === 'object' && !Array.isArray(entry.args)
        ? { ...(entry.args as Record<string, unknown>) }
        : {}
      // 每个工具的目标参数契约不同：db_status 只认 target，db_history 只认执行记录标识。
      if (tool === 'db_status') {
        if (args.target === undefined) args.target = connection.id
      } else if (tool === 'db_history') {
        // 执行记录本身带连接归属；补 connectionId 反而会被参数校验拒绝。
      } else if (tool.startsWith('db_')) {
        if (args.connectionId === undefined) args.connectionId = connection.id
        if (args.generation === undefined && connection.generation) args.generation = connection.generation
      }
      return { ...entry, args }
    })
  }
  return record
}

/**
 * 读表 SQL：只拼标识符、单项排序和行数上限，不接收任何原始表达式。
 * 列名来自元数据（由调用方先精确匹配），这里只负责按方言引用与分页。
 */
function buildTableReadSql(input: {
  dialect: Dialect
  schema: string
  database: string
  table: string
  columns: readonly string[]
  order?: { column: string; direction: 'ASC' | 'DESC' }
  limit: number
}): string {
  const caps = dialectCapabilities(input.dialect)
  const quote = (name: string) => quoteIdentifier(input.dialect, name)
  const owner = input.schema || input.database
  const projection = input.columns.length ? input.columns.map(quote).join(', ') : '*'
  const order = input.order ? `\nORDER BY ${quote(input.order.column)} ${input.order.direction}` : ''
  // 不剥掉 OFFSET 0：SQL Server 的 FETCH NEXT 必须依附 OFFSET 子句，剥掉会生成非法语句。
  const limit = `\n${caps.pageClause(input.limit, 0)}`
  return `SELECT ${projection}\nFROM ${quote(owner)}.${quote(input.table)}${order}${pageOrderTail(caps, !!input.order)}${limit};`
}

type ColumnMatch = { ok: true; name: string } | { ok: false; ambiguous?: string[] }

/** 列名按元数据精确匹配：先区分大小写全等，再退回唯一的大小写不敏感命中。 */
function matchColumn(requested: string, available: readonly string[]): ColumnMatch {
  const exact = available.filter(name => name === requested)
  if (exact.length === 1) return { ok: true, name: exact[0] }
  if (exact.length > 1) return { ok: false, ambiguous: exact }
  const folded = available.filter(name => name.toLowerCase() === requested.toLowerCase())
  if (folded.length === 1) return { ok: true, name: folded[0] }
  if (folded.length > 1) return { ok: false, ambiguous: folded }
  return { ok: false }
}

function readColumns(value: unknown): { ok: true; value: string[] } | { ok: false; receipt: Record<string, unknown> } {
  if (value === undefined || value === null) return { ok: true, value: [] }
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string' || !item.trim())) {
    return { ok: false, receipt: v2Failure('INVALID_ARGUMENTS', 'validation', 'columns 须为非空字符串数组。') }
  }
  const columns = (value as string[]).map(item => item.trim())
  if (new Set(columns.map(item => item.toLowerCase())).size !== columns.length) {
    return { ok: false, receipt: v2Failure('INVALID_ARGUMENTS', 'validation', 'columns 里有重复列。', { columns }) }
  }
  return { ok: true, value: columns }
}

type ReadOrder = { column: string; direction: 'ASC' | 'DESC' }

function readOrderBy(value: unknown): { ok: true; value?: ReadOrder } | { ok: false; receipt: Record<string, unknown> } {
  if (value === undefined || value === null) return { ok: true }
  if (!Array.isArray(value) || value.length === 0 || value.length > 1) {
    return { ok: false, receipt: v2Failure('INVALID_ARGUMENTS', 'validation', 'orderBy 只接受一项 {column,direction}。') }
  }
  const entry = value[0]
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    return { ok: false, receipt: v2Failure('INVALID_ARGUMENTS', 'validation', 'orderBy 须为 {column,direction} 对象。') }
  }
  const record = entry as Record<string, unknown>
  const unknownKeys = Object.keys(record).filter(key => key !== 'column' && key !== 'direction')
  if (unknownKeys.length) {
    return { ok: false, receipt: v2Failure('INVALID_ARGUMENTS', 'validation', `orderBy 不接受字段：${unknownKeys.join('、')}。`, { accepted: ['column', 'direction'] }) }
  }
  if (typeof record.column !== 'string' || !record.column.trim()) {
    return { ok: false, receipt: v2Failure('MISSING_ARGUMENT', 'validation', 'orderBy 缺少 column。') }
  }
  const direction = typeof record.direction === 'string' ? record.direction.trim().toLowerCase() : ''
  if (direction !== 'asc' && direction !== 'desc') {
    return { ok: false, receipt: v2Failure('INVALID_ARGUMENTS', 'validation', 'orderBy.direction 须为 asc 或 desc。', { allowed: ['asc', 'desc'] }) }
  }
  return { ok: true, value: { column: record.column.trim(), direction: direction === 'asc' ? 'ASC' : 'DESC' } }
}

function readLimit(value: unknown): { ok: true; value: number } | { ok: false; receipt: Record<string, unknown> } {
  if (value === undefined || value === null) return { ok: true, value: Math.min(DEFAULT_QUERY_PAGE_SIZE, DEFAULT_QUERY_ROW_LIMIT) }
  if (!Number.isInteger(value) || (value as number) < 1) {
    return { ok: false, receipt: v2Failure('INVALID_ARGUMENTS', 'validation', 'limit 须为正整数。') }
  }
  if ((value as number) > DEFAULT_QUERY_ROW_LIMIT) {
    return { ok: false, receipt: v2Failure('INVALID_ARGUMENTS', 'validation', `limit 最大 ${DEFAULT_QUERY_ROW_LIMIT}。`, { limit: DEFAULT_QUERY_ROW_LIMIT }) }
  }
  return { ok: true, value: value as number }
}

function readOffset(value: unknown): { ok: true; value: number } | { ok: false; receipt: Record<string, unknown> } {
  if (value === undefined || value === null) return { ok: true, value: 0 }
  if (!Number.isInteger(value) || (value as number) < 0 || (value as number) > SQL_CATALOG_MAX_OFFSET) {
    return { ok: false, receipt: v2Failure('INVALID_ARGUMENTS', 'validation', `offset 须为 0 到 ${SQL_CATALOG_MAX_OFFSET} 之间的整数。`) }
  }
  return { ok: true, value: value as number }
}

export type SqlV2Service = SqlAiPort & { ensureAiConnection?(id: string, signal?: AbortSignal): Promise<unknown> }
export type V2Service = SqlV2Service & SourceV2Ports

/** 经验库覆盖 SQL、Redis、Kafka：Nacos 只有配置中心，没有经验库。 */
const KNOWLEDGE_FAMILIES = ['sql', 'redis', 'kafka'] as const
const isKnowledgeFamily = (family: string): boolean => (KNOWLEDGE_FAMILIES as readonly string[]).includes(family)

type KnowledgeTargetOutcome = { ok: true; connection?: ConnectionRef } | { ok: false; receipt: Record<string, unknown> }

/**
 * 经验库目标解析：与公共入口共用「一次判定」，但允许完全省略目标。
 *
 * - `required=false`（search/get）：省略目标表示全库检索，不自动选连接，也不登录。
 * - `required=true`（cluster）：省略时只有唯一在线知识库目标会自动选中，多候选返回 AMBIGUOUS_TARGET。
 */
export function resolveKnowledgeTarget(input: {
  refs: readonly ConnectionRef[]
  target?: unknown
  connectionId?: unknown
  generation?: unknown
  environment?: unknown
  required?: boolean
}): KnowledgeTargetOutcome {
  const target = readV2Text('target', input.target)
  if (!target.ok) return { ok: false, receipt: target.receipt }
  const connectionId = readV2Text('connectionId', input.connectionId)
  if (!connectionId.ok) return { ok: false, receipt: connectionId.receipt }
  const generation = readV2Text('generation', input.generation)
  if (!generation.ok) return { ok: false, receipt: generation.receipt }
  const environment = readV2Environment(input.environment)
  if (!environment.ok) return { ok: false, receipt: environment.receipt }

  const env = environment.value
  const declaredTarget = target.value
  const declaredId = connectionId.value
  const declaredGeneration = generation.value
  const scope = input.refs.filter(item => isKnowledgeFamily(item.family) && (env === undefined || item.environment === env))
  const notFound = (extra: Record<string, unknown>) => ({
    ok: false as const,
    receipt: v2Failure('TARGET_NOT_FOUND', 'validation', '没有匹配的经验库目标。', {
      searched: { families: [...KNOWLEDGE_FAMILIES], ...(env ? { environment: env } : {}), ...extra, targetCount: scope.length },
      available: scope.slice(0, 10).map(v2Candidate),
      ...(scope.length > 10 ? { availableOmitted: scope.length - 10 } : {}),
      help: '按 searched 核对 target/connectionId；Nacos 没有经验库，要放宽范围就去掉 environment 或先调 db_status。',
    }),
  })
  const conflict = (found: ConnectionRef, message: string) => ({
    ok: false as const,
    receipt: v2Failure('TARGET_CONFLICT', 'validation', message, { target: v2Candidate(found) }),
  })
  const stale = (only: ConnectionRef) => ({
    ok: false as const,
    receipt: v2Failure('CONNECTION_STALE', 'connection-changed', 'generation 已过期：连接可能已重连。', { target: v2Candidate(only) }),
  })

  if (declaredId !== undefined) {
    const found = input.refs.find(item => item.id === declaredId)
    if (!found) return notFound({ connectionId: declaredId })
    if (!isKnowledgeFamily(found.family)) return conflict(found, `连接「${found.name}」没有经验库。`)
    if (env !== undefined && found.environment !== env) {
      return conflict(found, `连接「${found.name}」的环境是 ${found.environment}，与 environment=${env} 冲突。`)
    }
    if (declaredTarget !== undefined && declaredTarget !== found.name && declaredTarget !== found.id) {
      return conflict(found, `target「${declaredTarget}」与 connectionId 指向不同目标。`)
    }
    if (declaredGeneration !== undefined && found.generation !== declaredGeneration) return stale(found)
    return { ok: true, connection: found }
  }

  if (declaredTarget !== undefined) {
    const all = input.refs.filter(item => item.name === declaredTarget || item.id === declaredTarget)
    const matches = scope.filter(item => item.name === declaredTarget || item.id === declaredTarget)
    if (matches.length === 0) {
      if (all.length > 0 && all.every(item => !isKnowledgeFamily(item.family))) {
        return conflict(all[0], `连接「${all[0].name}」没有经验库。`)
      }
      return notFound({ target: declaredTarget })
    }
    if (matches.length > 1) {
      return {
        ok: false,
        receipt: v2Failure('AMBIGUOUS_TARGET', 'validation', `target「${declaredTarget}」命中 ${matches.length} 个经验库目标。`, {
          candidateCount: matches.length,
          candidates: matches.slice(0, 10).map(v2Candidate),
          help: '把候选里的 connectionId 回填到 target 或 connectionId 后重试；不要按列表顺序猜。',
        }),
      }
    }
    const only = matches[0]
    if (declaredGeneration !== undefined && only.generation !== declaredGeneration) return stale(only)
    return { ok: true, connection: only }
  }

  if (declaredGeneration !== undefined) {
    return { ok: false, receipt: v2Failure('INVALID_ARGUMENTS', 'validation', 'generation 需与 connectionId 或 target 一起传。') }
  }
  if (!input.required) return { ok: true }
  if (scope.length === 0) return notFound({})
  const live = scope.filter(item => item.live && !!item.generation)
  const pool = live.length > 0 ? live : (scope.length === 1 ? scope : [])
  if (pool.length === 1) return { ok: true, connection: pool[0] }
  return {
    ok: false,
    receipt: v2Failure('AMBIGUOUS_TARGET', 'validation', live.length > 0
      ? `范围内有 ${live.length} 个在线经验库目标，无法确定用哪一个。`
      : `范围内有 ${scope.length} 个经验库目标，但都不在线。`, {
      candidateCount: (pool.length > 0 ? pool : scope).length,
      candidates: (pool.length > 0 ? pool : scope).slice(0, 10).map(v2Candidate),
      help: '把候选里的 connectionId 回填到 target 或 connectionId 后重试；不要按列表顺序猜。',
    }),
  }
}

/**
 * 注册 9 个公共入口与 6 个专属入口；生产注册仍由 `register.ts` 走 v1。
 *
 * 专属入口由 `ai-tools-v2-dedicated.ts` 独立定义，全部 local 路由。
 */
export function registerV2CandidateTools(
  ctx: AiToolContext,
  service: V2Service,
  executions: ExecutionStore,
  validOwner: (id: string) => boolean,
  redactionRules: () => RedactionRule[] = () => [],
): void {
  const deps: SqlCommandDeps = { context: ctx, service, executions, validOwner, redactionRules }
  const auxDeps: AuxToolDeps = { context: ctx, service, executions, validOwner }
  const refs = () => service.refs()

  /** 目标固定后的所有业务动作都经过这里：异常保留原始结构化字段并附加目标快照。 */
  const withV2Target = async <T>(connection: ConnectionRef, run: () => Promise<T>): Promise<T> => {
    try {
      return await run()
    } catch (error) {
      throw attachAiTarget(error, connection)
    }
  }

  /** 解析 + 按需登录；登录异常同样附带已选目标，避免失败回执丢失归属。 */
  const settleTarget = async (args: Record<string, unknown>, execution: ToolExecution, family: V2Family = 'sql'): Promise<V2TargetOutcome> => {
    const resolved = resolveV2Target({
      refs: refs(),
      family,
      target: args.target,
      connectionId: args.connectionId,
      generation: args.generation,
      environment: args.environment,
    })
    if (!resolved.ok) return resolved
    return await withV2Target(resolved.connection, () => ensureV2TargetLive({ service, refs, connection: resolved.connection, signal: execution.signal }))
  }

  /**
   * 跨源入口：先解析目标（不登录）→ 本地校验条件参数 → 才按需登录。
   * 缺参和互斥冲突不会因为目标离线而先触发一次连接。
   */
  const settleSource = async (
    args: Record<string, unknown>,
    execution: ToolExecution,
    session: string,
    tool: V2SourceTool,
    kind: V2SourceKind,
  ): Promise<{ ok: true; call: SourceCall } | { ok: false; receipt: Record<string, unknown> }> => {
    const family = sourceFamilyOf(kind)
    if (!family) {
      return { ok: false, receipt: v2Failure('UNSUPPORTED_KIND', 'validation', `不支持 kind=${kind}。`, { supported: [...V2_SOURCE_KINDS[tool]] }) }
    }
    const resolved = resolveV2Target({
      refs: refs(),
      family,
      target: args.target,
      connectionId: args.connectionId,
      generation: args.generation,
      environment: args.environment,
    })
    if (!resolved.ok) return resolved
    const precheck = precheckSourceArgs(tool, kind, args)
    if (precheck) return { ok: false, receipt: { ...precheck, target: v2TargetMeta(resolved.connection) } }
    const live = await withV2Target(resolved.connection, () => ensureV2TargetLive({ service, refs, connection: resolved.connection, signal: execution.signal }))
    if (!live.ok) return live
    return { ok: true, call: { ctx, service, execution, session, connection: live.connection } }
  }

  /** local 路由不会把解析结果写回外层 args；执行期异常统一挂上目标，回执才能钉住 next/attempt。 */
  const runSqlWithTarget = (execution: ToolExecution, connection: ConnectionRef, args: Parameters<typeof runSqlCommand>[2]): Promise<string> =>
    withV2Target(connection, () => runSqlCommand(deps, execution, args))

  /** 连接视图只给 schema 推导用；refs 里没有 settings.username（Oracle 默认目标需要它）。 */
  const viewOf = (connection: ConnectionRef): Connection | undefined => service.list().find(item => item.id === connection.id)

  ctx.tools.register(defineTool({
    name: 'db_status',
    description: '可选：列出可用目标与 v2 能力，可按 target/environment/family 过滤，topic 取单项用法。不查业务数据。',
    parameters: {
      target: { type: 'string', description: '按连接名称或 id 过滤。' },
      environment: { type: 'string', enum: ['sit', 'uat', 'pvt'] },
      family: { type: 'string', enum: ['sql', 'redis', 'kafka', 'nacos'] },
      topic: { type: 'string', description: '工具名或 workflow。' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    isConcurrencySafe: () => true,
    async execute(args, execution) {
      toolOwner(execution, validOwner)
      const rejected = rejectV2Args('db_status', args as Record<string, unknown>, ['target', 'environment', 'family', 'topic'])
      if (rejected) return json(rejected)
      const topic = readV2Text('topic', args.topic)
      if (!topic.ok) return json(topic.receipt)
      if (topic.value) {
        const guide = lookupV2Guide(topic.value)
        if (!guide) return json(v2Failure('UNKNOWN_TOPIC', 'validation', `未知 topic：${topic.value}。`, { topics: Object.keys(V2_GUIDES) }))
        return json({ ok: true, ...guide })
      }
      const environment = readV2Environment(args.environment)
      if (!environment.ok) return json(environment.receipt)
      const family = readV2Family(args.family)
      if (!family.ok) return json(family.receipt)
      const target = readV2Text('target', args.target)
      if (!target.ok) return json(target.receipt)
      const all = refs().filter(item =>
        (family.value === undefined || item.family === family.value)
        && (environment.value === undefined || item.environment === environment.value)
        && (target.value === undefined || item.id === target.value || item.name === target.value))
      const shown = all.slice(0, 20)
      return json({
        ok: true,
        stage: 'ready',
        pluginVersion: PLUGIN_VERSION,
        storageDegraded: service.storageDegraded || executions.storageDegraded,
        capabilities: V2_CAPABILITY,
        targetCount: all.length,
        ...(all.length > shown.length ? { omitted: all.length - shown.length } : {}),
        targets: shown.map(item => ({
          ...v2TargetMeta(item),
          family: item.family,
          live: item.live,
          health: item.health,
          lastActive: item.lastActive,
          aiWritable: canAiWrite(item.environment, item.readOnly),
        })),
        help: '目标省略时只有范围内唯一在线连接会自动选中；多候选请回填 connectionId。用法用 topic 取，不查业务数据。',
      })
    },
  }), { kind: 'local' })

  ctx.tools.register(defineTool({
    name: 'db_list',
    description: '列对象：SQL 用 kind=schema/table；Redis 用 kind=key；Kafka 用 kind=topic/group；Nacos 用 kind=namespace/config/config_version/service。只查选中目标。',
    parameters: {
      target: { type: 'string', description: '连接名称或 id。省略时只有唯一在线同类目标会自动选中。' },
      connectionId: { type: 'string', description: '显式目标；可与 target/generation 交叉校验。' },
      generation: { type: 'string', description: '显式目标的代次；过期会被拒绝。' },
      environment: { type: 'string', enum: ['sit', 'uat', 'pvt'], description: '按环境收窄候选。' },
      kind: { type: 'string', enum: ['schema', 'table', ...V2_SOURCE_KINDS.list], required: true, description: 'schema 列库；table 列表；key 是 Redis 模式扫描；topic/group 是 Kafka 名称；namespace/config/config_version/service 是 Nacos 资源。' },
      schema: { type: 'string', description: 'kind=table 时可省略，按方言默认推导。' },
      search: { type: 'string', description: 'SQL 按名称匹配；Redis 是 MATCH 模式；Kafka 是名称搜索。' },
      offset: { type: 'integer', description: 'SQL 目录分页偏移，默认 0。' },
      refresh: { type: 'boolean', description: 'SQL 目录显式刷新：忽略内存/落盘快照，重读实时结构。' },
      cursor: { type: 'string', description: 'Redis SCAN 游标或 Kafka 名称页游标，来自上次回执，原样回传。' },
      database: { oneOf: [{ type: 'integer' }, { type: 'string' }], description: 'Redis 逻辑 DB，来自上次回执；DB 变化时旧游标会被拒绝。' },
      namespaceId: { type: 'string', description: 'Nacos 命名空间；public 传 public 或空字符串。config 系列必填。' },
      group: { type: 'string', description: 'Nacos 配置的 Group；config_version 必填。' },
      dataId: { type: 'string', description: 'Nacos 配置 Data ID；config 可省略做模糊搜索，config_version 必填。' },
      serviceName: { type: 'string', description: 'Nacos 服务名过滤（kind=service）。' },
      topic: { type: 'string', description: 'kind=group 时反查该 Topic 的消费组。' },
      groupId: { type: 'string', description: 'kind=topic 时反查该组关联的 Topic。' },
      pageNo: { type: 'integer', description: 'Nacos 页码，从 1 开始。' },
      pageSize: { type: 'integer', description: 'Nacos 每页数量，1 到 100，默认 50。' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    isConcurrencySafe: () => true,
    async execute(args, execution) {
      const session = toolOwner(execution, validOwner)
      const raw = args as Record<string, unknown>
      const rejected = rejectV2Args('db_list', raw, ['target', 'connectionId', 'generation', 'environment', 'kind', 'schema', 'search', 'offset', 'refresh', 'cursor', 'database', 'namespaceId', 'group', 'dataId', 'serviceName', 'topic', 'groupId', 'pageNo', 'pageSize'])
      if (rejected) return json(rejected)
      if (!(V2_SOURCE_KINDS.list as readonly string[]).includes(String(args.kind)) && args.kind !== 'schema' && args.kind !== 'table') {
        return json(v2Failure('UNSUPPORTED_KIND', 'validation', 'db_list 的 kind 不受支持。', { supported: ['schema', 'table', ...V2_SOURCE_KINDS.list] }))
      }
      // 跨源种类交给家族适配器：目标按 kind 推导家族，校验在登录之前完成。
      if (args.kind !== 'schema' && args.kind !== 'table') {
        const settled = await settleSource(raw, execution, session, 'list', args.kind as V2SourceKind)
        if (!settled.ok) return json(settled.receipt)
        return json(await withV2Target(settled.call.connection, () => listSourceObjects(settled.call, args.kind as V2SourceKind, raw)))
      }
      if (args.kind === 'schema' && (args.schema !== undefined || args.search !== undefined)) {
        return json(v2Failure('INVALID_ARGUMENTS', 'validation', 'kind=schema 不接受 schema/search。', { accepted: ['kind', 'offset'] }))
      }
      // 跨源字段在 SQL 目录上无意义；统一拒绝，避免拼错后静默忽略。
      const sourceOnlyList = ['cursor', 'database', 'namespaceId', 'group', 'dataId', 'serviceName', 'topic', 'groupId', 'pageNo', 'pageSize'].filter(key => raw[key] !== undefined)
      if (sourceOnlyList.length) {
        return json(v2Failure('INVALID_ARGUMENTS', 'validation', `kind=${args.kind} 不接受跨源参数：${sourceOnlyList.join('、')}。`, { rejected: sourceOnlyList }))
      }
      const offset = readOffset(args.offset)
      if (!offset.ok) return json(offset.receipt)
      const search = readV2Text('search', args.search)
      if (!search.ok) return json(search.receipt)
      const schemaText = readV2Text('schema', args.schema)
      if (!schemaText.ok) return json(schemaText.receipt)
      const target = await settleTarget(args as Record<string, unknown>, execution)
      if (!target.ok) return json(target.receipt)
      const connection = target.connection
      if (args.kind === 'schema') {
        const record = await withV2Target(connection, () => service.executeCatalogTool(session, connection.id, connection.generation, { kind: 'schemas', offset: offset.value, ...(args.refresh ? { refresh: true } : {}) }, execution.signal, execution.callId, execution.rootCallId))
        return json(pinReceipt(decorateCatalog(record as CatalogReceipt, { kind: 'schema', target: v2TargetMeta(connection) }), connection))
      }
      const view = viewOf(connection)
      if (!view) return json(v2Failure('CONNECTION_STALE', 'connection-changed', '连接视图已变化，请刷新。', { connectionId: connection.id }))
      const schema = resolveAiExecutionTarget(view, schemaText.value).schema
      if (!schema) {
        return json(v2Failure('SCHEMA_REQUIRED', 'validation', '连接未声明默认库，列表需要显式 schema。', {
          target: v2TargetMeta(connection),
          missing: 'schema',
          next: [{ tool: 'db_list', args: { connectionId: connection.id, ...(connection.generation ? { generation: connection.generation } : {}), kind: 'schema' }, note: '先取库清单，再带 schema 重试。' }],
        }))
      }
      const record = await withV2Target(connection, () => service.executeCatalogTool(session, connection.id, connection.generation, {
        kind: 'tables', schema, ...(search.value ? { search: search.value } : {}), offset: offset.value, ...(args.refresh ? { refresh: true } : {}),
      }, execution.signal, execution.callId, execution.rootCallId))
      return json(pinReceipt(decorateCatalog(record as CatalogReceipt, { kind: 'table', schema, target: v2TargetMeta(connection) }), connection))
    },
  }), { kind: 'local' })

  ctx.tools.register(defineTool({
    name: 'db_describe',
    description: '看对象属性：SQL 用 kind=table；Kafka 用 kind=topic/group；Nacos 用 kind=config/service。按 kind 取对应 detail。',
    parameters: {
      target: { type: 'string', description: '连接名称或 id。' },
      connectionId: { type: 'string' },
      generation: { type: 'string' },
      environment: { type: 'string', enum: ['sit', 'uat', 'pvt'] },
      kind: { type: 'string', enum: ['table', ...V2_SOURCE_KINDS.describe], required: true, description: 'table 表结构；topic 分区与配置；group 消费组状态与积压；config 监听者；service 服务与实例。' },
      name: { type: 'string', required: true, description: '表名、Topic、GroupId、Data ID 或服务名。' },
      schema: { type: 'string', description: 'SQL 可省略，按方言默认推导。' },
      refresh: { type: 'boolean', description: 'SQL 目录显式刷新：忽略内存/落盘快照，重读实时结构。' },
      detail: { type: 'string', enum: ['full', 'keys', 'indexes', 'definition', 'storage', 'types', 'summary', 'config', 'time_offsets', 'lag', 'listeners'], description: 'SQL：full/keys/indexes/definition/storage/types。topic：summary/config/time_offsets。group：summary/lag。config：listeners。' },
      timestamp: { type: 'integer', description: 'kind=topic 且 detail=time_offsets 时必填，毫秒时间戳。' },
      topic: { type: 'string', description: 'kind=group 且 detail=lag 时必填。' },
      namespaceId: { type: 'string', description: 'Nacos 命名空间；public 传 public 或空字符串。config/service 必填。' },
      group: { type: 'string', description: 'Nacos Group；config/service 必填。' },
      clusterName: { type: 'string', description: 'kind=service 可选；省略用第一个集群，不扫描其他集群。' },
      pageNo: { type: 'integer', description: 'kind=service 的实例页码。' },
      pageSize: { type: 'integer', description: 'kind=service 的实例每页数量。' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    isConcurrencySafe: () => true,
    async execute(args, execution) {
      const session = toolOwner(execution, validOwner)
      const raw = args as Record<string, unknown>
      const rejected = rejectV2Args('db_describe', raw, ['target', 'connectionId', 'generation', 'environment', 'kind', 'name', 'schema', 'refresh', 'detail', 'timestamp', 'topic', 'namespaceId', 'group', 'clusterName', 'pageNo', 'pageSize'])
      if (rejected) return json(rejected)
      if (args.kind !== 'table') {
        if (!(V2_SOURCE_KINDS.describe as readonly string[]).includes(String(args.kind))) {
          return json(v2Failure('UNSUPPORTED_KIND', 'validation', 'db_describe 的 kind 不受支持。', { supported: ['table', ...V2_SOURCE_KINDS.describe] }))
        }
        // Redis key 没有单独的元数据动作：为看 TTL 隐式读大值不可接受，直接说明。
        const settled = await settleSource(raw, execution, session, 'describe', args.kind as V2SourceKind)
        if (!settled.ok) return json(settled.receipt)
        return json(await withV2Target(settled.call.connection, () => describeSourceObject(settled.call, args.kind as V2SourceKind, raw)))
      }
      const sourceOnlyDescribe = ['timestamp', 'topic', 'namespaceId', 'group', 'clusterName', 'pageNo', 'pageSize'].filter(key => raw[key] !== undefined)
      if (sourceOnlyDescribe.length) {
        return json(v2Failure('INVALID_ARGUMENTS', 'validation', `kind=table 不接受跨源参数：${sourceOnlyDescribe.join('、')}。`, { rejected: sourceOnlyDescribe }))
      }
      // SQL 的 detail 只有这几个值；Kafka/Nacos 的 detail 不能静默落到目录层。
      const sqlDetail = args.detail
      const sqlDetails = ['full', 'keys', 'indexes', 'definition', 'storage', 'types']
      if (sqlDetail !== undefined && !sqlDetails.includes(sqlDetail)) {
        return json(v2Failure('UNSUPPORTED_DETAIL', 'validation', `kind=table 的 detail 只支持 ${sqlDetails.join('、')}。`, { detail: sqlDetail, supported: sqlDetails }))
      }
      const name = readV2Text('name', args.name)
      if (!name.ok) return json(name.receipt)
      if (!name.value) return json(v2Failure('MISSING_ARGUMENT', 'validation', '缺少 name。', { missing: 'name' }))
      const schemaText = readV2Text('schema', args.schema)
      if (!schemaText.ok) return json(schemaText.receipt)
      const target = await settleTarget(args as Record<string, unknown>, execution)
      if (!target.ok) return json(target.receipt)
      const connection = target.connection
      const view = viewOf(connection)
      if (!view) return json(v2Failure('CONNECTION_STALE', 'connection-changed', '连接视图已变化，请刷新。', { connectionId: connection.id }))
      const schema = resolveAiExecutionTarget(view, schemaText.value).schema
      if (!schema) return json(v2Failure('SCHEMA_REQUIRED', 'validation', '连接未声明默认库，看表结构需要显式 schema。', { target: v2TargetMeta(connection), missing: 'schema' }))
      const detail = args.detail
      const record = await withV2Target(connection, () => service.executeCatalogTool(session, connection.id, connection.generation, {
        kind: 'table',
        schema,
        table: name.value,
        ...(detail === 'full' ? { brief: false } : detail ? { detailScope: detail } : {}),
        ...(args.refresh ? { refresh: true } : {}),
      }, execution.signal, execution.callId, execution.rootCallId))
      return json(pinReceipt(decorateCatalog(record as CatalogReceipt, { kind: 'table', name: name.value, schema, target: v2TargetMeta(connection) }), connection))
    },
  }), { kind: 'local' })

  ctx.tools.register(defineTool({
    name: 'db_read',
    description: '读对象内容：SQL 用 kind=table 读前 N 行；Redis 用 kind=key；Kafka 用 kind=topic 读单分区；Nacos 用 kind=config/config_version。',
    parameters: {
      target: { type: 'string', description: '连接名称或 id。' },
      connectionId: { type: 'string' },
      generation: { type: 'string' },
      environment: { type: 'string', enum: ['sit', 'uat', 'pvt'] },
      kind: { type: 'string', enum: ['table', ...V2_SOURCE_KINDS.read], required: true, description: 'table 取前 N 行；key 读 Redis Key；topic 读 Kafka 单分区；config 读配置；config_version 读历史版本。' },
      name: { type: 'string', required: true, description: '表名、Redis Key（展示串可带 \\xNN）、Topic、Data ID。' },
      schema: { type: 'string', description: 'SQL 可省略，按方言默认推导。' },
      columns: { type: 'array', items: { type: 'string' }, description: 'SQL 列名，按元数据精确匹配；省略为全部列。' },
      orderBy: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            column: { type: 'string' },
            direction: { type: 'string', enum: ['asc', 'desc'] },
          },
        },
        description: 'SQL 只接受一项 {column,direction}。',
      },
      limit: { type: 'integer', description: `SQL 行数默认 ${DEFAULT_QUERY_PAGE_SIZE}、上限 ${DEFAULT_QUERY_ROW_LIMIT}；Kafka 单次消息数上限 200。` },
      cursor: { type: 'string', description: 'Redis 集合/流的续读游标，来自上次回执。' },
      database: { oneOf: [{ type: 'integer' }, { type: 'string' }], description: 'Redis 逻辑 DB，来自上次回执；DB 变化时旧游标会被拒绝。' },
      offset: {
        oneOf: [{ type: 'integer' }, { type: 'string' }],
        description: 'Redis 列表下标用整数。Kafka 用十进制字符串（仅 from=OFFSET），原样回传、不经 Number。',
      },
      partition: { type: 'integer', description: 'Kafka 分区号，kind=topic 必填。' },
      from: { type: 'string', enum: ['BEGINNING', 'LATEST', 'OFFSET'], description: 'Kafka 起始位置，kind=topic 必填。' },
      historyId: { type: 'string', description: 'Nacos kind=config_version 必填的历史记录 ID。' },
      namespaceId: { type: 'string', description: 'Nacos 命名空间；public 传 public 或空字符串。' },
      group: { type: 'string', description: 'Nacos Group，config/config_version 必填。' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    async execute(args, execution) {
      const session = toolOwner(execution, validOwner)
      const rawArgs = args as Record<string, unknown>
      const rejected = rejectV2Args('db_read', rawArgs, ['target', 'connectionId', 'generation', 'environment', 'kind', 'name', 'schema', 'columns', 'orderBy', 'limit', 'cursor', 'offset', 'database', 'partition', 'from', 'historyId', 'namespaceId', 'group'])
      if (rejected) return json(rejected)
      if (args.kind !== 'table') {
        if (!(V2_SOURCE_KINDS.read as readonly string[]).includes(String(args.kind))) {
          return json(v2Failure('UNSUPPORTED_KIND', 'validation', 'db_read 的 kind 不受支持。', { supported: ['table', ...V2_SOURCE_KINDS.read] }))
        }
        const settled = await settleSource(rawArgs, execution, session, 'read', args.kind as V2SourceKind)
        if (!settled.ok) return json(settled.receipt)
        return json(await withV2Target(settled.call.connection, () => readSourceObject(settled.call, args.kind as V2SourceKind, rawArgs)))
      }
      const sourceOnlyRead = ['cursor', 'database', 'offset', 'partition', 'from', 'historyId', 'namespaceId', 'group'].filter(key => rawArgs[key] !== undefined)
      if (sourceOnlyRead.length) {
        return json(v2Failure('INVALID_ARGUMENTS', 'validation', `kind=table 不接受跨源参数：${sourceOnlyRead.join('、')}。`, { rejected: sourceOnlyRead }))
      }
      const name = readV2Text('name', args.name)
      if (!name.ok) return json(name.receipt)
      if (!name.value) return json(v2Failure('MISSING_ARGUMENT', 'validation', '缺少 name。', { missing: 'name' }))
      const columns = readColumns(args.columns)
      if (!columns.ok) return json(columns.receipt)
      const orderBy = readOrderBy(args.orderBy)
      if (!orderBy.ok) return json(orderBy.receipt)
      const limit = readLimit(args.limit)
      if (!limit.ok) return json(limit.receipt)
      const schemaText = readV2Text('schema', args.schema)
      if (!schemaText.ok) return json(schemaText.receipt)
      const target = await settleTarget(args as Record<string, unknown>, execution)
      if (!target.ok) return json(target.receipt)
      const connection = target.connection
      const view = viewOf(connection)
      if (!view) return json(v2Failure('CONNECTION_STALE', 'connection-changed', '连接视图已变化，请刷新。', { connectionId: connection.id }))
      const schema = resolveAiExecutionTarget(view, schemaText.value).schema
      if (!schema) return json(v2Failure('SCHEMA_REQUIRED', 'validation', '连接未声明默认库，读表需要显式 schema。', { target: v2TargetMeta(connection), missing: 'schema' }))

      // 只有显式列/排序才需要元数据：SELECT * 不必多派发一次目录请求。
      let available: string[] = []
      if (columns.value.length || orderBy.value) {
        const metadata = await withV2Target(connection, () => service.executeCatalogTool(session, connection.id, connection.generation, {
          kind: 'table', schema, table: name.value,
        }, execution.signal, execution.callId, execution.rootCallId)) as CatalogReceipt
        if (metadata.ok === false) return json(pinReceipt(decorateCatalog(metadata, { kind: 'table', name: name.value, schema, target: v2TargetMeta(connection) }), connection))
        available = Array.isArray(metadata.columns)
          ? metadata.columns.map(column => String((column as { name?: unknown }).name ?? '')).filter(Boolean)
          : []
        if (available.length === 0) {
          return json(pinReceipt(v2Failure('COLUMNS_UNAVAILABLE', 'execution-failed', '没取到列元数据：先确认表名与权限，再重试。', {
            kind: 'table', name: name.value, schema, retryable: true,
            next: [{ tool: 'db_describe', args: { connectionId: connection.id, ...(connection.generation ? { generation: connection.generation } : {}), kind: 'table', name: name.value, schema }, note: '先确认表存在且有可见列。' }],
          }), connection))
        }
        const matched: string[] = []
        const unknown: string[] = []
        const ambiguous: { column: string; candidates: string[] }[] = []
        for (const requested of [...columns.value, ...(orderBy.value ? [orderBy.value.column] : [])]) {
          const match = matchColumn(requested, available)
          if (match.ok) { matched.push(match.name); continue }
          if (match.ambiguous) ambiguous.push({ column: requested, candidates: match.ambiguous })
          else unknown.push(requested)
        }
        if (unknown.length || ambiguous.length) {
          return json(pinReceipt(v2Failure('UNKNOWN_COLUMNS', 'validation', '列名与表结构不匹配，未派发查询。', {
            kind: 'table', name: name.value, schema,
            ...(unknown.length ? { unknown } : {}),
            ...(ambiguous.length ? { ambiguous } : {}),
            // 可用的真实列名回给模型，避免它再猜一轮。
            available: available.slice(0, 50),
            ...(available.length > 50 ? { availableOmitted: available.length - 50 } : {}),
            next: [{ tool: 'db_describe', args: { connectionId: connection.id, ...(connection.generation ? { generation: connection.generation } : {}), kind: 'table', name: name.value, schema }, note: '按 available 里的真实列名改写后重试。' }],
          }), connection))
        }
        if (columns.value.length) columns.value = matched.slice(0, columns.value.length)
        if (orderBy.value) orderBy.value = { ...orderBy.value, column: matched[matched.length - 1] }
      }

      const sql = buildTableReadSql({
        dialect: connection.dialect,
        schema,
        database: view.database || '',
        table: name.value,
        columns: columns.value,
        order: orderBy.value,
        limit: limit.value,
      })
      const raw = await runSqlWithTarget(execution, connection, {
        connectionId: connection.id,
        generation: connection.generation,
        schema,
        sql,
        limit: limit.value,
        publish: 'model',
      })
      let record: Record<string, unknown>
      try { record = JSON.parse(raw) as Record<string, unknown> } catch { return raw }
      // 回执里补上 v2 的调用语义：模型据此知道这行数据来自哪张表、怎么续读。
      record.kind = 'table'
      record.name = name.value
      record.publish = 'model'
      if (record.ok === true && record.truncated === true) {
        const nextLimit = Math.min(limit.value * 2, DEFAULT_QUERY_ROW_LIMIT)
        if (limit.value >= DEFAULT_QUERY_ROW_LIMIT) {
          // 已到单次上限：同一参数只会拿回同样多行，不再给可执行 next。
          record.next = []
          record.guidance = `已达单次行数上限（${DEFAULT_QUERY_ROW_LIMIT}）：收窄 WHERE 或改用聚合，不要用同一参数重跑。`
        } else {
          record.next = [{ tool: 'db_read', args: { ...args, limit: nextLimit }, note: '本页被行数上限截断，可提高 limit 或收窄条件。' }]
        }
      }
      return json(pinReceipt(record, connection))
    },
  }), { kind: 'local' })

  ctx.tools.register(defineTool({
    name: 'db_execute',
    description: '执行命令：SQL（kind=command，默认）保留 schema/limit/publish/taskId/expect；kind=redis 执行明确 Redis 命令（仅 SIT）。不读编辑器、不预演。',
    parameters: {
      target: { type: 'string', description: '连接名称或 id。' },
      connectionId: { type: 'string' },
      generation: { type: 'string' },
      environment: { type: 'string', enum: ['sit', 'uat', 'pvt'] },
      kind: { type: 'string', enum: ['command', 'redis'], description: 'command=SQL（默认）；redis=明确 Redis 命令。Kafka/Nacos 写操作走专属工具。' },
      command: { type: 'string', required: true, description: '要执行的 SQL 或 Redis 命令。' },
      schema: { type: 'string', description: '可省略，按方言默认推导。' },
      publish: { type: 'string', enum: ['workbench', 'model'], description: 'workbench 发布到工作台；model 只回模型。' },
      limit: { type: 'integer', description: `行数上限 ${DEFAULT_QUERY_ROW_LIMIT}。` },
      taskId: { type: 'string', description: '同一任务延续时原样带回。' },
      expect: { type: 'json', description: '最小判据：{rowCount?, firstRow?:{列:期望值}}。' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    async execute(args, execution) {
      const session = toolOwner(execution, validOwner)
      const raw = args as Record<string, unknown>
      // v1 的 read/scope 语义在 v2 由 db_editor 承担：混进来直接拒绝，避免「看当前 SQL」被当成执行。
      const mixed = ['sql', 'action', 'scope'].filter(key => raw[key] !== undefined)
      if (mixed.length) {
        return json(v2Failure('MIXED_PARAMS', 'validation', 'db_execute 只接受 command；看当前 SQL 用 db_editor。', { rejected: mixed }))
      }
      const rejected = rejectV2Args('db_execute', raw, ['target', 'connectionId', 'generation', 'environment', 'kind', 'command', 'schema', 'publish', 'limit', 'taskId', 'expect'])
      if (rejected) return json(rejected)
      if (args.kind !== undefined && args.kind !== 'command' && args.kind !== 'redis') {
        return json(v2Failure('UNSUPPORTED_KIND', 'validation', 'db_execute 的 kind 须为 command 或 redis。', { supported: ['command', 'redis'] }))
      }
      const command = readV2Text('command', args.command)
      if (!command.ok) return json(command.receipt)
      if (!command.value) return json(v2Failure('MISSING_ARGUMENT', 'validation', '缺少 command。', { missing: 'command' }))
      // kind=redis 不接受 SQL 专属参数：先拒绝，再解析目标与登录。
      if (args.kind === 'redis') {
        const sqlOnly = ['schema', 'publish', 'limit', 'taskId', 'expect'].filter(key => raw[key] !== undefined)
        if (sqlOnly.length) return json(v2Failure('MIXED_PARAMS', 'validation', 'kind=redis 不接受 SQL 专属参数。', { rejected: sqlOnly }))
      }
      const schemaText = readV2Text('schema', args.schema)
      if (!schemaText.ok) return json(schemaText.receipt)
      const limit = args.limit === undefined ? undefined : readLimit(args.limit)
      if (limit && !limit.ok) return json(limit.receipt)
      // expect 的结构只依赖参数本身：在登录前复用共享校验，避免连上之后才报参数错。
      if (args.expect !== undefined) {
        try {
          assertDataExpectShape(args.expect)
        } catch (error) {
          return json(v2Failure('INVALID_ARGUMENTS', 'validation', error instanceof Error ? error.message : 'expect 无效。', { rejected: ['expect'] }))
        }
      }
      // 先解析目标（不登录）：能否自动选中取决于语句是否只读。
      const family: V2Family = args.kind === 'redis' ? 'redis' : 'sql'
      const resolved = resolveV2Target({
        refs: refs(),
        family,
        target: raw.target,
        connectionId: raw.connectionId,
        generation: raw.generation,
        environment: raw.environment,
      })
      if (!resolved.ok) return json(resolved.receipt)
      const write = args.kind === 'redis'
        ? !isRedisReadOnlyCommand(command.value)
        : sqlTextWrites(command.value, resolved.connection.dialect)
      if (write && resolved.source !== 'explicit') {
        // 方案 §4.4：写入必须有明确目标。空串/纯空格的 target 会被归一化为「唯一候选」，同样不能写。
        return json(v2Failure('TARGET_REQUIRED', 'validation', '写操作需要明确目标：请回填 connectionId 或 target。', {
          target: v2TargetMeta(resolved.connection),
          candidates: [v2Candidate(resolved.connection)],
          help: '写入不会按候选顺序自动选连接；确认目标后重试。本次零登录、零派发。',
          retryable: true,
        }))
      }
      if (args.kind === 'redis') {
        // 只读锁与环境分级在登录前判定：零派发，且失败回执不会被误写成「已执行」。
        if (resolved.connection.readOnly === true) {
          return json(v2Failure('TARGET_READONLY', 'permission-denied', '该连接已开启只读锁，不能执行 Redis 命令。', { target: v2TargetMeta(resolved.connection), retryable: false }))
        }
        if (resolved.connection.environment !== 'sit') {
          return json(v2Failure('ENVIRONMENT_READ_ONLY', 'permission-denied', 'UAT／PVT 的 AI 不开放任意 Redis 命令；只读 Key 请用 db_read kind=key。', { target: v2TargetMeta(resolved.connection), retryable: false }))
        }
      }
      // 登录也属于「已解析目标之后」：登录异常与返回式失败都要带目标，且业务请求零派发。
      return await withV2Target(resolved.connection, async () => {
        const live = await ensureV2TargetLive({ service, refs, connection: resolved.connection, signal: execution.signal })
        if (!live.ok) return json(live.receipt)
        const connection = live.connection
        if (args.kind === 'redis') {
          const call: SourceCall = { ctx, service, execution, session, connection }
          return json(pinReceipt(await withV2Target(connection, () => executeSourceCommand(call, 'redis', raw)), connection))
        }
        // 目标固定后交给共享写路径：审批、审计、脱敏、文件交付、判据、执行记录都在 runSqlCommand。
        const result = await runSqlWithTarget(execution, connection, {
          connectionId: connection.id,
          ...(connection.generation ? { generation: connection.generation } : {}),
          ...(schemaText.value ? { schema: schemaText.value } : {}),
          sql: command.value,
          ...(limit && limit.ok ? { limit: limit.value } : {}),
          ...(args.publish === 'workbench' || args.publish === 'model' ? { publish: args.publish } : {}),
          ...(typeof args.taskId === 'string' && args.taskId ? { taskId: args.taskId } : {}),
          ...(args.expect === undefined ? {} : { expect: args.expect }),
        })
        let record: Record<string, unknown>
        try { record = JSON.parse(result) as Record<string, unknown> } catch { return result }
        const pinned = pinReceipt(rewriteV2Next(record), connection)
        // 成功回执也给出实际派发：`executed=true` 与执行记录已足够，但模型走同一条 attempt 判定时不该缺字段。
        return json(pinned.ok === true && pinned.attempt === undefined && pinned.executed === true
          ? { ...pinned, attempt: buildAttempt({ method: 'SQL', target: connection.id, headers: {}, body: command.value, sent: true, layer: 'upstream' }) }
          : pinned)
      })
    },
  }), { kind: 'local' })

  ctx.tools.register(defineTool({
    name: 'db_editor',
    description: '看当前 SQL 或查询页页签：scope=current|tabs。只读工作台文本，不执行、不登录、不覆盖文档。',
    parameters: {
      scope: { type: 'string', enum: ['current', 'tabs'], description: '默认 current。' },
      target: { type: 'string', description: '连接名称或 id；只对 scope=current 有效。' },
      connectionId: { type: 'string' },
      generation: { type: 'string' },
      environment: { type: 'string', enum: ['sit', 'uat', 'pvt'] },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    isConcurrencySafe: () => true,
    async execute(args, execution) {
      const session = toolOwner(execution, validOwner)
      const scope = args.scope === 'tabs' ? 'tabs' : 'current'
      const raw = args as Record<string, unknown>
      // 「看当前 SQL」不能被混进来的 sql/command 变成执行意图：先于通用参数校验拒绝，且零派发。
      const mixed = ['sql', 'command'].filter(key => typeof raw[key] === 'string' && (raw[key] as string).trim())
      if (mixed.length) {
        return json(v2Failure('MIXED_PARAMS', 'validation', 'db_editor 只读文本，不接受 sql/command；要执行请用 db_execute。', { rejected: mixed }))
      }
      const rejected = rejectV2Args('db_editor', raw, ['scope', 'target', 'connectionId', 'generation', 'environment'])
      if (rejected) return json(rejected)
      if (scope === 'tabs') {
        if (args.target !== undefined || args.connectionId !== undefined) {
          return json(v2Failure('INVALID_ARGUMENTS', 'validation', 'scope=tabs 不接受 target/connectionId：页签按工作台上下文读取。'))
        }
        return await readEditorTabs(deps, execution)
      }
      const target = resolveV2Target({
        refs: refs(),
        family: 'sql',
        target: args.target,
        connectionId: args.connectionId,
        generation: args.generation,
        environment: args.environment,
      })
      if (!target.ok) return json(target.receipt)
      if (!target.connection.live) {
        return json(v2Failure('TARGET_OFFLINE', 'connection-missing', `目标「${target.connection.name}」未登录；读编辑器文本不触发登录。`, {
          target: v2TargetMeta(target.connection),
          help: '请用户在工作台登录该连接，或改用在线目标。',
        }))
      }
      const result = await readEditorCurrent(deps, { connectionId: target.connection.id, generation: target.connection.generation }, session)
      let record: Record<string, unknown>
      try { record = JSON.parse(result) as Record<string, unknown> } catch { return result }
      record.target = v2TargetMeta(target.connection)
      record.help = 'db_editor 只读工作台文本，不执行查询；要执行请用 db_execute。'
      return json(pinReceipt(record, target.connection))
    },
  }), { kind: 'local' })

  ctx.tools.register(defineTool({
    name: 'db_history',
    description: '按 taskId 或 executionId 回看执行记录（含 verdict），不重跑。limit 默认 20、最多 50。',
    parameters: {
      taskId: { type: 'string' },
      executionId: { type: 'string' },
      limit: { type: 'integer', description: '按 taskId 列历史时的条数。' },
      includeResult: { type: 'boolean', description: '按 executionId 取单条时是否带结果预览。' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    isConcurrencySafe: () => true,
    async execute(args, execution) {
      const session = toolOwner(execution, validOwner)
      const rejected = rejectV2Args('db_history', args as Record<string, unknown>, ['taskId', 'executionId', 'limit', 'includeResult'])
      if (rejected) return json(rejected)
      // 与 v1 共用同一条回看逻辑：只读执行记录，不解析连接、不登录、不重跑。
      return runHistoryQuery(executions, session, args)
    },
  }), { kind: 'local' })

  ctx.tools.register(defineTool({
    name: 'db_templates',
    description: '经验库（只读）：libraries / search / get / cluster。保存与整理由人在经验页完成，AI 只能查。',
    parameters: {
      action: { type: 'string', enum: ['libraries', 'search', 'get', 'cluster'], required: true, description: 'libraries 列经验库；search 检索已发布写法；get 读原文；cluster 按目标分组。' },
      target: { type: 'string', description: '连接名称或 id；经验库只覆盖 SQL/Redis/Kafka，Nacos 没有经验库。' },
      connectionId: { type: 'string', description: '显式目标；与 target/generation 交叉校验。' },
      generation: { type: 'string', description: '显式目标的代次；过期会被拒绝。' },
      environment: { type: 'string', enum: ['sit', 'uat', 'pvt'], description: '按环境收窄候选。' },
      query: { type: 'string', description: '检索关键词；省略则取最近条目。' },
      id: { type: 'string', description: 'action=get 必填：经验条目 id。' },
      dialect: { type: 'string', description: 'action=search 时按方言过滤。' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    isConcurrencySafe: () => true,
    async execute(args, execution) {
      const session = toolOwner(execution, validOwner)
      const action = typeof args.action === 'string' ? args.action : ''
      const allowed = TEMPLATE_ACTION_ARGS[action]
      if (!allowed) {
        return json(v2Failure('INVALID_ARGUMENTS', 'validation', 'action 须为 libraries、search、get 或 cluster；经验库只读。', {
          allowed: Object.keys(TEMPLATE_ACTION_ARGS),
        }))
      }
      const rejected = rejectV2Args('db_templates', args as Record<string, unknown>, allowed)
      if (rejected) return json(rejected)
      const query = readV2Text('query', args.query)
      if (!query.ok) return json(query.receipt)
      const dialect = readV2Text('dialect', args.dialect)
      if (!dialect.ok) return json(dialect.receipt)
      const id = readV2Text('id', args.id)
      if (!id.ok) return json(id.receipt)
      if (action === 'get' && !id.value) {
        return json(v2Failure('INVALID_ARGUMENTS', 'validation', 'action=get 需要 id。', { missing: 'id' }))
      }
      // 经验库是本地数据：解析目标只用于归属与方言判定，不登录。
      const resolved = resolveKnowledgeTarget({
        refs: refs(),
        target: args.target,
        connectionId: args.connectionId,
        generation: args.generation,
        environment: args.environment,
        required: action === 'cluster',
      })
      if (!resolved.ok) return json(resolved.receipt)
      const connection = resolved.connection
      // F4-07：模板有真实归属时先核对；全局模板明确标注来源，不拿当前目标冒充。
      let origin: ReturnType<typeof service.templates.get>
      if (action === 'get') {
        try {
          origin = service.templates.get(id.value ?? '', true)
        } catch (error) {
          // 归属核对也在「已解析目标之后」：读库异常同样要能追溯目标。
          throw connection === undefined ? error : attachAiTarget(error, connection)
        }
      }
      if (action === 'get' && connection !== undefined && origin?.connectionId && origin.connectionId !== connection.id) {
        return json(v2Failure('TEMPLATE_ORIGIN_MISMATCH', 'validation', `该模板属于连接 ${origin.connectionId}，与当前目标 ${connection.id} 不一致。`, {
          templateId: id.value,
          originConnectionId: origin.connectionId,
          target: v2TargetMeta(connection),
          help: '改用模板所属连接，或不指定目标读取全局来源。',
        }))
      }
      if (action === 'search' && connection === undefined && args.environment !== undefined) {
        return json(v2Failure('UNSUPPORTED_SCOPE', 'validation', '按 environment 检索需要明确目标：全局模板没有环境字段，无法保证筛选生效。', {
          rejected: ['environment'],
          help: '补 connectionId 或 target，或去掉 environment。',
        }))
      }
      const pinned: TemplatesToolArgs = {
        action,
        ...(query.value === undefined ? {} : { query: query.value }),
        ...(dialect.value === undefined ? {} : { dialect: dialect.value }),
        ...(id.value === undefined ? {} : { id: id.value }),
        ...(connection === undefined ? {} : { connectionId: connection.id }),
      }
      const run = () => runTemplatesQuery(auxDeps, execution, session, pinned)
      const raw = connection === undefined ? await run() : await withV2Target(connection, run)
      let record: Record<string, unknown>
      try { record = JSON.parse(raw) as Record<string, unknown> } catch { return raw }
      if (action === 'get' && record.ok !== false) {
        record.origin = origin?.connectionId ? 'connection' : 'global'
        if (origin?.connectionId && connection === undefined) record.originConnectionId = origin.connectionId
      }
      if (connection !== undefined) record.target = v2TargetMeta(connection)
      return json(record)
    },
  }), { kind: 'local' })

  ctx.tools.register(defineTool({
    name: 'db_import',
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
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
    async execute(args, execution) {
      const session = toolOwner(execution, validOwner)
      const rejected = rejectV2Args('db_import', args as Record<string, unknown>, ['connections'])
      if (rejected) return json(rejected)
      if (!Array.isArray(args.connections)) {
        return json(v2Failure('INVALID_ARGUMENTS', 'validation', 'connections 须为连接对象数组。', { missing: 'connections' }))
      }
      // 与 v1 共用同一条登记链路：只登记主机，不登录、不接收密码。
      return await runImportConnections(auxDeps, execution, session, args.connections)
    },
  }), { kind: 'local' })

  // 六个专属入口：v2 独立定义，全部 local 路由，写入必须显式目标。
  registerV2DedicatedTools(ctx, service, executions, validOwner)
}
