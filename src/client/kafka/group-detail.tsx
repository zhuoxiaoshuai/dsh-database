import {EmptyState} from '../workspace/parts/feedback/empty-state.tsx'
import {ResourceHeading} from '../workspace/parts/layout/resource-list.tsx'
import {ResourceStatus} from '../workspace/parts/feedback/resource-status.tsx'
import React, { useEffect, useMemo, useState } from 'react'
import { Search } from 'lucide-react'
import { DbTable } from '../workspace/parts/layout/db-table.tsx'
import { compareDbIntegers } from '../workspace/parts/layout/db-table.ts'
import { formatDate } from '../object-detail-pane.tsx'
import type { KafkaGroupResult, KafkaGroupTopicResult } from './results.tsx'
import { kafkaLowerBound, kafkaPartitionLagOverZero, kafkaStateLabel, kafkaStateTone } from './group-summary.ts'
import { kafkaPeekCommand } from './describe.ts'
import { KafkaTableToolbar } from './table-toolbar.tsx'

export function kafkaMetric(value: string | null | undefined): string {
  return value == null || value === '' ? '-' : value
}

export function kafkaNumber(value: string | null | undefined): string {
  return value == null || value === '' ? '-' : value.replace(/\d+/g, digits => digits.replace(/\B(?=(\d{3})+(?!\d))/g, ','))
}

/** 分区列表紧凑渲染：连续区间合并为 0-11；散列超过 8 个时折叠为前 6 个 +N，完整列表进悬浮提示。 */
export function KafkaPartitionList({ partitions }: { partitions: number[] }): React.ReactElement {
  if (!partitions.length) return <span className="db-muted">-</span>
  if (partitions.length > 1 && partitions[partitions.length - 1] - partitions[0] === partitions.length - 1)
    return <span className="db-kafka-partition-range" title={`分区 ${partitions.length} 个：${partitions[0]}-${partitions[partitions.length - 1]}`}>{partitions[0]}-{partitions[partitions.length - 1]}</span>
  if (partitions.length <= 8) return <>{partitions.map(id => <span key={id} className="db-kafka-partition-chip">{id}</span>)}</>
  const shown = partitions.slice(0, 6)
  return <span className="db-kafka-partition-range" title={`分区 ${partitions.length} 个：${partitions.join(', ')}`}>
    {shown.map(id => <span key={id} className="db-kafka-partition-chip">{id}</span>)}+{partitions.length - 6}
  </span>
}

/** 成员行持有的分区总数：分配解析失败时按 0 计，卡片摘要与行内「分区数」共用同一口径。 */
function partitionIssue(item: KafkaGroupTopicResult['partitions'][number]): string {
  if (item.committedKnown === false) return '提交位点读取失败，无法计算积压。'
  const reasons: string[] = []
  if (item.status === 'uncommitted') reasons.push('尚未提交位点')
  if (item.status === 'before-earliest') reasons.push('已提交位点早于 Earliest')
  if (item.status === 'beyond-end') reasons.push('已提交位点超出末尾位点')
  if (item.endKnown === false || item.end == null) reasons.push('末尾位点读取失败，积压未知')
  return reasons.join('；')
}

function memberPartitionTotal(member: KafkaGroupResult['members'][number]): number {
  if (member.assignmentKnown === false) return 0
  return Object.values(member.assignment || {}).reduce((sum, parts) => sum + new Set(parts || []).size, 0)
}

/** 分区级积压的键：同一分区号在不同 Topic 下含义不同，必须带 Topic 前缀。 */
export function kafkaPartitionLagKey(topic: string, partition: number): string {
  return `${topic}\u0000${partition}`
}

/** 成员积压 = 该成员持有分区的 Lag 之和；读到缺失分区时记录缺几个，用于显示「已知下限」。 */
function memberLagTotal(member: KafkaGroupResult['members'][number], lagByPartition: Record<string, string | null | undefined>): { known: string; missing: number } {
  let known = 0n, missing = 0
  for (const [topic, partitions] of Object.entries(member.assignment || {})) {
    for (const partition of partitions || []) {
      const value = lagByPartition[kafkaPartitionLagKey(topic, partition)]
      if (value == null || value === '') { missing++; continue }
      try { known += BigInt(value) } catch { missing++ }
    }
  }
  return { known: known.toString(), missing }
}

