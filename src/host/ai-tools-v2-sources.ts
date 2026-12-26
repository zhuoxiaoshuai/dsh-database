import type { AiToolContext } from './ai-tool-registration.ts'
import type { ToolExecution } from './ai-tool-context.ts'
import type { ConnectionRef } from './connection-view.ts'
import type { AiDocumentPort, NacosAiPort, RedisAiPort } from './ai-service-ports.ts'
import { v2Failure, v2TargetMeta, v2TextOf, type V2Family } from './ai-v2-target.ts'
import type { WorksetAppliedLimit } from './workset-capabilities.ts'
import { runRedisAiOperation } from './data-sources/redis/ai-actions.ts'
import { runKafkaAiOperation } from './data-sources/kafka/ai-actions.ts'
import { runNacosAiOperation } from './data-sources/nacos/ai-actions.ts'
import { formatKafkaCommand } from '../shared/kafka-command.mjs'

/** 各源参数的上限只在这里维护一份，预检与适配器共用。 */
const KAFKA_PARTITION_MAX = 100000
const KAFKA_TIMESTAMP_MAX = 8640000000000000
const REDIS_OFFSET_MAX = 1000000
const NACOS_TEXT_MAX = 256

type Parsed<T> = { ok: true; value: T } | { ok: false; receipt: Record<string, unknown> }

/**
 * A2 · 跨源公共入口（db_list / db_describe / db_read / db_execute）。
 *
 * 目标判定、登录和回执骨架在 ai-tools-v2.ts 与本目录的 ai-v2-target.ts；
 * 这里只负责「kind → 家族适配器 → 原有受控执行体」的映射，并依据**真实返回**
 * 生成续页（Redis 游标、Kafka nextCursor/位点、Nacos pageNo/total）。
 *
 * 设计边界（方案 3.2）：
 * - Redis 没有独立的元数据读取动作，所以不支持 describe key；看 TTL 也不能靠拉大值。
 * - Kafka 只做受控动作，没有通用文本执行；写操作仍走五个专属工具。
 * - Nacos 写配置仍走 nacos_config_write；公共入口只读，保留正文保护与 MD5。
 */
export type SourceV2Ports = RedisAiPort & AiDocumentPort & NacosAiPort

export type V2SourceKind = 'key' | 'topic' | 'group' | 'namespace' | 'config' | 'config_version' | 'service' | 'redis'
export type V2SourceTool = 'list' | 'describe' | 'read' | 'execute'

const KIND_FAMILY: Record<V2SourceKind, V2Family> = {
  key: 'redis',
  topic: 'kafka',
  group: 'kafka',
  namespace: 'nacos',
  config: 'nacos',
  config_version: 'nacos',
  service: 'nacos',
  redis: 'redis',
}

/** 每个公共入口支持的资源种类；能力声明与校验都用这一份，避免两处漂移。 */
export const V2_SOURCE_KINDS: Record<V2SourceTool, readonly V2SourceKind[]> = {
  list: ['key', 'topic', 'group', 'namespace', 'config', 'config_version', 'service'],
  describe: ['topic', 'group', 'config', 'service'],
  read: ['key', 'topic', 'config', 'config_version'],
  execute: ['redis'],
}

export function sourceFamilyOf(kind: string): V2Family | undefined {
  return (KIND_FAMILY as Record<string, V2Family>)[kind]
}

export function supportsSourceKind(tool: V2SourceTool, kind: string): boolean {
  return (V2_SOURCE_KINDS[tool] as readonly string[]).includes(kind)
}

type Pending = Record<string, unknown>

function missingArgs(tool: V2SourceTool, kind: string, missing: string[], help?: string): Pending {
  return v2Failure('MISSING_ARGUMENT', 'validation', `${tool} kind=${kind} 缺少 ${missing.join('、')}。`, {
    missing,
    ...(help ? { help } : {}),
  })
}

function absent(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === 'string' && value.trim() === '')
}

function badArgs(message: string, extra: Record<string, unknown> = {}): Pending {
  return v2Failure('INVALID_ARGUMENTS', 'validation', message, extra)
}

/** 每种 kind 接受的专属字段；公共参数之外的字段一律拒绝，避免拼错后静默忽略。 */
const COMMON_ARGS = ['target', 'connectionId', 'generation', 'environment', 'kind'] as const
const KIND_ARGS: Record<V2SourceTool, Partial<Record<V2SourceKind, readonly string[]>>> = {
  list: {
    key: ['search', 'cursor', 'database'],
    topic: ['search', 'cursor', 'groupId'],
    group: ['search', 'cursor', 'topic'],
    namespace: [],
    config: ['namespaceId', 'group', 'dataId', 'pageNo', 'pageSize'],
    config_version: ['namespaceId', 'group', 'dataId', 'pageNo', 'pageSize'],
    service: ['namespaceId', 'group', 'serviceName', 'pageNo', 'pageSize'],
  },
  describe: {
    topic: ['name', 'detail', 'timestamp'],
    group: ['name', 'detail', 'topic'],
    config: ['name', 'detail', 'namespaceId', 'group'],
    service: ['name', 'namespaceId', 'group', 'clusterName', 'pageNo', 'pageSize'],
  },
  read: {
    key: ['name', 'cursor', 'offset', 'database'],
    topic: ['name', 'partition', 'from', 'offset', 'limit'],
    config: ['name', 'namespaceId', 'group', 'unmask'],
    config_version: ['name', 'namespaceId', 'group', 'historyId'],
  },
  execute: { redis: ['command'] },
}

function rejectKindArgs(tool: V2SourceTool, kind: V2SourceKind, args: Record<string, unknown>): Pending | undefined {
  const allowed = [...COMMON_ARGS, ...(KIND_ARGS[tool][kind] ?? [])]
  const rejected = Object.keys(args).filter(key => !allowed.includes(key) && args[key] !== undefined)
  if (rejected.length === 0) return undefined
  return badArgs(`${tool} kind=${kind} 不接受参数：${rejected.join('、')}。`, { rejected, accepted: allowed })
}

/** Nacos 服务端对 dataId / serviceName 的长度上限（底层配置服务按 256 校验）。 */
const NACOS_NAME_MAX = 256

