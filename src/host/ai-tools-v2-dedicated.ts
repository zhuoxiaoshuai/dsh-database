import { defineTool } from '@deepseek-ai/dsh-tools'
import type { AiToolContext } from './ai-tool-registration.ts'
import type { ExecutionStore } from './execution-store.ts'
import { toolOwner, type ToolExecution } from './ai-tool-context.ts'
import type { AiDocumentPort, NacosAiPort, SqlAiPort } from './ai-service-ports.ts'
import { attachAiTarget, resolveV2Target, v2Candidate, v2Failure, v2TargetMeta } from './ai-v2-target.ts'
import { runKafkaAiOperation } from './data-sources/kafka/ai-actions.ts'
import { runNacosAiOperation } from './data-sources/nacos/ai-actions.ts'
import { nacosConfigTypeValues } from '../shared/nacos-config-types.mjs'

/**
 * v2 的六个专属入口（F4-06）：Kafka 只保留 scan/produce/tombstone/create-topic/set-group-offsets，
 * Nacos 只保留 config_write。全部注册为 local 路由：目标由执行体解析，路由层不得先自动补 connectionId。
 *
 * 复用 v1 的业务执行链（审批、审计、命令解析、文档修订），不复制这些逻辑。
 */

type DedicatedService = SqlAiPort & AiDocumentPort & NacosAiPort
type DedicatedDeps = { ctx: AiToolContext; service: DedicatedService; executions: ExecutionStore; validOwner: (id: string) => boolean }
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

/** 专属入口的统一目标判定：写入必须显式，只读可用唯一候选。 */
function resolveExclusive(deps: DedicatedDeps, family: 'kafka' | 'nacos', args: TargetArgs, write: boolean) {
  const resolved = resolveV2Target({
    refs: deps.service.refs?.() ?? deps.service.list(),
    family,
    target: args.target,
    connectionId: args.connectionId,
    generation: args.generation,
    environment: args.environment,
  })
  if (!resolved.ok) return { ok: false as const, receipt: resolved.receipt }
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
  return { ok: true as const, connection: resolved.connection }
}

async function kafkaRun(
  deps: DedicatedDeps,
  args: TargetArgs,
  operation: Record<string, unknown>,
  execution: ToolExecution,
  write: boolean,
): Promise<string> {
  const session = toolOwner(execution, deps.validOwner)
  const target = resolveExclusive(deps, 'kafka', args, write)
  if (!target.ok) return JSON.stringify(target.receipt)
  try {
    const record = await runKafkaAiOperation({ ctx: deps.ctx, service: deps.service, execution, session, connection: target.connection, operation })
    return JSON.stringify(record)
  } catch (error) {
    throw attachAiTarget(error, target.connection)
  }
}

async function nacosRun(
  deps: DedicatedDeps,
  args: TargetArgs,
  operation: string,
  input: Record<string, unknown>,
  execution: ToolExecution,
): Promise<string> {
  const session = toolOwner(execution, deps.validOwner)
  const target = resolveExclusive(deps, 'nacos', args, true)
  if (!target.ok) return JSON.stringify(target.receipt)
  try {
    const record = await runNacosAiOperation({ ctx: deps.ctx, service: deps.service, execution, session, connection: target.connection, operation, args: input })
    return JSON.stringify(record)
  } catch (error) {
    throw attachAiTarget(error, target.connection)
  }
}

