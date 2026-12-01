import {ResourceHeading} from '../workspace/parts/layout/resource-list.tsx'
import {ResourceMetrics} from '../workspace/parts/layout/resource-metrics.tsx'
import React, { useEffect, useState } from 'react'
import { DbTable } from '../workspace/parts/layout/db-table.tsx'
import { compareDbIntegers } from '../workspace/parts/layout/db-table.ts'
import { formatDate } from '../object-detail-pane.tsx'
import { kafkaPartitionLagOverZero } from './group-summary.ts'
import {
  kafkaIsEmptyWatermark, kafkaLeaderText, kafkaMessageTotals, kafkaPeekCommand, kafkaReplicasText, kafkaTopicSummary,
  type KafkaPartitionRow,
} from './describe.ts'
import { KafkaTableToolbar } from './table-toolbar.tsx'

/** 关联组积压汇总：complete=false 表示仅已知部分，展示用 ≥ 前缀避免误读为精确值 */
export type KafkaTopicLagSummary = { knownLag: string; complete: boolean; groupCount: number; loaded: number }

/** 分区级消费信息：lag 为各关联组 Lag 之和，hosts 为持有该分区的消费 IP。 */
export type KafkaPartitionConsumption = { lag?: string | null; hosts?: string[] }

/**
 * Topic 级指标条：两页签共享同一栅格与顺序 —— 对象数 / 积压 / 有积压 / 有消费者 / 规模。
 * 数量恒定 5 张，缺数据填 -，保证切换页签时整行不重排。
 */
export function KafkaTopicMetrics({ partitions, lag, consumption }: {
  partitions: readonly KafkaPartitionRow[]
  lag?: KafkaTopicLagSummary
  consumption?: Record<number, KafkaPartitionConsumption>
}): React.ReactElement {
  const stats = kafkaMessageTotals(partitions)
  const lagValue = lag && lag.groupCount > 0 ? (lag.complete ? lag.knownLag : `≥${lag.knownLag}`) : '-'
  const entries = consumption ? Object.values(consumption) : undefined
  const queued = entries ? entries.filter(entry => kafkaPartitionLagOverZero(entry.lag)).length : undefined
  const consumed = entries ? entries.filter(entry => entry.hosts?.length).length : undefined
  return <ResourceMetrics items={[
    {id:'partitions',label:'分区',value:partitions.length,emphasis:true},
    {id:'lag',label:'关联组 Lag',value:lagValue,warning:!!lag && lag.knownLag !== '0'},
    {id:'queued',label:'有积压',value:queued ?? '-',warning:(queued ?? 0)>0},
    {id:'consumed',label:'有消费者',value:consumed ?? '-'},
    {id:'messages',label:'消息总量',value:stats.total},
  ]}/>
}