/** 公共参数 name 会映射成 dataId/serviceName：预检必须按映射后的目标校验。 */
function nacosNameCheck(mapped: 'dataId' | 'serviceName', value: string): Pending | undefined {
  if (value.length > NACOS_NAME_MAX) {
    return v2Failure('INVALID_ARGUMENTS', 'validation', `${mapped} 最多 ${NACOS_NAME_MAX} 个字符。`, { name: value, maxLength: NACOS_NAME_MAX })
  }
  // serviceName 参与服务端路径与查询拼装：空白和 / \ ? # 会改变语义。
  if (mapped === 'serviceName' && /[\s/\\?#]/.test(value)) {
    return badArgs('serviceName 不能包含空白或 / \\ ? #。', { name: value, rejected: ['name'] })
  }
  return undefined
}

/**
 * 条件参数的前置校验与静态解析：在解析目标之后、按需登录之前调用一次。
 * 缺参和互斥冲突不应因为目标离线而先触发一次连接；解析结果随当前调用传入执行体复用，
 * 连接状态、工作集版本与权限等动态条件仍在执行阶段复核。
 */
export function precheckSourceArgs(tool: V2SourceTool, kind: string, args: Record<string, unknown>): Parsed<PreparedSourceArgs | undefined> {
  const failed = (receipt: Pending): Parsed<PreparedSourceArgs | undefined> => ({ ok: false, receipt })
  const passed = (prepared?: PreparedSourceArgs): Parsed<PreparedSourceArgs | undefined> => ({ ok: true, value: prepared })

  if (!supportsSourceKind(tool, kind)) {
    return failed(v2Failure('UNSUPPORTED_KIND', 'validation', `${tool} 不支持 kind=${kind}。`, { supported: [...V2_SOURCE_KINDS[tool]] }))
  }
  const kindArgs = rejectKindArgs(tool, kind as V2SourceKind, args)
  if (kindArgs) return failed(kindArgs)
  if (tool === 'execute') {
    return absent(args.command) ? failed(missingArgs(tool, kind, ['command'])) : passed()
  }
  if (tool === 'list') {
    // Redis Key 的分页游标是字符串（集群形如 0:123），不能交给 Kafka 的十进制规则。
    if (kind === 'key') {
      const scan = parseRedisListArgs(args)
      return scan.ok ? passed() : failed(scan.receipt)
    }
    // 列命名空间本来就不需要 namespaceId；config/config_version/service 才需要。
    const nacosKind = kind === 'config' || kind === 'config_version' || kind === 'service'
    if (nacosKind) {
      const scope = parseNacosScope(args)
      if (!scope.ok) return failed(scope.receipt)
      if (typeof args.namespaceId !== 'string') {
        return failed(missingArgs(tool, kind, ['namespaceId'], 'public 命名空间传 public 或空字符串。'))
      }
      const missing = kind === 'config_version'
        ? [absent(args.group) ? 'group' : '', absent(args.dataId) ? 'dataId' : ''].filter(Boolean)
        : []
      if (missing.length) return failed(missingArgs(tool, kind, missing))
      if (typeof args.dataId === 'string') {
        const nameCheck = nacosNameCheck('dataId', args.dataId)
        if (nameCheck) return failed(nameCheck)
      }
      const page = parseNacosPage(args)
      if (!page.ok) return failed(page.receipt)
      const namespaceId = scope.value.namespaceId as string
      // 列表适配器按原始 scope 字符串派发（不像 read/describe 再 requireText），这里保持原样。
      if (kind === 'service') {
        return passed({
          tool: 'list', kind, namespaceId,
          ...(scope.value.group ? { group: scope.value.group } : {}),
          ...(scope.value.serviceName ? { serviceName: scope.value.serviceName } : {}),
          page: page.value,
        })
      }
      if (kind === 'config_version') {
        return passed({ tool: 'list', kind, namespaceId, group: scope.value.group as string, dataId: scope.value.dataId as string, page: page.value })
      }
      return passed({
        tool: 'list', kind, namespaceId,
        ...(scope.value.group ? { group: scope.value.group } : {}),
        ...(scope.value.dataId ? { dataId: scope.value.dataId } : {}),
        page: page.value,
      })
    }
    // 关联查询与名称搜索互斥：两者都带会让实际派发的命令只剩其中一个语义。
    if (kind === 'group' && !absent(args.topic) && args.search !== undefined) {
      return failed(badArgs('关联查询不接受 search：去掉 topic 后按名称分页。', { rejected: ['search'] }))
    }
    if (kind === 'topic' && !absent(args.groupId) && args.search !== undefined) {
      return failed(badArgs('关联查询不接受 search：去掉 groupId 后按名称分页。', { rejected: ['search'] }))
    }
    const kafkaError = kafkaListPrecheck(args, kind)
    return kafkaError ? failed(kafkaError) : passed()
  }
  // Redis Key 按原始字节串处理：首尾空格可能是 Key 的一部分，不能按 trim 后的空串判缺参。
  if (tool === 'read' && kind === 'key') {
    if (typeof args.name !== 'string' || args.name === '') return failed(missingArgs(tool, kind, ['name']))
    const parsed = parseRedisReadArgs(args)
    if (!parsed.ok) return failed(parsed.receipt)
    return passed({
      tool: 'read',
      kind: 'key',
      key: args.name,
      cursor: v2TextOf(args.cursor) ?? '0',
      ...(parsed.value.offset !== undefined ? { offset: parsed.value.offset } : {}),
      ...(args.database === undefined ? {} : { database: args.database }),
    })
  }
  if (absent(args.name)) return failed(missingArgs(tool, kind, ['name']))
  // Nacos 的公共 name 会映射成 dataId/serviceName：按映射后的字段校验长度与字符集。
  if (kind === 'config' || kind === 'config_version' || kind === 'service') {
    const nameCheck = nacosNameCheck(kind === 'service' ? 'serviceName' : 'dataId', String(args.name))
    if (nameCheck) return failed(nameCheck)
  }
  if (tool === 'read') {
    if (kind === 'topic') {
      const plan = parseKafkaReadArgs(args, String(args.name))
      return plan.ok ? passed({ tool: 'read', kind: 'topic', plan: plan.value }) : failed(plan.receipt)
    }
    // Nacos 配置类都按 namespace + group 定位；历史版本另需 historyId。Redis Key 不需要。
    if (kind !== 'config' && kind !== 'config_version') return passed()
    const scope = parseNacosScope(args)
    if (!scope.ok) return failed(scope.receipt)
    if (typeof args.namespaceId !== 'string') return failed(missingArgs(tool, kind, ['namespaceId'], 'public 命名空间传 public 或空字符串。'))
    const missing = [absent(args.group) ? 'group' : '', kind === 'config_version' && absent(args.historyId) ? 'historyId' : ''].filter(Boolean)
    if (missing.length) return failed(missingArgs(tool, kind, missing))
    // 适配器仍按 requireText 取值：group/dataId/historyId 去首尾空白，namespaceId 由 parseNacosScope trim。
    const namespaceId = scope.value.namespaceId as string
    const group = v2TextOf(args.group) as string
    const dataId = v2TextOf(args.name)
    if (dataId === undefined) return failed(missingArgs(tool, kind, ['name']))
    if (kind === 'config_version') {
      return passed({ tool: 'read', kind, namespaceId, group, dataId, historyId: v2TextOf(args.historyId) as string })
    }
    if (args.unmask !== undefined && typeof args.unmask !== 'boolean') {
      return failed(badArgs('unmask 须为布尔值。', { rejected: ['unmask'] }))
    }
    return passed({ tool: 'read', kind, namespaceId, group, dataId, ...(args.unmask === true ? { unmask: true } : {}) })
  }
  // describe：先校验 detail 语义，再走适配器。
  const detail = typeof args.detail === 'string' ? args.detail.trim() : undefined
  if (kind === 'topic') {
    if (detail !== undefined && !['summary', 'config', 'time_offsets'].includes(detail)) {
      return failed(v2Failure('UNSUPPORTED_DETAIL', 'validation', 'topic 只支持 detail=summary、config 或 time_offsets。', { detail, supported: ['summary', 'config', 'time_offsets'] }))
    }
    if (detail === 'time_offsets') {
      if (args.timestamp === undefined) return failed(missingArgs(tool, kind, ['timestamp'], 'detail=time_offsets 需要毫秒时间戳。'))
      const timestamp = parseKafkaTimestamp(args.timestamp)
      if (!timestamp.ok) return failed(timestamp.receipt)
    } else if (args.timestamp !== undefined) {
      // timestamp 只服务 time_offsets：别的 detail 带着它只会被静默忽略。
      return failed(badArgs('timestamp 只在 detail=time_offsets 时有效。', { rejected: ['timestamp'] }))
    }
    const kafkaError = kafkaCommandPrecheck({ kind: 'describe', topic: String(args.name) })
    return kafkaError ? failed(kafkaError) : passed()
  }
  if (kind === 'group') {
    if (detail !== undefined && !['summary', 'lag'].includes(detail)) {
      return failed(v2Failure('UNSUPPORTED_DETAIL', 'validation', 'group 只支持 detail=summary 或 lag。', { detail, supported: ['summary', 'lag'] }))
    }
    if (detail === 'lag') {
      if (absent(args.topic)) return failed(missingArgs(tool, kind, ['topic'], 'lag 必须指定 topic。'))
      const kafkaError = kafkaCommandPrecheck({ kind: 'group-topic', groupId: String(args.name), topic: String(args.topic) })
      return kafkaError ? failed(kafkaError) : passed()
    }
    if (args.topic !== undefined) {
      // topic 只服务 lag：summary 带着它会被静默忽略，等于改了语义却不报错。
      return failed(badArgs('topic 只在 detail=lag 时有效。', { rejected: ['topic'] }))
    }
    const kafkaError = kafkaCommandPrecheck({ kind: 'group', groupId: String(args.name) })
    return kafkaError ? failed(kafkaError) : passed()
  }
  if (detail !== undefined && detail !== 'listeners' && kind === 'config') {
    return failed(v2Failure('UNSUPPORTED_DETAIL', 'validation', 'config 只支持 detail=listeners；读正文用 db_read。', { detail, supported: ['listeners'] }))
  }
  const scope = parseNacosScope(args)
  if (!scope.ok) return failed(scope.receipt)
  if (typeof args.namespaceId !== 'string') return failed(missingArgs(tool, kind, ['namespaceId'], 'public 命名空间传 public 或空字符串。'))
  if (absent(args.group)) return failed(missingArgs(tool, kind, ['group']))
  const namespaceId = scope.value.namespaceId as string
  const group = v2TextOf(args.group) as string
  const name = v2TextOf(args.name)
  if (name === undefined) return failed(missingArgs(tool, kind, ['name']))
  if (kind === 'service') {
    const page = parseNacosPage(args)
    if (!page.ok) return failed(page.receipt)
    return passed({
      tool: 'describe', kind, namespaceId, group, serviceName: name,
      ...(scope.value.clusterName ? { clusterName: scope.value.clusterName } : {}),
      page: page.value,
    })
  }
  return passed({ tool: 'describe', kind: 'config', namespaceId, group, dataId: name })
}

/** Kafka 名称页：搜索串与关联参数也走命令层规则。 */
function kafkaListPrecheck(args: Record<string, unknown>, kind: string): Pending | undefined {
  const topic = v2TextOf(args.topic)
  const groupId = v2TextOf(args.groupId)
  const operation = kind === 'group' && topic
    ? { kind: 'topic-groups', topic, ...(typeof args.cursor === 'string' ? { cursor: args.cursor } : {}) }
    : kind === 'topic' && groupId
      ? { kind: 'group-topics', groupId, ...(typeof args.cursor === 'string' ? { cursor: args.cursor } : {}) }
      : { kind: kind === 'topic' ? 'topics' : 'groups', ...(typeof args.search === 'string' ? { search: args.search } : {}), ...(typeof args.cursor === 'string' ? { cursor: args.cursor } : {}) }
  return kafkaCommandPrecheck(operation)
}

function kafkaCommandPrecheck(operation: Record<string, unknown>): Pending | undefined {
  try {
    formatKafkaCommand(operation)
    return undefined
  } catch (error) {
    return badArgs(error instanceof Error ? error.message : 'Kafka 参数无效。')
  }
}

export type SourceCall = {
  ctx: AiToolContext
  service: SourceV2Ports
  execution: ToolExecution
  session: string
  /** 已解析的目标；拒绝回执里统一带它，避免模型换目标重试。 */
  connection: ConnectionRef
  /** 登录前解析出的静态参数：同一次调用内复用。 */
  prepared?: PreparedSourceArgs
  /** 派发前复核（工作集方案版本）：解析目标时一并产生，逐层显式下传；不传即不复核。 */
  beforeDispatch?(): void
}

type Failure = { ok: false; receipt: Record<string, unknown> }

const isFailure = (value: unknown): value is Failure => !!value && typeof value === 'object' && (value as Failure).ok === false

/** 续页必须钉住本次实际目标，否则下一页会按「最近活跃」落到别的连接。 */
function pinned(connection: ConnectionRef): Record<string, unknown> {
  return { connectionId: connection.id, ...(connection.generation ? { generation: connection.generation } : {}) }
}

function failure(kind: string, connection: ConnectionRef, code: string, category: string, message: string, extra: Record<string, unknown> = {}): Failure {
  return { ok: false, receipt: v2Failure(code, category, message, { kind, target: v2TargetMeta(connection), ...extra }) }
}

function requireText(kind: string, connection: ConnectionRef, label: string, value: unknown): { ok: true; value: string } | Failure {
  const text = v2TextOf(value)
  if (!text) return failure(kind, connection, 'MISSING_ARGUMENT', 'validation', `缺少 ${label}。`, { missing: label })
  return { ok: true, value: text }
}

function optionalInteger(label: string, value: unknown, min: number, max: number): { ok: true; value?: number } | Failure {
  if (value === undefined || value === null) return { ok: true }
  if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) {
    return {
      ok: false,
      receipt: v2Failure('INVALID_ARGUMENTS', 'validation', `${label} 须为 ${min} 到 ${max} 之间的整数。`, { [label]: value }),
    }
  }
  return { ok: true, value: value as number }
}

