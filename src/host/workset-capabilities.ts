import type { ConnectionRef } from './connection-view.ts'
import { canAiWrite } from '../shared/connection-permission.ts'
import { AI_EXECUTE_MAX_STATEMENTS, DEFAULT_QUERY_ROW_LIMIT, KAFKA_READ_DEFAULT, SOURCE_READ_MAX, SQL_CATALOG_MAX_OFFSET } from '../shared/limits.ts'
import { V2_DEDICATED_TOOLS, V2_TOOL_NAMES } from './ai-tools-v2.ts'
import { sourceFamilyOf, V2_SOURCE_KINDS } from './ai-tools-v2-sources.ts'
import { resolveV2Target, v2Failure, type V2Family, type V2ResolvedTarget } from './ai-v2-target.ts'

/**
 * 工作集（workset）数据库侧能力（方案 §6.1）。
 *
 * 工作集不设「目标 / 方案内连接」这一维度：方案条目只剩 `plugin + hint + fields`，
 * 连接由每次调用的 `connectionId` / `target` 决定，方案只提供环境、版本与业务字段默认值。
 *
 * 这里只做宿主内部声明，不注册 AI 工具或公共 HTTP 路由：
 * - `worksetTargets` / `describeWorksetTarget`：本地连接引用与能力投影，打开列表不登录；
 * - `resolveWorksetTarget`：与派发共用 `resolveV2Target`，多候选不猜；
 * - `applyPlanFields`：把方案条目 `fields` 里的业务参数补成派发参数（不限定连接）。
 *
 * 工具与种类一律从 v2 注册清单派生，禁止在这里另写一份工具名表。
 */

/** 目标在界面上的分类；`family` 仍用于工具路由。 */
const TARGET_KIND: Record<V2Family, string> = { sql: 'database', redis: 'cache', kafka: 'messages', nacos: 'config' }

/** 专属入口与家族的对应：只用于目标级工具建议，不参与派发。 */
const DEDICATED_FAMILY: Record<string, V2Family> = {
  kafka_scan: 'kafka',
  kafka_produce: 'kafka',
  kafka_tombstone: 'kafka',
  kafka_create_topic: 'kafka',
  kafka_set_group_offsets: 'kafka',
  nacos_config_write: 'nacos',
}

/** 目标级「现阶段做不到」的项：明确标注，不用空实现冒充能力。 */
const UNSUPPORTED: Record<V2Family, readonly string[]> = {
  sql: [],
  redis: ['describe-key', 'select-database'],
  kafka: ['arbitrary-command'],
  nacos: ['write-instance'],
}

export type WorksetChild = { id: string; label: string; kind: string }

export type WorksetTarget = {
  id: string
  label: string
  kind: string
  family: V2Family
  dialect: string
  environment: string
  live: boolean
  readOnly: boolean
  aiWritable: boolean
  generation?: string
  children: readonly WorksetChild[]
  childrenSource: 'cache' | 'not-loaded'
}

/** 打开目标列表：只读 `refs()`，子项仅在调用方给出缓存读取器时才取。 */
export function worksetTargets(
  service: { refs(): readonly ConnectionRef[] },
  options: { childrenOf?: (target: ConnectionRef) => readonly WorksetChild[] } = {},
): WorksetTarget[] {
  return service.refs().map(item => {
    const children = options.childrenOf === undefined ? [] : options.childrenOf(item)
    return {
      id: item.id,
      label: item.name,
      kind: TARGET_KIND[item.family],
      family: item.family,
      dialect: item.dialect,
      environment: item.environment,
      live: item.live,
      readOnly: item.readOnly,
      // 离线目标没有执行代次，无法写入；这里给的是「现在能不能写」，不是权限声明。
      aiWritable: item.live && canAiWrite(item.environment, item.readOnly),
      ...(item.live && item.generation ? { generation: item.generation } : {}),
      children: [...children],
      childrenSource: options.childrenOf === undefined ? 'not-loaded' : 'cache',
    }
  })
}

