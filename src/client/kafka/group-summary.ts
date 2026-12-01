import type { KafkaGroupSummary } from '../../shared/kafka-inspection.ts'

export function kafkaGroupSummary(group: { state?: string; protocolType?: string; protocol?: string; members?: readonly unknown[] }): string {
  const parts = [group.state || '未知状态']
  if (group.protocolType) parts.push(group.protocolType)
  if (group.protocol) parts.push(group.protocol)
  parts.push(`${group.members?.length ?? 0} 个成员`)
  return parts.join(' · ')
}

// 状态徽章色调映射：Stable→ok、Empty→warn、Dead→error，其余归为中性
const KAFKA_STATE_TONES: Record<string, 'ok'|'warn'|'error'|'idle'> = { stable: 'ok', empty: 'warn', dead: 'error' }

export function kafkaStateTone(state: unknown): 'ok'|'warn'|'error'|'idle' {
  return KAFKA_STATE_TONES[String(state ?? '').toLowerCase()] ?? 'idle'
}

// Topic 节点健康状态（中文词表）→ 徽章色调；与消费组状态徽章同文件维护
const KAFKA_HEALTH_TONES: Record<string, 'ok'|'error'|'idle'> = { '正常': 'ok', '异常': 'error' }
export function kafkaHealthTone(health: unknown): 'ok'|'error'|'idle' {
  return KAFKA_HEALTH_TONES[String(health ?? '未知')] ?? 'idle'
}

/** 消费队列三态：有积压、已确认无积压、数据不足待确认。 */
export type KafkaLagState = 'queued' | 'clear' | 'unknown'

export function kafkaKnownLag(summary: Pick<KafkaGroupSummary, 'totalLag' | 'knownLag' | 'complete'> | undefined): bigint | undefined {
  if (!summary) return undefined
  const lag = summary.complete && summary.totalLag != null ? summary.totalLag : summary.knownLag
  if (lag == null || lag === '') return undefined
  try {
    return BigInt(lag)
  } catch {
    return undefined
  }
}

// 仅当已知 Lag 大于 0 时判定为有积压（complete 取 totalLag，否则取 knownLag）
export function kafkaLagOverZero(summary: Pick<KafkaGroupSummary, 'totalLag' | 'knownLag' | 'complete'> | undefined): boolean {
  return (kafkaKnownLag(summary) ?? 0n) > 0n
}

/**
 * 先看已知 Lag，再要求完整汇总才能判定无排队。
 * 不完整、字段缺失或非法值一律回到 unknown，避免把“没读到”显示成“没积压”。
 */
export function kafkaLagState(summary: Pick<KafkaGroupSummary, 'totalLag' | 'knownLag' | 'complete'> | undefined): KafkaLagState {
  if (!summary) return 'unknown'
  const known = kafkaKnownLag(summary)
  if (known === undefined) return 'unknown'
  if (known > 0n) return 'queued'
  if (!summary.complete || summary.totalLag == null) return 'unknown'
  return 'clear'
}

export function kafkaLagStateLabel(state: KafkaLagState): string {
  return state === 'queued' ? '有排队' : state === 'clear' ? '无排队' : '状态待确认'
}

/** 分区 Lag 的数值判断；非法值按未知处理，不参与“积压分区”筛选。 */
export function kafkaPartitionLagOverZero(lag: string | null | undefined): boolean {
  if (lag == null || lag === '') return false
  try {
    return BigInt(lag) > 0n
  } catch {
    return false
  }
}
