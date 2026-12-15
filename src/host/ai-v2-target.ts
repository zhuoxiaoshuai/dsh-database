import type { ConnectionRef } from './connection-view.ts'
import { normalizeEnvironment } from '../shared/connection-permission.ts'

/**
 * v2 工具共用的目标判定与参数校验（方案第 4 节）。
 *
 * 与 v1 的差别只在于「一次判定」：先把候选收窄到家族/环境，再按显式 id 或名称匹配，
 * 省略目标时只在唯一候选上放行。任何歧义都在派发前返回结构化回执，不做逐个探测。
 */

export type V2Family = 'sql' | 'redis' | 'kafka' | 'nacos'
export const V2_FAMILIES: readonly V2Family[] = ['sql', 'redis', 'kafka', 'nacos']
export const V2_ENVIRONMENTS = ['sit', 'uat', 'pvt'] as const

const FAMILY_LABEL: Record<V2Family, string> = { sql: 'SQL', redis: 'Redis', kafka: 'Kafka', nacos: 'Nacos' }

/** 单条候选的模型可见摘要：不含 SQL 正文、不含密码，只够判断「该选哪一条」。 */
export function v2Candidate(item: ConnectionRef): Record<string, unknown> {
  return {
    connectionId: item.id,
    name: item.name,
    dialect: item.dialect,
    environment: item.environment,
    live: item.live,
    readOnly: item.readOnly,
    lastActive: item.lastActive,
    ...(item.live && item.generation ? { generation: item.generation } : {}),
  }
}

/** 已解析目标的归属信息：回执里统一带这一份，避免模型自己拼。 */
export function v2TargetMeta(connection: ConnectionRef): Record<string, unknown> {
  return {
    connectionId: connection.id,
    ...(connection.generation ? { generation: connection.generation } : {}),
    name: connection.name,
    dialect: connection.dialect,
    environment: connection.environment,
    readOnly: connection.readOnly,
  }
}

/** 失败回执骨架：category/code/retryable 由这里定，外层统一信封只补缺失字段。 */
export function v2Failure(code: string, category: string, error: string, extra: Record<string, unknown> = {}, retryable = true): Record<string, unknown> {
  return { ok: false, category, code, retryable, error, message: error, ...extra }
}

type TextRead = { ok: true; value?: string } | { ok: false; receipt: Record<string, unknown> }

/** 可选文本的读法唯一一份：非字符串、trim 后为空都返回 undefined，不做隐式类型转换。 */
export function v2TextOf(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed || undefined
}

/** 文本参数统一 trim；类型不对直接拒绝，不把数字/对象悄悄转成字符串。 */
export function readV2Text(label: string, value: unknown): TextRead {
  if (value === undefined || value === null) return { ok: true }
  if (typeof value !== 'string') return { ok: false, receipt: v2Failure('INVALID_ARGUMENTS', 'validation', `${label} 须为字符串。`) }
  const trimmed = value.trim()
  return { ok: true, value: trimmed || undefined }
}

export function readV2Environment(value: unknown): { ok: true; value?: string } | { ok: false; receipt: Record<string, unknown> } {
  if (value === undefined || value === null || value === '') return { ok: true }
  if (typeof value !== 'string') return { ok: false, receipt: v2Failure('INVALID_ARGUMENTS', 'validation', 'environment 须为字符串。') }
  const normalized = normalizeEnvironment(value)
  // 未知环境不再静默变成「未设置」：那会把范围悄悄放宽，与「显式条件求交集」相反。
  if (normalized === 'unset') {
    return { ok: false, receipt: v2Failure('INVALID_ARGUMENTS', 'validation', 'environment 须为 sit、uat 或 pvt。', { allowed: [...V2_ENVIRONMENTS] }) }
  }
  return { ok: true, value: normalized }
}

export function readV2Family(value: unknown): { ok: true; value?: V2Family } | { ok: false; receipt: Record<string, unknown> } {
  if (value === undefined || value === null || value === '') return { ok: true }
  if (typeof value === 'string' && (V2_FAMILIES as readonly string[]).includes(value)) return { ok: true, value: value as V2Family }
  return { ok: false, receipt: v2Failure('INVALID_ARGUMENTS', 'validation', 'family 须为 sql、redis、kafka 或 nacos。', { allowed: [...V2_FAMILIES] }) }
}

/** 拒绝无关参数：宿主参数根是开放的，不主动拦就会把拼错的字段静默忽略。 */
export function rejectV2Args(tool: string, args: Record<string, unknown>, allowed: readonly string[]): Record<string, unknown> | undefined {
  const unknown = Object.keys(args).filter(key => !allowed.includes(key) && args[key] !== undefined)
  if (unknown.length === 0) return undefined
  return v2Failure('INVALID_ARGUMENTS', 'validation', `${tool} 不接受参数：${unknown.join('、')}。`, {
    rejected: unknown,
    accepted: [...allowed],
  })
}