/**
 * 成员表：一行一个成员，是消费组「成员」页签的唯一列表。
 * 消费方 IP / 客户端 / 持有分区 / 分区数 / 积压 与 Consumer ID 同源（Kafka 只给 clientHost / clientId / memberId），
 * 因此不再另起一张按 IP 聚合的重复表；组级汇总（活跃数、未分配分区）并入小节标题摘要。
 */
export function KafkaGroupDetail({ group, heading = true, partitionCount, topicCount, onOpenTopic, lagByPartition, lagPending = false, loading = false }: {
  group?: KafkaGroupResult
  heading?: boolean
  /** 组内分区总数：用于摘要里的「未分配分区」，缺省则不显示该项。 */
  partitionCount?: number
  topicCount?: number
  onOpenTopic?(topic: string): void
  /** 分区级积压（key 见 kafkaPartitionLagKey）：提供后按成员汇总出「积压」列。 */
  lagByPartition?: Record<string, string | null | undefined>
  /** 积压位点尚未返回：列照常保留、单元格留空，避免列数变化导致表格重排。 */
  lagPending?: boolean
  /** 详情尚未到达：保留小节标题与表头，正文留空，不渲染任何「正在读取」文案。 */
  loading?: boolean
}): React.ReactElement {
  // 状态语义由徽章承担，空态只留一句可执行的事实
  const emptyNote = group?.state === 'Dead'
    ? '无活跃成员，元数据即将被清理；重新上线后会重建消费组。'
    : '暂无活跃成员；历史位点仍保留，重新上线后可继续消费。'
  const members = group?.members || []
  const [filter, setFilter] = useState('')
  useEffect(() => { setFilter('') }, [group?.groupId])
  const q = filter.trim().toLowerCase()
  const visibleMembers = q ? members.filter(member => `${member.clientHost || ''} ${member.clientId || ''}`.toLowerCase().includes(q)) : members
  const countText = group?.resultTruncated ? `已显示 ${members.length} 个成员（部分）` : `${members.length} 个成员`
  const activeCount = members.filter(member => memberPartitionTotal(member) > 0).length
  const assigned = members.reduce((sum, member) => sum + memberPartitionTotal(member), 0)
  const unassigned = partitionCount === undefined ? undefined : Math.max(0, partitionCount - assigned)
  const stateBadge = <ResourceStatus tone={kafkaStateTone(group?.state)} title={group?.state || ''}>{kafkaStateLabel(group?.state)}</ResourceStatus>
  const collected = group?.collectedAt && <span className="db-kafka-collected">采集时间：{formatDate(group.collectedAt)}</span>
  // 页签内（heading=false）状态徽章并入卡头，命令结果视图（heading=true）保留独立状态行
  const headMeta = heading ? null : stateBadge
  // 数据未到时摘要整行留空：宁可暂时没有数字，也不先渲染「0 个成员」再跳成真实值。
  // 分隔符由 .db-kafka-toolbar-summary 的 ::before 补；「活跃」改成 分子/分母，避免「1 个活跃」缺名词
  const summary = loading ? undefined : <>
    {headMeta}
    <span className="db-muted">{countText}</span>
    <span className="db-muted" title="活跃成员数 / 组内成员总数；活跃 = 在线且当前持有分区">活跃 {activeCount}/{members.length}</span>
    {unassigned !== undefined && <span className="db-muted">未分配 {unassigned} 个分区</span>}
    {topicCount !== undefined && <span className="db-muted">Topic {topicCount}</span>}
    {collected}
  </>
  const owners = new Map<string, number>()
  members.forEach((member, index) => { for (const [topic, partitions] of Object.entries(member.assignment || {})) for (const p of partitions || []) owners.set(`${topic}\0${p}`, index) })
  const ownTopics = [...new Set(members.flatMap(member => Object.keys(member.assignment || {})).filter(topic => [...owners.keys()].some(key => key.startsWith(`${topic}\0`))))]
  const ownMembers = members
  return <div className="db-kafka-results db-kafka-group-detail" aria-busy={loading || undefined}>
    {group?.warning
      ? <p className="db-warning-note">{group.warning}</p>
      : group?.complete === false && <p className="db-warning-note">成员或分区分配信息不完整。</p>}
    {heading && group && <ResourceHeading title={group.groupId} summary={<>{stateBadge}{countText}</>}/>}
    <div className="db-resource-section">
      <KafkaTableToolbar title="成员" tail={<span className="db-muted">{visibleMembers.length}/{members.length}</span>}>
        <div className="db-kafka-filter-bar"><label className="db-kafka-search"><Search size={13} strokeWidth={1.8} aria-hidden="true"/><input aria-label="筛选成员" placeholder="按 IP 或客户端筛选" value={filter} onChange={event => setFilter(event.target.value)}/></label></div>
      </KafkaTableToolbar>
      {!loading && members.length === 0
        ? <EmptyState><b>当前没有成员</b><br/>{emptyNote}</EmptyState>
        : <div className="db-kafka-table-scroll"><DbTable fixed rows={visibleMembers} rowKey={(member,index)=>`${member.memberId || member.clientId}:${index}`} empty={loading ? '' : (filter ? '没有匹配的成员。' : undefined)} columns={[
            {key:'clientHost',title:'消费方 IP',width:'16%',render:member=>{
              const host = member.clientHost ? member.clientHost.replace(/^\//, '') : '-'
              const sub = [member.clientId || '-', member.assignmentKnown === false ? '分配未知' : `${memberPartitionTotal(member)} 个分区`].join(' · ')
              return <div className="db-kfk-cell-stack">
                {member.assignmentKnown === false || !member.clientHost ? <span className="db-muted">{host}</span> : <strong className="db-kafka-owner-host">{host}</strong>}
                <span className="db-kfk-cell-sub">{sub}</span>
              </div>
            }},
            {key:'clientId',title:'客户端',width:'18%',className:'db-kfk-col-optional',render:member=>member.clientId || '-'},
            {key:'state',title:'消费状态',width:'10%',render:member=>member.assignmentKnown === false
              ? <ResourceStatus tone="idle">状态未知</ResourceStatus>
              : memberPartitionTotal(member) > 0
                ? <ResourceStatus tone="ok">活跃消费</ResourceStatus>
                : <ResourceStatus tone="warn">在线待分配</ResourceStatus>},
            {key:'assignment',title:'持有分区',width:'auto',className:'db-kfk-col-optional',render:member=>member.assignmentKnown === false
              ? <span className="db-muted">未知（解析失败）</span>
              : <div className="db-kafka-assignment">{Object.entries(member.assignment || {}).filter(([,partitions])=>partitions?.length).map(([topic,partitions])=>
                <div key={topic}>{onOpenTopic
                  ? <button type="button" className="db-text-button" title={`查看 ${topic} 的分区消费`} onClick={()=>onOpenTopic(topic)}>{topic}</button>
                  : topic} · <KafkaPartitionList partitions={[...partitions].sort((left,right)=>left-right)}/></div>)}
                {memberPartitionTotal(member) === 0 && <span className="db-muted">尚未分配</span>}</div>},
            {key:'partitionCount',title:'分区数',width:'8%',className:'db-kfk-col-optional',render:member=>member.assignmentKnown === false ? '-' : memberPartitionTotal(member)},
            {key:'lag',title:<span title="该成员持有分区的积压之和；Lag=0 不等于下游已处理。">积压</span>,width:'10%',align:'right',sortable:true,compare:compareDbIntegers,
              render:(member:KafkaGroupResult['members'][number])=>{
                if (member.assignmentKnown === false || memberPartitionTotal(member) === 0) return <span className="db-muted">-</span>
                // 位点未回：先留空，等数字一起出来，不写「读取中」
                if (lagPending) return null
                const { known, missing } = memberLagTotal(member, lagByPartition || {})
                // 不完整时统一 ≥N：原来写 `已知*`，星号在 12px 下几乎看不见，还会与「+」并存
                const text = kafkaLowerBound(known, missing === 0)
                const hint = missing > 0 ? `部分持有分区的积压未读到，已知下限 ${known}。` : undefined
                if (text === '-') return <span className="db-muted" title={hint}>-</span>
                if (text === '0') return <span className="db-kafka-lag-zero">0</span>
                return Number(text.replace(/[^\d]/g, '')) >= 5000
                  ? <span className="db-kfk-lag is-hot" title={hint}><i aria-hidden="true"/>{text}</span>
                  : <span className="db-kfk-lag" title={hint}>{text}</span>
              }},
          ]}/></div>}
    </div>
    {!loading && !heading && ownTopics.length > 0 && <div className="db-kfk-own-panel" aria-label="分区归属">
      <div className="db-kfk-own-head"><span className="db-kfk-own-title">分区归属</span><span className="db-muted">按成员着色 · 点击成员表查看持有分区</span></div>
      {ownTopics.map(topic => {
        const parts = [...new Set(members.flatMap(member => member.assignment?.[topic] || []))].sort((a, b) => a - b)
        return <div key={topic} style={{ marginBottom: 10 }}>
          <div className="db-kfk-own-title" style={{ fontSize: 12, marginBottom: 6, fontFamily: 'var(--db-mono)' }}>{topic}</div>
          <div className="db-kfk-own-grid">{parts.map(p => {
            const owner = owners.get(`${topic}\0${p}`)
            const member = owner !== undefined ? ownMembers[owner] : undefined
            const host = member?.clientHost?.replace(/^\//, '') || member?.clientId || '未分配'
            return <div key={p} className={`db-kfk-own-cell${owner === undefined ? ' empty' : ` m${(owner % 3) + 1}`}`} title={`分区 ${p} · ${host}`}>P{p}</div>
          })}</div>
        </div>
      })}
    </div>}
    {!loading && <div className="db-kfk-status" role="status" aria-label="成员概览">
      {summary}
    </div>}
  </div>
}

/**
 * IP 活跃总览：按消费方 IP + clientId 聚合分区，覆盖“在线但未分配”和“分配解析失败”的成员。
 * Kafka 只提供 clientHost / clientId / memberId，没有业务服务名或任务字段，因此活跃只表示在线且持有分区。
 */
export function KafkaGroupAssignmentOverview({ group, partitionCount, onOpenTopic, plain = false, heading = true, topic, lagByPartition, lagPending = false, empty = '组内没有在线消费成员。', hideWhenEmpty = true }: {
  group: KafkaGroupResult
  partitionCount?: number
  onOpenTopic?(topic: string): void
  /** 嵌入外层卡片时去掉独立边框，避免卡片套卡片。 */
  plain?: boolean
  /** 钻取区卡头已含在线/活跃/积压摘要时，可省去小节标题行。 */
  heading?: boolean
  /** 只看该 Topic 的分配：持有分区只显示当前 Topic，分区数同步收窄。 */
  topic?: string
  /** 分区级积压（当前 Topic，来自 gtopic 位点）：提供后按 IP 汇总显示「积压」列。 */
  lagByPartition?: Record<number, string | null | undefined>
  /** 位点尚未返回：列照常保留，单元格显示“读取中”，避免列数变化导致表格重排。 */
  lagPending?: boolean
  /** 空表文案：表头始终先渲染，数据到达只填内容，避免占位文字换成表格时的跳动。 */
  empty?: React.ReactNode
  /** 组内无成员时是否整块隐藏（完整消费组页保持原行为，钻取区传 false 以稳定骨架）。 */
  hideWhenEmpty?: boolean
}): React.ReactElement | null {
  const rows = useMemo(() => {
    const map = new Map<string, { host: string; clientId: string; memberIds: Set<string>; topics: Map<string, number[]>; assigned: boolean; unknown: boolean }>()
    for (const member of group.members || []) {
      const key = `${member.clientHost || ''}\0${member.clientId || ''}`
      const row = map.get(key) || { host: member.clientHost || '未知 IP', clientId: member.clientId || '', memberIds: new Set<string>(), topics: new Map<string, number[]>(), assigned: false, unknown: false }
      if (member.memberId) row.memberIds.add(member.memberId)
      if (member.assignmentKnown === false) row.unknown = true
      else {
        for (const [entryTopic, partitions] of Object.entries(member.assignment || {})) {
          if (topic && entryTopic !== topic) continue
          if (!partitions?.length) continue
          row.assigned = true
          const list = row.topics.get(entryTopic) || []
          for (const id of partitions) if (!list.includes(id)) list.push(id)
          row.topics.set(entryTopic, list)
        }
      }
      map.set(key, row)
    }
    return [...map.values()].map(row => {
      const topics = [...row.topics].map(([entryTopic, list]) => [entryTopic, [...list].sort((left, right) => left - right)] as [string, number[]])
      // 每 IP 积压 = 该 IP 持有分区的 Lag 之和；读不到的分区计为缺失，展示已知下限
      let lagKnown = 0n, lagMissing = 0
      if (lagByPartition) {
        for (const [, list] of topics) {
          for (const id of list) {
            const value = lagByPartition[id]
            if (value == null || value === '') { lagMissing++; continue }
            try { lagKnown += BigInt(value) } catch { lagMissing++ }
          }
        }
      }
      return {
        host: row.host, clientId: row.clientId, memberIds: [...row.memberIds],
        state: row.assigned ? 'active' as const : row.unknown ? 'unknown' as const : 'idle' as const,
        topics, total: [...row.topics.values()].reduce((sum, list) => sum + list.length, 0),
        lag: lagByPartition ? lagKnown.toString() : null, lagMissing,
      }
    }).sort((left, right) => {
      const rank = { active: 0, idle: 1, unknown: 2 }
      return rank[left.state] - rank[right.state] || left.host.localeCompare(right.host) || left.clientId.localeCompare(right.clientId)
    })
  }, [group.members, topic, lagByPartition])
  if (!rows.length && hideWhenEmpty) return null
  const assigned = rows.reduce((sum, row) => sum + row.total, 0)
  const hosts = new Set(rows.map(row => row.host)).size
  const activeHosts = new Set(rows.filter(row => row.state === 'active').map(row => row.host)).size
  const unassigned = partitionCount === undefined ? undefined : Math.max(0, partitionCount - assigned)
  const summary = [`${hosts} 个 IP`, `${activeHosts} 个活跃`, unassigned === undefined ? `${assigned} 个已分配` : `未分配 ${unassigned} 个分区`]
    .filter(Boolean).join(' · ')
  return <div className={plain ? 'db-kafka-subsection db-kafka-assignment-overview' : 'db-resource-section db-kafka-assignment-overview'}>
    {heading && <ResourceHeading level="section" title="消费方 IP" summary={summary}
      summaryTitle="活跃消费 = 在线成员当前持有至少一个分区；在线待分配 = 在线但暂无分区；状态未知 = 分配信息无法解析。这不代表真实业务任务状态。"/>}
    <DbTable rows={rows} rowKey={row => `${row.host}:${row.clientId}`} empty={empty} fixed columns={[
      { key: 'host', title: '消费方 IP', width: '30%', render: row => <div className="db-kfk-cell-stack">
        <strong className="db-kafka-owner-host">{row.host}</strong>
        <span className="db-kfk-cell-sub">{(row.clientId || '-')} · {row.total} 个分区</span>
      </div> },
      { key: 'clientId', title: '客户端', width: '20%', className: 'db-kfk-col-optional', render: row => row.clientId || <span className="db-muted">-</span> },
      { key: 'state', title: '消费状态', width: '14%', render: row => <ResourceStatus tone={row.state === 'active' ? 'ok' : row.state === 'idle' ? 'warn' : 'idle'}>
        {row.state === 'active' ? '活跃消费' : row.state === 'idle' ? '在线待分配' : '状态未知'}
      </ResourceStatus> },
      { key: 'partitions', title: '持有分区', width: '24%', className: 'db-kfk-col-optional', render: row => row.topics.length ? <div className="db-kafka-assignment">
        {row.topics.map(([entryTopic, list]) => <div key={entryTopic}>{topic && entryTopic === topic
          ? <KafkaPartitionList partitions={list}/>
          : <>{onOpenTopic
            ? <button type="button" className="db-text-button" title={`查看 ${entryTopic} 的分区消费`} onClick={() => onOpenTopic(entryTopic)}>{entryTopic}</button>
            : <span className="db-muted">{entryTopic}</span>} · <KafkaPartitionList partitions={list}/></>}</div>)}
      </div> : <span className="db-muted">尚未分配</span> },
      ...(lagByPartition ? [{ key: 'lag', title: <span title="该 IP 持有分区的积压之和（当前 Topic）；Lag=0 不等于下游已处理。">积压</span>, width: '8%', sortable: true, compare: compareDbIntegers,
        render: (row: (typeof rows)[number]) => lagPending
          ? null
          : (() => {
            const text = kafkaLowerBound(row.lag, row.lagMissing === 0)
            const hint = row.lagMissing > 0 ? `部分持有分区的积压未读到，已知下限 ${row.lag}。` : undefined
            if (text === '-') return <span className="db-muted" title={hint}>-</span>
            if (text === '0') return <span className="db-kafka-lag-zero">0</span>
            return Number(text.replace(/[^\d]/g, '')) >= 5000
              ? <span className="db-kfk-lag is-hot" title={hint}><i aria-hidden="true"/>{text}</span>
              : <span className="db-kfk-lag" title={hint}>{text}</span>
          })()
      }] : []),
      { key: 'count', title: '分区数', width: '4%', className: 'db-kfk-col-optional', render: row => row.total },
    ]}/>
  </div>
}

/**
 * 位点调整草稿（危险操作）。独立成一个组件：详情页把它放到两块表格之后，
 * 免得这块表单的展开高度把下面那张表的起点顶跑；命令结果视图仍内联渲染。
 */
export function KafkaGroupOffsetDraft({ detail, onUse, canWrite = false }: { detail: KafkaGroupTopicResult; onUse?(text: string): void; canWrite?: boolean }): React.ReactElement | null {
  const [targetPartition, setTargetPartition] = useState(0)
  const [targetOffset, setTargetOffset] = useState('')
  const [targetTime, setTargetTime] = useState('')
  const [targetMode, setTargetMode] = useState<'offset' | 'time'>('offset')
  if (!onUse || !canWrite || !detail.partitions.length) return null
  return <details className="db-resource-disclosure db-kafka-danger"><summary>调整消费组位点草稿 <span className="db-kafka-sit-tag">仅 SIT</span></summary><div className="db-resource-form db-resource-form-columns">
      <p className="db-muted">危险操作：位点位移会跳过或重复消费；仅无运行成员的消费组可执行，先从上方确认当前提交位置。</p>
      <label>分区<select value={targetPartition} onChange={event => setTargetPartition(Number(event.target.value))}>{detail.partitions.map(item => <option key={item.partition} value={item.partition}>{item.partition}</option>)}</select></label>
      <label>目标类型<select value={targetMode} onChange={event => setTargetMode(event.target.value as 'offset' | 'time')}><option value="offset">指定 Offset</option><option value="time">指定时间</option></select></label>
      {targetMode === 'offset' ? <label>目标 Offset<input value={targetOffset} onChange={event => setTargetOffset(event.target.value)} /></label>
        : <label>目标时间<input type="datetime-local" value={targetTime} onChange={event => setTargetTime(event.target.value)} /></label>}
      <button type="button" className="db-primary" onClick={() => {
        const current = detail.partitions.find(item => item.partition === targetPartition)
        if (!current) return
        onUse(`SET_GROUP_OFFSETS ${JSON.stringify({ groupId: detail.groupId, topic: detail.topic,
          expected: { [targetPartition]: current.current }, ...(targetMode === 'offset' ? { offsets: { [targetPartition]: targetOffset } }
            : { timestamp: Date.parse(targetTime), partitions: [targetPartition] }) })}`)
      }}>填入位点调整草稿</button>
    </div></details>
}

export function KafkaGroupTopicDetail({ detail, heading = true, onUse, canWrite = false, focusLag = false, plain = false, offsetDraft = true, onOpenDrawer }: { detail: KafkaGroupTopicResult; heading?: boolean; onUse?(text: string): void; canWrite?: boolean; focusLag?: boolean; plain?: boolean; /** 位点草稿是否内联在这张表下面；详情页改为放到底部，避免撑动第二张表。 */ offsetDraft?: boolean; /** 打开右侧“消费消息”抽屉：tab=lag 积压 / history 已提交 */ onOpenDrawer?(partition: KafkaGroupTopicResult['partitions'][number], tab: 'lag' | 'history'): void }): React.ReactElement {
  const [onlyLag, setOnlyLag] = useState(focusLag)
  const [selectedPartition, setSelectedPartition] = useState<number | null>(null)
  useEffect(() => { setOnlyLag(focusLag); setSelectedPartition(null) }, [focusLag, detail.groupId, detail.topic])
  const rows = onlyLag ? detail.partitions.filter(item => kafkaPartitionLagOverZero(item.lag)) : detail.partitions
  const selected = rows.find(item => item.partition === selectedPartition) || rows[0]
  const stateBadge = detail.state && <ResourceStatus tone={kafkaStateTone(detail.state)} title={detail.state}>{kafkaStateLabel(detail.state)}</ResourceStatus>
  return <div className="db-kafka-results db-kafka-panel">
    {heading && <ResourceHeading title={detail.groupId} summary={<>{detail.topic}{stateBadge}</>}/>}
    <div className={plain ? 'db-kafka-subsection' : 'db-resource-section'}>
      <KafkaTableToolbar title="分区消费"
        summary={heading ? stateBadge : undefined}
        tail={detail.collectedAt ? <span className="db-kafka-collected" title={`采集时间：${formatDate(detail.collectedAt)}`}>{formatDate(detail.collectedAt)}</span> : undefined}>
        <label className="db-kafka-filter-check"><input type="checkbox" aria-label="仅看积压分区" checked={onlyLag} onChange={event => setOnlyLag(event.target.checked)}/>仅看积压分区</label>
        {onlyLag && <span className="db-muted">{rows.length}/{detail.partitions.length} 个分区有积压</span>}
      </KafkaTableToolbar>
      <div className="db-kafka-table-scroll"><DbTable columns={[
        { key: 'partition', title: '分区', width: 64, sortable: true, render: item => <div className="db-kfk-cell-stack">
          {onUse && item.current != null && (!item.status || item.status === 'normal')
            ? <button type="button" className="db-text-button" title="从积压起点查看" onClick={() => onUse(kafkaPeekCommand(detail.topic, item.partition, { fromOffset: String(item.current) }))}>{item.partition}</button>
            : <span>{item.partition}</span>}
          <span className="db-kfk-cell-sub" title={`已提交位点 ${kafkaNumber(item.current)} · 末尾位点 ${kafkaNumber(item.end)}`}>{kafkaNumber(item.current)} → {kafkaNumber(item.end)}</span>
        </div> },
        { key: 'current', title: '已提交位点', width: 112, sortable: true, className: 'db-kfk-col-optional', compare: compareDbIntegers, render: item => {
          const abnormal = !!item.status && item.status !== 'normal'
          const showCurrent = item.current != null && item.committedKnown !== false
          const issue = partitionIssue(item)
          if (onOpenDrawer) return <button type="button" className={`db-kfk-lagd-link${showCurrent ? '' : ' zero'}`} title={showCurrent ? (abnormal ? `分区状态 ${item.status}${issue ? `：${issue}` : ''}，只读查看说明` : '查看已提交历史消息（只读）') : issue} aria-label={`查看已提交历史 分区 ${item.partition}`} onClick={event => { event.stopPropagation(); onOpenDrawer(item, 'history') }}>{showCurrent ? kafkaNumber(item.current) : '—'}</button>
          return showCurrent ? kafkaNumber(item.current) : <span className="db-muted" title={issue}>—</span>
        } },
        { key: 'end', title: '末尾位点', width: 112, sortable: true, className: 'db-kfk-col-optional', compare: compareDbIntegers, render: item => item.end != null
          ? kafkaNumber(item.end)
          : <span className="db-muted" title={partitionIssue(item)}>—</span> },
        { key: 'lag', title: <span title="Offset 差值，不代表精确消息条数；Lag=0 也不等于下游已处理。">积压</span>, width: 96, sortable: true, compare: compareDbIntegers, render: item => {
          const abnormal = !!item.status && item.status !== 'normal'
          const issue = partitionIssue(item)
          const showLag = item.lag != null && item.lag !== ''
          if (onOpenDrawer) return <button type="button" className={`db-kfk-lagd-link${!showLag || item.lag === '0' ? ' zero' : ''}`} title={showLag ? (abnormal ? `分区状态 ${item.status}${issue ? `：${issue}` : ''}，只读查看说明` : '查看积压消息（只读）') : issue} onClick={event => { event.stopPropagation(); onOpenDrawer(item, 'lag') }}>{showLag ? (item.lag === '0' ? '0' : kafkaNumber(item.lag)) : '—'}</button>
          if (!showLag) return <span className="db-muted" title={issue}>—</span>
          return item.lag === '0'
            ? <span className="db-kafka-lag-zero">0</span>
            : Number(item.lag) >= 5000
              ? <span className="db-kfk-lag is-hot"><i aria-hidden="true"/>{kafkaNumber(item.lag)}</span>
              : <span className="db-kfk-lag">{kafkaNumber(item.lag)}</span>
        } },
        { key: 'water', title: <span title="已提交位点在 [Earliest, End] 中的位置：色条到 committed，右端游标为 End。">位点水位</span>, width: 'auto', className: 'db-kfk-col-optional', render: item => {
          try {
            const low = BigInt(item.earliest || '0'), high = BigInt(item.end || '0'), committed = BigInt(item.current || '0'), span = high - low
            if (span <= 0n) return <span className="db-muted">-</span>
            const ratio = committed <= low ? 0 : committed >= high ? 100 : Number(((committed - low) * 1000n) / span) / 10
            return <span className="db-kfk-water-wrap"><span className="db-kfk-water"><i className="db-kfk-water-fill" style={{ width: `${ratio}%` }}/></span><i className="db-kfk-water-cursor" style={{ left: `calc(${ratio}% - 1px)` }}/></span>
          } catch { return <span className="db-muted">-</span> }
        }},
        { key: 'host', title: '消费 IP', width: 180, render: item => <span title={kafkaMetric(item.host)}>{kafkaMetric(item.host)}</span> },
      ]} rows={rows} rowKey={item => item.partition} activeKey={selected?.partition} onRowClick={item => setSelectedPartition(item.partition)}
        empty={onlyLag ? '当前没有积压分区。' : '这个 Topic 没有可见的分区消费记录。'} /></div>
    </div>
    <div className="db-kfk-status" role="status" aria-label="选中分区详情">
      {selected
        ? <>
            <strong className="db-kfk-status-no">#{selected.partition}</strong>
            <span><em>已提交</em>{onOpenDrawer
              ? <button type="button" className="db-kfk-lagd-link sb" aria-label={`已提交位点 分区 ${selected.partition}`} onClick={() => onOpenDrawer(selected, 'history')}>{kafkaNumber(selected.current)}</button>
              : kafkaNumber(selected.current)}</span>
            <span><em>末尾</em>{kafkaNumber(selected.end)}</span>
            <span><em>积压</em>{onOpenDrawer && selected.lag != null && selected.lag !== ''
              ? <button type="button" className="db-kfk-lagd-link sb" aria-label={`积压消息 分区 ${selected.partition}`} onClick={() => onOpenDrawer(selected, 'lag')}>{kafkaNumber(selected.lag)}</button>
              : kafkaNumber(selected.lag)}</span>
            <span><em>消费 IP</em>{kafkaMetric(selected.host)}</span>
            {onUse && <button type="button" className="db-text-button db-kfk-status-action" onClick={() => onUse(kafkaPeekCommand(detail.topic, selected.partition, { fromOffset: String(selected.current ?? '') }))}>读取消息</button>}
          </>
        : <span className="db-muted">选中一行，这里给出位点与消费方。</span>}
    </div>
    {offsetDraft && <KafkaGroupOffsetDraft detail={detail} onUse={onUse} canWrite={canWrite}/>}
  </div>
}
