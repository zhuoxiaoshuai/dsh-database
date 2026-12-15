import {ResourceReadState} from '../workspace/parts/feedback/resource-read-state.tsx'
import {RefreshCw, Search} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { Connection, WorkspaceBridge } from '../../shared/workbench.ts'
import { formatDate } from '../object-detail-pane.tsx'
import type { KafkaGroupSummary, KafkaTopicGroupsResult, KafkaGroupResult, KafkaGroupTopicResult, KafkaTopicOwnersResult, KafkaTopicConsumption } from '../../shared/kafka-inspection.ts'
import { DbTable } from '../workspace/parts/layout/db-table.tsx'
import { KafkaGroupDetail, kafkaPartitionLagKey } from './group-detail.tsx'
import { kafkaLagState, kafkaLowerBound } from './group-summary.ts'
import { useKafkaInspection } from './use-kafka-inspection.ts'
import { KafkaTopicGroupDrilldown } from './topic-group-drilldown.tsx'
import { KafkaTableToolbar } from './table-toolbar.tsx'

type Context = { bridge: WorkspaceBridge; connection: Connection; refreshToken?: number }

type TopicConsumerIpRow = {
  host: string
  groupId: string
}

export function KafkaTopicGroups({ bridge, connection, topic, onNavigate, onLagSummary, refreshToken = 0, active = true }: Context & {
  topic: string
  /** 次级入口：切换到独立消费组工作区；页内钻取不依赖它。 */
  onNavigate(groupId: string, topic: string): void
  /** 关联组 Lag 汇总上报给 Topic 指标条；缺数据时为 undefined */
  onLagSummary?(summary: { knownLag: string; complete: boolean; groupCount: number; loaded: number }): void
  /** 当前页签或目录根不可见时保留已加载数据，但不发新请求。 */
  active?: boolean
}) {
  const [pages, setPages] = useState<KafkaTopicGroupsResult[]>([])
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [lag, setLag] = useState<Record<string, KafkaTopicConsumption>>({})
  const [lagBusy, setLagBusy] = useState(false)
  const [lagVersion, setLagVersion] = useState(0)
  const [consumerFilter, setConsumerFilter] = useState('')
  // 与分区页签同口径：默认不勾选，先给全量组，需要聚焦时再按积压/消费方收窄（勾了才是白名单）
  const [onlyLag, setOnlyLag] = useState(false)
  const [onlyConsumed, setOnlyConsumed] = useState(false)
  const [drilldown, setDrilldown] = useState<{ groupId: string }>()
  // 收起中的行：仍挂着播收起动画，动画播完才切换/卸载，形成「一级展开、一级被合上」的渐进过渡
  const [closing, setClosing] = useState('')
  const shownGroup = useRef('')
  const pendingGroup = useRef<string>()
  const swapTimer = useRef<ReturnType<typeof setTimeout>>()
  const request = useRef<AbortController>()
  const loadedKey = useRef('')
  const lagKey = useRef('')
  const ownersState = useKafkaInspection<KafkaTopicOwnersResult>(bridge, connection, `topic-owners:${encodeURIComponent(topic)}`, 0, active)
  const load = async (cursor?: string, refresh = false) => {
    request.current?.abort(); const controller = new AbortController(); request.current = controller
    setBusy(true); setError('')
    try {
      const page = await bridge.explorer!(connection, 'read', { ref: `topic-groups:${encodeURIComponent(topic)}`, cursor, refresh }, controller.signal) as KafkaTopicGroupsResult
      if (controller.signal.aborted) return false
      setPages(previous => cursor === undefined ? [page] : [...previous, page])
      return true
    } catch (caught) { if (!controller.signal.aborted) setError(caught instanceof Error ? caught.message : '关联查询失败。'); return false }
    finally { if (!controller.signal.aborted) setBusy(false) }
  }
  useEffect(() => {
    if (!active) return
    // 页签来回切换不重新拉数：只有连接/代次/Topic/刷新令牌变化才重查，避免骨架抖动
    const key = `${connection.id}\0${connection.generation || ''}\0${topic}\0${refreshToken}\0${lagVersion}`
    if (loadedKey.current === key) return
    loadedKey.current = key
    // 没拿到数据（切页签被打断/失败）就清掉标记：否则回切时被当成「已加载」，页面永久空着
    void load(undefined, refreshToken > 0 || lagVersion > 0).then(done => { if (!done && loadedKey.current === key) loadedKey.current = '' })
    return () => request.current?.abort()
  }, [active, connection.id, connection.generation, topic, refreshToken, lagVersion])
  useEffect(() => { setDrilldown(undefined); setClosing(''); setConsumerFilter(''); setOnlyLag(false); setOnlyConsumed(false); setLag({}) }, [topic, connection.id, connection.generation])
  useEffect(() => () => { if (swapTimer.current) clearTimeout(swapTimer.current) }, [])
  const last = pages.at(-1)
  const groups = [...new Map(pages.flatMap(page => page.associations || []).map(item => [item.groupId, item])).values()]
  const groupsKey = groups.map(item => item.groupId).join('\0')
  // 关联组 Lag 自动加载：并发 4，单组失败降级为未知，不放大到整页错误。
  // 口径统一为「该组在当前 Topic 上的积压」（group-summary.topics 分项），
  // 与分区页签的积压合计同口径；组在所有 Topic 上的总积压只在消费组列表场景使用。
  useEffect(() => {
    if (!active) return
    if (!groups.length || !bridge.explorer || !connection.live) { setLag({}); return }
    // 同 load：切页签不重查，只有数据身份或刷新令牌变化才拉取
    const key = `${groupsKey}\0${connection.id}\0${connection.generation || ''}\0${topic}\0${refreshToken}\0${lagVersion}`
    if (lagKey.current === key) return
    lagKey.current = key
    const controller = new AbortController()
    let index = 0
    setLagBusy(true)
    const run = async () => {
      while (index < groups.length && !controller.signal.aborted) {
        const groupId = groups[index++].groupId
        try {
          const summary = await bridge.explorer!(connection, 'read', { ref: `group-summary:${encodeURIComponent(groupId)}`, refresh: refreshToken > 0 || lagVersion > 0 }, controller.signal) as KafkaGroupSummary
          const entry = summary.topics?.find(item => item.topic === topic)
          if (!controller.signal.aborted && entry) setLag(previous => ({ ...previous, [groupId]: entry }))
        } catch { /* 单组失败降级为未知 */ }
      }
    }
    void Promise.all(Array.from({ length: Math.min(4, groups.length) }, run))
      .finally(() => {
        // 被切页签打断：清标记让回切重读，否则积压列永久停在「读取中」
        if (controller.signal.aborted) { if (lagKey.current === key) lagKey.current = ''; return }
        setLagBusy(false)
      })
    return () => controller.abort()
  }, [active, groupsKey, connection.id, connection.generation, connection.live, refreshToken, lagVersion, topic])
  const lagValues = groups.map(item => lag[item.groupId]).filter((item): item is KafkaTopicConsumption => !!item)
  useEffect(() => {
    if (!onLagSummary) return
    if (!lagValues.length) { onLagSummary({ knownLag: '0', complete: false, groupCount: groups.length, loaded: 0 }); return }
    let known = 0n
    for (const item of lagValues) { try { known += BigInt(item.knownLag || '0') } catch { /* 跳过非法值 */ } }
    onLagSummary({ knownLag: known.toString(), complete: lagValues.length === groups.length && lagValues.every(item => item.complete),
      groupCount: groups.length, loaded: lagValues.length })
  }, [lagValues.map(item => `${item.topic}:${item.knownLag}:${item.complete}`).join('|'), groups.length])
  const ownerRows = useMemo<TopicConsumerIpRow[]>(() => {
    // 合并表只需要「组 ↔ IP/clientId」的去重关系，分区明细交给钻取区展示。
    const map = new Map<string, TopicConsumerIpRow>()
    for (const owner of ownersState.value?.owners || []) {
      const host = owner.host || '未知 IP'
      const key = `${host}\0${owner.groupId}\0${owner.clientId || ''}`
      if (!map.has(key)) map.set(key, { host, groupId: owner.groupId })
    }
    return [...map.values()]
  }, [ownersState.value])
  const ownerHosts = useMemo(() => {
    const map = new Map<string, Set<string>>()
    for (const row of ownerRows) {
      const set = map.get(row.groupId) || new Set<string>()
      set.add(row.host)
      map.set(row.groupId, set)
    }
    return map
  }, [ownerRows])
  const failed = pages.reduce((sum, page) => sum + (page.failed || 0), 0)
  const scanned = pages.reduce((sum, page) => sum + page.scanned, 0)
  const complete = !!last?.complete && !last.nextCursor && failed === 0 && pages.every(page => !page.resultTruncated)
  const query = consumerFilter.trim().toLowerCase()
  // 只看「数据是否已到」，不看 busy：刷新期间旧数据仍在，筛选和指标保持不变，避免行数跳动
  const lagReady = groups.length > 0 && groups.every(item => lag[item.groupId] !== undefined)
  const ownersReady = !!ownersState.value
  const visibleGroups = groups.filter(item => {
    if (lagReady && onlyLag && kafkaLagState(lag[item.groupId]) !== 'queued') return false
    if (ownersReady && onlyConsumed && !ownerHosts.get(item.groupId)?.size) return false
    if (!query) return true
    const hosts = [...(ownerHosts.get(item.groupId) || [])]
    return item.groupId.toLowerCase().includes(query) || hosts.some(host => host.toLowerCase().includes(query))
  })
  const emptyComplete = complete && groups.length === 0
  const collectedAt = last?.collectedAt ? formatDate(last.collectedAt) : ''
  // 积压合计与「分区」页签的关联组 Lag 同口径：各关联组在当前 Topic 的已知积压之和
  const lagTotal = lagValues.reduce((sum, item) => {
    try { return sum + BigInt(item.knownLag || '0') } catch { return sum }
  }, 0n)
  const lagComplete = lagValues.length === groups.length && lagValues.every(item => item.complete)
  const lagTotalText = !lagValues.length ? '-' : lagComplete ? lagTotal.toString() : `≥${lagTotal}`
  const activeGroups = groups.filter(item => (ownerHosts.get(item.groupId)?.size || 0) > 0).length
  let maxGroup = '-'
  let maxLag = -1n
  for (const item of groups) {
    const value = lag[item.groupId]
    if (!value) continue
    try {
      const known = BigInt(value.knownLag || '0')
      if (known > maxLag || (known === maxLag && item.groupId < maxGroup)) { maxLag = known; maxGroup = item.groupId }
    } catch { /* 非法数字不参与最大组比较 */ }
  }
  // 同一时刻只允许一个一级行展开：点另一行时先让旧行播完收起，再展开新行（切换不再「瞬间换屏」）。
  shownGroup.current = drilldown?.groupId || ''
  const collapseDelay = () => (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 140)
  const openGroup = (groupId: string) => {
    const shown = shownGroup.current
    if (swapTimer.current) { clearTimeout(swapTimer.current); swapTimer.current = undefined }
    // 没有展开行：直接展开，进入动画由二级卡片自身播放
    if (!shown) { setDrilldown({ groupId }); setClosing(''); return }
    // 目标为空 = 再次点击同一行收起；两种情况都先播旧行的收起动画
    pendingGroup.current = shown === groupId ? undefined : groupId
    setClosing(shown)
    swapTimer.current = setTimeout(() => {
      swapTimer.current = undefined
      const next = pendingGroup.current
      setDrilldown(next ? { groupId: next } : undefined)
      setClosing('')
    }, collapseDelay())
  }
  useEffect(() => {
    if (drilldown && !groups.some(item => item.groupId === drilldown.groupId)) setDrilldown(undefined)
  }, [groupsKey, drilldown?.groupId])
  return <div className="db-kafka-panel">
    {/* 刷新状态只在按钮上表达，不再插入「正在刷新…」文本行，避免切页签时内容被顶动 */}
    <ResourceReadState error={error} hasContent={pages.length > 0}/>
    {!complete && pages.length > 0 && <p className="db-warning-note">关联结果不完整 · 已检查 {scanned} 个候选组 · {failed} 个组信息不完整。列表变化可能重复或遗漏，排队状态可能未知。</p>}
    {ownersState.error && <p className="db-warning-note" role="alert">消费方 IP 读取失败：{ownersState.error}</p>}
    {ownersState.value?.warning && <p className="db-warning-note">{ownersState.value.warning}</p>}
    <div className="db-resource-section">
      <KafkaTableToolbar title="关联消费组" tail={groups.length
        ? <><span className="db-muted">{visibleGroups.length}/{groups.length}</span><button type="button" className="db-kafka-refresh" title="刷新消费概览" aria-label="刷新" disabled={busy} onClick={() => { setLagVersion(value => value + 1); ownersState.refresh() }}>
            <RefreshCw size={13} strokeWidth={1.7} className={busy ? 'db-spin' : undefined} aria-hidden="true"/>
          </button></>
        : undefined}>
        <div className="db-kafka-filter-bar">
          <label className="db-kafka-search">
            <Search size={13} strokeWidth={1.8} aria-hidden="true"/>
            <input aria-label="按消费组或消费 IP 筛选" placeholder="按消费组或消费 IP 筛选" value={consumerFilter} onChange={event => setConsumerFilter(event.target.value)}/>
          </label>
          <label className="db-kafka-filter-check"><input type="checkbox" aria-label="有积压消费组" checked={onlyLag} onChange={event => setOnlyLag(event.target.checked)}/>有积压</label>
          <label className="db-kafka-filter-check"><input type="checkbox" aria-label="有消费方消费组" checked={onlyConsumed} onChange={event => setOnlyConsumed(event.target.checked)}/>有消费方</label>
        </div>
      </KafkaTableToolbar>
      <div className="db-kafka-table-scroll">
      {!emptyComplete && <DbTable rows={visibleGroups} activeKey={drilldown?.groupId} rowKey={item => item.groupId} fixed
        expandedKey={drilldown?.groupId}
        renderExpanded={item => drilldown?.groupId === item.groupId
          ? <div className={`db-kafka-drilldown-slot${closing === item.groupId ? ' is-closing' : ''}`}>
            <KafkaTopicGroupDrilldown bridge={bridge} connection={connection} topic={topic} groupId={item.groupId}
              refreshToken={refreshToken} active={active}/>
          </div>
          : null}
        onRowDoubleClick={item => onNavigate(item.groupId, topic)}
        empty={busy ? '正在查找…' : complete ? (query || onlyLag || onlyConsumed ? '没有符合筛选条件的消费组。' : '未发现关联组。') : '尚未找到关联组，结果不完整。'}
        columns={[
          { key: 'groupId', title: '消费组', width: '34%', render: item => {
            const hosts = [...(ownerHosts.get(item.groupId) || [])]
            const value = lag[item.groupId]
            const sub = [hosts.length ? hosts.join(', ') : '无当前消费 IP', value ? `有积压 ${value.abnormalPartitions}/${value.partitionCount}` : ''].filter(Boolean).join(' · ')
            return <div className="db-kfk-cell-stack">
              <button className="db-text-button" title="单击展开消费方 IP，双击打开完整消费组" aria-label={`查看消费组 ${item.groupId} 的消费明细`} onClick={() => openGroup(item.groupId)}>{item.groupId}</button>
              <span className="db-kfk-cell-sub">{sub}</span>
            </div>
          } },
          { key: 'lag', title: '积压', width: '12%', render: item => {
            const value = lag[item.groupId]
            if (!value) return <span className="db-muted">{lagBusy ? '读取中…' : '-'}</span>
            const exact = value.complete && value.totalLag != null
            const text = kafkaLowerBound(exact ? String(value.totalLag) : value.knownLag, exact)
            const hint = exact ? undefined : `已知下限 ${value.knownLag}；仅覆盖 ${value.knownPartitions}/${value.partitionCount} 个分区，实际积压可能更多。`
            if (text === '-') return <span className="db-muted" title={hint}>-</span>
            return text === '0'
              ? <span className="db-kafka-lag-zero">0</span>
              : Number(text) >= 5000
                ? <span className="db-kfk-lag is-hot" title={hint}><i aria-hidden="true"/>{text}</span>
                : <span className="db-kfk-lag" title={hint}>{text}</span>
          } },
          { key: 'abnormal', title: <span title="有积压的分区数 / 该 Topic 分区总数。">有积压分区</span>, width: '12%', className: 'db-kfk-col-optional', render: item => {
            const value = lag[item.groupId]
            return value ? `${value.abnormalPartitions}/${value.partitionCount}` : <span className="db-muted">-</span>
          } },
          { key: 'owners', title: <span title="分区当前持有者所在主机；Kafka 只提供 clientHost / clientId，不含业务服务名。">消费方 IP</span>, width: '28%', className: 'db-kfk-col-optional', render: item => {
            const hosts = [...(ownerHosts.get(item.groupId) || [])]
            if (hosts.length) return hosts.join(', ')
            return <span className="db-muted">{ownersState.busy ? '识别中…' : '无当前消费 IP'}</span>
          } },
          { key: 'state', title: '状态', width: '14%', render: item => {
            if (!ownersReady) return <span className="db-muted">-</span>
            return (ownerHosts.get(item.groupId)?.size || 0) > 0 ? '活跃' : '无成员'
          } },
        ]}/>}
      </div>
    </div>
    <div className="db-kfk-status" role="status" aria-label="关联消费组汇总">
      <strong className="db-kfk-status-no">{groups.length} 个关联组</strong>
      <span><em>活跃</em>{ownersReady ? activeGroups : '-'}</span>
      <span><em>合计</em>{lagTotalText}</span>
      <span><em>最大</em>{maxGroup}</span>
      {collectedAt && <span className="db-kafka-collected" title={`采集时间：${collectedAt}`}>{collectedAt}</span>}
      {last?.nextCursor !== undefined && <button type="button" className="db-text-button db-kfk-status-action" disabled={busy} onClick={() => void load(last.nextCursor)}>继续查找关联消费组</button>}
    </div>
  </div>
}

