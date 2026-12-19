import { useMemo } from 'react'
import type { Connection, WorkspaceBridge } from '../../shared/workbench.ts'
import type { KafkaGroupResult, KafkaGroupTopicResult } from '../../shared/kafka-inspection.ts'
import { ResourceReadState } from '../workspace/parts/feedback/resource-read-state.tsx'
import { KafkaGroupAssignmentOverview } from './group-detail.tsx'
import { useKafkaInspection } from './use-kafka-inspection.ts'
import { groupTopicRef } from '../../shared/kafka-refs.ts'

type Props = {
  bridge: WorkspaceBridge
  connection: Connection
  topic: string
  groupId: string
  refreshToken?: number
  active?: boolean
  /** 作为详情页的独立页签服用时去掉卡片边框与进场动画（不嵌在列表行里）。 */
  bare?: boolean
}

/**
 * 列表的二级展开：点一行，下面直接显示该组在当前 Topic 的消费方 IP 列表（含每 IP 积压）。
 * 不再有独立卡头/徽章/按钮，收起靠再次点击同一行。
 * 同一组件也用作「组 × Topic」详情页的关系页签（bare），行内钻取与独立页签始终是同一张表。
 */
export function KafkaTopicGroupDrilldown({ bridge, connection, topic, groupId, refreshToken = 0, active = true, bare = false }: Props) {
  const groupState = useKafkaInspection<KafkaGroupResult>(bridge, connection, `group:${encodeURIComponent(groupId)}`, refreshToken, active)
  const detailState = useKafkaInspection<KafkaGroupTopicResult>(bridge, connection, groupTopicRef(groupId, topic), refreshToken, active)
  const group = groupState.value
  const detail = detailState.value
  // 分区级积压按分区号索引，供消费方 IP 表按持有分区汇总
  const lagByPartition = useMemo(() => {
    const map: Record<number, string | null | undefined> = {}
    for (const row of detail?.partitions || []) map[row.partition] = row.lag
    return map
  }, [detail])
  return <section className={bare ? 'db-kafka-panel' : 'db-kafka-drilldown'} aria-label={`消费组 ${groupId} 的消费方 IP`}>
    {/* 忙态只用 aria-busy 表达，不插「正在读取…」文本行，避免二级表上下抖动 */}
    <ResourceReadState error={groupState.error || detailState.error} hasContent={!!group || !!detail}/>
    {group?.warning && <p className="db-warning-note">{group.warning}</p>}
    {detail?.warning && <p className="db-warning-note">{detail.warning}</p>}
    {group
      // 列集合恒定：位点未返回时「积压」列照常存在，只把单元格留空
      ? <KafkaGroupAssignmentOverview plain heading={false} topic={topic} group={group}
        lagByPartition={lagByPartition} lagPending={!detail && !detailState.error}/>
      : <KafkaGroupAssignmentOverview plain heading={false} topic={topic} hideWhenEmpty={false}
        lagByPartition={lagByPartition} lagPending
        empty="" group={{ kind: 'group', groupId, state: '', protocol: '', protocolType: '', members: [] }}/>}
  </section>
}