/** 目标对象名：公共参数统一叫 name，适配器映射成 key/topic/groupId/dataId/serviceName。 */
function objectName(kind: string, connection: ConnectionRef, value: unknown, label = 'name'): { ok: true; value: string } | Failure {
  return requireText(kind, connection, label, value)
}

function decoratable(payload: unknown): Record<string, unknown> {
  return payload !== null && typeof payload === 'object' && !Array.isArray(payload)
    ? payload as Record<string, unknown>
    : { value: payload }
}

type Page = { pageNo?: number; pageSize?: number }

/** Nacos 分页参数：预检与适配器共用，避免上下限各写一套。 */
export function parseNacosPage(args: Record<string, unknown>): Parsed<Page> {
  const pageNo = optionalInteger('pageNo', args.pageNo, 1, 100000)
  if (isFailure(pageNo)) return { ok: false, receipt: badArgs('pageNo 须为 1 到 100000 之间的整数。', { pageNo: args.pageNo }) }
  const pageSize = optionalInteger('pageSize', args.pageSize, 1, 100)
  if (isFailure(pageSize)) return { ok: false, receipt: badArgs('pageSize 须为 1 到 100 之间的整数。', { pageSize: args.pageSize }) }
  return {
    ok: true,
    value: {
      ...(pageNo.value !== undefined ? { pageNo: pageNo.value } : {}),
      ...(pageSize.value !== undefined ? { pageSize: pageSize.value } : {}),
    },
  }
}