export type V2TargetOutcome =
  | { ok: true; connection: ConnectionRef }
  | { ok: false; receipt: Record<string, unknown> }

/** 解析结果额外带来源：写入只认 explicit，不能靠「参数存在」自己判断。 */
export type V2ResolvedTarget =
  | { ok: true; connection: ConnectionRef; source: 'explicit' | 'unique' }
  | { ok: false; receipt: Record<string, unknown> }

function notFound(input: {
  family: V2Family
  environment?: string
  scope: readonly ConnectionRef[]
  target?: string
  connectionId?: string
}): { ok: false; receipt: Record<string, unknown> } {
  const label = FAMILY_LABEL[input.family]
  const searched = {
    family: input.family,
    ...(input.environment ? { environment: input.environment } : {}),
    ...(input.target ? { target: input.target } : {}),
    ...(input.connectionId ? { connectionId: input.connectionId } : {}),
    targetCount: input.scope.length,
  }
  return {
    ok: false,
    receipt: v2Failure('TARGET_NOT_FOUND', 'validation', `没有匹配的${label}目标。`, {
      // 只给范围内前 10 个名称：说明搜索范围，又不把整张连接表倒进上下文。
      searched,
      available: input.scope.slice(0, 10).map(item => ({ connectionId: item.id, name: item.name, environment: item.environment, live: item.live })),
      ...(input.scope.length > 10 ? { availableOmitted: input.scope.length - 10 } : {}),
      help: '按 searched 的范围核对 target/connectionId；要放宽范围就去掉 environment 或先调 db_status。',
    }),
  }
}

function ambiguous(candidates: readonly ConnectionRef[], reason: string): { ok: false; receipt: Record<string, unknown> } {
  return {
    ok: false,
    receipt: v2Failure('AMBIGUOUS_TARGET', 'validation', reason, {
      candidateCount: candidates.length,
      candidates: candidates.slice(0, 10).map(v2Candidate),
      ...(candidates.length > 10 ? { candidatesOmitted: candidates.length - 10 } : {}),
      help: '把候选里的 connectionId 回填到 target 或 connectionId 后重试；不要按列表顺序猜。',
    }),
  }
}

/**
 * 目标判定只做一次：显式 connectionId > 显式 target 名称 > 范围内唯一候选。
 * 不读执行记录、不读工作台，也不登录任何候选。
 */
export function resolveV2Target(input: {
  refs: readonly ConnectionRef[]
  family: V2Family
  target?: unknown
  connectionId?: unknown
  generation?: unknown
  environment?: unknown
}): V2ResolvedTarget {
  const target = readV2Text('target', input.target)
  if (!target.ok) return { ok: false, receipt: target.receipt }
  const connectionId = readV2Text('connectionId', input.connectionId)
  if (!connectionId.ok) return { ok: false, receipt: connectionId.receipt }
  const generation = readV2Text('generation', input.generation)
  if (!generation.ok) return { ok: false, receipt: generation.receipt }
  const environment = readV2Environment(input.environment)
  if (!environment.ok) return { ok: false, receipt: environment.receipt }

  const label = FAMILY_LABEL[input.family]
  const declaredTarget = target.value
  const declaredId = connectionId.value
  const declaredGeneration = generation.value
  const env = environment.value
  const scope = input.refs.filter(item => item.family === input.family && (env === undefined || item.environment === env))

  if (declaredId !== undefined) {
    const found = input.refs.find(item => item.id === declaredId)
    if (!found) return notFound({ family: input.family, environment: env, scope, connectionId: declaredId })
    if (found.family !== input.family) {
      return { ok: false, receipt: v2Failure('TARGET_CONFLICT', 'validation', `连接「${found.name}」不是${label}数据源。`, { target: v2Candidate(found) }) }
    }
    if (env !== undefined && found.environment !== env) {
      return { ok: false, receipt: v2Failure('TARGET_CONFLICT', 'validation', `连接「${found.name}」的环境是 ${found.environment}，与 environment=${env} 冲突。`, { target: v2Candidate(found) }) }
    }
    if (declaredTarget !== undefined && declaredTarget !== found.name && declaredTarget !== found.id) {
      return { ok: false, receipt: v2Failure('TARGET_CONFLICT', 'validation', `target「${declaredTarget}」与 connectionId 指向不同目标。`, { target: v2Candidate(found), rejectedTarget: declaredTarget }) }
    }
    if (declaredGeneration !== undefined && found.generation !== declaredGeneration) {
      return { ok: false, receipt: v2Failure('CONNECTION_STALE', 'connection-changed', 'generation 已过期：连接可能已重连。', { target: v2Candidate(found) }) }
    }
    return { ok: true, connection: found, source: 'explicit' }
  }

  if (declaredTarget !== undefined) {
    const matches = scope.filter(item => item.name === declaredTarget || item.id === declaredTarget)
    if (matches.length === 0) return notFound({ family: input.family, environment: env, scope, target: declaredTarget })
    if (matches.length > 1) return ambiguous(matches, `target「${declaredTarget}」命中 ${matches.length} 个${label}目标。`)
    const only = matches[0]
    if (declaredGeneration !== undefined && only.generation !== declaredGeneration) {
      return { ok: false, receipt: v2Failure('CONNECTION_STALE', 'connection-changed', 'generation 已过期：连接可能已重连。', { target: v2Candidate(only) }) }
    }
    return { ok: true, connection: only, source: 'explicit' }
  }

  if (declaredGeneration !== undefined) {
    return { ok: false, receipt: v2Failure('INVALID_ARGUMENTS', 'validation', 'generation 需与 connectionId 或 target 一起传。') }
  }
  if (scope.length === 0) return notFound({ family: input.family, environment: env, scope })
  const live = scope.filter(item => item.live && !!item.generation)
  if (live.length === 1) return { ok: true, connection: live[0], source: 'unique' }
  if (live.length === 0 && scope.length === 1) return { ok: true, connection: scope[0], source: 'unique' }
  if (live.length === 0) return ambiguous(scope, `范围内有 ${scope.length} 个${label}目标，但都不在线。`)
  return ambiguous(live, `范围内有 ${live.length} 个在线${label}目标，无法确定用哪一个。`)
}

