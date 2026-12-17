import { defineTool } from '@deepseek-ai/dsh-tools'
import type { AiToolContext } from './ai-tool-registration.ts'
import type { ExecutionStore } from './execution-store.ts'
import { toolOwner, type ToolExecution } from './ai-tool-context.ts'
import type { AiDocumentPort, NacosAiPort, SqlAiPort } from './ai-service-ports.ts'
import type { ConnectionRef } from './connection-view.ts'
import { attachAiTarget, ensureV2TargetLive, v2Candidate, v2Failure, v2Reuse, v2TargetMeta } from './ai-v2-target.ts'
import { recentTargetOf, rememberRecentTarget } from './ai-v2-session-target.ts'
import { checkV2PlanRevision, createV2PlanGuard, resolveV2PlannedTarget, type V2PlanGuard, type V2PlanProvider, type V2PlanSnapshot } from './ai-v2-plan.ts'
import { runKafkaAiOperation } from './data-sources/kafka/ai-actions.ts'
import { runNacosAiOperation } from './data-sources/nacos/ai-actions.ts'
import { nacosWritePlan, nacosWriteTargetError } from './data-sources/nacos/ai-tools.ts'
import { formatKafkaCommand, isKafkaWrite } from '../shared/kafka-command.mjs'
import { nacosConfigTypeValues } from '../shared/nacos-config-types.mjs'

/**
 * v2 的六个专属入口（F4-06）：Kafka 只保留 scan/produce/tombstone/create-topic/set-group-offsets，
 * Nacos 只保留 config_write。全部注册为 local 路由：目标由执行体解析，路由层不得先自动补 connectionId。
 *
 * 复用 v1 的业务执行链（审批、审计、命令解析、文档修订），不复制这些逻辑。
 */

type DedicatedService = SqlAiPort & AiDocumentPort & NacosAiPort & { ensureAiConnection?(id: string, signal?: AbortSignal): Promise<unknown> }
type DedicatedDeps = { ctx: AiToolContext; service: DedicatedService; executions: ExecutionStore; validOwner: (id: string) => boolean; planFor?: V2PlanProvider }
type TargetArgs = { target?: string; connectionId?: string; generation?: string; environment?: string }

const output = { schema: { type: 'string' as const }, render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }] }
const targetParams = {
  target: { type: 'string' as const, description: '连接名称或 id；写操作必须明确指定。' },
  connectionId: { type: 'string' as const },
  generation: { type: 'string' as const },
  environment: { type: 'string' as const, enum: ['sit', 'uat', 'pvt'] },
}