/** Nacos 适用范围：长度/控制字符规则与 configuration-service 保持一致，且在登录前生效。 */
export function parseNacosScope(args: Record<string, unknown>): Parsed<Record<string, string | undefined>> {
  const fields = ['namespaceId', 'group', 'dataId', 'serviceName', 'clusterName', 'historyId'] as const
  const value: Record<string, string | undefined> = {}
  for (const field of fields) {
    const raw = args[field]
    if (raw === undefined) continue
    if (typeof raw !== 'string') return { ok: false, receipt: badArgs(`${field} 须为字符串。`, { [field]: raw }) }
    const text = field === 'namespaceId' ? raw.trim() : raw
    if (text.length > NACOS_TEXT_MAX || /[\x00-\x1f\x7f]/.test(text)) {
      return { ok: false, receipt: badArgs(`${field} 长度或字符无效（最多 ${NACOS_TEXT_MAX} 个字符，不含控制字符）。`, { [field]: raw }) }
    }
    value[field] = text
  }
  return { ok: true, value }
}

type KafkaReadPlan = { partition: number; from: 'beginning' | 'latest' | 'offset'; offset?: string; limit?: number }

/** 登录前解析出的静态参数：只随本次调用传递，不写入缓存或会话状态；连接/权限/DB/取消等动态状态仍在执行阶段复核。 */
export type PreparedSourceArgs =
  | { tool: 'read'; kind: 'topic'; plan: KafkaReadPlan }
  | { tool: 'read'; kind: 'key'; key: string; cursor: string; offset?: number; database?: unknown }
  | { tool: 'read'; kind: 'config'; namespaceId: string; group: string; dataId: string; unmask?: boolean }
  | { tool: 'read'; kind: 'config_version'; namespaceId: string; group: string; dataId: string; historyId: string }
  | { tool: 'list'; kind: 'config'; namespaceId: string; group?: string; dataId?: string; page: Page }
  | { tool: 'list'; kind: 'config_version'; namespaceId: string; group: string; dataId: string; page: Page }
  | { tool: 'list'; kind: 'service'; namespaceId: string; group?: string; serviceName?: string; page: Page }
  | { tool: 'describe'; kind: 'config'; namespaceId: string; group: string; dataId: string }
  | { tool: 'describe'; kind: 'service'; namespaceId: string; group: string; serviceName: string; clusterName?: string; page: Page }

/** Kafka 单分区读取：范围与命令层共用同一份规则（通过 formatKafkaCommand 校验）。 */
export function parseKafkaReadArgs(args: Record<string, unknown>, topic: string): Parsed<KafkaReadPlan> {
  const partition = optionalInteger('partition', args.partition, 0, KAFKA_PARTITION_MAX)
  if (isFailure(partition)) {
    return { ok: false, receipt: badArgs(`partition 须为 0 到 ${KAFKA_PARTITION_MAX} 之间的整数。`, { partition: args.partition }) }
  }
  if (partition.value === undefined) return { ok: false, receipt: missingArgs('read', 'topic', ['partition']) }
  const from = typeof args.from === 'string' ? args.from.trim().toUpperCase() : ''
  if (!['BEGINNING', 'LATEST', 'OFFSET'].includes(from)) {
    return { ok: false, receipt: badArgs('from 须为 BEGINNING、LATEST 或 OFFSET。', { allowed: ['BEGINNING', 'LATEST', 'OFFSET'] }) }
  }
  let offset: string | undefined
  if (from === 'OFFSET') {
    if (typeof args.offset !== 'string' || !/^(0|[1-9]\d*)$/.test(args.offset)) {
      return { ok: false, receipt: badArgs('from=OFFSET 时 offset 须为十进制字符串（不带前导零）。') }
    }
    offset = args.offset
  } else if (args.offset !== undefined) {
    return { ok: false, receipt: badArgs('只有 from=OFFSET 才能带 offset。', { rejected: ['offset'] }) }
  }
  const limit = optionalInteger('limit', args.limit, 1, 200)
  if (isFailure(limit)) return { ok: false, receipt: badArgs('limit 须为 1 到 200 之间的整数。', { limit: args.limit }) }
  const plan: KafkaReadPlan = { partition: partition.value, from: from.toLowerCase() as KafkaReadPlan['from'], ...(offset !== undefined ? { offset } : {}), ...(limit.value !== undefined ? { limit: limit.value } : {}) }
  try {
    // formatKafkaCommand 末尾会 parse 一次：offset 上限、topic 合法性都以命令层为准。
    formatKafkaCommand({ kind: 'peek', topic, partition: plan.partition, from: plan.from, ...(offset !== undefined ? { offset } : {}), ...(limit.value !== undefined ? { limit: limit.value } : {}) })
  } catch (error) {
    return { ok: false, receipt: badArgs(error instanceof Error ? error.message : 'Kafka 读取参数无效。') }
  }
  return { ok: true, value: plan }
}

