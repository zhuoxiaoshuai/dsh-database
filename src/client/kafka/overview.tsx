import { memo } from 'react'
import { useLiveCallbacks, sameDisplayProps } from '../workspace/parts/hooks/live-render.ts'
import {ResourceStatus} from '../workspace/parts/feedback/resource-status.tsx'
import {DialogFrame} from '../workspace/parts/overlay/dialog-frame.tsx'
import React, { useEffect, useRef, useState } from 'react'
import {ResourceError, ResourceHeading} from '../workspace/parts/layout/resource-list.tsx'
import type { Connection, WorkspaceBridge } from '../../shared/workbench.ts'
import type { ExplorerNode } from '../../shared/explorer.ts'
import { createRequestScope } from '../workspace/parts/request-scope.ts'
import { KafkaGroupOffsetDraft, KafkaGroupTopicDetail } from './group-detail.tsx'
import { KafkaTopicPartitions } from './topic-partitions.tsx'
import {kafkaInternalTopic, kafkaPeekCommand, type KafkaPartitionRow} from './describe.ts'
import type { KafkaGroupResult, KafkaGroupTopicResult } from './results.tsx'
import { KafkaTopicGroups, KafkaGroupTopics, KafkaGroupMembers } from './inspection-panels.tsx'
import { KafkaCatalogList } from './catalog-list.tsx'
import { KafkaTopicGroupDrilldown } from './topic-group-drilldown.tsx'
import { kafkaStateLabel, kafkaStateTone } from './group-summary.ts'
import { ResourceMetrics } from '../workspace/parts/layout/resource-metrics.tsx'
import { KafkaTableToolbar } from './table-toolbar.tsx'
import type { CatalogObjectSelection } from '../workspace/workspace-action.ts'

type Mode = 'topics' | 'groups'
type TopicDetail = { kind?: string; topic?: string; partitions?: KafkaPartitionRow[] }

function asGroup(value: TopicDetail | KafkaGroupResult | KafkaGroupTopicResult | undefined): KafkaGroupResult | undefined {
  if (!value || value.kind !== 'group' || !('members' in value)) return undefined
  return value
}
function asGroupTopic(value: TopicDetail | KafkaGroupResult | KafkaGroupTopicResult | undefined): KafkaGroupTopicResult | undefined {
  if (!value || value.kind !== 'group-topic' || !('groupId' in value)) return undefined
  return value
}