/** 每个工具在指定家族下支持的资源种类；空数组表示该工具不适用于这个家族。 */
function kindsOf(tool: string, family: V2Family): readonly string[] {
  const sourceKinds = (tool: 'list' | 'describe' | 'read' | 'execute') =>
    V2_SOURCE_KINDS[tool].filter(kind => sourceFamilyOf(kind) === family)
  switch (tool) {
    case 'db_list':
      return family === 'sql' ? ['schema', 'table'] : sourceKinds('list')
    case 'db_describe':
      return family === 'sql' ? ['table'] : sourceKinds('describe')
    case 'db_read':
      return family === 'sql' ? ['table'] : sourceKinds('read')
    case 'db_execute':
      if (family === 'sql') return ['command']
      // 实际路由只在 kind=redis 时走 Redis；声明 command 会让工作集给出会被当 SQL 的提示。
      return family === 'redis' ? ['redis'] : []
    case 'db_editor':
      return family === 'sql' ? ['current', 'tabs'] : []
    case 'db_templates':
      return family === 'nacos' ? [] : ['libraries', 'search', 'get', 'cluster']
    default:
      return []
  }
}

/** 目标级工具建议：按注册顺序，专属入口追加在后。 */
function toolsOf(family: V2Family): string[] {
  const tools: string[] = V2_TOOL_NAMES.filter(tool => {
    // 导入是全局动作，不按目标核对；status/history 不需要目标，但属于目标级排障入口。
    if (tool === 'db_import') return false
    if (tool === 'db_status' || tool === 'db_history') return true
    return kindsOf(tool, family).length > 0
  })
  for (const tool of V2_DEDICATED_TOOLS) if (DEDICATED_FAMILY[tool] === family) tools.push(tool)
  return [...tools]
}

export type WorksetTargetDescription = {
  ok: true
  id: string
  label: string
  kind: string
  family: V2Family
  dialect: string
  environment: string
  live: boolean
  readOnly: boolean
  aiWritable: boolean
  tools: readonly string[]
  kinds: Record<string, readonly string[]>
  limits: { scope: 'sql' | 'source-adapters'; readRows?: number; catalogOffsetMax?: number; maxStatements?: number }
  defaults: { schema?: string; schemaSource: 'connection-default' | 'unresolved' }
  unsupported: readonly string[]
}

/** 已选目标的完整声明：工具、种类、上限、默认值与不支持项。 */
export function describeWorksetTarget(
  service: { refs(): readonly ConnectionRef[] },
  id: string,
): WorksetTargetDescription | (Record<string, unknown> & { ok: false }) {
  const target = service.refs().find(item => item.id === id)
  if (!target) {
    return { ...v2Failure('TARGET_NOT_FOUND', 'validation', `没有匹配的目标：${id || '(空)'}。`, {
      target: id,
      help: '先调 worksetTargets 取当前连接 id，再按 id 描述；不要按展示名猜。',
    }), ok: false }
  }
  const kinds: Record<string, readonly string[]> = {}
  for (const tool of toolsOf(target.family)) {
    const supported = kindsOf(tool, target.family)
    if (supported.length > 0) kinds[tool] = supported
  }
  const defaults = target.family === 'sql' && (target.dialect === 'mysql' || target.dialect === 'oceanbase-mysql') && target.database
    ? { schema: target.database, schemaSource: 'connection-default' as const }
    : { schemaSource: 'unresolved' as const }
  return {
    ok: true,
    id: target.id,
    label: target.name,
    kind: TARGET_KIND[target.family],
    family: target.family,
    dialect: target.dialect,
    environment: target.environment,
    live: target.live,
    readOnly: target.readOnly,
    aiWritable: target.live && canAiWrite(target.environment, target.readOnly),
    tools: toolsOf(target.family),
    kinds,
    limits: target.family === 'sql'
      ? { scope: 'sql', readRows: DEFAULT_QUERY_ROW_LIMIT, catalogOffsetMax: SQL_CATALOG_MAX_OFFSET, maxStatements: AI_EXECUTE_MAX_STATEMENTS }
      // 各源上限由适配器校验：这里不复制一套数值，避免两处漂移。
      : { scope: 'source-adapters' },
    defaults,
    unsupported: [...UNSUPPORTED[target.family]],
  }
}