/** Redis 列表/成员读取的 offset 范围。 */
export function parseRedisReadArgs(args: Record<string, unknown>): Parsed<{ offset?: number; cursor?: string }> {
  const offset = optionalInteger('offset', args.offset, 0, REDIS_OFFSET_MAX)
  if (isFailure(offset)) {
    return { ok: false, receipt: badArgs(`offset 须为 0 到 ${REDIS_OFFSET_MAX} 之间的整数。`, { offset: args.offset }) }
  }
  const cursor = parseRedisCursor(args.cursor)
  if (!cursor.ok) return cursor
  return { ok: true, value: { ...(offset.value !== undefined ? { offset: offset.value } : {}), ...(cursor.value !== undefined ? { cursor: cursor.value } : {}) } }
}

/** Redis SCAN 游标是不透明字符串：`0:123`、`1:0` 都是合法值，不能转数字。 */
function parseRedisCursor(value: unknown): Parsed<string | undefined> {
  if (value === undefined) return { ok: true, value: undefined }
  if (typeof value !== 'string' || value === '') {
    return { ok: false, receipt: badArgs('cursor 须为非空字符串；Redis 集群游标形如 0:123，不能当作数字。', { cursor: value }) }
  }
  return { ok: true, value }
}

/** `db_list kind=key` 的预检：只校验字符串形态，取值语义仍由适配器复核。 */
export function parseRedisListArgs(args: Record<string, unknown>): Parsed<Record<string, never>> {
  const cursor = parseRedisCursor(args.cursor)
  if (!cursor.ok) return cursor
  if (args.search !== undefined && typeof args.search !== 'string') {
    return { ok: false, receipt: badArgs('search 须为字符串匹配模式，例如 order:*。', { search: args.search }) }
  }
  return { ok: true, value: {} }
}

/** Kafka 时间定位与命令层同一上限。 */
export function parseKafkaTimestamp(value: unknown): Parsed<number> {
  if (!Number.isInteger(value) || (value as number) < 0 || (value as number) > KAFKA_TIMESTAMP_MAX) {
    return { ok: false, receipt: v2Failure('INVALID_ARGUMENTS', 'validation', `timestamp 须为 0 到 ${KAFKA_TIMESTAMP_MAX} 之间的毫秒整数。`, { timestamp: value }) }
  }
  return { ok: true, value: value as number }
}

function pageArgs(page: Page): Record<string, unknown> {
  return { ...(page.pageNo !== undefined ? { pageNo: page.pageNo } : {}), ...(page.pageSize !== undefined ? { pageSize: page.pageSize } : {}) }
}

/** 只接受真实数字或纯数字字符串；null/空串/非法值一律视为「未知」，不能被 Number 转成 0。 */
function numberOf(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value
  if (typeof value === 'string' && /^\d+$/.test(value)) return Number(value)
  return undefined
}

/** Nacos 续页与 hasMore 分开：没有可靠总数时 hasMore 缺失（未知），不伪造 false。 */
function nacosPageState(input: {
  record: Record<string, unknown>
  scopeArgs: Record<string, unknown>
  page: Page
  /** service 详情的实例分页把总数放在 instances 里。 */
  totalSource?: Record<string, unknown>
  /** 下一页使用的工具（服务详情是 db_describe）。 */
  tool?: 'db_list' | 'db_describe'
}): { hasMore?: boolean; next?: Record<string, unknown>[] } {
  const total = numberOf(input.totalSource?.count)
    ?? numberOf(input.totalSource?.total)
    ?? numberOf(input.record.total)
  const pageNo = numberOf(input.record.pageNo) ?? input.page.pageNo ?? 1
  const pageSize = numberOf(input.record.pageSize) ?? input.page.pageSize ?? 50
  if (total === undefined) return {}
  const hasMore = total > pageNo * pageSize
  if (!hasMore) return { hasMore: false }
  // 页码已到校验上限时只报告还有更多，不再生成越界 next。
  if (pageNo >= 100000) return { hasMore: true }
  return {
    hasMore: true,
    next: [{
      tool: input.tool ?? 'db_list',
      args: {
        ...input.scopeArgs,
        ...pageArgs({ pageNo: pageNo + 1, pageSize }),
      },
      note: `共 ${total} 条，还有下一页；pageNo 用回执里的实际值推进。`,
    }],
  }
}

function kafkaNext(input: {
  record: Record<string, unknown>
  kind: 'topic' | 'group'
  connection: ConnectionRef
  search?: string
  /** 关联查询的筛选条件必须原样带到下一页，否则第二次会变成查全部。 */
  scopeArgs?: Record<string, unknown>
}): Record<string, unknown>[] | undefined {
  const cursor = input.record.nextCursor
  if (typeof cursor !== 'string') return undefined
  return [{
    tool: 'db_list',
    args: { ...pinned(input.connection), kind: input.kind, ...(input.scopeArgs ?? {}), ...(input.search ? { search: input.search } : {}), cursor },
    note: '按 nextCursor 继续；搜索与关联条件保持不变。',
  }]
}

/** Redis SCAN 以游标为准：本页为空但游标非 0 时也必须给出同一游标的续页。 */
function redisScanNext(input: {
  record: Record<string, unknown>
  connection: ConnectionRef
  search?: string
  database?: unknown
}): Record<string, unknown>[] | undefined {
  if (input.record.complete !== false) return undefined
  const cursor = input.record.cursor
  if (typeof cursor !== 'string') return undefined
  return [{
    tool: 'db_list',
    args: { ...pinned(input.connection), kind: 'key', ...(input.search ? { search: input.search } : {}), ...redisDatabaseArgs(input.database), cursor },
    note: 'SCAN 游标未归零：即使本页 keys 为空也继续用该游标，不要从头重扫。',
  }]
}

/** 逻辑 DB 是资源范围的一部分：generation 不变时切库仍会让旧游标指到另一个库。 */
function redisDatabaseArgs(database: unknown): Record<string, unknown> {
  return typeof database === 'number' || typeof database === 'string' ? { database } : {}
}

function redisScope(call: SourceCall): { database?: unknown } {
  const document = call.service.getExecutionDocument(call.connection.id) as { context?: { database?: unknown } }
  const database = document?.context?.database ?? call.connection.database
  return database === undefined || database === null || database === '' ? {} : { database }
}

