import { memo } from 'react'
import { SlidersHorizontal } from 'lucide-react'
import { useLiveCallbacks, sameDisplayProps } from '../workspace/parts/hooks/live-render.ts'
import {ResourceStatus} from '../workspace/parts/feedback/resource-status.tsx'
import {DialogFrame} from '../workspace/parts/overlay/dialog-frame.tsx'
import React, { useEffect, useRef, useState } from 'react'
import {ResourceError} from '../workspace/parts/layout/resource-list.tsx'
import type { Connection, WorkspaceBridge } from '../../shared/workbench.ts'
import type { ExplorerNode } from '../../shared/explorer.ts'
import { createRequestScope } from '../workspace/parts/request-scope.ts'
import { KafkaGroupOffsetDraft, KafkaGroupTopicDetail } from './group-detail.tsx'
import { KafkaTopicPartitions } from './topic-partitions.tsx'
import {kafkaInternalTopic, kafkaPeekCommand, type KafkaPartitionRow} from './describe.ts'
import { ConsumptionDrawer } from './consumption-drawer.tsx'
import type { KafkaGroupResult, KafkaGroupTopicResult } from './results.tsx'
import type { KafkaGroupSummary } from '../../shared/kafka-inspection.ts'
import { KafkaTopicGroups, KafkaGroupTopics, KafkaGroupMembers } from './inspection-panels.tsx'
import { KafkaCatalogList } from './catalog-list.tsx'
import { KafkaTopicGroupDrilldown } from './topic-group-drilldown.tsx'
import { kafkaLowerBound, kafkaStateLabel, kafkaStateTone } from './group-summary.ts'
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
  const [drawer, setDrawer] = useState<{ partition: KafkaGroupTopicResult['partitions'][number]; tab: 'lag' | 'history' } | null>(null)
  useEffect(() => { setDrawer(null) }, [selected?.ref])
  // 关联消费组页签上报的积压汇总，供 Topic 指标条直接显示
  const [topicLag, setTopicLag] = useState<{ knownLag: string; complete: boolean; groupCount: number; loaded: number }>()
  const [detailVersion, setDetailVersion] = useState(0)
  const [groupSummary, setGroupSummary] = useState<KafkaGroupSummary>()
  useEffect(() => { setGroupSummary(undefined) }, [selected?.ref])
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
  // 组内 Topic 详情：标题渲染为面包屑（见渲染部分）
  // 分区摘要：窄屏被隐藏时靠标题行 title 兜底
  const topicSummary = selected?.kind === 'topic' && partitions.length > 0 ? `${partitions.length} 个分区 · 副本因子 ${[...new Set(partitions.map(p => p.replicas?.length ?? 0))].join('/')}` : undefined
  // 安全禁令并入摘要行（0 额外行高）：内部 Topic 禁止直接消费/修改，不能因“减法”删掉。
  const internalTopicNote = selected?.kind === 'topic' && kafkaInternalTopic(topicName)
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
  // 计数是页签的一部分：数字到位再显示，没读到就不占位，避免 0 与「还没读」混为一谈
  const tabCount = (id: string): number | undefined => {
    if (kind === 'topic') return id === 'partitions' ? undefined : topicLag?.groupCount
    if (kind === 'group') return id === 'members' ? (groupDetail?.members?.length ?? undefined) : undefined
    return id === 'partitions' ? (relationPartitions.length || undefined) : (groupTopicDetail ? relationHosts.size : undefined)
  }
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

  // 关系对象（组 × Topic）只保留积压与消费 IP 两个汇总口径，指标条已收成标题行。
  const relationPartitions = groupTopicDetail?.partitions || []
  let relationLag = 0n
  let relationComplete = true
  const relationHosts = new Set<string>()
  for (const row of relationPartitions) {
    if (row.lag == null || row.lag === '') relationComplete = false
    else { try { relationLag += BigInt(row.lag) } catch { relationComplete = false } }
    if (row.host) relationHosts.add(row.host)
  }
  const relationTopic = groupTopicDetail?.topic || String(selected?.metadata?.topic || selected?.title || '')
  const relationSummary = groupTopicDetail ? `${relationPartitions.length} 个分区 · ${relationHosts.size} 个消费 IP` : undefined
  const groupMeta = groupDetail && groupSummary ? `${kafkaStateLabel(groupDetail.state)}${groupDetail.protocol ? ` · ${groupDetail.protocol}` : ''} · ${groupSummary.memberCount ?? groupDetail.members.length} 个成员 · ${groupSummary.partitionCount} 个分区` : undefined
  let relationCommitted = 0n, relationEnd = 0n
  for (const row of relationPartitions) {
    try { if (row.current != null) relationCommitted += BigInt(row.current); if (row.end != null) relationEnd += BigInt(row.end) } catch { /* 忽略非法 offset */ }
  }
  const firstPartition = partitions[0]
  const firstRelation = relationPartitions[0]
  const openRelation = (gid: string, t: string) => { onNavigate?.(gid, t); void open({ ref: `gtopic:${encodeURIComponent(gid)}:${encodeURIComponent(t)}`, title: t, kind: 'group-topic', hasChildren: false, metadata: { groupId: gid, topic: t } }) }

  return <section className={`db-kfk-root db-kafka-overview-detail${!topic && !selected ? ' is-catalog' : ''}`}>
    {!topic && <div className="db-kafka-catalog-host" hidden={!!selected}>
      <KafkaCatalogList bridge={bridge} connection={connection} mode={mode} refreshToken={refreshToken} active={active} onUse={onUse}
        onOpen={node => {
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
      {detailError && <ResourceError message={detailError}/>}
      {(kind === 'relation' || onReturn) && <div className="db-kfk-crumb">
        {onReturn && <button type="button" className="db-text-button" onClick={onReturn}>返回来源 Topic</button>}
        {groupTopicDetail
          ? <><button type="button" aria-label={`返回消费组 ${groupTopicDetail.groupId}`} onClick={() => void open({ ref: `group:${encodeURIComponent(groupTopicDetail.groupId)}`, title: groupTopicDetail.groupId, kind: 'group', hasChildren: true, metadata: { groupId: groupTopicDetail.groupId } })}>{groupTopicDetail.groupId}</button><span>/</span><span className="cur">{groupTopicDetail.topic}</span></>
          : <>{selected && !topic && !group && <button type="button" onClick={resetDetails}>返回列表</button>}</>}
      </div>}
      <div className="db-kfk-pagehead">
        <span className={`db-kfk-title-ic ${kind === 'group' ? 'indigo' : kind === 'relation' ? 'sky' : ''}`}>{kind === 'group' ? <SlidersHorizontal size={19} strokeWidth={1.8} aria-hidden="true"/> : <SlidersHorizontal size={19} strokeWidth={1.8} aria-hidden="true"/>}</span>
        <div className="db-kfk-title-txt">
          <h3>{groupTopicDetail
            ? <><span className="mono">{groupTopicDetail.groupId}</span><span style={{color:'var(--kfk-ink3)',fontWeight:400}}>/</span><span className="mono">{groupTopicDetail.topic}</span></>
            : paneTitle ? <span className={selected?.kind === 'topic' ? 'mono' : undefined}>{paneTitle}</span> : (mode === 'groups' ? '消费组总览' : 'Topic 总览')}
            {groupTopicDetail?.state && <ResourceStatus tone={kafkaStateTone(groupTopicDetail.state)} title={groupTopicDetail.state}>{kafkaStateLabel(groupTopicDetail.state)}</ResourceStatus>}
          </h3>
          <div className="db-kfk-title-meta">
            {internalTopicNote && <span className="db-kafka-system-row"><ResourceStatus tone="info">系统 Topic</ResourceStatus><span className="db-kafka-system-note">请勿直接消费或修改</span></span>}
            {kind === 'topic' && <><span>{topicSummary || 'Topic'}</span>{detailBusy && <span>刷新中…</span>}</>}
            {kind === 'group' && <span>{groupMeta || '消费组'}</span>}
            {kind === 'relation' && <span>{relationSummary || '组 × Topic 关系'}</span>}
            {!selected && <span>{mode === 'groups' ? '单击选中，双击查看成员与 Topic 汇总。' : '单击选中，双击查看详情。'}</span>}
          </div>
        </div>
        <div className="db-kfk-head-right">
          <span className="db-kfk-pill">{connection.environment === 'sit' ? 'SIT' : (connection.environment || 'PROD').toUpperCase()}</span>
          {kind === 'topic' && <button type="button" className="db-kfk-btn primary sm" onClick={() => topicName && onUse(kafkaPeekCommand(topicName, firstPartition?.partition ?? 0, { fromOffset: firstPartition?.low ?? '0' }))}>读取消息</button>}
          {kind === 'group' && <button type="button" className="db-kfk-btn primary sm" onClick={() => setGroupTab('topics')}>查看分区消费</button>}
          {kind === 'relation' && <button type="button" className="db-kfk-btn primary sm" disabled={!groupTopicDetail} onClick={() => groupTopicDetail && onUse(kafkaPeekCommand(groupTopicDetail.topic, firstRelation?.partition ?? 0, { fromOffset: String(firstRelation?.current ?? '') }))}>读取消息</button>}
          {kind !== 'topic' && <details className="db-kfk-ops"><summary><span aria-hidden="true">···</span><span className="db-kfk-sr">更多 Kafka 操作</span></summary>
            <div className="db-kfk-menu">
              <button type="button" className="overflow-item" onClick={showCommand}>查看命令</button>
              <button type="button" className="overflow-item" onClick={() => onUse(`TOPIC_CONFIG ${JSON.stringify(topicName)}`)}>查看 Topic 配置草稿</button>
              <button type="button" className="overflow-item" onClick={() => onUse(`TIME_OFFSETS ${JSON.stringify({topic:topicName,timestamp:Date.now()})}`)}>按时间定位草稿</button>
              {connection.environment === 'sit' && <button type="button" className="overflow-item" onClick={() => onUse(`PRODUCE ${JSON.stringify({topic:topicName,value:''})}`)}>发布单条消息草稿</button>}
              <button type="button" className="overflow-item" disabled={connection.environment !== 'sit'} onClick={beginCreate}>创建 Topic（仅 SIT）</button>
            </div>
          </details>}
        </div>
      </div>
      {kind !== 'group' && !(detail as { warning?: string } | undefined)?.warning && (detail as { resultTruncated?: boolean } | undefined)?.resultTruncated && <p className="db-warning-note">详情达到大小上限，仅显示部分信息。</p>}
      {kind !== 'group' && (detail as { warning?: string } | undefined)?.warning && <p className="db-warning-note">{(detail as { warning: string }).warning}</p>}
      <div className="db-kfk-kpis">
        {kind === 'topic' && <>
          <div className="db-kfk-kpi"><span className="db-kfk-kpi-ic"><SlidersHorizontal size={17} aria-hidden="true"/></span><div className="db-kfk-kpi-m"><span className="db-kfk-kpi-k">分区总数</span><b className="db-kfk-kpi-v">{partitions.length || '—'}</b></div></div>
          <div className="db-kfk-kpi"><span className="db-kfk-kpi-ic sky"><SlidersHorizontal size={17} aria-hidden="true"/></span><div className="db-kfk-kpi-m"><span className="db-kfk-kpi-k">关联消费组</span><b className="db-kfk-kpi-v">{topicLag ? topicLag.groupCount : detailBusy ? '…' : '—'}</b></div></div>
          <div className="db-kfk-kpi"><span className="db-kfk-kpi-ic amber"><SlidersHorizontal size={17} aria-hidden="true"/></span><div className="db-kfk-kpi-m"><span className="db-kfk-kpi-k">总积压</span><b className="db-kfk-kpi-v amber">{topicLag ? kafkaLowerBound(topicLag.knownLag, topicLag.complete) : detailBusy ? '…' : '—'}</b></div></div>
          <div className="db-kfk-kpi"><span className="db-kfk-kpi-ic green"><SlidersHorizontal size={17} aria-hidden="true"/></span><div className="db-kfk-kpi-m"><span className="db-kfk-kpi-k">状态</span><b className="db-kfk-kpi-v">{internalTopicNote ? '系统' : '正常'}</b></div></div>
        </>}
        {kind === 'group' && <>
          <div className="db-kfk-kpi"><span className="db-kfk-kpi-ic indigo"><SlidersHorizontal size={17} aria-hidden="true"/></span><div className="db-kfk-kpi-m"><span className="db-kfk-kpi-k">成员</span><b className="db-kfk-kpi-v">{groupSummary?.memberCount ?? groupDetail?.members?.length ?? '—'}</b></div></div>
          <div className="db-kfk-kpi"><span className="db-kfk-kpi-ic sky"><SlidersHorizontal size={17} aria-hidden="true"/></span><div className="db-kfk-kpi-m"><span className="db-kfk-kpi-k">已分配分区</span><b className="db-kfk-kpi-v">{groupSummary?.partitionCount ?? '—'}</b></div></div>
          <div className="db-kfk-kpi"><span className="db-kfk-kpi-ic amber"><SlidersHorizontal size={17} aria-hidden="true"/></span><div className="db-kfk-kpi-m"><span className="db-kfk-kpi-k">总积压</span><b className="db-kfk-kpi-v amber">{groupSummary ? kafkaLowerBound(groupSummary.knownLag, groupSummary.complete) : '—'}</b></div></div>
          <div className="db-kfk-kpi"><span className="db-kfk-kpi-ic green"><SlidersHorizontal size={17} aria-hidden="true"/></span><div className="db-kfk-kpi-m"><span className="db-kfk-kpi-k">Topic</span><b className="db-kfk-kpi-v">{groupSummary?.topicCount ?? '—'}</b></div></div>
        </>}
        {kind === 'relation' && <>
          <div className="db-kfk-kpi"><span className="db-kfk-kpi-ic sky"><SlidersHorizontal size={17} aria-hidden="true"/></span><div className="db-kfk-kpi-m"><span className="db-kfk-kpi-k">已分配分区</span><b className="db-kfk-kpi-v">{relationPartitions.length || '—'}</b></div></div>
          <div className="db-kfk-kpi"><span className="db-kfk-kpi-ic"><SlidersHorizontal size={17} aria-hidden="true"/></span><div className="db-kfk-kpi-m"><span className="db-kfk-kpi-k">已提交位点</span><b className="db-kfk-kpi-v">{groupTopicDetail ? relationCommitted.toString() : '—'}</b></div></div>
          <div className="db-kfk-kpi"><span className="db-kfk-kpi-ic"><SlidersHorizontal size={17} aria-hidden="true"/></span><div className="db-kfk-kpi-m"><span className="db-kfk-kpi-k">消费末尾</span><b className="db-kfk-kpi-v">{groupTopicDetail ? relationEnd.toString() : '—'}</b></div></div>
          <div className="db-kfk-kpi"><span className="db-kfk-kpi-ic amber"><SlidersHorizontal size={17} aria-hidden="true"/></span><div className="db-kfk-kpi-m"><span className="db-kfk-kpi-k">积压</span><b className="db-kfk-kpi-v amber">{groupTopicDetail ? kafkaLowerBound(relationLag.toString(), relationComplete) : detailBusy ? '…' : '—'}</b></div></div>
        </>}
      </div>
      <div className="db-catalog-tools db-kafka-tabs" role="group" aria-label={tabGroupLabel}>{tabSpec.map(([id, label]) => {
        const count = tabCount(id)
        return <button className="db-text-button" aria-pressed={activeTab === id} key={id} onClick={() => selectTab(id)}>{label}
          {count != null && <span className={activeTab === id ? 'db-kfk-tab-count is-on' : 'db-kfk-tab-count'} aria-hidden="true">{count}</span>}
        </button>
      })}
      {kind === 'topic' && <details className="db-resource-disclosure db-kafka-tools"><summary><SlidersHorizontal size={13} strokeWidth={1.8} aria-hidden="true"/>操作</summary><div className="db-kafka-tools-panel">
        <div className="db-kfk-command-row">
          <button type="button" className="db-text-button" onClick={showCommand}>查看命令</button>
          <button type="button" className="db-text-button" onClick={() => onUse(`TOPIC_CONFIG ${JSON.stringify(topicName)}`)}>Topic 配置</button>
          <button type="button" className="db-text-button" onClick={() => onUse(`TIME_OFFSETS ${JSON.stringify({ topic: topicName, timestamp: Date.now() })}`)}>按时间定位</button>
          <button type="button" className="db-text-button" disabled={connection.environment !== 'sit'} onClick={beginCreate}>创建 Topic</button>
        </div>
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
      </div></div>}</div></details>}</div>
      <div className="db-kafka-tab-body" hidden={activeTab !== primaryTab}>
        {kind === 'topic' && (detailBusy && !partitions.length
          ? <div aria-busy="true" aria-label="正在读取分区"/>
          : <KafkaTopicPartitions bridge={bridge} connection={connection} topic={topicName} partitions={partitions} onUse={onUse} lag={topicLag} refreshToken={detailVersion}
            active={active} collectedAt={(detail as { collectedAt?: string })?.collectedAt}
            onRefresh={() => selected && void open(selected, true)} refreshBusy={detailBusy} />)}
        {kind === 'group' && <KafkaGroupMembers key={groupId} bridge={bridge} connection={connection} groupId={groupId} refreshToken={detailVersion} heading={false} onTopic={openGroupTopic} onSummary={setGroupSummary} active={active}/>}
        {kind === 'relation' && <>
          {groupTopicDetail
            ? <KafkaGroupTopicDetail key={`${groupTopicDetail.groupId}:${groupTopicDetail.topic}`} detail={groupTopicDetail} heading={false} onUse={onUse} canWrite={connection.environment === 'sit'} offsetDraft={false} onOpenDrawer={(partition, tab) => setDrawer({ partition, tab })}/>
            : <div aria-busy="true" aria-label="正在读取分区消费"/>}
        </>}
      </div>
      <div className="db-kafka-tab-body" hidden={activeTab !== secondaryTab}>
        {kind === 'topic' && <KafkaTopicGroups key={topicName} bridge={bridge} connection={connection} topic={topicName} refreshToken={detailVersion} active={active} onNavigate={openRelation} onLagSummary={setTopicLag}/>}
        {kind === 'group' && <KafkaGroupTopics key={groupId} bridge={bridge} connection={connection} groupId={groupId} onTopic={openGroupTopic} onSummary={setGroupSummary} refreshToken={detailVersion} active={active}/>}
        {kind === 'relation' && <>
          <KafkaTableToolbar title="消费方 IP" summary="按 IP + 客户端聚合，含持有分区与积压"/>
          <div className="db-kafka-table-scroll"><KafkaTopicGroupDrilldown bare bridge={bridge} connection={connection} topic={relationTopic} groupId={groupId} refreshToken={detailVersion} active={active}/></div>
        </>}
      </div>
      {kind === 'relation' && groupTopicDetail && <details className="db-kfk-offset-fold"><summary>位点调整草稿（SET_GROUP_OFFSETS）</summary><KafkaGroupOffsetDraft detail={groupTopicDetail} onUse={onUse} canWrite={connection.environment === 'sit'}/></details>}
      {drawer && groupTopicDetail && <ConsumptionDrawer bridge={bridge} connection={connection} topic={groupTopicDetail.topic} groupId={groupTopicDetail.groupId}
        partition={drawer.partition} initialTab={drawer.tab} canWrite={connection.environment === 'sit'} onUse={onUse} onClose={() => setDrawer(null)}/>}
    </>}
  </section>
}

const MemoKafkaOverview = memo(KafkaOverviewContents, sameDisplayProps)
export function KafkaOverview(props: Parameters<typeof KafkaOverviewContents>[0]) {
  return <MemoKafkaOverview {...useLiveCallbacks(props)} />
}