/** 注册 6 个专属入口；公共入口不承担这些写动作。 */
export function registerV2DedicatedTools(ctx: AiToolContext, service: DedicatedService, executions: ExecutionStore, validOwner: (id: string) => boolean): void {
  const deps: DedicatedDeps = { ctx, service, executions, validOwner }

  ctx.tools.register(defineTool({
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
      return kafkaRun(deps, args, {
        kind: 'scan',
        topic: requiredText(args.topic, 'topic'),
        partitions: args.partitions,
        ...(hasOffsets ? { offsets: asObject(args.offsets, 'offsets') } : { timestamp: args.timestamp }),
        ...(args.key !== undefined ? { key: args.key } : {}),
        ...(args.header !== undefined ? { header: asObject(args.header, 'header') } : {}),
      }, execution, false)
    },
  }), { kind: 'local' })

  ctx.tools.register(defineTool({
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
        return kafkaRun(deps, args, { kind: 'produce-batch', topic: args.topic, messages: args.messages }, execution, true)
      }
      return kafkaRun(deps, args, {
        kind: 'produce',
        topic: args.topic,
        value: args.value,
        ...(args.key !== undefined ? { key: args.key } : {}),
        ...(args.partition !== undefined ? { partition: args.partition } : {}),
        ...(args.headers !== undefined ? { headers: asObject(args.headers, 'Headers') } : {}),
      }, execution, true)
    },
  }), { kind: 'local' })

  ctx.tools.register(defineTool({
    name: 'kafka_tombstone',
    description: '仅 SIT 向 compact Topic 发布非空 Key 的 null Value 墓碑；压缩异步发生。',
    parameters: { ...targetParams, topic: { type: 'string', required: true }, key: bytes('墓碑 Key 必填。'), partition: { type: 'integer' } },
    output,
    execute: (args: TargetArgs & { topic?: string; key?: unknown; partition?: number }, execution: ToolExecution) =>
      kafkaRun(deps, args, {
        kind: 'tombstone',
        topic: requiredText(args.topic, 'topic'),
        key: args.key,
        ...(args.partition !== undefined ? { partition: args.partition } : {}),
      }, execution, true),
  }), { kind: 'local' })

  ctx.tools.register(defineTool({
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
      kafkaRun(deps, args, {
        kind: 'create-topic',
        topic: args.topic,
        partitions: args.partitions,
        replicationFactor: args.replicationFactor,
        cleanupPolicy: args.cleanupPolicy,
      }, execution, true),
  }), { kind: 'local' })

  ctx.tools.register(defineTool({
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
      return kafkaRun(deps, args, {
        kind: 'set-group-offsets',
        groupId: requiredText(args.groupId, 'groupId'),
        topic: requiredText(args.topic, 'topic'),
        expected: asObject(args.expected, 'expected'),
        ...(hasOffsets ? { offsets: asObject(args.offsets, 'offsets') } : { timestamp: args.timestamp, partitions: args.partitions }),
      }, execution, true)
    },
  }), { kind: 'local' })

  ctx.tools.register(defineTool({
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
      const input = {
        namespaceId: args.namespaceId,
        group: args.group,
        dataId: args.dataId,
        ...(args.kind !== undefined ? { kind: args.kind } : {}),
        ...(args.type !== undefined ? { type: args.type } : {}),
        ...(args.content !== undefined ? { content: args.content } : {}),
        ...(args.edits !== undefined ? { edits: args.edits } : {}),
        ...(args.expectedMd5 !== undefined ? { expectedMd5: args.expectedMd5 } : {}),
        ...(args.previewToken !== undefined ? { previewToken: args.previewToken } : {}),
      }
      if (args.action === 'preview') {
        if (args.kind === undefined) throw new Error('action=preview 需要 kind。')
        return nacosRun(deps, args, 'nacos-preview', input, execution)
      }
      if (args.action === 'publish') {
        if (args.kind !== 'create' && args.kind !== 'update') throw new Error('action=publish 的 kind 须为 create 或 update。')
        if (args.previewToken === undefined) throw new Error('action=publish 需要 previewToken。')
        return nacosRun(deps, args, 'nacos-publish', input, execution)
      }
      if (args.action === 'delete') {
        if (args.previewToken === undefined) throw new Error('action=delete 需要 previewToken。')
        if (args.expectedMd5 === undefined) throw new Error('action=delete 需要 expectedMd5。')
        return nacosRun(deps, args, 'nacos-delete', input, execution)
      }
      throw new Error('action 须为 preview、publish 或 delete。')
    },
  }), { kind: 'local' })
}