/** 工作集核对与数据库派发共用同一次解析：多候选返回 AMBIGUOUS_TARGET，不按列表顺序猜。 */
export function resolveWorksetTarget(input: {
  refs: readonly ConnectionRef[]
  family: V2Family
  target?: unknown
  connectionId?: unknown
  generation?: unknown
  environment?: unknown
}): V2ResolvedTarget {
  return resolveV2Target(input)
}

/* ---------- 方案条目字段 ---------- */

/**
 * 工作集方案：只保留会话、版本与条目字段。
 *
 * 方案不再携带连接清单——「方案内目标」这个概念已删除，连接一律由调用参数决定。
 */
export type WorksetPlan = {
  sessionId: string
  revision: number
  /** 数据库插件条目里用户填写的业务字段（原始值，按需校验；缺省表示没填）。 */
  fields?: Readonly<Record<string, unknown>>
}

/** 方案条目字段里认识的键；其余键一律忽略，不当默认值使用。 */
export type WorksetPlanDefaults = {
  /** SQL 默认库。 */
  schema?: string
  /** db_execute 的默认发布方式。 */
  publish?: 'workbench' | 'model'
  /** 行数上限（方案侧收窄）。 */
  limit?: number
  /** Redis 逻辑 DB：只做一致性校验，不当参数下发。 */
  database?: string
  namespaceId?: string
  group?: string
  /** Kafka 默认 Topic：只是提示，不是允许集合。 */
  topic?: string
}

function textField(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

/** 只接受正整数：0、负数、小数、字符串一律当作「没填」。 */
function positiveLimit(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : undefined
}

/** Redis 逻辑 DB：只接受整数或纯数字字符串。 */
function logicalDatabase(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0) return String(value)
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) return value.trim()
  return undefined
}

/** 从方案条目 `fields` 读出认识的默认值；非法值按「没填」处理，不会放宽任何上限。 */
export function planFieldDefaults(fields: Readonly<Record<string, unknown>> | undefined): WorksetPlanDefaults {
  if (fields === undefined) return {}
  const publish = fields.publish === 'workbench' || fields.publish === 'model' ? fields.publish : undefined
  const schema = textField(fields.schema)
  const limit = positiveLimit(fields.limit)
  const database = logicalDatabase(fields.database)
  const namespaceId = textField(fields.namespaceId)
  const group = textField(fields.group)
  const topic = textField(fields.topic)
  return {
    ...(schema === undefined ? {} : { schema }),
    ...(publish === undefined ? {} : { publish }),
    ...(limit === undefined ? {} : { limit }),
    ...(database === undefined ? {} : { database }),
    ...(namespaceId === undefined ? {} : { namespaceId }),
    ...(group === undefined ? {} : { group }),
    ...(topic === undefined ? {} : { topic }),
  }
}

/** 统一后的有效读取上限：回执据此说明是否被方案收窄、是否已到顶。 */
export type WorksetAppliedLimit = { requestedLimit: number | null; effectiveLimit: number; limitCap: number }

/** 成功回执里的默认值来源（设计稿 03）：只能是这三档，路径 C 的 `remembered` 本轮不实现。 */
export type DefaultsSource = 'workset' | 'connection' | 'none'

/**
 * 成功回执 `defaultsSource` 的唯一计算口径（设计稿 09-8：来源必须与真实取值一致）。
 * - 方案条目补了 schema 或真的改变了生效行数上限 → `workset`；
 * - 否则读工具在省略 schema 时由连接自身默认库兜底 → `connection`；
 * - 其余（请求显式给出 / 没有用到任何默认值）→ `none`。
 */