export function KafkaLagText({ value }: { value: Pick<KafkaGroupSummary, 'totalLag' | 'knownLag' | 'knownPartitions' | 'partitionCount' | 'complete'> }) {
  const complete = value.complete && value.totalLag != null
  const text = kafkaLowerBound(complete ? String(value.totalLag) : value.knownLag, complete)
  const hint = complete
    ? `Lag 积压：${value.totalLag}（数据完整）`
    : `已知下限 ${value.knownLag}；仅覆盖 ${value.knownPartitions}/${value.partitionCount} 个已返回分区，非全部，实际积压可能更多。`
  return <span title={hint}>{text}</span>
}

export function KafkaGroupTopics({ bridge, connection, groupId, onTopic, onSummary, refreshToken, active = true }: Context & { groupId: string; onTopic(topic: string): void; onSummary?(summary?: KafkaGroupSummary): void; active?: boolean }) {
  const state = useKafkaInspection<KafkaGroupSummary>(bridge, connection, `group-summary:${encodeURIComponent(groupId)}`, refreshToken, active)
  const summary = state.value
  const loading = !summary
  const [query, setQuery] = useState('')
  useEffect(() => { setQuery('') }, [groupId])
  const q = query.trim().toLowerCase()
  const visibleTopics = q ? (summary?.topics || []).filter(item => item.topic.toLowerCase().includes(q)) : (summary?.topics || [])
  useEffect(() => { onSummary?.(summary) }, [summary, onSummary])
  // 列集合固定：切组时表头留在原位，只换行数据，不出现「正在读取」也没整表消失。
  // 列顺序与 Topic 侧的「关系」表对齐：对象名 / 积压 / 其余 —— 切对象时积压列不左右跳。
  const columns = [
    { key: 'topic', title: 'Topic', render: (item: KafkaGroupSummary['topics'][number]) => <div className="db-kfk-cell-stack">
      <button className="db-text-button" onClick={() => onTopic(item.topic)}>{item.topic}</button>
      <span className="db-kfk-cell-sub">已分配 {item.assignedPartitions} · 异常 {item.abnormalPartitions} · 未提交 {item.uncommittedPartitions}</span>
    </div> },
    { key: 'totalLag', title: 'Lag', render: (item: KafkaGroupSummary['topics'][number]) => <KafkaLagText value={item}/> },
    { key: 'assignedPartitions', title: '已分配分区', className: 'db-kfk-col-optional' },
    { key: 'abnormalPartitions', title: <span title="只统计已读到的分区，实际可能更多。">异常分区</span>, className: 'db-kfk-col-optional' },
    { key: 'uncommittedPartitions', title: <span title="只统计已读到的分区，实际可能更多。">未提交分区</span>, className: 'db-kfk-col-optional' },
  ]
  return <div className="db-kafka-panel" aria-busy={loading || undefined}>
    {summary?.warning && <p className="db-warning-note">{summary.warning}</p>}
    {!summary?.warning && summary?.resultTruncated && <p className="db-warning-note">详情达到大小上限，Topic 列表与汇总不完整。</p>}
    <ResourceReadState error={state.error} hasContent={!!summary}/>
    <div className="db-resource-section">
      <KafkaTableToolbar title="Topic 消费汇总" tail={summary
        ? <><span className="db-muted">{visibleTopics.length}/{summary.topics.length}</span><button type="button" className="db-kafka-refresh" title="刷新 Topic 消费汇总" aria-label="刷新" disabled={state.busy} onClick={state.refresh}>
            <RefreshCw size={13} strokeWidth={1.7} className={state.busy ? 'db-spin' : undefined} aria-hidden="true"/>
          </button></>
        : undefined}>
        <div className="db-kafka-filter-bar"><label className="db-kafka-search"><Search size={13} strokeWidth={1.8} aria-hidden="true"/><input aria-label="筛选 Topic" placeholder="按 Topic 筛选" value={query} onChange={event => setQuery(event.target.value)}/></label></div>
      </KafkaTableToolbar>
      <div className="db-kafka-table-scroll"><DbTable rows={visibleTopics} rowKey={item => item.topic} empty={loading ? '' : (query ? '没有匹配的 Topic。' : undefined)} columns={columns}/></div>
    </div>
    {!loading && <div className="db-kfk-status" role="status" aria-label="消费组 Topic 汇总">
      <strong className="db-kfk-status-no">{summary?.topics.length ?? 0} 个 Topic</strong>
      <span><em>积压</em>{summary ? kafkaLowerBound(summary.knownLag, summary.complete) : '-'}</span>
      <span><em>异常分区</em>{summary ? kafkaLowerBound(String(summary.abnormalPartitions), summary.complete) : '-'}</span>
      <span><em>未提交</em>{summary ? kafkaLowerBound(String(summary.uncommittedPartitions), summary.complete) : '-'}</span>
      {summary?.collectedAt && <span className="db-kafka-collected" title={`采集时间：${formatDate(summary.collectedAt)}`}>{formatDate(summary.collectedAt)}</span>}
    </div>}
  </div>
}

