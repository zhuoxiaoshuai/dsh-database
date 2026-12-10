import { defineTool } from '@deepseek-ai/dsh-tools'
import type { AiToolContext } from '../../ai-tool-registration.ts'
import {toolOwner, type ToolExecution} from '../../ai-tool-context.ts'
import type { AiDocumentPort } from '../../ai-service-ports.ts'
import type { ExecutionStore } from '../../execution-store.ts'
import { nativeErrorText } from '../../connect-error.mjs'
import { formatKafkaCommand, isKafkaWrite, parseKafkaCommand } from './command.mjs'
import { resolveAiConnection } from '../../ai-connection-resolve.ts'
import { assertDocumentRevision } from '../../../shared/execution-document.ts'
import { appendAudit, type AuditEvent } from '../../audit-log.ts'

type Selection = { connectionId?: string; generation?: string }
const output = { schema: { type: 'string' as const }, render: (_args: unknown, value: string) => [{ type: 'text' as const, text: value }] }
const asObject = (raw: unknown, label: string): Record<string, unknown> => {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${label} 必须是对象。`)
  return raw as Record<string, unknown>
}

const peekFrom = (value: unknown): 'beginning' | 'latest' | 'offset' => {
  const text = typeof value === 'string' ? value.trim().toUpperCase() : ''
  if (text === 'BEGINNING') return 'beginning'
  if (text === 'LATEST') return 'latest'
  if (text === 'OFFSET') return 'offset'
  throw new Error('from 必须是 BEGINNING、LATEST 或 OFFSET。')
}

/** 文本或 {base64}：与 Kafka 命令层的字节契约一致，避免 value/valueBase64 双字段混传。 */
const bytes = (description: string) => ({
  oneOf: [
    { type: 'string' as const },
    {
      type: 'object' as const,
      additionalProperties: false as const,
      properties: { base64: { type: 'string' as const, required: true as const } },
    },
  ] as const,
  description,
})

function requiredText(value: unknown, name: string): string {
  if (typeof value !== 'string' || value === '') throw new Error(`${name} 必填。`)
  return value
}

export function registerKafkaAiTools(ctx: AiToolContext, service: AiDocumentPort,
  executions: ExecutionStore, validOwner: (id: string) => boolean): void {
  const owner = (execution:ToolExecution) => toolOwner(execution,validOwner)
  const selected = (args: Selection) => resolveAiConnection({
    connections: service.refs ? service.refs() : service.list(),
    family: 'kafka',
    connectionId: args.connectionId,
    generation: args.generation,
  })
  const run = async (args: Selection, operation: Record<string, unknown>, execution: ToolExecution) => {
    const session = owner(execution)
    const resolved = selected(args)
    if (!resolved.ok) return JSON.stringify(resolved)
    const connection = resolved.connection
    const kind = String(operation.kind)
    const isWrite = isKafkaWrite(kind)
    if (isWrite && connection.readOnly === true) throw new Error('该连接已开启只读锁，不能执行 Kafka 写操作。')
    if (isWrite && connection.environment !== 'sit') throw new Error('Kafka 写操作仅在 SIT 开放。')
    const command = formatKafkaCommand(operation)
    // 开关关闭时工厂返回 undefined，行为与以前一致。
    if (isWrite) {
      const confirmWrite = ctx.writeApproval?.(execution)
      if (confirmWrite) {
        await confirmWrite({
          action: `执行 Kafka 写操作（${kind}）`,
          target: `SIT · ${String((connection as { name?: string }).name ?? connection.id)}`,
          detail: command.slice(0, 160),
          source: 'kafka',
        })
      }
    }
    parseKafkaCommand(command)
    const before = service.getExecutionDocument(connection.id, connection.generation)
    if (before.controller !== 'ai') throw new Error('用户已接管 AI Query，无法继续操作 Kafka。')
    const published = service.updateExecutionDocument(connection.id, command, 'ai', before.revision, connection.generation)
    const current = service.getExecutionDocument(connection.id, connection.generation)
    assertDocumentRevision(current, published.revision, 'AI Query 已被修改，操作没有执行。')
    if (current.controller !== 'ai' || current.text !== command) throw new Error('AI Query 已被修改，操作没有执行。')
    try {
      const result = await service.executeText({ owner: session, connectionId: connection.id, generation: connection.generation, text: command, signal: execution.signal, initiator: 'ai', callId: execution.callId, queryRevision: published.revision, rootCallId: execution.rootCallId, options: { type: 'tool' } })
      if (isWrite) {
        appendAudit(ctx.audit, {
          kind: 'write-allowed',
          source: 'kafka',
          action: `执行 Kafka 写操作（${kind}）`,
          outcome: 'allowed',
          connectionId: connection.id,
          connectionName: connection.name,
          environment: connection.environment,
          statementKind: kind,
          sessionId: session,
          ...(typeof operation.topic === 'string' && operation.topic !== '' ? { target: operation.topic } : {}),
        } satisfies AuditEvent)
      }
      return JSON.stringify(result)
    } catch (error) {
      if (isWrite) {
        appendAudit(ctx.audit, {
          kind: 'write-error',
          source: 'kafka',
          action: `执行 Kafka 写操作（${kind}）`,
          outcome: 'failed',
          connectionId: connection.id,
          connectionName: connection.name,
          environment: connection.environment,
          statementKind: kind,
          sessionId: session,
          ...(typeof operation.topic === 'string' && operation.topic !== '' ? { target: operation.topic } : {}),
          errorCode: 'kafka-write-failed',
        } satisfies AuditEvent)
      }
      if (error instanceof Error) throw error
      throw new Error(nativeErrorText(error, 'Kafka 读取失败。'))
    }
  }
  ctx.tools.register(defineTool({
    name: 'kafka_status', description: '先调本工具取 connectionId。消息、队列、Topic 用 kafka_*。', parameters: {}, output,
    isConcurrencySafe: () => true,
    async execute(_args: unknown, execution: ToolExecution) {
      const session = owner(execution)
      if (execution.signal?.aborted) throw new Error('请求已取消。')
      const record = executions.create({ conversationId: session, operation: 'kafka_status', initiator: 'ai', type: 'tool',
        callId: execution.callId, rootCallId: execution.rootCallId, title: '查看 Kafka 连接', historyVisible: true })
      try {
      const connections = (service.refs ? service.refs() : service.list()).filter(item => item.dialect === 'kafka').map(item => ({
        connectionId: item.id, generation: item.generation, name: item.name, environment: item.environment,
        live: item.live, health: item.health, version: item.version,
      }))
      executions.complete(record.executionId, 'succeeded', `可用连接 ${connections.length} 个。`)
      return JSON.stringify({
        executionId: record.executionId,
        connections,
        help: '先用返回的 connectionId 和 generation 调 kafka_topics 或 kafka_groups。唯一已登录连接可省略这两个参数。',
        next: connections.filter(item => item.live).map(item => ({
          tool: 'kafka_topics',
          args: { action: 'list', connectionId: item.connectionId, generation: item.generation },
        })),
      })
      } catch (error) {
        const message = nativeErrorText(error, 'Kafka 状态读取失败。')
        executions.complete(record.executionId, 'failed', message)
        if (error instanceof Error) throw error
        throw new Error(message)
      }
    },
  }), {kind:'local'})
  const required = {
    connectionId: { type: 'string' as const, description: '来自 kafka_status.connections。唯一已登录连接可省略。' },
    generation: { type: 'string' as const, description: '来自 kafka_status.connections。省略则用当前 generation。' },
  }
  const paging = { search: { type: 'string' as const }, cursor: { type: 'string' as const } }
  ctx.tools.register(defineTool({
    name: 'kafka_topics',
    description: 'Topic 只读操作。action=list 搜索分页；describe 看分区、Leader、水位、副本；config 看保留、压缩及副本配置；time_offsets 按时间戳定位分区 offset；groups 反查当前分配及历史提交的消费组。',
    parameters: { ...required,
      action: { type: 'string', enum: ['list', 'describe', 'config', 'time_offsets', 'groups'], required: true, description: 'list 搜索分页；describe 分区与水位；config 配置；time_offsets 时间定位；groups 反查消费组。' },
      topic: { type: 'string', description: 'describe、config、time_offsets、groups 必填。' },
      ...paging,
      timestamp: { type: 'integer', description: 'time_offsets 必填，毫秒时间戳。' },
    }, output,
    isConcurrencySafe: () => true,
    execute: (args: Selection & { action?: string; topic?: string; search?: string; cursor?: string; timestamp?: number }, execution: ToolExecution) => {
      switch (args.action) {
        case 'list': return run(args, { kind: 'topics', search: args.search, cursor: args.cursor }, execution)
        case 'describe': return run(args, { kind: 'describe', topic: requiredText(args.topic, 'topic') }, execution)
        case 'config': return run(args, { kind: 'topic-config', topic: requiredText(args.topic, 'topic') }, execution)
        case 'time_offsets':
          if (typeof args.timestamp !== 'number' || !Number.isInteger(args.timestamp)) throw new Error('action=time_offsets 需要 timestamp（毫秒整数）。')
          return run(args, { kind: 'time-offsets', topic: requiredText(args.topic, 'topic'), timestamp: args.timestamp }, execution)
        case 'groups': return run(args, { kind: 'topic-groups', topic: requiredText(args.topic, 'topic'), cursor: args.cursor }, execution)
        default: throw new Error('action 须为 list、describe、config、time_offsets 或 groups。')
      }
    },
  }), {kind:'connection',family:'kafka'})
  ctx.tools.register(defineTool({
    name: 'kafka_peek', description: '只读、限量读取单个 Topic 的单个分区；不会提交业务消费位置。', parameters: {
      ...required, topic: { type: 'string', required: true }, partition: { type: 'integer', required: true },
      from: { type: 'string', enum: ['BEGINNING', 'LATEST', 'OFFSET'], required: true, description: 'OFFSET 时必须传 offset。' },
      offset: { type: 'string', description: 'from=OFFSET 时必填。' }, limit: { type: 'integer' },
    }, output,
    isConcurrencySafe: () => true,
    execute: (args: Selection & { topic?: string; partition?: number; from?: string; offset?: string; limit?: number }, execution: ToolExecution) =>
      run(args, { kind: 'peek', topic: args.topic, partition: args.partition, from: peekFrom(args.from), offset: args.offset, limit: args.limit }, execution),
  }), {kind:'connection',family:'kafka'})
  ctx.tools.register(defineTool({
    name: 'kafka_groups',
    description: '消费组只读操作。action=list 搜索分页；status 看单组状态、成员和分区分配；topics 分页列出组关联的 Topic；lag 看指定 Topic 各分区的提交位置、末尾位置和积压量。',
    parameters: { ...required,
      action: { type: 'string', enum: ['list', 'status', 'topics', 'lag'], required: true, description: 'list 搜索分页；status 单组详情；topics 关联 Topic；lag 分区积压。' },
      groupId: { type: 'string', description: 'status、topics、lag 必填。' },
      topic: { type: 'string', description: 'lag 必填。' },
      ...paging,
    }, output,
    isConcurrencySafe: () => true,
    execute: (args: Selection & { action?: string; groupId?: string; topic?: string; search?: string; cursor?: string }, execution: ToolExecution) => {
      switch (args.action) {
        case 'list': return run(args, { kind: 'groups', search: args.search, cursor: args.cursor }, execution)
        case 'status': return run(args, { kind: 'group', groupId: requiredText(args.groupId, 'groupId') }, execution)
        case 'topics': return run(args, { kind: 'group-topics', groupId: requiredText(args.groupId, 'groupId'), cursor: args.cursor }, execution)
        case 'lag': return run(args, { kind: 'group-topic', groupId: requiredText(args.groupId, 'groupId'), topic: requiredText(args.topic, 'topic') }, execution)
        default: throw new Error('action 须为 list、status、topics 或 lag。')
      }
    },
  }), {kind:'connection',family:'kafka'})
  ctx.tools.register(defineTool({ name: 'kafka_scan', description: '跨最多 8 个分区有界扫描，按 key/header 精确匹配；返回续读位置和完整性。',
    parameters: { ...required, topic: { type: 'string', required: true },
      partitions: { type: 'array', items: { type: 'integer' }, required: true, description: '1 到 8 个不同分区。' },
      offsets: { type: 'object', additionalProperties: true, description: '分区号到起始 offset，必须覆盖 partitions；与 timestamp 二选一。' },
      timestamp: { type: 'integer', description: '与 offsets 二选一，毫秒时间戳。' },
      key: bytes('按 Key 精确匹配；二进制用 {base64}。'),
      header: { type: 'object', additionalProperties: false, description: '按 Header 名和值精确匹配。',
        properties: { name: { type: 'string', required: true }, value: bytes('Header 值') } },
    }, output,
    isConcurrencySafe: () => true,
    execute: (args: Selection & { topic?: string; partitions?: number[]; offsets?: unknown; timestamp?: number; key?: string | { base64: string }; header?: unknown }, execution: ToolExecution) => {
      const hasOffsets = args.offsets !== undefined
      const hasTimestamp = args.timestamp !== undefined
      if (hasOffsets === hasTimestamp) throw new Error('offsets 与 timestamp 必须且只能传一个。')
      return run(args, {
        kind: 'scan',
        topic: requiredText(args.topic, 'topic'),
        partitions: args.partitions,
        ...(hasOffsets ? { offsets: asObject(args.offsets, 'offsets') } : { timestamp: args.timestamp }),
        ...(args.key !== undefined ? { key: args.key } : {}),
        ...(args.header !== undefined ? { header: asObject(args.header, 'header') } : {}),
      }, execution)
    } }), {kind:'connection',family:'kafka'})
  ctx.tools.register(defineTool({ name: 'kafka_produce', description: '仅 SIT 发布单条消息；value 与 key 传文本或 {base64}。结果未知时先核对，不能直接重试。',
    parameters: { ...required, topic: { type: 'string', required: true },
      value: bytes('消息体；文本直接传字符串，二进制用 {base64}。'),
      key: bytes('消息 Key；文本直接传字符串，二进制用 {base64}。'),
      headers: { type: 'object', additionalProperties: true, description: 'Header 名到文本或 {base64}。' }, partition: { type: 'integer' } }, output,
    execute: (args: Selection & { topic?: string; value?: string | { base64: string }; key?: string | { base64: string }; headers?: unknown; partition?: number }, execution: ToolExecution) =>
      run(args, { kind: 'produce', topic: args.topic, value: args.value,
        ...(args.key !== undefined ? { key: args.key } : {}),
        ...(args.partition !== undefined ? { partition: args.partition } : {}),
        ...(args.headers !== undefined ? { headers: asObject(args.headers, 'Headers') } : {}) }, execution) }), {kind:'connection',family:'kafka'})
  ctx.tools.register(defineTool({ name: 'kafka_produce_batch', description: '仅 SIT 顺序发布最多 10 条；部分成功和未知结果逐条回执，不自动重试。messages 是消息数组。',
    parameters: { ...required, topic: { type: 'string', required: true }, messages: { type: 'array', required: true, items: { type: 'object', additionalProperties: true }, description: '1 到 10 条消息。' } }, output,
    execute: (args: Selection & { topic?: string; messages?: unknown }, execution: ToolExecution) => {
      if (!Array.isArray(args.messages)) throw new Error('messages 必须是数组。')
      return run(args, { kind: 'produce-batch', topic: args.topic, messages: args.messages }, execution)
    } }), {kind:'connection',family:'kafka'})
  ctx.tools.register(defineTool({ name: 'kafka_tombstone', description: '仅 SIT 向 compact Topic 发布非空 Key 的 null Value 墓碑；压缩异步发生。',
    parameters: { ...required, topic: { type: 'string', required: true }, key: bytes('墓碑 Key 必填；文本直接传字符串，二进制用 {base64}。'), partition: { type: 'integer' } }, output,
    execute: (args: Selection & { topic?: string; key?: string | { base64: string }; partition?: number }, execution: ToolExecution) =>
      run(args, { kind: 'tombstone', topic: args.topic, key: args.key,
        ...(args.partition !== undefined ? { partition: args.partition } : {}) }, execution) }), {kind:'connection',family:'kafka'})
  ctx.tools.register(defineTool({ name: 'kafka_create_topic', description: '仅 SIT 创建 dsh-test- 前缀测试 Topic。',
    parameters: { ...required, topic: { type: 'string', required: true }, partitions: { type: 'integer', required: true },
      replicationFactor: { type: 'integer', required: true }, cleanupPolicy: { type: 'string', required: true } }, output,
    execute: (args: Selection & { topic?: string; partitions?: number; replicationFactor?: number; cleanupPolicy?: string }, execution: ToolExecution) =>
      run(args, { kind: 'create-topic', topic: args.topic, partitions: args.partitions, replicationFactor: args.replicationFactor,
        cleanupPolicy: args.cleanupPolicy }, execution) }), {kind:'connection',family:'kafka'})
  ctx.tools.register(defineTool({ name: 'kafka_set_group_offsets', description: '仅 SIT 调整无运行成员消费组的指定分区位点；会检查旧值和回读。',
    parameters: { ...required, groupId: { type: 'string', required: true }, topic: { type: 'string', required: true },
      expected: { type: 'object', additionalProperties: true, required: true, description: '分区号到调整前 offset；未提交传 null。' },
      offsets: { type: 'object', additionalProperties: true, description: '分区号到目标 offset；与 timestamp 二选一。' },
      timestamp: { type: 'integer', description: '目标时间，毫秒；与 offsets 二选一。' },
      partitions: { type: 'array', items: { type: 'integer' }, description: 'timestamp 的目标分区，必须与 expected 分区一致。' } }, output,
    execute: (args: Selection & { groupId?: string; topic?: string; expected?: unknown; offsets?: unknown; timestamp?: number; partitions?: number[] }, execution: ToolExecution) => {
      const hasOffsets = args.offsets !== undefined
      const hasTimestamp = args.timestamp !== undefined
      if (hasOffsets === hasTimestamp) throw new Error('offsets 与 timestamp 必须且只能传一个。')
      return run(args, {
        kind: 'set-group-offsets',
        groupId: requiredText(args.groupId, 'groupId'),
        topic: requiredText(args.topic, 'topic'),
        expected: asObject(args.expected, 'expected'),
        ...(hasOffsets ? { offsets: asObject(args.offsets, 'offsets') } : { timestamp: args.timestamp, partitions: args.partitions }),
      }, execution)
    } }), {kind:'connection',family:'kafka'})
}