function redisScopeMismatch(call: SourceCall, requested: unknown): Failure | undefined {
  if (requested === undefined) return undefined
  const current = redisScope(call)
  if (current.database === undefined) return undefined
  if (String(current.database) === String(requested)) return undefined
  return failure('key', call.connection, 'RESOURCE_SCOPE_CHANGED', 'connection-changed', `Redis 逻辑 DB 已从 ${String(requested)} 变为 ${String(current.database)}：旧游标不再适用。`, {
    expectedDatabase: requested,
    currentDatabase: current.database,
    help: '重新从 cursor=0 扫描，或回到原 DB 再续读；不会自动切换 DB。',
  })
}

async function redisCall(call: SourceCall, operation: 'redis_keys' | 'redis_value' | 'redis_execute', input: Record<string, unknown>): Promise<Record<string, unknown>> {
  return runRedisAiOperation({
    ctx: call.ctx,
    service: call.service,
    execution: call.execution,
    session: call.session,
    connection: call.connection,
    operation,
    args: input,
    ...(call.beforeDispatch === undefined ? {} : { beforeDispatch: call.beforeDispatch }),
  })
}

async function kafkaCall(call: SourceCall, operation: Record<string, unknown>): Promise<Record<string, unknown>> {
  return runKafkaAiOperation({
    ctx: call.ctx,
    service: call.service,
    execution: call.execution,
    session: call.session,
    connection: call.connection,
    operation,
    ...(call.beforeDispatch === undefined ? {} : { beforeDispatch: call.beforeDispatch }),
  })
}

async function nacosCall(call: SourceCall, operation: string, input: Record<string, unknown>): Promise<Record<string, unknown>> {
  return decoratable(await runNacosAiOperation({
    ctx: call.ctx,
    service: call.service,
    execution: call.execution,
    session: call.session,
    connection: call.connection,
    operation,
    args: input,
    ...(call.beforeDispatch === undefined ? {} : { validateExtra: call.beforeDispatch }),
  }))
}

export async function listSourceObjects(call: SourceCall, kind: V2SourceKind, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const { connection } = call
  const search = v2TextOf(args.search)
  if (kind === 'key') {
    // 逻辑 DB 变化时旧游标不可用：先拒绝，再派发。
    const mismatch = redisScopeMismatch(call, args.database)
    if (mismatch) return mismatch.receipt
    const scope = redisScope(call)
    const record = await redisCall(call, 'redis_keys', { cursor: v2TextOf(args.cursor) ?? '0', match: search ?? '*' })
    const hasMore = record.complete === true ? false : record.complete === false ? true : undefined
    const next = hasMore === true ? redisScanNext({ record, connection, ...(search ? { search } : {}), ...scope }) : undefined
    return {
      ...record,
      ...scope,
      kind,
      target: v2TargetMeta(connection),
      truncated: record.truncated === true,
      ...(hasMore !== undefined ? { hasMore } : {}),
      ...(next ? { next } : {}),
      ...(hasMore === true && !next ? { next: [], continuation: 'unavailable', help: 'SCAN 未完成但没有可用游标；请从 cursor=0 重新扫描。' } : {}),
    }
  }
  if (kind === 'topic' || kind === 'group') {
    // 关联查询沿用 v1：kind=group + topic 反查 Topic 的消费组，kind=topic + groupId 反查组关联的 Topic。
    const topic = v2TextOf(args.topic)
    const groupId = v2TextOf(args.groupId)
    const scopeArgs = topic ? { topic } : groupId ? { groupId } : {}
    const operation = kind === 'group' && topic
      ? { kind: 'topic-groups', topic, cursor: v2TextOf(args.cursor) }
      : kind === 'topic' && groupId
        ? { kind: 'group-topics', groupId, cursor: v2TextOf(args.cursor) }
        : { kind: kind === 'topic' ? 'topics' : 'groups', search, cursor: v2TextOf(args.cursor) }
    const record = await kafkaCall(call, operation)
    // 真实驱动：名称列表用 truncated 表示还有后续；关联查询用 complete=false + nextCursor 推进。
    // 不能只认 truncated，否则关联查询即使有下一页也会被当成结束。
    const nextCursor = typeof record.nextCursor === 'string' && record.nextCursor !== '' ? record.nextCursor : undefined
    // 名称页与关联查询在省略 cursor 时都从 "0" 开始：返回 "0" 不算推进。
    const advanced = nextCursor !== undefined && nextCursor !== (v2TextOf(args.cursor) ?? '0')
    const incomplete = record.complete === false || record.truncated === true
    const hasMore = advanced ? true : incomplete ? undefined : false
    const next = advanced ? kafkaNext({ record, kind, connection, ...(search ? { search } : {}), scopeArgs }) : undefined
    const continuation = !advanced && nextCursor !== undefined ? 'stalled' : 'incomplete'
    return {
      ...record,
      // 名称列表的 truncated 表示「还有后续」，内容裁剪只认 resultTruncated。
      truncated: record.resultTruncated === true,
      kind,
      target: v2TargetMeta(connection),
      hasMore,
      ...(next ? { next } : {}),
      // 明确没有可执行续页时给空数组；stalled 与 incomplete 要能区分。
      ...(hasMore === undefined ? {
        next: [],
        continuation,
        help: continuation === 'stalled'
          ? '游标没有推进：已停止自动续页，请缩小 search 或筛选条件后重试。'
          : '驱动明确未完成但没有可用游标；请缩小 search 或筛选条件后重试。',
      } : {}),
      ...(record.failed !== undefined || record.warning !== undefined ? { failed: record.failed, ...(record.warning !== undefined ? { warning: record.warning } : {}) } : {}),
    }
  }
  if (kind === 'namespace') {
    // 列命名空间本来就不需要先知道命名空间；强制 namespaceId 只会让模型多绕一步。
    const record = await nacosCall(call, 'nacos-namespaces', {})
    return { ...record, kind, target: v2TargetMeta(connection) }
  }
  if (kind !== 'config' && kind !== 'config_version' && kind !== 'service') {
    return failure(kind, connection, 'UNSUPPORTED_KIND', 'validation', 'db_list 不解释这种资源。', { supported: [...V2_SOURCE_KINDS.list] })
  }
  const prepared = call.prepared
  if (prepared?.tool !== 'list') throw new Error('Nacos 列表参数未在登录前解析。')
  if (kind === 'service') {
    if (prepared.kind !== 'service') throw new Error('Nacos 服务列表参数未在登录前解析。')
    const { namespaceId, group, serviceName, page } = prepared
    const scopeArgs = { namespaceId, ...(group ? { group } : {}), ...(serviceName ? { serviceName } : {}) }
    const record = await nacosCall(call, 'nacos-services', { ...scopeArgs, ...pageArgs(page) })
    const pageState = nacosPageState({ record, page, scopeArgs: { ...pinned(connection), kind, ...scopeArgs } })
    return { ...record, kind, target: v2TargetMeta(connection), ...(pageState.hasMore !== undefined ? { hasMore: pageState.hasMore } : {}), ...(pageState.next ? { next: pageState.next } : {}) }
  }
  // config 与 config_version 都以 group/dataId 定位；config 允许只给 namespace 做模糊搜索。
  if (kind === 'config_version') {
    if (prepared.kind !== 'config_version') throw new Error('Nacos 配置历史参数未在登录前解析。')
    const { namespaceId, group, dataId, page } = prepared
    const scopeArgs = { namespaceId, group, dataId }
    const record = await nacosCall(call, 'nacos-history', { ...scopeArgs, ...pageArgs(page) })
    const pageState = nacosPageState({ record, page, scopeArgs: { ...pinned(connection), kind, ...scopeArgs } })
    return { ...record, kind, target: v2TargetMeta(connection), ...(pageState.hasMore !== undefined ? { hasMore: pageState.hasMore } : {}), ...(pageState.next ? { next: pageState.next } : {}) }
  }
  if (prepared.kind !== 'config') throw new Error('Nacos 配置列表参数未在登录前解析。')
  const { namespaceId, group, dataId, page } = prepared
  const scopeArgs = { namespaceId, ...(group ? { group } : {}), ...(dataId ? { dataId } : {}) }
  const record = await nacosCall(call, 'nacos-configs', { ...scopeArgs, ...pageArgs(page) })
  const pageState = nacosPageState({ record, page, scopeArgs: { ...pinned(connection), kind, ...scopeArgs } })
  return { ...record, kind, target: v2TargetMeta(connection), ...(pageState.hasMore !== undefined ? { hasMore: pageState.hasMore } : {}), ...(pageState.next ? { next: pageState.next } : {}) }
}