function KafkaOverviewContents({ bridge, connection, catalog = 'topics', topic, group, refreshToken = 0, onUse, active = true, selection, jump, onNavigate, onReturn, onSelectObject }: {
  bridge: WorkspaceBridge
  connection: Connection
  catalog?: Mode
  /** 固定展示某个 Topic 的详情；由独立 object 页签传入。 */
  topic?: string
  /** 固定展示某个消费组的详情；由独立 object 页签传入。 */
  group?: string
  refreshToken?: number
  onUse(text: string): void
  active?: boolean
  /** 左侧目录树选中的对象；sequence 变化才重新打开，避免重复读取。 */
  selection?: CatalogObjectSelection & {root: string; sequence: number}
  jump?: { groupId: string; topic: string; sequence: number }
  onNavigate?(groupId: string, topic: string): void
  onReturn?(): void
  /** 右侧列表选中对象后回写左树：切分类、高亮、滚动定位都靠它，和点左树走同一条链路。 */
  onSelectObject?(root: string, selection: CatalogObjectSelection): void
}): React.ReactElement {
  const mode: Mode = catalog === 'groups' ? 'groups' : 'topics'
  const topicNode = (name: string): ExplorerNode => ({ ref: `topic:${encodeURIComponent(name)}`, title: name, kind: 'topic', hasChildren: false })
  const groupNode = (name: string): ExplorerNode => ({ ref: `group:${encodeURIComponent(name)}`, title: name, kind: 'group', hasChildren: true })
  const [selected, setSelected] = useState<ExplorerNode | undefined>(() => topic ? topicNode(topic) : group ? groupNode(group) : undefined)
  const [detail, setDetail] = useState<TopicDetail | KafkaGroupResult | KafkaGroupTopicResult>()
  const [detailError, setDetailError] = useState('')
  const [detailBusy, setDetailBusy] = useState(false)
  const [topicTab, setTopicTab] = useState('partitions')
  const [groupTab, setGroupTab] = useState('members')
  const [relationTab, setRelationTab] = useState('partitions')
  // 关联消费组页签上报的积压汇总，供 Topic 指标条直接显示
  const [topicLag, setTopicLag] = useState<{ knownLag: string; complete: boolean; groupCount: number; loaded: number }>()
  const [detailVersion, setDetailVersion] = useState(0)
  const [publishKey, setPublishKey] = useState('')
  const [publishValue, setPublishValue] = useState('')
  const [publishEncoding, setPublishEncoding] = useState<'utf8' | 'base64'>('utf8')
  const [publishHeaders, setPublishHeaders] = useState('{}')
  const [creating,setCreating]=useState(false)
  const [createName, setCreateName] = useState('')
  const [createPartitions, setCreatePartitions] = useState(1)
  const [createReplication, setCreateReplication] = useState(1)
  const [createCleanup, setCreateCleanup] = useState<'delete' | 'compact'>('delete')
  const [batchMessages, setBatchMessages] = useState('[{"value":""}]')
  const [tombstoneKey, setTombstoneKey] = useState('')
  const [operation, setOperation] = useState('scan')
  const [scanPartitions, setScanPartitions] = useState('0')
  const [scanTime, setScanTime] = useState('')
  const [scanKey, setScanKey] = useState('')
  const [scanHeaderName, setScanHeaderName] = useState('')
  const [scanHeaderValue, setScanHeaderValue] = useState('')
  const identity = `${connection.id}\0${connection.generation || ''}\0${mode}`
  const loaded = useRef('')
  const scope = useRef(createRequestScope(identity))
  const detailTicket = useRef<ReturnType<typeof scope.current.begin>>()
  const identityRef = useRef(identity)
  if (identityRef.current !== identity) { scope.current.invalidate(identity); identityRef.current = identity }

  const resetDetails = () => {
    scope.current.invalidate(identity)
    if (detailTicket.current) scope.current.cancel(detailTicket.current)
    setSelected(undefined); setDetail(undefined); setDetailError(''); setDetailBusy(false)
  }

  useEffect(() => {
    if (!active || !connection.live || loaded.current === identity) return
    loaded.current = identity
    resetDetails()
    if (detailTicket.current) scope.current.cancel(detailTicket.current)
  }, [connection.id, connection.generation, connection.live, mode, active])
  useEffect(() => () => {
      if (detailTicket.current) scope.current.cancel(detailTicket.current)
      scope.current.invalidate(identity)
  }, [identity])

  const open = async (node: ExplorerNode, refresh = false) => {
    if (!bridge.explorer || !connection.live) return
    if (detailTicket.current) scope.current.cancel(detailTicket.current)
    const ticket = scope.current.latest('detail')
    detailTicket.current = ticket
    setSelected(node)
    if (!refresh) {
      // 只清空详情数据，页签与已挂载的正文保持原位：切换对象时视觉上只是数据换了一批，
      // 不回到默认页签、不整块卸载再重建。各页签正文都带 key，数据随对象重挂。
      setDetail(undefined); setTopicLag(undefined)
    }
    else setDetailVersion(value => value + 1)
    setDetailBusy(true)
    setDetailError('')
    try {
      const read = await bridge.explorer(connection, 'read', { ref: node.ref, refresh }, ticket.signal) as TopicDetail | KafkaGroupResult | KafkaGroupTopicResult
      if (scope.current.isCurrent(ticket) && !ticket.signal.aborted) setDetail(read)
    } catch (caught) {
      if (scope.current.isCurrent(ticket) && !ticket.signal.aborted) setDetailError(caught instanceof Error ? caught.message : '详情读取失败。')
    } finally {
      if (scope.current.isCurrent(ticket)) setDetailBusy(false)
      scope.current.finish(ticket)
    }
  }
  // object 详情页签：固定在传入的 Topic 上，不随左树选中态切换。
  useEffect(() => {
    if (!topic || !active || !connection.live) return
    void open(topicNode(topic))
  }, [topic, connection.id, connection.generation, connection.live, active])
  // 消费组 object 页签：同样固定在传入的组上，与 Topic 页签共用同一套详情渲染。
  useEffect(() => {
    if (!group || !active || !connection.live) return
    void open(groupNode(group))
  }, [group, connection.id, connection.generation, connection.live, active])
  // 左树选中对象后打开详情；同一对象重复点选时 sequence 递增，重新读取。
  useEffect(() => {
    if (topic || !active || !selection) return
    void open({ ref: selection.ref, title: selection.title, kind: selection.kind, hasChildren: selection.kind === 'group' })
  }, [selection?.sequence])
  // 组内 Topic 跳转（消费概览双击）：单实例下 mode 也会从 topics 变成 groups，
  // 因此既要在 sequence 变化时消费一次，也要在切到 groups 后补一次；用 ref 记住已消费的序号避免来回切重复跳。
  const jumpSeen = useRef(-1)
  useEffect(() => {
    if (topic || !active || mode !== 'groups' || !jump) return
    if (jumpSeen.current === jump.sequence) return
    jumpSeen.current = jump.sequence
    void open({ ref: `gtopic:${encodeURIComponent(jump.groupId)}:${encodeURIComponent(jump.topic)}`, title: jump.topic, kind: 'group-topic', hasChildren: false, metadata: { groupId: jump.groupId, topic: jump.topic } })
  }, [jump?.sequence, mode])
  useEffect(() => {
    if (refreshToken > 0 && active) {
      scope.current.invalidate(identity)
      if (selected) void open(selected, true)
    }
  }, [refreshToken])

  const groupDetail = asGroup(detail)
  const groupTopicDetail = asGroupTopic(detail)
  const topicDetail = detail && !('groupId' in detail) ? detail : undefined
  const partitions = topicDetail?.partitions || []
  const topicName = selected?.kind === 'topic' ? selected.title : ''
  // 组名直接从 ref（group:<id>）解析：详情未到时页签与面板就能先挂好，不再整块空白等详情。
  const selectedGroupId = selected?.kind === 'group' && selected.ref.startsWith('group:') ? decodeURIComponent(selected.ref.slice('group:'.length)) : ''
  const groupId = groupDetail?.groupId || groupTopicDetail?.groupId || selectedGroupId || String(selected?.metadata?.groupId || '')
  const openGroupTopic = (topic: string) => void open({ ref: `gtopic:${encodeURIComponent(groupId)}:${encodeURIComponent(topic)}`, title: topic, kind: 'group-topic', hasChildren: false, metadata: { groupId, topic } })

  const paneTitle = selected?.kind === 'topic' ? topicName
    : selected?.kind === 'group' ? (groupDetail?.groupId || selected.title)
    : selected?.kind === 'group-topic' && !groupTopicDetail ? selected.title
    : undefined
  // 组内 Topic 详情：标题渲染为可点击面包屑（组名返回组详情，替代原「分区消费」页签入口）
  const headingTitle: React.ReactNode = groupTopicDetail
    ? <><button type="button" className="db-text-button" aria-label={`返回消费组 ${groupTopicDetail.groupId}`} onClick={() => void open({ ref: `group:${encodeURIComponent(groupTopicDetail.groupId)}`, title: groupTopicDetail.groupId, kind: 'group', hasChildren: true, metadata: { groupId: groupTopicDetail.groupId } })}>{groupTopicDetail.groupId}</button><span className="db-muted"> / {groupTopicDetail.topic}</span></>
    : paneTitle
  // 分区摘要：窄屏被隐藏时靠标题行 title 兜底，因此同一份文案同时传给 summary 与 summaryTitle
  const topicSummary = selected?.kind === 'topic' && partitions.length > 0 ? `${partitions.length} 个分区 · 副本因子 ${[...new Set(partitions.map(p => p.replicas?.length ?? 0))].join('/')}` : undefined
  // 安全禁令并入摘要行（0 额外行高）：内部 Topic 禁止直接消费/修改，不能因“减法”删掉。
  const internalTopicNote = selected?.kind === 'topic' && kafkaInternalTopic(topicName)
  const topicSummaryTitle = internalTopicNote ? `Kafka 内部 Topic，请勿直接消费或修改。${topicSummary ?? ''}` : topicSummary
  const showCommand = () => {
    if (selected?.kind === 'topic' && topicName) onUse(`DESCRIBE ${JSON.stringify(topicName)}`)
    else if (selected?.kind === 'group' && groupDetail) onUse(`GROUP ${JSON.stringify(groupDetail.groupId)}`)
    else if (selected?.kind === 'group-topic' && groupTopicDetail) onUse(`GROUP ${JSON.stringify(groupTopicDetail.groupId)} TOPIC ${JSON.stringify(groupTopicDetail.topic)}`)
  }
  const beginCreate = () => { setCreateName(''); setCreatePartitions(1); setCreateReplication(1); setCreateCleanup('delete'); setCreating(true) }

  /* 一套详情页承载三种对象（Topic / 消费组 / 组 × Topic）：标题行与指标条位置恒定。
     明细与关系不再分页签：两块内容上下堆叠，各自的表格在固定高度的框内独立滚动，
     所以切对象时两张表的起点都不动，也不用先点页签才能看到另一半。 */
  type ObjectKind = 'topic' | 'group' | 'relation'
  const kind: ObjectKind = selected?.kind === 'group-topic' ? 'relation' : selected?.kind === 'group' ? 'group' : 'topic'
  // 页签槽位固定为「明细 | 关系」，文案随对象类型变；正文里只有一张表，切换时容器高度不变。
  const tabSpec: readonly (readonly [string, string])[] = kind === 'topic' ? [['partitions', '分区'], ['consumption', '消费概览']]
    : kind === 'group' ? [['members', '成员'], ['topics', 'Topic 汇总']]
    : [['partitions', '分区'], ['consumers', '消费方']]
  const primaryTab = tabSpec[0][0]
  const secondaryTab = tabSpec[1][0]
  const rawTab = kind === 'topic' ? topicTab : kind === 'group' ? groupTab : relationTab
  // 切对象类型时旧页签 id 不属于当前对象：回落到第一个页签，避免两个正文都不渲染
  const activeTab = rawTab === primaryTab || rawTab === secondaryTab ? rawTab : primaryTab
  const selectTab = (id: string) => {
    if (kind === 'topic') setTopicTab(id); else if (kind === 'group') setGroupTab(id); else setRelationTab(id)
  }
  const tabGroupLabel = kind === 'topic' ? 'Topic 详情页签' : kind === 'group' ? '消费组详情页签' : '消费组 Topic 详情页签'

  // 关系对象（组 × Topic）的指标口径与分区明细同源：分区数 / 积压 / 有积压分区 / 消费 IP / 已提交分区
  const relationPartitions = groupTopicDetail?.partitions || []
  let relationLag = 0n
  let relationComplete = true
  let relationQueued = 0
  let relationHosted = 0
  let relationCommitted = 0
  const relationHosts = new Set<string>()
  for (const row of relationPartitions) {
    if (row.lag == null || row.lag === '') relationComplete = false
    else { try { relationLag += BigInt(row.lag) } catch { relationComplete = false } }
    if (row.lag != null && row.lag !== '0') relationQueued++
    if (row.host) { relationHosted++; relationHosts.add(row.host) }
    if (row.current != null) relationCommitted++
  }
  // 第一块（分区消费）看「位点与积压」，第二块（消费方 IP）看「谁在消费、哪些分区没人接」——
  // 两块的指标不重复，切换对象时格数与位置仍固定。
  const relationMetrics = [
    { id: 'partitions', label: '分区', value: groupTopicDetail ? relationPartitions.length : '-', emphasis: true },
    { id: 'lag', label: '积压', value: groupTopicDetail ? (relationComplete ? relationLag.toString() : `≥${relationLag}`) : '-', warning: relationLag > 0n },
    { id: 'queued', label: '有积压分区', value: groupTopicDetail ? relationQueued : '-', warning: relationQueued > 0 },
    { id: 'hosts', label: '消费 IP', value: groupTopicDetail ? relationHosts.size : '-' },
    { id: 'committed', label: '已提交分区', value: groupTopicDetail ? relationCommitted : '-' },
  ]
  const consumerMetrics = [
    { id: 'hosts', label: '消费 IP', value: groupTopicDetail ? relationHosts.size : '-', emphasis: true },
    { id: 'hosted', label: '有消费方分区', value: groupTopicDetail ? relationHosted : '-' },
    { id: 'idle', label: '无消费方分区', value: groupTopicDetail ? relationPartitions.length - relationHosted : '-', warning: groupTopicDetail ? relationPartitions.length > relationHosted : false },
    { id: 'committed', label: '已提交分区', value: groupTopicDetail ? relationCommitted : '-' },
    { id: 'pending', label: '未提交分区', value: groupTopicDetail ? relationPartitions.length - relationCommitted : '-' },
  ]
  const relationTopic = groupTopicDetail?.topic || String(selected?.metadata?.topic || selected?.title || '')
  const relationSummary = groupTopicDetail ? `${relationPartitions.length} 个分区 · ${relationHosts.size} 个消费 IP` : undefined

  return <section className="db-kafka-overview-detail">
    {/* 列表 ↔ 详情是同一区域的两种状态：返回列表不清搜索、不重置分页以外的东西 */}
    {(onReturn || selected) && <div className="db-kafka-detail-nav">
      {onReturn && <button className="db-text-button" onClick={onReturn}>返回来源 Topic</button>}
      {selected && !topic && !group && <button className="db-text-button" onClick={resetDetails}>返回列表</button>}
    </div>}
    <ResourceHeading actionLabel={selected ? '更多 Kafka 操作' : undefined}
      title={headingTitle || (selected ? (mode === 'groups' ? '消费组总览' : 'Topic 总览') : (mode === 'groups' ? '消费组列表' : 'Topic 列表'))}
      trailing={internalTopicNote
        ? <span className="db-kafka-system-row"><ResourceStatus tone="info">系统 Topic</ResourceStatus><span className="db-kafka-system-note">请勿直接消费或修改</span></span>
        : kind === 'relation' && groupTopicDetail?.state
          ? <ResourceStatus tone={kafkaStateTone(groupTopicDetail.state)} title={groupTopicDetail.state}>{kafkaStateLabel(groupTopicDetail.state)}</ResourceStatus>
          : detailBusy && detail ? <span className="db-muted" role="status">刷新中…</span> : undefined}
      summary={selected ? (kind === 'topic' ? topicSummary : kind === 'relation' ? relationSummary : undefined) : (mode === 'groups' ? '单击选中，双击查看成员与 Topic 汇总。' : '单击选中，双击查看详情。')}
      summaryTitle={selected ? topicSummaryTitle : undefined}
      actionItems={selected ? [
        // 刷新/草稿属于操作，不占首屏按钮位；需要时从“更多 Kafka 操作”进入。
        {id:'refresh',label:'刷新当前详情',priority:'overflow',disabled:detailBusy,onClick:()=>selected&&void open(selected,true)},
        {id:'read',label:'读取消息草稿',title:'临时消费组读取，不提交业务消费位置。',priority:'overflow',visible:selected.kind==='topic'&&partitions.length>0,onClick:()=>onUse(kafkaPeekCommand(topicName,partitions[0].partition))},
        {id:'command',label:'查看命令',priority:'overflow',onClick:showCommand},
        {id:'config',label:'查看 Topic 配置草稿',priority:'overflow',visible:selected.kind==='topic',onClick:()=>onUse(`TOPIC_CONFIG ${JSON.stringify(topicName)}`)},
        {id:'time',label:'按时间定位草稿',priority:'overflow',visible:selected.kind==='topic',onClick:()=>onUse(`TIME_OFFSETS ${JSON.stringify({topic:topicName,timestamp:Date.now()})}`)},
        {id:'produce',label:'发布单条消息草稿',priority:'overflow',visible:selected.kind==='topic'&&connection.environment==='sit',onClick:()=>onUse(`PRODUCE ${JSON.stringify({topic:topicName,value:''})}`)},
        // 创建 Topic 是目录级动作，放在详情菜单里；列表态两个分类都不挂按钮，标题行高度才一致。
        {id:'create',label:'创建 Topic（仅 SIT）',priority:'overflow',disabled:connection.environment!=='sit',onClick:beginCreate},
      ]:undefined}/>

    {detailError && <ResourceError message={detailError}/>}
    {/* 有具体告警时抑制通用上限提示；消费组的告警由成员面板自行呈现（现在两块同时显示），overview 不再重复一次。 */}
    {kind !== 'group' && !(detail as { warning?: string } | undefined)?.warning && (detail as { resultTruncated?: boolean } | undefined)?.resultTruncated && <p className="db-warning-note">详情达到大小上限，仅显示部分信息。</p>}
    {kind !== 'group' && (detail as { warning?: string } | undefined)?.warning && <p className="db-warning-note">{(detail as { warning: string }).warning}</p>}

    {/* 列表页常驻挂载，只切显隐：从详情返回时不再重新拉一遍列表（也不会闪）；object 详情页签不挂列表。 */}
    {!topic && <div hidden={!!selected}>
      <KafkaCatalogList bridge={bridge} connection={connection} mode={mode} refreshToken={refreshToken} active={active}
        onOpen={node => {
          // 交给外层上报：左树据此展开分类 + 高亮 + 滚动，详情由 selection 变化统一打开
          if (onSelectObject) onSelectObject(mode, { ref: node.ref, title: node.title, kind: node.kind === 'group' ? 'group' : 'topic' })
          else void open(node)
        }}
        selectedRef={selection?.ref}/>
    </div>}
    {creating && <DialogFrame title="创建 Topic" close={()=>setCreating(false)}
      context="仅 SIT 可执行 · 生成草稿，不自动创建">
      <div className="db-resource-form db-resource-form-columns"><label>名称<input value={createName} placeholder="例如 orders-events" onChange={event => setCreateName(event.target.value)} /></label>
        <label>分区数<input type="number" min={1} max={32} value={createPartitions} onChange={event => setCreatePartitions(Number(event.target.value))} /></label>
        <label>复制因子<input type="number" min={1} max={3} value={createReplication} onChange={event => setCreateReplication(Number(event.target.value))} /></label>
        <label>清理策略<select value={createCleanup} onChange={event => setCreateCleanup(event.target.value as 'delete' | 'compact')}><option value="delete">delete</option><option value="compact">compact</option></select></label>
        <p className="db-muted">分区 1～32、副本 1～3；不能使用 __ 开头的内部 Topic 名称。执行前会二次确认。</p>
        <button type="button" className="db-primary" disabled={!createName.trim() || createName.trim().startsWith('__')}
          onClick={() => {setCreating(false);onUse(`CREATE_TOPIC ${JSON.stringify({ topic: createName.trim(), partitions: createPartitions, replicationFactor: createReplication, cleanupPolicy: createCleanup })}`)}}>填入创建草稿</button></div>
    </DialogFrame>}
    {selected && <>
      <div className="db-catalog-tools db-kafka-tabs" role="group" aria-label={tabGroupLabel}>{tabSpec.map(([id, label]) => <button className="db-text-button" aria-pressed={activeTab === id} key={id} onClick={() => selectTab(id)}>{label}</button>)}</div>
      {/* 两个正文都常驻挂载、只切显隐：切页签时数据早已就绪，不会先空白再出内容；
          也不做整块淡入（那会看起来像闪烁），切换是瞬时的、位置不动。 */}
      <div className="db-kafka-tab-body" hidden={activeTab !== primaryTab}>
        {kind === 'topic' && (detailBusy && !partitions.length
          ? <div aria-busy="true" aria-label="正在读取分区"/>
          : <KafkaTopicPartitions bridge={bridge} connection={connection} topic={topicName} partitions={partitions} onUse={onUse} lag={topicLag} refreshToken={detailVersion}
            active={active} collectedAt={(detail as { collectedAt?: string })?.collectedAt}
            onRefresh={() => selected && void open(selected, true)} refreshBusy={detailBusy} />)}
        {kind === 'group' && <KafkaGroupMembers key={groupId} bridge={bridge} connection={connection} groupId={groupId} refreshToken={detailVersion} heading={false} onTopic={openGroupTopic} active={active}/>}
        {kind === 'relation' && <>
          <div className="db-kafka-lead-metrics"><ResourceMetrics items={relationMetrics}/></div>
          {groupTopicDetail
            ? <KafkaGroupTopicDetail key={`${groupTopicDetail.groupId}:${groupTopicDetail.topic}`} detail={groupTopicDetail} heading={false} onUse={onUse} canWrite={connection.environment === 'sit'} offsetDraft={false}/>
            : <div aria-busy="true" aria-label="正在读取分区消费"/>}
        </>}
      </div>
      {/* 关系页签：另一侧的关系（谁在消费我 / 我在消费谁 / 这条关系的消费方） */}
      <div className="db-kafka-tab-body" hidden={activeTab !== secondaryTab}>
        {kind === 'topic' && <KafkaTopicGroups key={topicName} bridge={bridge} connection={connection} topic={topicName} refreshToken={detailVersion} active={active} onNavigate={onNavigate || (()=>{})} onLagSummary={setTopicLag}/>}
        {kind === 'group' && <KafkaGroupTopics key={groupId} bridge={bridge} connection={connection} groupId={groupId} onTopic={openGroupTopic} refreshToken={detailVersion} active={active}/>}
        {kind === 'relation' && <>
          <div className="db-kafka-lead-metrics is-bare"><ResourceMetrics items={consumerMetrics}/></div>
          <KafkaTableToolbar title="消费方 IP" summary="按 IP + 客户端聚合，含持有分区与积压"/>
          <div className="db-kafka-table-scroll"><KafkaTopicGroupDrilldown bare bridge={bridge} connection={connection} topic={relationTopic} groupId={groupId} refreshToken={detailVersion} active={active}/></div>
        </>}
      </div>
      {/* 操作区固定在页签下方：切页签时不参与重排，也不顶动上面的表格 */}
      {kind === 'topic' && <details className="db-resource-disclosure db-kafka-tools"><summary>操作</summary>
        <div className="db-kafka-operation-picker"><label className="db-resource-inline-field">操作类型<select aria-label="Kafka 操作类型" value={operation} onChange={event => setOperation(event.target.value)}><option value="scan">跨分区有界扫描</option>{connection.environment === 'sit' && <><option value="produce">发布单条消息</option><option value="batch">限量批量发布</option><option value="tombstone">发布压缩墓碑</option></>}</select></label></div>
        <div hidden={operation !== 'scan'}><div className="db-resource-form db-resource-form-columns">
        <label>分区（逗号分隔，最多 8 个）<input value={scanPartitions} onChange={event => setScanPartitions(event.target.value)} /></label>
        <label>起始时间<input type="datetime-local" value={scanTime} onChange={event => setScanTime(event.target.value)} /></label>
        <label>Key 精确匹配（可空）<input value={scanKey} onChange={event => setScanKey(event.target.value)} /></label>
        <label>Header 名称（可空）<input value={scanHeaderName} onChange={event => setScanHeaderName(event.target.value)} /></label>
        {scanHeaderName && <label>Header 值<input value={scanHeaderValue} onChange={event => setScanHeaderValue(event.target.value)} /></label>}
        <button type="button" className="db-primary" onClick={() => {
          const partitions = scanPartitions.split(',').map(item => Number(item.trim()))
          onUse(`SCAN ${JSON.stringify({ topic: topicName, partitions, timestamp: Date.parse(scanTime),
            ...(scanKey ? { key: scanKey } : {}), ...(scanHeaderName ? { header: { name: scanHeaderName, value: scanHeaderValue } } : {}) })}`)
        }}>填入扫描草稿</button></div></div>
      {connection.environment === 'sit' && <div hidden={operation !== 'produce'}><div className="db-resource-form db-resource-form-columns">
        <label>Key<input value={publishKey} onChange={event => setPublishKey(event.target.value)} /></label>
        <label>Value 格式<select value={publishEncoding} onChange={event => setPublishEncoding(event.target.value as 'utf8' | 'base64')}><option value="utf8">UTF-8</option><option value="base64">Base64 原始字节</option></select></label>
        <label>Value<textarea value={publishValue} onChange={event => setPublishValue(event.target.value)} /></label>
        <label>Headers JSON<textarea value={publishHeaders} onChange={event => setPublishHeaders(event.target.value)} /></label>
        <p className="db-muted">草稿会保存在共编文档中；单条解码后最多 64 KiB。</p>
        <button type="button" className="db-primary" onClick={() => {
          try { const headers = JSON.parse(publishHeaders); onUse(`PRODUCE ${JSON.stringify({ topic: topicName,
            ...(publishKey ? { key: publishKey } : {}), value: publishEncoding === 'base64' ? { base64: publishValue } : publishValue, headers })}`) }
          catch { setDetailError('Headers 必须是有效 JSON 对象。') }
        }}>填入发布草稿</button></div></div>}
      {connection.environment === 'sit' && <div hidden={operation !== 'batch'}><div className="db-resource-form db-resource-form-columns">
        <label>消息数组 JSON（最多 10 条）<textarea value={batchMessages} onChange={event => setBatchMessages(event.target.value)} /></label>
        <button type="button" className="db-primary" onClick={() => { try { onUse(`PRODUCE_BATCH ${JSON.stringify({ topic: topicName, messages: JSON.parse(batchMessages) })}`) }
          catch { setDetailError('批量消息必须是有效 JSON 数组。') } }}>填入批量草稿</button></div></div>}
      {connection.environment === 'sit' && <div hidden={operation !== 'tombstone'}><div className="db-resource-form db-resource-form-columns">
        <p className="db-muted">仅 compact Topic；Broker 确认发布不代表历史消息已立即清理。</p>
        <label>Key<input value={tombstoneKey} onChange={event => setTombstoneKey(event.target.value)} /></label>
        <button type="button" className="db-primary" onClick={() => onUse(`TOMBSTONE ${JSON.stringify({ topic: topicName, key: tombstoneKey })}`)}>填入墓碑草稿</button>
      </div></div>}</details>}
      {kind === 'relation' && groupTopicDetail && <KafkaGroupOffsetDraft detail={groupTopicDetail} onUse={onUse} canWrite={connection.environment === 'sit'}/>}
    </>}
  </section>
}

const MemoKafkaOverview = memo(KafkaOverviewContents, sameDisplayProps)
export function KafkaOverview(props: Parameters<typeof KafkaOverviewContents>[0]) {
  return <MemoKafkaOverview {...useLiveCallbacks(props)} />
}
