import type { ConnectionRef } from './connection-view.ts'
import { canAiWrite } from '../shared/connection-permission.ts'
import { AI_EXECUTE_MAX_STATEMENTS, DEFAULT_QUERY_ROW_LIMIT, SQL_CATALOG_MAX_OFFSET } from '../shared/limits.ts'
import { V2_DEDICATED_TOOLS, V2_TOOL_NAMES } from './ai-tools-v2.ts'
import { sourceFamilyOf, V2_SOURCE_KINDS } from './ai-tools-v2-sources.ts'
import { resolveV2Target, v2Failure, type V2Family, type V2ResolvedTarget } from './ai-v2-target.ts'

/**
 * 工作集（workset）数据库侧能力（方案 §6.1）。
 *
 * 只做宿主内部声明，不注册 AI 工具或公共 HTTP 路由：
 * - `worksetTargets`：本地连接引用投影，打开列表不登录、不读工作台与执行记录；
 * - `describeWorksetTarget`：该目标可用的工具、资源种类、上限与不支持项；
 * - `resolveWorksetTarget`：与派发共用 `resolveV2Target`，多候选不猜；
 * - `prepareWorksetTargets`：见 `workset-prepare.ts`，默认不触及远端。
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

/** 工作集保存的目标方案：AI 侧只能看到范围、上限与默认值，看不到凭据。 */
export type WorksetPlanTarget = {
  id: string
  family: V2Family
  schema?: string
  tables?: readonly string[]
  defaults?: { limit?: number }
  limits?: { readRows?: number }
}

export type WorksetPlan = {
  sessionId: string
  revision: number
  targets: readonly WorksetPlanTarget[]
  limits?: { readRows?: number }
}

export type PlannedTargetOutcome =
  | { ok: true; connection: ConnectionRef; args: Record<string, unknown>; notes: readonly string[] }
  | { ok: false; receipt: Record<string, unknown> }

/**
 * 方案级解析（F4-09）：先判范围，再套上限与默认值，最后复用 `resolveV2Target`。
 * 范围外目标必须明确拒绝，不能悄悄按「最近活跃」落到别的连接。
 */
export function resolvePlannedTarget(input: {
  refs: readonly ConnectionRef[]
  plan: WorksetPlan
  tool: string
  args: Record<string, unknown>
}): PlannedTargetOutcome {
  const requestedId = typeof input.args.connectionId === 'string' && input.args.connectionId ? input.args.connectionId : undefined
  const requestedName = typeof input.args.target === 'string' && input.args.target ? input.args.target : undefined
  const requested = requestedId ?? requestedName
  const planned = input.plan.targets.find(item => item.id === requested)
  if (requested !== undefined && planned === undefined) {
    return {
      ok: false,
      receipt: v2Failure('TARGET_OUT_OF_PLAN', 'validation', `目标不在当前方案内：${requested}。`, {
        plan: { sessionId: input.plan.sessionId, revision: input.plan.revision },
        allowed: input.plan.targets.map(item => item.id).slice(0, 10),
        help: '先把目标加入方案，或改用方案内的 connectionId；本次零登录、零派发。',
      }),
    }
  }
  const chosen = planned ?? (input.plan.targets.length === 1 ? input.plan.targets[0] : undefined)
  if (chosen === undefined) {
    return {
      ok: false,
      receipt: v2Failure('TARGET_REQUIRED', 'validation', '方案里有多个目标：请回填 connectionId。', {
        allowed: input.plan.targets.map(item => item.id).slice(0, 10),
      }),
    }
  }
  const resolved = resolveV2Target({ refs: input.refs, family: chosen.family, connectionId: chosen.id })
  if (!resolved.ok) return { ok: false, receipt: resolved.receipt }

  const notes: string[] = []
  const args: Record<string, unknown> = {
    ...input.args,
    connectionId: resolved.connection.id,
    ...(resolved.connection.generation ? { generation: resolved.connection.generation } : {}),
  }
  delete args.target
  if (chosen.schema !== undefined && args.schema === undefined) {
    args.schema = chosen.schema
    notes.push(`schema 未指定，使用方案默认 ${chosen.schema}。`)
  }
  if (input.tool === 'db_read') {
    const planCap = input.plan.limits?.readRows ?? chosen.limits?.readRows
    const cap = Math.min(planCap ?? DEFAULT_QUERY_ROW_LIMIT, DEFAULT_QUERY_ROW_LIMIT)
    const asked = typeof input.args.limit === 'number' && Number.isFinite(input.args.limit) ? input.args.limit : undefined
    const effective = asked === undefined ? Math.min(chosen.defaults?.limit ?? cap, cap) : Math.min(asked, cap)
    if (asked !== undefined && asked > cap) notes.push(`limit 已从 ${asked} 收窄到方案上限 ${cap}。`)
    if (asked === undefined) notes.push(`limit 未指定，使用有效默认值 ${effective}。`)
    if (effective !== input.args.limit) args.limit = effective
  }
  return { ok: true, connection: resolved.connection, args, notes }
}
