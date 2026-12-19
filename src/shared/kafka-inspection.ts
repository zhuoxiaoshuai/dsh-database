export type KafkaPartition = {
  partition: number; leader?: number | null; replicas?: number[]; isr?: number[]; offlineReplicas?: number[]
  low?: string; high?: string; errorCode?: number; health?: string
}
export type KafkaGroupMember = {
  memberId: string; clientId: string; clientHost: string; assignment: Record<string, number[]>
  assignmentKnown?: boolean
}
export type KafkaGroupResult = {
  kind: 'group'; groupId: string; state: string; protocol: string; protocolType: string; members: KafkaGroupMember[]
  complete?: boolean; collectedAt?: string; warning?: string; resultTruncated?: boolean
}
export type KafkaConsumptionPartition = {
  partition: number; current: string | null; end: string | null; lag: string | null; consumer: string | null
  earliest?: string | null; status?: 'normal' | 'uncommitted' | 'before-earliest' | 'beyond-end' | 'unreadable'
  /** 提交位点 / 末尾位点是否分别读到了；某一侧失败时不隐藏另一侧已读到的数字。 */
  committedKnown?: boolean; endKnown?: boolean
  consumerId?: string | null; clientId?: string | null; host?: string | null
}
export type KafkaGroupTopicResult = {
  kind: 'group-topic'; groupId: string; topic: string; state?: string; partitions: KafkaConsumptionPartition[]
  /** 提交位点 / 末尾位点读取状态与失败原因。 */
  committedReadable?: boolean; endsReadable?: boolean; committedError?: string; endsError?: string; partitionErrors?: number
  complete?: boolean; collectedAt?: string; warning?: string; resultTruncated?: boolean
}
export type KafkaLagSummary = {
  totalLag: string | null; knownLag: string; knownPartitions: number; partitionCount: number
  complete: boolean; abnormalPartitions: number; uncommittedPartitions: number
}
export type KafkaTopicAssociation = {
  groupId: string; assigned: boolean; committed: boolean; complete: boolean
  /** 当前持有该 Topic 分区的消费 IP；来自同一次 describeGroups 扫描。 */
  hosts?: string[]
  /** 该组在当前 Topic 上的积压汇总；来自同一次扫描，避免 UI 再按组发 group-summary。 */
  consumption?: KafkaTopicConsumption
}
export type KafkaTopicGroupsResult = {
  kind: 'topic-groups'; topic: string; associations: KafkaTopicAssociation[]; nextCursor?: string
  /** 所有关联组在当前 Topic 上的分区级聚合（积压之和 / 消费方 IP），由宿主一次扫描算好。 */
  partitionConsumption?: Record<string, { lag: string | null; hosts: string[] }>
  complete: boolean; failed: number; scanned: number; collectedAt: string; warning?: string; resultTruncated?: boolean
}
export type KafkaTopicConsumption = KafkaLagSummary & { topic: string; assignedPartitions: number }
export type KafkaGroupSummary = KafkaLagSummary & {
  kind: 'group-summary'; groupId: string; topics: KafkaTopicConsumption[]; topicCount: number
  /** 组内成员总数与其中当前持有分区的活跃成员数；分配信息无法解析的成员只计总数。 */
  memberCount?: number; activeMembers?: number
  /** 分组分区级积压，供消费组成员表直接汇总，不再按 Topic 重复请求 group-topic。 */
  partitionLags?: { topic: string; partition: number; lag: string | null }[]
  collectedAt: string; warning?: string; resultTruncated?: boolean
}
/** 某个分区当前的持有者（消费实例）。Kafka 只提供 clientId / Host / memberId，没有业务服务名字段。 */
export type KafkaTopicOwner = {
  partition: number; groupId: string; clientId: string; host: string; memberId: string
}
export type KafkaTopicOwnersResult = {
  kind: 'topic-owners'; topic: string; owners: KafkaTopicOwner[]; scannedGroups: number; failed?: number
  complete: boolean; collectedAt: string; warning?: string; resultTruncated?: boolean
}