const asObject = (raw: unknown, label: string): Record<string, unknown> => {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${label} 必须是对象。`)
  return raw as Record<string, unknown>
}

const requiredText = (value: unknown, name: string): string => {
  if (typeof value !== 'string' || value === '') throw new Error(`${name} 必填。`)
  return value
}

/** 文本或 {base64}：与 Kafka 命令层的字节契约一致。 */
const bytes = (description: string) => ({
  oneOf: [
    { type: 'string' as const },
    { type: 'object' as const, additionalProperties: false as const, properties: { base64: { type: 'string' as const, required: true as const } } },
  ] as const,
  description,
})

/** 专属入口的统一目标判定：写入必须显式，只读可用唯一候选；有方案时按方案收窄。 */
function resolveExclusive(deps: DedicatedDeps, tool: string, family: 'kafka' | 'nacos', args: TargetArgs, write: boolean, session: string) {
  const resolved = resolveV2PlannedTarget({
    refs: deps.service.refs?.() ?? deps.service.list(),
    plan: deps.planFor?.(session),
    tool,
    family,
    args: args as Record<string, unknown>,
    recentTargetId: recentTargetOf(session),
  })
  if (!resolved.ok) return { ok: false as const, receipt: resolved.receipt }
  rememberRecentTarget(session, resolved.connection.id)
  if (write && resolved.source !== 'explicit') {
    return {
      ok: false as const,
      receipt: v2Failure('TARGET_REQUIRED', 'validation', '写操作需要明确目标：请回填 connectionId 或 target。', {
        target: v2TargetMeta(resolved.connection),
        candidates: [v2Candidate(resolved.connection)],
        help: '写入不会按候选顺序自动选连接；确认目标后重试。本次零登录、零派发。',
      }),
    }
  }
  return { ok: true as const, connection: resolved.connection, plan: resolved.plan, session }
}

/** 登录等待期间方案换版：旧方案解析出的目标不能继续派发。 */
function planChanged(deps: DedicatedDeps, plan: V2PlanSnapshot, session: string, connection: ConnectionRef): string | undefined {
  const changed = checkV2PlanRevision(plan, deps.planFor?.(session))
  return changed === undefined ? undefined : JSON.stringify({ ...changed, target: v2TargetMeta(connection) })
}

/** 有方案才建守卫（F6-02）：审批与提交都要跨等待，派发前必须重新核对方案。 */
function planGuardOf(deps: DedicatedDeps, plan: V2PlanSnapshot | undefined, connection: ConnectionRef, session: string, execution: ToolExecution): V2PlanGuard | undefined {
  if (plan === undefined) return undefined
  return createV2PlanGuard({
    plan,
    connectionId: connection.id,
    ...(connection.generation === undefined ? {} : { generation: connection.generation }),
    current: () => deps.planFor?.(session),
    refs: () => deps.service.refs?.() ?? deps.service.list(),
    ...(execution.signal === undefined ? {} : { signal: execution.signal }),
  })
}

async function kafkaRun(
  deps: DedicatedDeps,
  tool: string,
  args: TargetArgs,
  operation: Record<string, unknown>,
  execution: ToolExecution,
): Promise<string> {
  const session = toolOwner(execution, deps.validOwner)
  // 写入属性从实际操作派生：新增写动作只要沿用命令层分类就不会漏。
  const write = isKafkaWrite(String(operation.kind))
  const target = resolveExclusive(deps, tool, 'kafka', args, write, session)
  if (!target.ok) return JSON.stringify(target.receipt)
  // 登录前：来源参数与已知环境/只读限制先判定，参数非法的请求不该先建立连接。
  const precheck = kafkaPrecheck(target.connection, operation)
  if (precheck) return JSON.stringify(precheck)
  const live = await loginTarget(deps, target.connection, execution)
  if (!live.ok) return JSON.stringify(live.receipt)
  if (target.plan) {
    const changed = planChanged(deps, target.plan, target.session, live.connection)
    if (changed) return changed
  }
  const guard = planGuardOf(deps, target.plan, live.connection, target.session, execution)
  try {
    // 复核按调用显式下传：审批与提交之间的等待结束后由执行体在派发前调用。
    const record = await runKafkaAiOperation({
      ctx: deps.ctx,
      service: deps.service,
      execution,
      session,
      connection: live.connection,
      operation,
      ...(guard === undefined ? {} : { beforeDispatch: guard.assertCurrent }),
    })
    // 成功回执同样保留实际目标（含登录后的真实代次）；reuse 给低上下文模型一份最小复用键。
    return JSON.stringify({ target: v2TargetMeta(live.connection), reuse: v2Reuse(live.connection, (record as Record<string, unknown>).schema), ...record })
  } catch (error) {
    throw attachAiTarget(error, live.connection)
  }
}

/** 登录前判定：只读锁、环境分级与实际命令解析共用同一份动作分类和命令层规则。 */
function kafkaPrecheck(connection: ConnectionRef, operation: Record<string, unknown>): Record<string, unknown> | undefined {
  const target = v2TargetMeta(connection)
  const write = isKafkaWrite(String(operation.kind))
  if (write && connection.readOnly === true) {
    return v2Failure('TARGET_READONLY', 'permission-denied', '该连接已开启只读锁，不能执行 Kafka 写操作。', { target, phase: 'check', effect: 'none', retryable: false })
  }
  if (write && connection.environment !== 'sit') {
    return v2Failure('ENVIRONMENT_READ_ONLY', 'permission-denied', 'Kafka 写操作仅在 SIT 开放。', { target, phase: 'check', effect: 'none', retryable: false })
  }
  try {
    // formatKafkaCommand 末尾会 parse 一次：分区、批量、位点等规则与真实执行完全一致。
    formatKafkaCommand(operation)
    return undefined
  } catch (error) {
    return v2Failure('INVALID_ARGUMENTS', 'validation', error instanceof Error ? error.message : 'Kafka 参数无效。', { target, phase: 'check', effect: 'none' })
  }
}

/** 登录失败也要归属到已解析目标：回执至少保留 target、phase=check、effect=none。 */
async function loginTarget(deps: DedicatedDeps, connection: ConnectionRef, execution: ToolExecution) {
  try {
    return await ensureV2TargetLive({ service: deps.service, refs: () => deps.service.refs(), connection, signal: execution.signal })
  } catch (error) {
    throw attachAiTarget(error, connection)
  }
}

async function nacosRun(
  deps: DedicatedDeps,
  tool: string,
  args: TargetArgs,
  operation: string,
  input: Record<string, unknown>,
  execution: ToolExecution,
): Promise<string> {
  const session = toolOwner(execution, deps.validOwner)
  const target = resolveExclusive(deps, tool, 'nacos', args, true, session)
  if (!target.ok) return JSON.stringify(target.receipt)
  // 登录前：定位字段、名称规则、只读锁与环境分级都先判定（preview 只生成差异，不算写入）。
  const precheck = nacosPrecheck(target.connection, operation, input)
  if (precheck) return JSON.stringify(precheck)
  const live = await loginTarget(deps, target.connection, execution)
  if (!live.ok) return JSON.stringify(live.receipt)
  if (target.plan) {
    const changed = planChanged(deps, target.plan, target.session, live.connection)
    if (changed) return changed
  }
  const guard = planGuardOf(deps, target.plan, live.connection, target.session, execution)
  try {
    // Nacos 的复核既是本处的前置断言，也会随 validateExtra 进入 native 请求的每个提交点。
    const record = await runNacosAiOperation({
      ctx: deps.ctx,
      service: deps.service,
      execution,
      session,
      connection: live.connection,
      operation,
      args: input,
      ...(guard === undefined ? {} : { validateExtra: guard.assertCurrent }),
    })
    const success = record as Record<string, unknown>
    return JSON.stringify({ target: v2TargetMeta(live.connection), reuse: v2Reuse(live.connection, success.schema), ...success })
  } catch (error) {
    throw attachAiTarget(error, live.connection)
  }
}

/**
 * Nacos 的登录前判定：定位字段与名称规则先于登录，环境分级与执行体保持一致。
 * preview 只生成差异不落盘：只读锁与环境分级都不拦它，否则模型无法在不写入的前提下看变更。
 */
function nacosPrecheck(connection: ConnectionRef, operation: string, input: Record<string, unknown>): Record<string, unknown> | undefined {
  const target = v2TargetMeta(connection)
  const problem = nacosWriteTargetError(input)
  if (problem) return v2Failure('INVALID_ARGUMENTS', 'validation', problem, { target, phase: 'check', effect: 'none' })
  const preview = input.kind === 'preview'
  const writes = operation === 'nacos-write' && !preview
  if (writes && connection.readOnly === true) {
    return v2Failure('TARGET_READONLY', 'permission-denied', '该连接已开启只读锁，不能执行 Nacos 写操作。', { target, phase: 'check', effect: 'none', retryable: false })
  }
  if (writes && connection.environment !== 'sit') {
    return v2Failure('ENVIRONMENT_READ_ONLY', 'permission-denied', 'Nacos AI 写入仅在 SIT 开放。', { target, phase: 'check', effect: 'none', retryable: false })
  }
  return undefined
}

/** 注册 6 个专属入口；公共入口不承担这些写动作。 */
export function registerV2DedicatedTools(ctx: AiToolContext, service: DedicatedService, executions: ExecutionStore, validOwner: (id: string) => boolean, planFor?: V2PlanProvider): void {
  const deps: DedicatedDeps = { ctx, service, executions, validOwner, ...(planFor === undefined ? {} : { planFor }) }
  /** v2 注册面标记：失败信封据此把状态引导指向 db_status。 */
  const registerTool = (tool: unknown, route: Parameters<AiToolContext['tools']['register']>[1]) =>
    ctx.tools.register({ ...(tool as Record<string, unknown>), v2Surface: true }, route)

  registerTool(defineTool({
    name: 'kafka_scan',
    description: '跨最多 8 个分区有界扫描，按 key/header 精确匹配；返回续读位置和完整性。只读。',
    parameters: {
      ...targetParams,
      topic: { type: 'string', required: true },
      partitions: { type: 'array', items: { type: 'integer' }, required: true, description: '1 到 8 个不同分区。' },
      offsets: { type: 'object', additionalProperties: true, description: '分区号到起始 offset；与 timestamp 二选一。' },
      timestamp: { type: 'integer', description: '与 offsets 二选一，毫秒时间戳。' },
      key: bytes('按 Key 精确匹配；二进制用 {base64}。'),
      header: { type: 'object', additionalProperties: false, description: '按 Header 名和值精确匹配。', properties: { name: { type: 'string', required: true }, value: bytes('Header 值') } },
    },
    output,
    isConcurrencySafe: () => true,
    execute: (args: TargetArgs & { topic?: string; partitions?: number[]; offsets?: unknown; timestamp?: number; key?: unknown; header?: unknown }, execution: ToolExecution) => {
      const hasOffsets = args.offsets !== undefined
      const hasTimestamp = args.timestamp !== undefined
      if (hasOffsets === hasTimestamp) throw new Error('offsets 与 timestamp 必须且只能传一个。')
      return kafkaRun(deps, 'kafka_scan', args, {
        kind: 'scan',
        topic: requiredText(args.topic, 'topic'),
        partitions: args.partitions,
        ...(hasOffsets ? { offsets: asObject(args.offsets, 'offsets') } : { timestamp: args.timestamp }),
        ...(args.key !== undefined ? { key: args.key } : {}),
        ...(args.header !== undefined ? { header: asObject(args.header, 'header') } : {}),
      }, execution)
    },
  }), { kind: 'local' })

  registerTool(defineTool({
    name: 'kafka_produce',
    description: '仅 SIT 发布消息：value 单条，或 messages 批量 1～10 条；两者严格二选一。结果未知时先核对，不能直接重试。',
    parameters: {
      ...targetParams,
      topic: { type: 'string', required: true },
      value: bytes('单条消息体；与 messages 二选一。'),
      messages: { type: 'array', items: { type: 'object', additionalProperties: true }, description: '1 到 10 条消息；与 value 二选一。' },
      key: bytes('消息 Key；文本直接传字符串，二进制用 {base64}。'),
      headers: { type: 'object', additionalProperties: true, description: 'Header 名到文本或 {base64}。' },
      partition: { type: 'integer' },
    },
    output,
    execute: (args: TargetArgs & { topic?: string; value?: unknown; messages?: unknown; key?: unknown; headers?: unknown; partition?: number }, execution: ToolExecution) => {
      const hasValue = args.value !== undefined
      const hasMessages = args.messages !== undefined
      if (hasValue === hasMessages) throw new Error('value 与 messages 必须且只能传一个。')
      if (hasMessages) {
        if (!Array.isArray(args.messages) || args.messages.length < 1 || args.messages.length > 10) throw new Error('messages 须为 1 到 10 条。')
        // 批量分支按消息体逐条发送：顶层 key/headers/partition 会被丢弃，必须明确拒绝。
        const raw = args as Record<string, unknown>
        const ignored = ['key', 'headers', 'partition'].filter(key => raw[key] !== undefined)
        if (ignored.length) throw new Error(`messages 批量不接受顶层 ${ignored.join('、')}；请分别写在每条消息里。`)
        return kafkaRun(deps, 'kafka_produce', args, { kind: 'produce-batch', topic: args.topic, messages: args.messages }, execution)
      }
      return kafkaRun(deps, 'kafka_produce', args, {
        kind: 'produce',
        topic: args.topic,
        value: args.value,
        ...(args.key !== undefined ? { key: args.key } : {}),
        ...(args.partition !== undefined ? { partition: args.partition } : {}),
        ...(args.headers !== undefined ? { headers: asObject(args.headers, 'Headers') } : {}),
      }, execution)
    },
  }), { kind: 'local' })

  registerTool(defineTool({
    name: 'kafka_tombstone',
    description: '仅 SIT 向 compact Topic 发布非空 Key 的 null Value 墓碑；压缩异步发生。',
    parameters: { ...targetParams, topic: { type: 'string', required: true }, key: bytes('墓碑 Key 必填。'), partition: { type: 'integer' } },
    output,
    execute: (args: TargetArgs & { topic?: string; key?: unknown; partition?: number }, execution: ToolExecution) =>
      kafkaRun(deps, 'kafka_tombstone', args, {
        kind: 'tombstone',
        topic: requiredText(args.topic, 'topic'),
        key: args.key,
        ...(args.partition !== undefined ? { partition: args.partition } : {}),
      }, execution),
  }), { kind: 'local' })

  registerTool(defineTool({
    name: 'kafka_create_topic',
    description: '仅 SIT 创建 dsh-test- 前缀测试 Topic。',
    parameters: {
      ...targetParams,
      topic: { type: 'string', required: true },
      partitions: { type: 'integer', required: true },
      replicationFactor: { type: 'integer', required: true },
      cleanupPolicy: { type: 'string', required: true },
    },
    output,
    execute: (args: TargetArgs & { topic?: string; partitions?: number; replicationFactor?: number; cleanupPolicy?: string }, execution: ToolExecution) =>
      kafkaRun(deps, 'kafka_create_topic', args, {
        kind: 'create-topic',
        topic: args.topic,
        partitions: args.partitions,
        replicationFactor: args.replicationFactor,
        cleanupPolicy: args.cleanupPolicy,
      }, execution),
  }), { kind: 'local' })

  registerTool(defineTool({
    name: 'kafka_set_group_offsets',
    description: '仅 SIT 调整无运行成员消费组的指定分区位点；会检查旧值和回读。',
    parameters: {
      ...targetParams,
      groupId: { type: 'string', required: true },
      topic: { type: 'string', required: true },
      expected: { type: 'object', additionalProperties: true, required: true, description: '分区号到调整前 offset；未提交传 null。' },
      offsets: { type: 'object', additionalProperties: true, description: '分区号到目标 offset；与 timestamp 二选一。' },
      timestamp: { type: 'integer', description: '目标时间，毫秒；与 offsets 二选一。' },
      partitions: { type: 'array', items: { type: 'integer' }, description: 'timestamp 的目标分区，必须与 expected 分区一致。' },
    },
    output,
    execute: (args: TargetArgs & { groupId?: string; topic?: string; expected?: unknown; offsets?: unknown; timestamp?: number; partitions?: number[] }, execution: ToolExecution) => {
      const hasOffsets = args.offsets !== undefined
      const hasTimestamp = args.timestamp !== undefined
      if (hasOffsets === hasTimestamp) throw new Error('offsets 与 timestamp 必须且只能传一个。')
      return kafkaRun(deps, 'kafka_set_group_offsets', args, {
        kind: 'set-group-offsets',
        groupId: requiredText(args.groupId, 'groupId'),
        topic: requiredText(args.topic, 'topic'),
        expected: asObject(args.expected, 'expected'),
        ...(hasOffsets ? { offsets: asObject(args.offsets, 'offsets') } : { timestamp: args.timestamp, partitions: args.partitions }),
      }, execution)
    },
  }), { kind: 'local' })

  registerTool(defineTool({
    name: 'nacos_config_write',
    description: '配置写操作（仅 SIT）：preview 生成脱敏差异并签发 previewToken；publish 执行已预览的新增/修改；delete 删除已预览配置。',
    parameters: {
      ...targetParams,
      action: { type: 'string', enum: ['preview', 'publish', 'delete'], required: true },
      namespaceId: { type: 'string', required: true, description: 'public 传 public 或空字符串。' },
      group: { type: 'string', required: true },
      dataId: { type: 'string', required: true },
      kind: { type: 'string', enum: ['create', 'update', 'delete'], description: 'preview 必填；publish 用 create 或 update。' },
      type: { type: 'string', enum: nacosConfigTypeValues },
      content: { type: 'string', description: '仅新增；禁止提供敏感凭据或不透明脚本、模板内容。' },
      edits: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { oldText: { type: 'string', required: true }, newText: { type: 'string', required: true } } } },
      expectedMd5: { type: 'string' },
      previewToken: { type: 'string' },
    },
    output,
    execute: (args: TargetArgs & Record<string, unknown>, execution: ToolExecution) => {
      // 与 v1 共用同一份映射：服务端只接受 nacos-preview / nacos-write，delete 用 kind=delete。
      const plan = nacosWritePlan(args as Record<string, unknown>)
      return nacosRun(deps, 'nacos_config_write', args, plan.operation, plan.input, execution)
    },
  }), { kind: 'local' })
}
