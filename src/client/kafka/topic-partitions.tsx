import { useEffect, useMemo, useRef, useState } from 'react'
import type { Connection, WorkspaceBridge } from '../../shared/workbench.ts'
import type { KafkaGroupTopicResult, KafkaTopicGroupsResult } from '../../shared/kafka-inspection.ts'
import { KafkaDescribeTable, type KafkaConsumptionState, type KafkaPartitionConsumption, type KafkaTopicLagSummary } from './describe-table.tsx'
import type { KafkaPartitionRow } from './describe.ts'
import { useKafkaInspection } from './use-kafka-inspection.ts'

/** 分区页签一次聚合的关联组数量上限，避免多组 Topic 的读取放大。 */
const CONSUMPTION_GROUP_LIMIT = 12

/**
 * Topic 的「分区」页签：在 DESCRIBE 分区表上叠加各关联消费组的分区积压与消费方 IP。
 * 关联组列表复用消费概览已缓存的 topic-groups 读取，单组 gtopic 失败只降级该组数据。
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
  const groupsState = useKafkaInspection<KafkaTopicGroupsResult>(bridge, connection, `topic-groups:${encodeURIComponent(topic)}`, 0, active)
  const associations = groupsState.value?.associations || []
  const truncated = associations.length > CONSUMPTION_GROUP_LIMIT
  const groupIds = associations.map(item => item.groupId).slice(0, CONSUMPTION_GROUP_LIMIT)
  const groupsKey = groupIds.join('\0')
  const [details, setDetails] = useState<Record<string, KafkaGroupTopicResult>>({})
  // 读取失败的组也要记下来：否则「有组没数据」会被当成永远在读取，整表卡在等待态
  const [failed, setFailed] = useState<Record<string, true>>({})
  const loadedKey = useRef('')
  useEffect(() => { setDetails({}); setFailed({}); loadedKey.current = '' }, [groupsKey, topic, connection.id, connection.generation])
  useEffect(() => {
    if (!active || !connection.live || !bridge.explorer || !groupsKey) return
    // 页签来回切换不重查：只有关联组/连接/Topic/刷新令牌变化才拉取，保证行数与筛选不跳
    const key = `${groupsKey}\0${topic}\0${connection.id}\0${connection.generation || ''}\0${refreshToken}`
    if (loadedKey.current === key) return
    loadedKey.current = key
    const controller = new AbortController()
    let settled = false
    const ids = groupsKey.split('\0')
    let index = 0
    const run = async () => {
      while (index < ids.length && !controller.signal.aborted) {
        const groupId = ids[index++]
        try {
          const result = await bridge.explorer!(connection, 'read',
            { ref: `gtopic:${encodeURIComponent(groupId)}:${encodeURIComponent(topic)}`, refresh: refreshToken > 0 }, controller.signal) as KafkaGroupTopicResult
          if (!controller.signal.aborted) setDetails(previous => ({ ...previous, [groupId]: result }))
        } catch { /* 单组失败降级为无数据，不影响其他组 */ 
          if (!controller.signal.aborted) setFailed(previous => previous[groupId] ? previous : { ...previous, [groupId]: true })
        }
      }
    }
    void Promise.all(Array.from({ length: Math.min(4, ids.length) }, run))
      .finally(() => { if (!controller.signal.aborted) settled = true })
    return () => {
      controller.abort()
      // 被切页签打断时清掉「已加载」标记：回切要重读，否则永久停在半截数据
      if (!settled && loadedKey.current === key) loadedKey.current = ''
    }
    // bridge 由父级持有稳定引用，不进依赖避免无谓重跑（与 KafkaTopicGroups 同一约定）
  }, [active, connection.live, groupsKey, topic, connection.id, connection.generation, refreshToken])
  const pending = groupIds.filter(groupId => details[groupId] === undefined && !failed[groupId])
  // 关联组是否已读完：拿到结果或明确失败才算结束，错误也要收口，不能一直等
  const groupsSettled = groupsState.value !== undefined || !!groupsState.error
  const consumptionBusy = groupsSettled && pending.length > 0
  // 就绪 = 已读完且每组都有结论。零关联组直接就绪——没有可等的数据，否则会永久显示「正在读取」。
  const consumptionReady = groupsSettled && pending.length === 0 && Object.keys(failed).length === 0
  const consumption = useMemo<Record<number, KafkaPartitionConsumption>>(() => {
    const map: Record<number, KafkaPartitionConsumption> = {}
    for (const result of Object.values(details)) {
      for (const row of result.partitions || []) {
        const entry = map[row.partition] || (map[row.partition] = { lag: null, hosts: [] })
        if (row.lag != null && row.lag !== '') {
          try { entry.lag = (BigInt(entry.lag || '0') + BigInt(row.lag)).toString() } catch { /* 非法值跳过 */ }
        }
        if (row.host && !entry.hosts!.includes(row.host)) entry.hosts!.push(row.host)
      }
    }
    return map
  }, [details])
  // 分区页签现在是首屏，消费概览（lag 的原本上报方）可能还没挂载，所以这里用各组 gtopic 自行合计：
  // 与消费概览上报的口径一致（该 Topic 上各关联组的 Lag 之和），数据不完整时 complete=false → 显示 ≥
  const lagSummary = useMemo<KafkaTopicLagSummary | undefined>(() => {
    if (!groupIds.length) return undefined
    const list = Object.values(details)
    if (!list.length) return { knownLag: '0', complete: false, groupCount: groupIds.length, loaded: 0 }
    let known = 0n
    let complete = true
    for (const detail of list) {
      if (detail.complete === false) complete = false
      for (const row of detail.partitions || []) {
        if (row.lag == null || row.lag === '') continue
        try { known += BigInt(row.lag) } catch { complete = false }
      }
    }
    return { knownLag: known.toString(), complete: complete && list.length === groupIds.length, groupCount: groupIds.length, loaded: list.length }
  }, [details, groupIds.length])
  const note = [
    groupsState.error ? `关联消费组读取失败：${groupsState.error}` : '',
    Object.keys(failed).length ? `${Object.keys(failed).length} 个关联组读取失败，分区积压与消费方信息不完整。` : '',
    truncated ? `关联组超过 ${CONSUMPTION_GROUP_LIMIT} 个，积压与消费方 IP 仅统计前 ${CONSUMPTION_GROUP_LIMIT} 个组。` : '',
  ].filter(Boolean).join(' ') || undefined
  // 一个关联组都没有时不提供消费列：既没有「积压/消费方 IP」可看，也不该摆两个永远筛空的开关
  const consumptionValue = groupsSettled && !groupIds.length ? undefined : consumption
  // 指标条的三态：确实没有关联组 / 还没读完 / 读取失败。此前三者都渲染成「-」，读者分不清是空还是坏。
  const consumptionState: KafkaConsumptionState = groupsState.error && !Object.keys(details).length
    ? 'failed'
    : !groupsSettled || consumptionBusy ? 'loading'
      : !groupIds.length ? 'none'
        : 'ready'
  return <KafkaDescribeTable topic={topic} partitions={partitions} onUse={onUse} lag={lagSummary ?? lag} heading={false} collectedAt={collectedAt}
    consumption={consumptionValue} consumptionReady={consumptionReady} consumptionBusy={consumptionBusy} consumptionState={consumptionState} consumptionNote={note}
    onRefresh={onRefresh} refreshBusy={refreshBusy} inspect/>
}