/**
 * 批量读取组内各 Topic 的位点，拼出按 (topic, partition) 索引的积压表。
 * 成员表的「积压」列要按成员持有的分区归属，单个 ref 的 useKafkaInspection 覆盖不到多 Topic。
 */
function useKafkaGroupPartitionLags(bridge: WorkspaceBridge, connection: Connection, groupId: string, topics: string[], refreshToken = 0, enabled = true) {
  const key = topics.join('\u0000')
  const [value, setValue] = useState<Record<string, string | null>>({})
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!bridge.explorer || !topics.length || !connection.live || !enabled) { setBusy(false); return }
    let cancelled = false
    const controller = new AbortController()
    setBusy(true)
    const queue = [...topics]
    const results: (readonly [string, KafkaGroupTopicResult] | null)[] = []
    // 组内 Topic 可能很多：按 4 路并发排队读，避免一次性打满 explorer。
    const worker = async () => {
      while (queue.length && !controller.signal.aborted) {
        const topic = queue.shift()!
        const entry = await bridge.explorer!(connection, 'read', { ref: `gtopic:${encodeURIComponent(groupId)}:${encodeURIComponent(topic)}`, refresh: refreshToken > 0 }, controller.signal)
          .then(result => [topic, result as KafkaGroupTopicResult] as const)
          .catch(() => null)
        results.push(entry)
      }
    }
    void Promise.all(Array.from({ length: Math.min(4, topics.length) }, worker))
      .then(() => {
        if (cancelled) return
        const next: Record<string, string | null> = {}
        for (const entry of results) {
          if (!entry) continue
          const [topic, detail] = entry
          for (const partition of detail.partitions || []) next[kafkaPartitionLagKey(topic, partition.partition)] = partition.lag ?? null
        }
        setValue(next)
      })
      .finally(() => { if (!cancelled) setBusy(false) })
    return () => { cancelled = true; controller.abort() }
  }, [bridge, connection, groupId, key, refreshToken, enabled, connection.live])
  return { value, busy }
}