/** 离线目标沿用现有按需登录；登录失败按原错误上抛，由统一信封分类（不在这里改写语义）。 */
/** 登录阶段失败：业务请求一次都没派发，回执与 attempt 都必须按 check/none 处理。 */
function markLoginFailure(error: unknown): unknown {
  const detail = error !== null && typeof error === 'object' ? error as Record<string, unknown> : undefined
  if (detail && Object.isExtensible(detail)) {
    try {
      Object.assign(detail, { phase: 'check', effect: 'none' })
      return detail
    } catch { /* 冻结对象走下面的同形副本 */ }
  }
  const wrapped = new Error(error instanceof Error ? error.message : String(error))
  if (detail) {
    for (const key of ['code', 'category', 'errno', 'sqlState', 'vendorCode', 'databaseCode', 'details'] as const) {
      if (detail[key] !== undefined) (wrapped as unknown as Record<string, unknown>)[key] = detail[key]
    }
  }
  Object.assign(wrapped, { phase: 'check', effect: 'none' })
  return wrapped
}

/** 登录前失败的统一标记：没有派发业务请求。 */
const CHECK_ONLY = { phase: 'check', effect: 'none' } as const

/** 目标固定后的异常：保留原始结构化字段并附加目标快照，供失败信封回溯归属。 */
export function attachAiTarget(error: unknown, connection: ConnectionRef): unknown {
  const target = v2TargetMeta(connection)
  if (error && typeof error === 'object') {
    // 内层（登录后）目标更接近实际派发：外层包裹不得用登录前的旧代次覆盖。
    if ('aiTarget' in error && (error as { aiTarget?: unknown }).aiTarget !== undefined) return error
    try {
      if (Object.isExtensible(error)) return Object.assign(error, { aiTarget: target })
    } catch { /* 继续走副本路径 */ }
    try {
      const copy = Object.create(Object.getPrototypeOf(error)) as Record<string, unknown>
      for (const key of ['name', 'message', 'stack']) {
        if (key in error) copy[key] = (error as Record<string, unknown>)[key]
      }
      return Object.assign(copy, error, { aiTarget: target })
    } catch { /* 继续走包装路径 */ }
  }
  return Object.assign(new Error(typeof error === 'string' && error ? error : '操作失败。'), { aiTarget: target, original: error })
}

export async function ensureV2TargetLive(input: {
  service: { ensureAiConnection?(id: string, signal?: AbortSignal): Promise<unknown> }
  refs(): readonly ConnectionRef[]
  connection: ConnectionRef
  signal?: AbortSignal
}): Promise<V2TargetOutcome> {
  const { connection } = input
  if (connection.live && connection.generation) return { ok: true, connection }
  const login = input.service.ensureAiConnection
  if (!login) {
    return { ok: false, receipt: v2Failure('CONNECTION_OFFLINE', 'connection-missing', `目标「${connection.name}」未登录。`, { connectionId: connection.id, target: v2TargetMeta(connection), ...CHECK_ONLY }) }
  }
  try {
    await login.call(input.service, connection.id, input.signal)
  } catch (error) {
    throw markLoginFailure(error)
  }
  const current = input.refs().find(item => item.id === connection.id)
  if (!current || !current.live || !current.generation) {
    return { ok: false, receipt: v2Failure('CONNECTION_OFFLINE', 'connection-missing', `目标「${connection.name}」仍未就绪。`, { connectionId: connection.id, target: v2TargetMeta(connection), ...CHECK_ONLY }) }
  }
  return { ok: true, connection: current }
}