export async function describeSourceObject(call: SourceCall, kind: V2SourceKind, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const { connection } = call
  if (kind === 'topic') {
    const name = objectName(kind, connection, args.name)
    if (isFailure(name)) return name.receipt
    const detail = v2TextOf(args.detail)
    const base = { kind, name: name.value, target: v2TargetMeta(connection) }
    if (detail === undefined || detail === 'summary') return { ...await kafkaCall(call, { kind: 'describe', topic: name.value }), ...base }
    if (detail === 'config') return { ...await kafkaCall(call, { kind: 'topic-config', topic: name.value }), ...base, detail }
    if (detail === 'time_offsets') {
      if (args.timestamp === undefined) return failure(kind, connection, 'MISSING_ARGUMENT', 'validation', 'detail=time_offsets 需要毫秒时间戳 timestamp。', { missing: 'timestamp', detail })
      const timestamp = parseKafkaTimestamp(args.timestamp)
      if (!timestamp.ok) return { ...timestamp.receipt, kind, target: v2TargetMeta(connection) }
      return { ...await kafkaCall(call, { kind: 'time-offsets', topic: name.value, timestamp: timestamp.value }), ...base, detail }
    }
    return failure(kind, connection, 'UNSUPPORTED_DETAIL', 'validation', 'topic 只支持 detail=summary、config 或 time_offsets。', { detail, supported: ['summary', 'config', 'time_offsets'] })
  }
  if (kind === 'group') {
    const name = objectName(kind, connection, args.name)
    if (isFailure(name)) return name.receipt
    const detail = v2TextOf(args.detail)
    const base = { kind, name: name.value, target: v2TargetMeta(connection) }
    if (detail === undefined || detail === 'summary') return { ...await kafkaCall(call, { kind: 'group', groupId: name.value }), ...base }
    if (detail === 'lag') {
      const topic = requireText(kind, connection, 'topic', args.topic)
      if (isFailure(topic)) return topic.receipt
      return { ...await kafkaCall(call, { kind: 'group-topic', groupId: name.value, topic: topic.value }), ...base, detail, topic: topic.value }
    }
    return failure(kind, connection, 'UNSUPPORTED_DETAIL', 'validation', 'group 只支持 detail=summary 或 lag；lag 必须带 topic。', { detail, supported: ['summary', 'lag'] })
  }
  if (kind === 'config') {
    const prepared = call.prepared
    if (prepared?.tool !== 'describe' || prepared.kind !== 'config') throw new Error('Nacos 配置详情参数未在登录前解析。')
    const { namespaceId, group, dataId } = prepared
    const record = await nacosCall(call, 'nacos-listeners', { namespaceId, group, dataId })
    return { ...record, kind, name: dataId, target: v2TargetMeta(connection), detail: 'listeners' }
  }
  if (kind === 'service') {
    const prepared = call.prepared
    if (prepared?.tool !== 'describe' || prepared.kind !== 'service') throw new Error('Nacos 服务详情参数未在登录前解析。')
    const { namespaceId, group, serviceName, clusterName, page } = prepared
    const record = await nacosCall(call, 'nacos-service', {
      namespaceId,
      group,
      serviceName,
      ...(clusterName ? { clusterName } : {}),
      ...pageArgs(page),
      includeInstances: true,
    })
    // 服务详情把实例总数放在 instances 里；下一页必须用实际选中的集群（未指定时由源层决定）。
    const actualCluster = typeof record.clusterName === 'string' ? record.clusterName : clusterName
    const pageState = nacosPageState({
      record,
      page,
      totalSource: record.instances && typeof record.instances === 'object' ? record.instances as Record<string, unknown> : undefined,
      tool: 'db_describe',
      scopeArgs: {
        ...pinned(connection), kind, namespaceId, group, name: serviceName,
        ...(actualCluster ? { clusterName: actualCluster } : {}),
      },
    })
    return { ...record, kind, name: serviceName, target: v2TargetMeta(connection), ...(pageState.hasMore !== undefined ? { hasMore: pageState.hasMore } : {}), ...(pageState.next ? { next: pageState.next } : {}) }
  }
  return failure(kind, connection, 'UNSUPPORTED_KIND', 'validation', 'db_describe 不解释这种资源。', { supported: [...V2_SOURCE_KINDS.describe] })
}