/** Same DESCRIBE partition table for 查询结果 and Topic 总览. */
export function KafkaDescribeTable({ topic, partitions, onUse, lag, heading = true, collectedAt, showMetrics = true, consumption, consumptionReady, consumptionBusy = false, consumptionNote, onRefresh, refreshBusy = false }: {
  topic: string
  partitions: readonly KafkaPartitionRow[]
  onUse?(text: string): void
  /** 关联消费组积压汇总（由「关联消费组」页签上报） */
  lag?: KafkaTopicLagSummary
  heading?: boolean
  collectedAt?: string
  showMetrics?: boolean
  /** 分区级消费信息（积压量 + 消费者 IP）；提供后展示对应列与筛选条件。 */
  consumption?: Record<number, KafkaPartitionConsumption>
  /**
   * 消费数据是否已经取完（由调用方判定「读完了」而不是「有数据」）。
   * 不传时按「该表没有消费数据这一概念」处理=就绪：查询结果里的 DESCRIBE 必须直接出行，
   * 而「有组但还没读完」「一个关联组都没有」这两种都必须由调用方显式表达，否则会永久等数据。
   */
  consumptionReady?: boolean
  /** 消费信息未聚合完成时，筛选条件暂不生效，避免把“没读到”显示成“没有”。 */
  consumptionBusy?: boolean
  consumptionNote?: string
  /** 就地刷新数据，不重建骨架。 */
  onRefresh?(): void
  refreshBusy?: boolean
}): React.ReactElement {
  // 默认不勾选：先给全量分区，需要聚焦时再按积压/消费者收窄（勾了才是白名单）
  const [onlyLag, setOnlyLag] = useState(false)
  const [onlyConsumed, setOnlyConsumed] = useState(false)
  const [query, setQuery] = useState('')
  useEffect(() => { setQuery(''); setOnlyLag(false); setOnlyConsumed(false) }, [topic])
  const hasConsumption = consumption !== undefined
  // 筛选只在「有消费数据且已读完」时生效；未读完时展示全部行，避免把「没读到」当成「没有」
  // 未显式传入就绪标记时退化为「有数据即就绪」，不会把表卡在等待态。
  const ready = consumptionReady ?? (hasConsumption ? Object.keys(consumption!).length > 0 : true)
  const filtering = hasConsumption && ready
  const keyword = query.trim().toLowerCase()
  const rows = partitions.filter(item => {
    if (keyword) {
      const hosts = consumption?.[item.partition]?.hosts || []
      if (!String(item.partition).includes(keyword) && !hosts.some(host => host.toLowerCase().includes(keyword))) return false
    }
    if (!filtering) return true
    const entry = consumption![item.partition]
    if (onlyConsumed && !entry?.hosts?.length) return false
    if (onlyLag && !kafkaPartitionLagOverZero(entry?.lag)) return false
    return true
  })
  return <div className={heading ? 'db-kafka-results db-kafka-panel' : 'db-kafka-panel'}>
    {heading && <ResourceHeading title={topic} summary={kafkaTopicSummary(topic,partitions,Boolean(onUse))}/>}
    {showMetrics && <KafkaTopicMetrics partitions={partitions} lag={lag} consumption={consumption}/>}
    <div className="db-resource-section">
      <KafkaTableToolbar>
      <div className="db-kafka-filter-bar">
        <input aria-label="按分区或消费 IP 筛选" placeholder="按分区或消费 IP 筛选" value={query} onChange={event => setQuery(event.target.value)}/>
        {/* 没有消费数据这一概念（如一个关联组都没有）时不摆死开关，避免勾了却永远筛不出东西 */}
        {hasConsumption && <>
          <label className="db-kafka-filter-check"><input type="checkbox" aria-label="有积压分区" checked={onlyLag} disabled={!ready} onChange={event => setOnlyLag(event.target.checked)}/>有积压</label>
          <label className="db-kafka-filter-check"><input type="checkbox" aria-label="有消费者分区" checked={onlyConsumed} disabled={!ready} onChange={event => setOnlyConsumed(event.target.checked)}/>有消费者</label>
        </>}
        <span className="db-muted" style={{ marginLeft: 'auto' }}>{ready ? rows.length : '-'}/{partitions.length} 个分区</span>
        {collectedAt && <span className="db-kafka-collected" title={`采集时间：${formatDate(collectedAt)}`}>{formatDate(collectedAt)}</span>}
        {onRefresh && <button type="button" className="db-text-button" disabled={refreshBusy} onClick={onRefresh}>{refreshBusy ? '刷新中…' : '刷新'}</button>}
      </div>
      </KafkaTableToolbar>
      {consumptionNote && <p className="db-warning-note">{consumptionNote}</p>}
      <div className="db-kafka-table-scroll">
        <DbTable fixed columns={[
          { key: 'partition', title: '分区', width: 60, sortable: true, render: item => onUse
            ? <button type="button" className="db-text-button" onClick={() => onUse(kafkaPeekCommand(topic, item.partition))}>{item.partition}</button>
            : item.partition },
          { key: 'leader', title: 'Leader', width: 70, sortable: true, render: item => kafkaLeaderText(item.leader) },
          { key: 'low', title: 'Earliest（低水位）', width: 120, sortable: true, compare: compareDbIntegers, render: item => item.low || '-' },
          { key: 'high', title: 'End（末尾位置）', width: 120, sortable: true, compare: compareDbIntegers, render: item => kafkaIsEmptyWatermark(item.low, item.high)
            ? <span className="db-kafka-empty-pill">空</span>
            : item.high || '-' },
          ...(hasConsumption ? [
            { key: 'lag', title: <span title="各关联消费组在该分区的 Lag 之和；Lag=0 不等于下游已处理。">积压量</span>, width: 84, sortable: true, compare: compareDbIntegers,
              render: (item: KafkaPartitionRow) => {
                const value = consumption![item.partition]?.lag
                if (value == null || value === '') return <span className="db-muted">{consumptionBusy ? '读取中…' : '-'}</span>
                return kafkaPartitionLagOverZero(value)
                  ? <span className="db-kafka-lag-chip">{value}</span>
                  : <span className="db-kafka-lag-zero">0</span>
              } },
            { key: 'hosts', title: <span title="当前持有该分区的消费实例 IP；多个消费组时去重展示。">消费者 IP</span>,
              render: (item: KafkaPartitionRow) => {
                const hosts = consumption![item.partition]?.hosts || []
                return hosts.length ? hosts.join(', ') : <span className="db-muted">{consumptionBusy ? '读取中…' : '-'}</span>
              } },
          ] : []),
          { key: 'replicas', title: '副本', width: 70, render: item => kafkaReplicasText(item.replicas) },
          { key: 'isr', title: 'ISR', width: 80, render: item => item.isr?.join(', ') ?? '-' },
          { key: 'offlineReplicas', title: '离线副本', width: 90, render: item => item.offlineReplicas?.join(', ') || '-' },
        ]} rows={ready ? rows : []} rowKey={item => item.partition}
          empty={!ready && hasConsumption ? '正在读取消费数据…' : (keyword || (filtering && partitions.length > 0) ? '没有符合筛选条件的分区。' : '没有分区。')} />
      </div>
    </div>
  </div>
}