export function defaultsSourceOf(input: {
  resolution?: { schemaFromPlan?: true; limitFromPlan?: true }
  /** 请求里显式给出的 schema；非空即表示没用到默认值。 */
  requestedSchema?: string
  /** 该工具省略 schema 时会回落到连接自身默认库（SQL 读工具）。 */
  readsSchema?: boolean
}): DefaultsSource {
  if (input.resolution?.schemaFromPlan === true || input.resolution?.limitFromPlan === true) return 'workset'
  if (input.readsSchema === true && input.requestedSchema === undefined) return 'connection'
  return 'none'
}

/** SQL 读取上限与来源硬上限同值：数值只从 shared/limits 取。 */
const SQL_READ_MAX = DEFAULT_QUERY_ROW_LIMIT

/** 来源自身的默认值与硬上限：同一张表同时决定「未指定时用多少」和「最多多少」。 */
type LimitRule = { sourceDefault: number; sourceCap: number }

/** 返回 undefined 表示该 tool + kind 不支持 limit：绝不能把 SQL 上限追加到 Redis/Nacos 参数上。 */
function limitRule(tool: string, kind: string | undefined, family: V2Family): LimitRule | undefined {
  const normalized = kind ?? (tool === 'db_execute' ? 'command' : tool === 'db_read' ? 'table' : undefined)
  if (tool === 'db_read' && normalized === 'table' && family === 'sql') return { sourceDefault: SQL_READ_MAX, sourceCap: SQL_READ_MAX }
  if (tool === 'db_execute' && normalized === 'command' && family === 'sql') return { sourceDefault: SQL_READ_MAX, sourceCap: SQL_READ_MAX }
  if (tool === 'db_read' && normalized === 'topic' && family === 'kafka') return { sourceDefault: KAFKA_READ_DEFAULT, sourceCap: SOURCE_READ_MAX }
  return undefined
}

type LimitComputation = { requestedLimit: number | null; effectiveLimit: number; limitCap: number }

/**
 * 统一上限公式（F6-01）：
 * cap = min(方案上限 ?? 来源上限, 来源上限)；requested = AI 请求值 ?? 来源默认值；
 * effective = min(requested, cap)。
 */
function computeLimit(rule: LimitRule, planLimit: number | undefined, requestedLimit: number | undefined): LimitComputation {
  const limitCap = Math.min(planLimit ?? rule.sourceCap, rule.sourceCap)
  const requested = requestedLimit ?? rule.sourceDefault
  return { requestedLimit: requestedLimit ?? null, effectiveLimit: Math.min(requested, limitCap), limitCap }
}

/** 显式 limit 只接受正整数值：0、负数、小数、字符串一律拒绝，不静默换成默认值。 */
function readRequestedLimit(value: unknown): { ok: true; value?: number } | { ok: false; receipt: Record<string, unknown> } {
  if (value === undefined || value === null) return { ok: true }
  if (typeof value === 'number' && Number.isInteger(value) && value > 0) return { ok: true, value }
  return { ok: false, receipt: v2Failure('INVALID_ARGUMENTS', 'validation', 'limit 须为正整数；本次不会用默认值替代。', { limit: value }) }
}

/**
 * 方案里没有参数通道的默认值：明确登记为 unsupported，不假装生效。
 *
 * 注意这里列的是「来源」层面的限制，与是否属于某个连接无关。
 */
const PLAN_UNSUPPORTED_FIELDS: Record<V2Family, readonly string[]> = {
  // publish 已在 db_execute 落地（直接进派发参数）；brief 只在 v1 的 database_catalog 上有入参，
  // v2 面（db_read/db_describe）未声明该字段，按「当前协议不产出」登记。
  sql: ['brief', 'sql-cross-schema-reference'],
  // Redis 逻辑 DB 由执行文档上下文决定：只做一致性校验，不能当参数下发。
  redis: ['execute-database'],
  // Kafka 默认 Topic 只是提示，不能当允许集合。
  kafka: ['topic-allowlist'],
  nacos: [],
}

/** 方案在状态展示里的默认值摘要：与派发同源，只由条目 `fields` 推出。 */
export type WorksetPlanDefaultsView = WorksetPlanDefaults & {
  limit?: number
  limitCap?: number
  unsupported: readonly string[]
}