export function KafkaGroupMembers({ bridge, connection, groupId, refreshToken, heading = true, onTopic, onSummary, active = true }: Context & { groupId: string; heading?: boolean; onTopic?(topic: string): void; onSummary?(summary?: KafkaGroupSummary): void; active?: boolean }) {
  const state = useKafkaInspection<KafkaGroupResult>(bridge, connection, `group:${encodeURIComponent(groupId)}`, refreshToken, active)
  const summaryState = useKafkaInspection<KafkaGroupSummary>(bridge, connection, `group-summary:${encodeURIComponent(groupId)}`, refreshToken, active)
  const topics = useMemo(() => (summaryState.value?.topics || []).map(item => item.topic), [summaryState.value])
  const lags = useKafkaGroupPartitionLags(bridge, connection, groupId, topics, refreshToken, active)
  // 位点还在读时先保留积压列（单元格留空），否则列数 6↔7 来回变会把整张表挤动一次。
  const hasLagColumn = topics.length > 0 || lags.busy
  const loading = !state.value
  useEffect(() => { onSummary?.(summaryState.value) }, [summaryState.value, onSummary])
  return <div className="db-kafka-panel" aria-busy={loading || undefined}>
    {/* 切组只在容器上标 aria-busy：不插入「正在刷新…」文本、不卸载表头，视觉上只是数据换了一批。 */}
    <ResourceReadState error={state.error} hasContent={!!state.value}/>
    {/* 成员表已是唯一列表：IP / 客户端 / 持有分区 / 分区数 / 积压 / Consumer ID 同一行呈现，不再叠加按 IP 聚合的重复表。 */}
    <KafkaGroupDetail group={state.value} loading={loading} heading={heading} partitionCount={summaryState.value?.partitionCount} topicCount={summaryState.value?.topicCount} onOpenTopic={onTopic}
      lagByPartition={hasLagColumn ? lags.value : undefined} lagPending={hasLagColumn && lags.busy}/>
  </div>
}
