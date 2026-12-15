import { isKafkaWrite, parseKafkaCommand } from './command.mjs'
import { isConnectionReadOnly } from '../../../shared/connection-permission.ts'
import { writeDenied } from '../../write-approval.ts'
import type { PreparedTextOperation, AuthorizedTextOperation } from '../module-types.ts'
import type { Connection } from '../../../shared/workbench.ts'
import { limitKafkaResult } from './result.mjs'

export const kafkaExecution = {
  normalizeContext(raw: unknown) {
    if (raw !== undefined && (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).some(key => key !== 'database' || (raw as Record<string, unknown>)[key] !== ''))) throw new Error('Kafka 当前不支持附加执行目标。')
    return {}
  },
  authorize(prepared: PreparedTextOperation, actor: 'user' | 'ai', binding: Connection): AuthorizedTextOperation {
    if(prepared.sourceKind !== 'kafka')throw new Error('执行数据源不匹配。')
    if (actor !== 'user' && actor !== 'ai') throw new Error('执行身份无效。')
    const verified = kafkaExecution.prepareText(prepared.text)
    if (verified.action !== prepared.action || verified.operation !== prepared.operation) throw new Error('Kafka 操作与已解析命令不匹配。')
    // 只读锁优先于环境分级：写操作在下发前拒绝，读操作不受影响。
    if (isKafkaWrite(verified.operation.slice('kafka_'.length)) && isConnectionReadOnly(binding.settings)) throw writeDenied('该连接已开启只读锁，不能执行 Kafka 写操作。')
    if (isKafkaWrite(verified.operation.slice('kafka_'.length)) && binding.environment !== 'sit') throw new Error('Kafka 写操作仅在 SIT 开放。')
    return {...prepared,stage:'authorized',queue:actor==='ai'?'ai':'manual',input:structuredClone(prepared.input)}
  },
  prepareText(text: unknown) {
    const operation = parseKafkaCommand(text) as { kind: 'topics' | 'topic-groups' | 'describe' | 'peek' | 'groups' | 'group' | 'group-topics' | 'group-topic' | 'produce' | 'topic-config' | 'time-offsets' | 'scan' | 'produce-batch' | 'tombstone' | 'create-topic' | 'create-partitions' | 'delete-topic' | 'create-acls' | 'set-group-offsets'; topic?: string; partition?: number; groupId?: string; principal?: string; replayFrom?: { topic: string; partition: number; offset: string } }
    const action = operation.kind === 'topics' ? 'kafka-topics'
      : operation.kind === 'topic-groups' ? 'kafka-topic-groups'
      : operation.kind === 'describe' ? 'kafka-describe'
      : operation.kind === 'peek' ? 'kafka-peek'
      : operation.kind === 'produce' ? 'kafka-produce'
      : operation.kind === 'topic-config' ? 'kafka-topic-config'
      : operation.kind === 'time-offsets' ? 'kafka-time-offsets'
      : operation.kind === 'scan' ? 'kafka-scan'
      : operation.kind === 'produce-batch' ? 'kafka-produce-batch'
      : operation.kind === 'tombstone' ? 'kafka-tombstone'
      : operation.kind === 'create-topic' ? 'kafka-create-topic'
      : operation.kind === 'create-partitions' ? 'kafka-create-partitions'
      : operation.kind === 'delete-topic' ? 'kafka-delete-topic'
      : operation.kind === 'create-acls' ? 'kafka-create-acls'
      : operation.kind === 'set-group-offsets' ? 'kafka-set-group-offsets'
      : operation.kind === 'groups' ? 'kafka-groups'
      : operation.kind === 'group' || operation.kind === 'group-topic' || operation.kind === 'group-topics' ? 'kafka-group'
      : ''
    if (!action) throw new Error('未知 Kafka 操作')
    const title = operation.kind === 'topics' ? '列出 Topic'
      : operation.kind === 'topic-groups' ? `查看 Topic ${operation.topic} 的关联消费组`
      : operation.kind === 'describe' ? `查看 Topic ${operation.topic}`
      : operation.kind === 'peek' ? `读取 ${operation.topic} 分区 ${operation.partition}`
      : operation.kind === 'produce' ? `向 ${operation.topic} 发布单条消息`
      : operation.kind === 'produce-batch' ? `向 ${operation.topic} 批量发布消息`
      : operation.kind === 'tombstone' ? `向 ${operation.topic} 发布墓碑`
      : operation.kind === 'create-topic' ? `创建 Topic ${operation.topic}`
      : operation.kind === 'create-partitions' ? `为 ${operation.topic} 扩容分区`
      : operation.kind === 'delete-topic' ? `删除 Topic ${operation.topic}`
      : operation.kind === 'create-acls' ? `为 ${operation.topic} 创建 ACL（${operation.principal}）`
      : operation.kind === 'set-group-offsets' ? `调整消费组 ${operation.groupId} 位点`
      : operation.kind === 'topic-config' ? `查看 ${operation.topic} 配置`
      : operation.kind === 'time-offsets' ? `按时间定位 ${operation.topic}`
      : operation.kind === 'scan' ? `扫描 ${operation.topic}`
      : operation.kind === 'groups' ? '列出消费组'
      : operation.kind === 'group-topics' ? `列出消费组 ${operation.groupId} 的 Topic`
      : operation.kind === 'group-topic' ? `查看消费组 ${operation.groupId} / ${operation.topic}`
      : `查看消费组 ${operation.groupId}`
    return { stage: 'prepared' as const, sourceKind: 'kafka' as const, action, text: String(text), input: { text: String(text) }, operation: `kafka_${operation.kind}`, title,
      record: 'operation' as const,
      projectLiveResult: (result: Record<string, unknown>) => limitKafkaResult(result),
      recoverPartialResult: (error: unknown) => {
        const partial = (error as { sourceResult?: Record<string, unknown> } | undefined)?.sourceResult
        return operation.kind === 'produce-batch' && partial?.kind === 'produce-batch' && Array.isArray(partial.receipts)
          ? limitKafkaResult({ ...partial, status: 'unknown' }) : undefined
      },
      ...(isKafkaWrite(operation.kind) ? {
        classifyInterruption: (error: unknown, lifecycle: { aborted: boolean; dispatched: boolean }) =>
          (error as { effect?: string } | undefined)?.effect === 'none' ? (lifecycle.aborted ? 'cancelled' as const : 'failed' as const)
            : lifecycle.dispatched || (error as { effect?: string } | undefined)?.effect === 'unknown' ? 'unknown' as const : 'failed' as const,
        completedResultIsDefinitive: true,
      } : {}),
      classifyResult: (result: Record<string, unknown>) => result.kind === 'produce-batch' && typeof result.status === 'string' ? result.status as 'succeeded' | 'failed' | 'cancelled' | 'unknown'
        : result.kind === 'peek' && (result.reason === 'deadline' || result.reason === 'error') ? 'failed' as const
        : result.kind === 'peek' && result.reason === 'cancelled' ? 'cancelled' as const : 'succeeded' as const,
      summarize: (result: Record<string, unknown>) => operation.kind === 'produce'
        ? `已收到 Broker 确认：${operation.topic}，分区 ${result.partition ?? '?'}${result.baseOffset !== undefined ? `，Offset ${result.baseOffset}` : ''}${operation.replayFrom ? `；来源 ${operation.replayFrom.topic}/${operation.replayFrom.partition}/${operation.replayFrom.offset}` : ''}。`
        : operation.kind === 'produce-batch' ? `批量发布已确认 ${Array.isArray(result.receipts) ? result.receipts.length : 0} 条${result.status === 'succeeded' ? '。' : '，其余条目请核验。'}`
        : operation.kind === 'tombstone' ? `墓碑发布已获 Broker 确认：${operation.topic}，分区 ${result.partition ?? '?'}。`
        : operation.kind === 'create-topic' ? `Topic ${operation.topic} 创建已确认。`
        : operation.kind === 'create-partitions' ? `Topic ${operation.topic} 已扩容至 ${result.partitionCount ?? '?'} 个分区（原 ${result.before ?? '?'}）。`
        : operation.kind === 'delete-topic' ? `Topic ${operation.topic} 删除已确认。`
        : operation.kind === 'create-acls' ? `已为 ${operation.principal} 在 ${operation.topic} 上创建 ${Array.isArray(result.operations) ? result.operations.length : 0} 条 ACL。`
        : operation.kind === 'set-group-offsets' ? `消费组 ${operation.groupId} 位点已调整并回读。`
        : operation.kind === 'scan' ? `扫描 ${result.inspected ?? 0} 条，匹配 ${Array.isArray(result.messages) ? result.messages.length : 0} 条${result.complete ? '。' : '，范围未查完。'}`
        : operation.kind === 'peek'
        ? `读取 ${Array.isArray(result.messages) ? result.messages.length : 0} 条消息${result.reason === 'limit' ? '，达到条数上限' : result.reason === 'bytes' ? '，达到结果大小上限' : result.reason === 'deadline' ? '，截止时间前未完成' : result.reason === 'error' ? '，连接中断' : result.reason === 'cancelled' ? '，已取消' : ''}。`
        : operation.kind === 'groups' ? `列出 ${Array.isArray(result.groups) ? result.groups.length : 0} 个消费组${result.truncated ? '，尚有后续结果' : ''}。`
        : operation.kind === 'topics' || operation.kind === 'group-topics' ? `列出 ${Array.isArray(result.topics) ? result.topics.length : 0} 个 Topic${result.truncated ? '，尚有后续结果' : ''}。`
        : result.resultTruncated ? '读取完成，详情已按大小限制截断。' : '读取完成。' }
  },
}