/** 每种来源在「读取默认值」口径上使用的 kind：状态展示与派发必须同源。 */
const READ_DEFAULT_KIND: Record<V2Family, string | undefined> = { sql: 'table', redis: undefined, kafka: 'topic', nacos: undefined }

/** `db_status` 用的方案默认值摘要：按来源家族给出真正会生效的键。 */
export function planDefaultsFor(plan: WorksetPlan, family: V2Family): WorksetPlanDefaultsView {
  const fields = planFieldDefaults(plan.fields)
  const kind = READ_DEFAULT_KIND[family]
  const rule = kind === undefined ? undefined : limitRule('db_read', kind, family)
  const computation = rule === undefined ? undefined : computeLimit(rule, fields.limit, undefined)
  const pick = <K extends keyof WorksetPlanDefaults>(key: K): WorksetPlanDefaults[K] | undefined => fields[key]
  const schema = family === 'sql' ? pick('schema') : undefined
  const database = family === 'redis' ? pick('database') : undefined
  const topic = family === 'kafka' ? pick('topic') : undefined
  return {
    ...(schema === undefined ? {} : { schema }),
    ...(database === undefined ? {} : { database }),
    ...(family === 'nacos' && pick('namespaceId') !== undefined ? { namespaceId: pick('namespaceId') } : {}),
    ...(family === 'nacos' && pick('group') !== undefined ? { group: pick('group') } : {}),
    ...(topic === undefined ? {} : { topic }),
    ...(computation === undefined ? {} : { limit: computation.effectiveLimit, limitCap: computation.limitCap }),
    unsupported: [...UNSUPPORTED[family], ...PLAN_UNSUPPORTED_FIELDS[family]],
  }
}

/** 只补该 kind 真正向适配器传递的定位字段：没有参数通道的默认值不算已生效。 */
const RESOURCE_DEFAULT_FIELDS: Record<string, readonly string[]> = {
  'redis:db_list:key': ['database'],
  'redis:db_read:key': ['database'],
  'kafka:db_read:topic': ['topic'],
  'nacos:db_list:config': ['namespaceId', 'group'],
  'nacos:db_list:config_version': ['namespaceId', 'group'],
  'nacos:db_list:service': ['namespaceId', 'group'],
  'nacos:db_describe:config': ['namespaceId', 'group'],
  'nacos:db_describe:service': ['namespaceId', 'group'],
  'nacos:db_read:config': ['namespaceId', 'group'],
  'nacos:db_read:config_version': ['namespaceId', 'group'],
}

/** 回执文案：必须说明实际用了多少行、是否被收窄、是否已到顶。 */
function limitNote(value: LimitComputation): string {
  if (value.requestedLimit === null) return `limit 未指定，使用有效默认值 ${value.effectiveLimit}（上限 ${value.limitCap}）。`
  if (value.requestedLimit > value.limitCap) return `limit 已从 ${value.requestedLimit} 收窄到方案上限 ${value.limitCap}。`
  return `limit ${value.effectiveLimit} 在方案上限 ${value.limitCap} 之内。`
}

export type PlanFieldsOutcome =
  | {
    ok: true
    args: Record<string, unknown>
    notes: readonly string[]
    limitCap?: number
    applied?: WorksetAppliedLimit
    /** 默认 schema 由方案条目补齐：回执 `defaultsSource` 据此判断真实来源。 */
    schemaFromPlan?: true
    /** 方案真的改变了生效行数上限：同上，只有真实贡献才算 `workset`。 */
    limitFromPlan?: true
  }
  | { ok: false; receipt: Record<string, unknown> }

/**
 * 方案字段落地：把条目 `fields` 里的业务参数补成派发参数。
 *
 * 只剩三件事：SQL 的 schema / publish / limit，Redis 逻辑 DB 的一致性校验，
 * Nacos 与 Kafka 的定位字段默认值。显式给出的值不会被静默改写——与方案默认冲突时拒绝。
 * 这里不判断「连接是否在方案内」：方案不限定连接。
 */
