import React, { useEffect, useMemo, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import type { ExplorerNode, ExplorerPage } from '../../shared/explorer.ts'
import type { Connection, WorkspaceBridge } from '../../shared/workbench.ts'
import { DbTable } from '../workspace/parts/layout/db-table.tsx'
import { ObjectListShell, type ObjectListShellTab } from '../workspace/parts/layout/object-list-shell.tsx'
import { SearchField } from '../workspace/parts/controls/search-field.tsx'
import { ResourceStatus } from '../workspace/parts/feedback/resource-status.tsx'
import { kafkaHealthTone, kafkaLowerBound, kafkaStateLabel, kafkaStateTone } from './group-summary.ts'
import { kafkaInternalTopic } from './describe.ts'
import { useKafkaCatalogStats } from './catalog-stats.ts'

type Mode = 'topics' | 'groups'

/**
 * 分类列表页：左树点分类（Topic / 消费组）后占满右侧，替代原来的空白引导。
 * 与左树的分工：左树做定位（窄、只放名称与一行摘要），列表页做浏览与比较（全宽、可搜索、列更全）。
 * 单击只选中，双击才进详情——避免误触把列表顶掉。
 */
export function KafkaCatalogList({ bridge, connection, mode, refreshToken = 0, active = true, onOpen, selectedRef, tabs, onCategory }: {
  bridge: WorkspaceBridge
  connection: Connection
  mode: Mode
  refreshToken?: number
  active?: boolean
  onOpen(node: ExplorerNode): void
  /** 与左树选中态同步：从左树点进来的对象在列表里高亮 */
  selectedRef?: string
  /** Topic / 消费组的类型筛选由对象页签统一提供。 */
  tabs?: readonly ObjectListShellTab[]
  onCategory?(mode: Mode): void
}): React.ReactElement {
  const [nodes, setNodes] = useState<ExplorerNode[]>([])
  const [next, setNext] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [warning, setWarning] = useState('')
  const [filter, setFilter] = useState('')
  const [onlyLag, setOnlyLag] = useState(false)
  const [onlyInternal, setOnlyInternal] = useState(false)
  const [collectedAt, setCollectedAt] = useState('')
  const [statsRetry, setStatsRetry] = useState(0)
  const [picked, setPicked] = useState<string>()
  /** 当前 nodes 属于哪个分类：切分类的瞬间不能拿上一类的行去填新表头。 */
  const [dataMode, setDataMode] = useState<Mode>()
  // 消费组 / Topic 的积压都来自同一份目录统计（catalog-stats 会话缓存，与左树共用）
  const stats = useKafkaCatalogStats(bridge, connection, refreshToken, true, statsRetry)
  // 采集时间只在统计真正到位时打点：读取中不编一个「现在」，刷新后能看出数据换代。
  useEffect(() => { if (stats.ready) setCollectedAt(new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })) }, [stats])
  const loadedKey = useRef('')
  const request = useRef<AbortController>()
  const explorer = bridge.explorer

  // search 显式传入：切分类要立刻用空关键词拉新数据，不能读到上一个分类的闭包里的过滤词
  const load = async (cursor?: string, search = filter) => {
    if (!explorer) return
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    setBusy(true); setError('')
    try {
      const page = await explorer(connection, 'list', {
        ...(mode === 'groups' ? { parent: 'folder:groups' } : {}),
        ...(cursor ? { cursor } : {}),
        ...(search.trim() ? { search: search.trim() } : {}),
      }, controller.signal) as ExplorerPage
      if (controller.signal.aborted) return
      if (!cursor) loadedKey.current = `${connection.id}\0${connection.generation || ''}\0${mode}\0${refreshToken}`
      setNodes(previous => cursor ? [...previous, ...(page.nodes || [])] : (page.nodes || []))
      setDataMode(mode)
      setNext(page.nextCursor)
      setWarning(page.warning || '')
    } catch (caught) {
      if (!controller.signal.aborted) setError(caught instanceof Error ? caught.message : '读取失败。')
    } finally {
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  // 切分类 / 换连接 / 刷新令牌变化才重查；切页签回切不重复拉
  useEffect(() => {
    if (!active || !connection.live || !explorer) return
    const key = `${connection.id}\0${connection.generation || ''}\0${mode}\0${refreshToken}`
    if (loadedKey.current === key) return
    // 切分类：清搜索词与选中行，立刻按新分类拉一次（旧行由 dataMode 拦在渲染外）
    setFilter(''); setPicked(undefined); setNext(undefined)
    void load(undefined, '')
    // load 依赖 filter 仅用于服务端搜索，不作为自动重查条件
  }, [active, connection.id, connection.generation, connection.live, mode, refreshToken])

  useEffect(() => () => request.current?.abort(), [])

  const keyword = filter.trim().toLowerCase()
  // 本地即时过滤打在已加载的行上；回车再交给服务端全量搜索
  const visible = useMemo(() => {
    let rows = keyword ? nodes.filter(node => node.title.toLowerCase().includes(keyword)) : nodes
    if (onlyInternal && mode === 'topics') rows = rows.filter(node => kafkaInternalTopic(node.title))
    if (onlyLag) rows = rows.filter(node => {
      const lag = mode === 'topics' ? stats.topics[node.title]?.lag : stats.groups[node.title]?.lag
      if (!lag) return false
      try { return BigInt(lag) > 0n } catch { return false }
    })
    return rows
  }, [nodes, keyword, onlyInternal, onlyLag, mode, stats])
  // 数据属于当前分类才渲染：单实例下切换分类不会先闪过上一类的行
  const rowsNow = dataMode === mode ? visible : []
  const total = dataMode === mode ? nodes.length : 0
  const topics = mode === 'topics'
  const noun = topics ? 'Topic' : '消费组'
  const groupCount = stats.ready ? Object.keys(stats.groups).length : undefined
  const internalCount = topics ? nodes.filter(node => kafkaInternalTopic(node.title)).length : 0
  // 目录头部的总积压是这一页唯一的大数字；只把已读到的值相加，缺项统一显示 ≥N。
  let totalLag = 0n
  let lagComplete = stats.ready && !stats.partial
  for (const row of Object.values(topics ? stats.topics : stats.groups)) {
    if (row.lag == null) { lagComplete = false; continue }
    try { totalLag += BigInt(row.lag); if (row.partial) lagComplete = false } catch { lagComplete = false }
  }
  const lagText = stats.ready ? `${lagComplete ? '' : '≥'}${totalLag.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')}` : '…'
  const hotRows = Object.values(topics ? stats.topics : stats.groups).filter(row => {
    if (!row.lag) return false
    try { return BigInt(row.lag) > 0n } catch { return false }
  }).length
  const summary = topics
    ? `${total}${next ? '+' : ''} 个 Topic${groupCount != null ? ` · ${groupCount} 个消费组` : ''}${internalCount ? ` · ${internalCount} 个内部主题` : ''}`
    : `${total}${next ? '+' : ''} 个消费组`
  // 搜索不是服务端全量时，仍把「当前显示/已加载」说清楚，避免把过滤结果当成总数。
  const filteredNote = keyword || onlyLag || (onlyInternal && topics) ? ` · 当前显示 ${rowsNow.length}` : ''
  const open = (node: ExplorerNode) => { setPicked(node.ref); onOpen(node) }
  // 两种分类共用同一张表、同一套列槽位（名称 40% / 状态 14% / 数量 14% / 数量 14% / 积压 18%），
  // 切分类只是换数据：列边界、行高、表头位置都不动。
  // 积压 = 该分组下各分区 Lag 之和；数据不完整时统一显示 ≥N（已知下限），无从判定显示 -
  const lagCell = (stat?: { lag: string | null; partial?: boolean }) => {
    if (!stat) return <span className="db-muted">{stats.busy ? '…' : '-'}</span>
    const text = kafkaLowerBound(stat.lag, !stat.partial)
    if (text === '-') return <span className="db-muted">-</span>
    if (text === '0') return <span className="db-kafka-lag-zero">0</span>
    const hint = stat.partial ? `部分分区未读到，已知下限 ${stat.lag}。` : undefined
    return Number(text.replace(/[^\d]/g, '')) >= 5000
      ? <span className="db-kfk-lag is-hot" title={hint}><i aria-hidden="true"/>{text}</span>
      : <span className="db-kfk-lag" title={hint}>{text}</span>
  }
  // 列宽：名称吃剩余、度量列钉死像素。原先全用百分比（40/14/14/14/18），
  // 在 1600px 宽窗口下「分区/副本」会各长到 200px+，一列只有一个两位数，扫读时要横移眼睛。
  const columns = topics ? [
    { key: 'title', title: 'Topic', width: 'auto', render: (node: ExplorerNode) => <div className="db-kfk-cell-stack">
      <span>{node.title}{kafkaInternalTopic(node.title) && <span className="db-kafka-catalog-tag">系统</span>}</span>
      <span className="db-kfk-cell-sub" data-sub={`${String(node.metadata?.partitionCount ?? '-')} 分区 · RF ${String(node.metadata?.replicationFactor ?? '-')} · ${stats.topics[node.title] ? `${stats.topics[node.title].groups} 个关联组` : '关联组 -'}`} />
    </div> },
    { key: 'partitions', title: '分区', width: '68px', align: 'right' as const, className: 'db-kfk-col-optional', render: (node: ExplorerNode) => <span className="db-num">{String(node.metadata?.partitionCount ?? '-')}</span> },
    { key: 'replication', title: 'RF', width: '56px', align: 'right' as const, className: 'db-kfk-col-optional', render: (node: ExplorerNode) => <span className="db-num">{String(node.metadata?.replicationFactor ?? '-')}</span> },
    // 积压 = 该 Topic 上所有关联消费组的分区 Lag 之和；数据不完整时带 ≥（已知下限）
    { key: 'lag', title: <span title="该 Topic 上所有关联消费组的积压合计；数据不完整时显示 ≥N（已知下限），无从判定显示 -。">积压</span>, width: '104px', align: 'right' as const, className: 'db-kfk-col-lag', render: (node: ExplorerNode) => lagCell(stats.topics[node.title]) },
    { key: 'groups', title: <span title="当前关联到该 Topic 的消费组数量；统计未完成时显示 …。">关联组</span>, width: '76px', align: 'right' as const, className: 'db-kfk-col-optional', render: (node: ExplorerNode) => {
      const stat = stats.topics[node.title]
      return <span className="db-num">{stat ? `${stat.groups}${stats.partial ? '+' : ''}` : (stats.busy ? '…' : '-')}</span>
    } },
    // 正常状态是弱化文本，异常才用彩色徽章：一屏 24 行正常时不再铺满同色药丸
    { key: 'health', title: '状态', width: '84px', className: 'db-kfk-col-status', render: (node: ExplorerNode) => {
      const health = String(node.metadata?.health ?? '未知')
      const stat = stats.topics[node.title]
      if (stat?.lag && Number(stat.lag.replace(/[^\d]/g, '')) > 0) return <span className="db-kfk-catalog-state is-hot">有积压</span>
      return health === '正常' ? <span className="db-muted">正常</span> : <ResourceStatus tone={kafkaHealthTone(node.metadata?.health)}>{health}</ResourceStatus>
    } },
  ] : [
    { key: 'title', title: '消费组', width: 'auto', render: (node: ExplorerNode) => {
      const stat = stats.groups[node.title]
      return <div className="db-kfk-cell-stack">
        <span>{node.title}</span>
        <span className="db-kfk-cell-sub" data-sub={stat ? `成员 ${stat.active ?? '-'}·${stat.members} · ${stat.topics} 个 Topic` : '成员/ Topic 统计中'} />
      </div>
    } },
    { key: 'state', title: '状态', width: '96px', className: 'db-kfk-col-status', render: (node: ExplorerNode) => <ResourceStatus tone={kafkaStateTone(node.metadata?.state)} title={String(node.metadata?.state ?? '')}>{kafkaStateLabel(node.metadata?.state)}</ResourceStatus> },
    { key: 'members', title: <span title="活跃成员数 · 总成员数；活跃 = 在线且当前持有分区。">成员</span>, width: '96px', align: 'right' as const, className: 'db-kfk-col-optional', render: (node: ExplorerNode) => {
      const stat = stats.groups[node.title]
      const listed = Number(node.metadata?.members)
      const members = stat?.members ?? (Number.isFinite(listed) ? listed : null)
      return <span className="db-num">{members != null ? `${stat?.active ?? '-'}·${members}` : (stats.busy ? '…' : '-')}</span>
    } },
    { key: 'topics', title: <span title="该组消费的 Topic 数量。">Topic 数</span>, width: '88px', align: 'right' as const, className: 'db-kfk-col-optional', render: (node: ExplorerNode) => {
      const stat = stats.groups[node.title]
      return <span className="db-num">{stat ? String(stat.topics) : (stats.busy ? '…' : '-')}</span>
    } },
    { key: 'lag', title: <span title="该组在全部 Topic 上的积压合计；数据不完整时显示 ≥N（已知下限），无从判定显示 -。">积压</span>, width: '104px', align: 'right' as const, className: 'db-kfk-col-lag', render: (node: ExplorerNode) => lagCell(stats.groups[node.title]) },
  ]
  // 回车把词交给服务端，同时清掉本地过滤，避免两个条件叠在一起。
  const submitSearch = () => {
    const term = filter
    setFilter(''); setNodes([]); setNext(undefined)
    void load(undefined, term)
  }
  const refresh = () => { setStatsRetry(value => value + 1); void load(undefined, filter) }

  return <ObjectListShell
    className="db-kafka-catalog-list"
    title={noun}
    summary={`${summary}${filteredNote}`}
    trailing={<span className="db-kfk-hero" title={lagComplete ? '该分类下已读到的积压合计。' : '部分统计未读到，这是已知下限。'}><em>总积压</em><strong>{lagText}</strong></span>}
    tabs={tabs}
    activeTab={mode}
    onTab={id => onCategory?.(id as Mode)}
    tools={<>
      <SearchField label={`筛选 ${noun} 列表`} value={filter} onChange={setFilter} onSubmit={submitSearch}
        placeholder={`筛选 ${noun}`} title={`筛选 ${noun}：输入即时过滤已加载的行，回车在服务端全量搜索`} clearLabel="清空筛选"/>
      <label className="db-kafka-filter-check" title={stats.ready ? '只显示当前有积压的条目' : '统计读取完成后可用'}><input type="checkbox" checked={onlyLag} disabled={!stats.ready} onChange={event => setOnlyLag(event.target.checked)}/>有积压</label>
      {topics && <label className="db-kafka-filter-check"><input type="checkbox" checked={onlyInternal} onChange={event => setOnlyInternal(event.target.checked)}/>内部主题</label>}
      <button type="button" className="db-kafka-refresh db-kfk-catalog-refresh" title={busy ? '刷新中…' : '刷新列表与统计'} aria-label="刷新列表与统计" disabled={busy} onClick={refresh}>
        <RefreshCw size={13} strokeWidth={1.7} className={busy ? 'db-spin' : undefined} aria-hidden="true"/>
      </button>
    </>}
    warning={warning || undefined}
    error={error || undefined}
    paging={next ? <button type="button" className="db-text-button" disabled={busy} onClick={() => void load(next)}>{busy ? '正在读取…' : '加载更多'}</button> : undefined}>
    <div className="db-kafka-catalog-table" style={{ minHeight: 360 }}>
      <DbTable fixed rows={rowsNow} rowKey={node => node.ref} activeKey={selectedRef || picked}
        onRowClick={node => setPicked(node.ref)} onRowDoubleClick={open}
        empty={busy && !rowsNow.length ? `正在读取 ${noun}…` : error ? '读取失败' : (keyword || onlyLag || onlyInternal) ? `没有符合筛选条件的 ${noun}。` : `没有可见的 ${noun}。`}
        columns={columns}/>
    </div>
    <div className="db-kfk-status db-kfk-catalog-status" role="status" aria-label={`${noun}汇总`}>
      <strong className="db-kfk-status-no">{total} 个 {noun}</strong>
      <span><em>有积压</em>{stats.ready ? hotRows : '…'}</span>
      {topics && <span><em>内部主题</em>{internalCount}</span>}
      <span className="db-kfk-status-tail"><em>采集</em>{collectedAt || '…'}</span>
    </div>
  </ObjectListShell>
}