/** Redis 集合/列表/流的续读位置各不相同：只按回执里真实存在的字段推进。 */
function redisReadNext(input: {
  record: Record<string, unknown>
  connection: ConnectionRef
  key: string
  database?: unknown
}): Record<string, unknown>[] | undefined {
  if (input.record.more !== true) return undefined
  const base = { ...pinned(input.connection), kind: 'key', name: input.key, ...redisDatabaseArgs(input.database) }
  if (typeof input.record.cursor === 'string' && input.record.cursor !== '' && input.record.cursor !== '0') {
    return [{ tool: 'db_read', args: { ...base, cursor: input.record.cursor }, note: '按成员游标继续；游标来自本次回执。' }]
  }
  if (Array.isArray(input.record.rows) && input.record.rows.length) {
    const last = input.record.rows[input.record.rows.length - 1] as { cells?: { index?: unknown } }
    const index = Number(last?.cells?.index)
    // offset 超过源端上限时不能再生成续页：否则 next 本身就是一条非法调用。
    if (Number.isInteger(index) && index >= 0 && index < REDIS_OFFSET_MAX) {
      return [{ tool: 'db_read', args: { ...base, offset: index + 1 }, note: '按列表下标继续；offset 来自本次回执最后一条。' }]
    }
  }
  return undefined
}

export async function readSourceObject(call: SourceCall, kind: V2SourceKind, args: Record<string, unknown>, applied?: WorksetAppliedLimit): Promise<Record<string, unknown>> {
  const { connection } = call
  if (kind === 'key') {
    const prepared = call.prepared
    if (prepared?.tool !== 'read' || prepared.kind !== 'key') throw new Error('Redis Key 参数未在登录前解析。')
    const { key, cursor, offset, database } = prepared
    // 逻辑 DB 可能在等待登录或执行期间变化：继续按真实文档上下文动态复核，不允许复用登录前的快照。
    const mismatch = redisScopeMismatch(call, database)
    if (mismatch) return mismatch.receipt
    const scope = redisScope(call)
    const record = await redisCall(call, 'redis_value', {
      operation: 'read',
      key,
      cursor,
      ...(offset !== undefined ? { offset } : {}),
    })
    const hasMore = record.more === true ? true : record.more === false ? false : undefined
    const next = hasMore === true ? redisReadNext({ record, connection, key, ...scope }) : undefined
    return {
      ...record,
      ...scope,
      kind,
      target: v2TargetMeta(connection),
      truncated: record.truncated === true,
      ...(hasMore !== undefined ? { hasMore } : {}),
      ...(next ? { next } : {}),
      // 不完整但没有可靠续读位置时必须直说，且给空 next 阻止通用层猜测。
      ...(hasMore === true && !next ? { next: [], continuation: 'unavailable', help: '本页不完整且没有可靠续读位置；收窄读取范围或改用 db_execute 的明确命令。' } : {}),
    }
  }
  if (kind === 'topic') {
    const name = objectName(kind, connection, args.name)
    if (isFailure(name)) return name.receipt
    const prepared = call.prepared
    if (prepared?.tool !== 'read' || prepared.kind !== 'topic') throw new Error('Kafka 读取参数未在登录前解析。')
    const { partition, from, offset, limit } = prepared.plan
    const record = await kafkaCall(call, {
      kind: 'peek', topic: name.value, partition, from,
      ...(offset !== undefined ? { offset } : {}),
      ...(limit !== undefined ? { limit } : {}),
    })
    const messages = Array.isArray(record.messages) ? record.messages as { offset?: unknown }[] : []
    const last = messages.length ? String(messages[messages.length - 1]?.offset ?? '') : ''
    const lastOffset = /^(0|[1-9]\d*)$/.test(last) ? BigInt(last) : undefined
    const maxOffset = (1n << 63n) - 1n
    const nextOffset = lastOffset !== undefined && lastOffset < maxOffset ? (lastOffset + 1n).toString() : undefined
    const hasMore = record.complete === true ? false : nextOffset !== undefined ? true : undefined
    const next = hasMore === true
      ? [{
          tool: 'db_read',
          args: { ...pinned(connection), kind: 'topic', name: name.value, partition, from: 'OFFSET', offset: nextOffset as string, ...(limit !== undefined ? { limit } : {}) },
          note: '按本次回执最后一条 offset 继续；只读、不提交业务消费位点。',
        }]
      : undefined
    return {
      ...record,
      kind,
      target: v2TargetMeta(connection),
      truncated: record.resultTruncated === true,
      ...(hasMore !== undefined ? { hasMore } : {}),
      ...(next ? { next } : {}),
      ...(hasMore === true && !next ? { next: [], continuation: 'unavailable', help: '还有后续消息但无法推进位点；请缩小 limit 或改用 kafka_scan。' } : {}),
      // 方案已收窄条数时不能劝「放宽 limit」：那只会拿回同样的条数，模型会空转。
      ...(hasMore === undefined
        ? (applied === undefined
          ? { continuation: 'unavailable', help: '未完成且无法判断剩余范围；可放宽 limit 或改用 kafka_scan。' }
          : { continuation: 'unavailable', help: `未完成且无法判断剩余范围；本次已按方案上限 ${applied.effectiveLimit} 条读取，放宽 limit 不会突破，请改用 offset 续读或 kafka_scan。` })
        : {}),
    }
  }
  if (kind === 'config_version') {
    const prepared = call.prepared
    if (prepared?.tool !== 'read' || prepared.kind !== 'config_version') throw new Error('Nacos 读取参数未在登录前解析。')
    const { namespaceId, group, dataId, historyId } = prepared
    const record = await nacosCall(call, 'nacos-history', { namespaceId, group, dataId, historyId })
    return { ...record, kind, name: dataId, historyId, target: v2TargetMeta(connection) }
  }
  if (kind === 'config') {
    const prepared = call.prepared
    if (prepared?.tool !== 'read' || prepared.kind !== 'config') throw new Error('Nacos 读取参数未在登录前解析。')
    const { namespaceId, group, dataId, unmask } = prepared
    const record = await nacosCall(call, 'nacos-config', { namespaceId, group, dataId, ...(unmask === true ? { unmask: true } : {}) })
    return { ...record, kind, name: dataId, target: v2TargetMeta(connection) }
  }
  return failure(kind, connection, 'UNSUPPORTED_KIND', 'validation', 'db_read 不解释这种资源。', { supported: [...V2_SOURCE_KINDS.read] })
}

export async function executeSourceCommand(call: SourceCall, kind: V2SourceKind, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const { connection } = call
  if (kind !== 'redis') return failure(kind, connection, 'UNSUPPORTED_KIND', 'validation', 'db_execute 的跨源执行只支持 Redis 命令。')
  const command = requireText(kind, connection, 'command', args.command)
  if (isFailure(command)) return command.receipt
  const record = await redisCall(call, 'redis_execute', { command: command.value })
  return { ...record, kind, target: v2TargetMeta(connection), ...(record.ok === true ? { command: command.value } : {}) }
}