export function applyPlanFields(input: {
  plan: WorksetPlan
  tool: string
  kind?: string
  family: V2Family
  args: Record<string, unknown>
  connection: ConnectionRef
}): PlanFieldsOutcome {
  const defaults = planFieldDefaults(input.plan.fields)
  const args: Record<string, unknown> = { ...input.args }
  const notes: string[] = []
  const limit = readRequestedLimit(args.limit)
  if (!limit.ok) return { ok: false, receipt: limit.receipt }

  let schemaFromPlan: true | undefined
  if (input.family === 'sql') {
    if (defaults.schema !== undefined && args.schema === undefined) {
      args.schema = defaults.schema
      schemaFromPlan = true
      notes.push(`schema 未指定，使用方案默认 ${defaults.schema}。`)
    }
    if (input.tool === 'db_execute' && defaults.publish !== undefined) {
      if (args.publish !== undefined && args.publish !== defaults.publish) {
        return { ok: false, receipt: v2Failure('TARGET_CONFLICT', 'validation', 'publish 与已确认方案不一致。', { rejected: 'publish' }) }
      }
      args.publish = defaults.publish
    }
  }

  if (input.family === 'redis' && defaults.database !== undefined) {
    // 实际逻辑 DB 由执行文档上下文决定：与方案默认不一致时只能拒绝，不能替用户切库。
    const actual = input.connection.database
    if (actual !== undefined && actual !== '' && String(actual) !== defaults.database) {
      return {
        ok: false,
        receipt: v2Failure('TARGET_CONFLICT', 'validation', `连接当前逻辑 DB 是 ${actual}，与方案默认 DB ${defaults.database} 不一致。`, {
          connectionId: input.connection.id,
          planDatabase: defaults.database,
          currentDatabase: actual,
          help: '不会为了符合方案静默切换逻辑 DB：请在连接上切到方案 DB，或调整方案默认值。本次零登录、零派发。',
        }),
      }
    }
  }

  for (const field of RESOURCE_DEFAULT_FIELDS[`${input.family}:${input.tool}:${input.kind ?? ''}`] ?? []) {
    const planned = (defaults as Record<string, unknown>)[field]
    if (planned === undefined || planned === null || planned === '') continue
    const asked = args[field] === undefined || args[field] === null || args[field] === '' ? undefined : String(args[field])
    if (asked !== undefined && asked !== String(planned)) {
      return {
        ok: false,
        receipt: v2Failure('TARGET_CONFLICT', 'validation', `${field}「${asked}」与方案默认「${String(planned)}」不一致。`, {
          connectionId: input.connection.id,
          rejected: field,
          planDefault: String(planned),
          help: '方案默认值只能在省略时补齐；显式不同不会被静默改写。本次零登录、零派发。',
        }),
      }
    }
    if (asked === undefined) {
      args[field] = planned
      notes.push(`${field} 未指定，使用方案默认 ${String(planned)}。`)
    }
  }

  const rule = limitRule(input.tool, input.kind, input.family)
  const computation = rule === undefined ? undefined : computeLimit(rule, defaults.limit, limit.value)
  if (computation !== undefined) {
    args.limit = computation.effectiveLimit
    notes.push(limitNote(computation))
  }
  // 方案只有真的改变了生效值才算「来自工作集」：与无方案取值比对，避免来源标签失真。
  const baselineLimit = computation === undefined || rule === undefined
    ? undefined
    : Math.min(limit.value ?? rule.sourceDefault, rule.sourceCap)
  const limitFromPlan = computation !== undefined && baselineLimit !== undefined && computation.effectiveLimit !== baselineLimit
  return {
    ok: true,
    args,
    notes,
    ...(computation === undefined ? {} : {
      limitCap: computation.limitCap,
      applied: { requestedLimit: computation.requestedLimit, effectiveLimit: computation.effectiveLimit, limitCap: computation.limitCap },
    }),
    ...(schemaFromPlan === undefined ? {} : { schemaFromPlan }),
    ...(limitFromPlan ? { limitFromPlan: true as const } : {}),
  }
}