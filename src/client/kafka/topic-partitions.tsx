import { useMemo } from 'react'
import type { Connection, WorkspaceBridge } from '../../shared/workbench.ts'
import type { KafkaTopicGroupsResult } from '../../shared/kafka-inspection.ts'
import { KafkaDescribeTable, type KafkaConsumptionState, type KafkaPartitionConsumption, type KafkaTopicLagSummary } from './describe-table.tsx'
import type { KafkaPartitionRow } from './describe.ts'
import { useKafkaInspection } from './use-kafka-inspection.ts'

/**
 * Topic 的「分区」页签：在 DESCRIBE 分区表上叠加各关联消费组的分区积压与消费方 IP。
 * 消费聚合直接复用宿主 `topic-groups` 一次扫描的结果（每页一份末尾水位、每组一次 offsetFetch），
 * 不再按组发 `group-topic` 请求，避免关联组多时 N+1 放大导致整列读取失败。
 */
export function KafkaTopicPartitions({ bridge, connection, topic, partitions, onUse, refreshToken = 0, active = true, collectedAt, lag, onRefresh, refreshBusy = false }: {
  bridge: WorkspaceBridge
  connection: Connection
  topic: string
  partitions: readonly KafkaPartitionRow[]
  onUse?(text: string): void
  refreshToken?: number
  /** 页签不可见时不发请求。 */
  active?: boolean
  collectedAt?: string
  lag?: KafkaTopicLagSummary
  /** 就地刷新（父级重读 Topic 详情，不清空当前表格）。 */
  onRefresh?(): void
  refreshBusy?: boolean
}) {
  const groupsState = useKafkaInspection<KafkaTopicGroupsResult>(bridge, connection, `topic-groups:${encodeURIComponent(topic)}`, refreshToken, active)
  const value = groupsState.value
  const associations = value?.associations || []
  const consumption = useMemo<Record<number, KafkaPartitionConsumption>>(() => {
    const map: Record<number, KafkaPartitionConsumption> = {}
    for (const [key, entry] of Object.entries(value?.partitionConsumption || {})) {
      const partition = Number(key)
      if (Number.isInteger(partition) && partition >= 0) map[partition] = { lag: entry.lag, hosts: entry.hosts || [] }
    }
    return map
  }, [value])
  const lagSummary = useMemo<KafkaTopicLagSummary | undefined>(() => {
    if (!value) return undefined
    if (!associations.length) return { knownLag: '0', complete: value.complete !== false && !value.nextCursor, groupCount: 0, loaded: 0 }
    let known = 0n, complete = value.complete !== false && !value.nextCursor
    for (const item of associations) {
      if (!item.consumption || item.consumption.complete === false) complete = false
      try { known += BigInt(item.consumption?.knownLag || '0') } catch { complete = false }
    }
    return { knownLag: known.toString(), complete, groupCount: associations.length, loaded: associations.filter(item => item.consumption).length }
  }, [value])
  const failedNoData = !!groupsState.error && !value
  const loading = !value && !groupsState.error
  // 一个关联组都没有时不提供消费列：既没有「积压/消费方 IP」可看，也不该摆两个永远筛空的开关
  const consumptionValue = value && !associations.length ? undefined : failedNoData ? undefined : (value ? consumption : {})
  const consumptionBusy = loading
  const consumptionReady = !!value || failedNoData
  const consumptionState: KafkaConsumptionState = failedNoData ? 'failed'
    : loading ? 'loading'
      : value && !associations.length ? 'none'
        : 'ready'
  const note = [
    value?.warning,
    value?.nextCursor ? `关联组数量超过本页扫描范围，积压与消费方 IP 仅包含已扫描的 ${associations.length} 个组。` : '',
  ].filter(Boolean).join(' ') || undefined
  return <KafkaDescribeTable topic={topic} partitions={partitions} onUse={onUse} lag={lagSummary ?? lag} heading={false} showMetrics={false} collectedAt={collectedAt}
    consumption={consumptionValue} consumptionReady={consumptionReady} consumptionBusy={consumptionBusy} consumptionState={consumptionState} consumptionNote={note}
    onRefresh={onRefresh} refreshBusy={refreshBusy} inspect/>
}