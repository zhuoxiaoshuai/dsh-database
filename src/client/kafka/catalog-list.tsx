import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Copy, Database, Layers, RefreshCw, Search, SlidersHorizontal } from 'lucide-react'
import type { ExplorerNode, ExplorerPage } from '../../shared/explorer.ts'
import type { Connection, WorkspaceBridge } from '../../shared/workbench.ts'
import { DbTable } from '../workspace/parts/layout/db-table.tsx'
import type { ObjectListShellTab } from '../workspace/parts/layout/object-list-shell.tsx'
import { ResourceStatus } from '../workspace/parts/feedback/resource-status.tsx'
import { kafkaHealthTone, kafkaLowerBound, kafkaStateLabel, kafkaStateTone } from './group-summary.ts'
import { kafkaInternalTopic, kafkaPeekCommand } from './describe.ts'
import { useKafkaCatalogStats } from './catalog-stats.ts'
import { matchSearchFields } from '../../shared/search-match.mjs'

type Mode = 'topics' | 'groups'

/** 目录列表页（v11 01/02）：KPI 卡 + 筛选 chips + 表格卡 + 底栏，全部使用私有 .db-kfk-* 样式。 */
export function KafkaCatalogList({ bridge, connection, mode, refreshToken = 0, active = true, onOpen, selectedRef, tabs, onCategory, onUse }: {
  bridge: WorkspaceBridge
  connection: Connection
  mode: Mode
  refreshToken?: number
  active?: boolean
  onOpen(node: ExplorerNode): void
  selectedRef?: string
  tabs?: readonly ObjectListShellTab[]
  onCategory?(mode: Mode): void
  /** 行菜单「在命令台查看」：写入命令草稿 */
  onUse?(text: string): void
}): React.ReactElement {
  const [nodes, setNodes] = useState<ExplorerNode[]>([])
  const [next, setNext] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [warning, setWarning] = useState('')
  const [filter, setFilter] = useState('')
  const [onlyLag, setOnlyLag] = useState(false)
  const [onlyInternal, setOnlyInternal] = useState(false)
  const [onlyEmpty, setOnlyEmpty] = useState(false)
  const [collectedAt, setCollectedAt] = useState('')
  const [statsRetry, setStatsRetry] = useState(0)
  const [picked, setPicked] = useState<string>()
  const [dataMode, setDataMode] = useState<Mode>()
  const [menu, setMenu] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const stats = useKafkaCatalogStats(bridge, connection, refreshToken, true, statsRetry)
  useEffect(() => { if (stats.ready) setCollectedAt(new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })) }, [stats])
  const loadedKey = useRef('')
  const request = useRef<AbortController>()
  const menuRef = useRef<HTMLDivElement | null>(null)
  const explorer = bridge.explorer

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

  useEffect(() => {
    if (!active || !connection.live || !explorer) return
    const key = `${connection.id}\0${connection.generation || ''}\0${mode}\0${refreshToken}`
    if (loadedKey.current === key) return
    setFilter(''); setPicked(undefined); setNext(undefined); setOnlyLag(false); setOnlyInternal(false); setOnlyEmpty(false); setMenu(null)
    void load(undefined, '')
  }, [active, connection.id, connection.generation, connection.live, mode, refreshToken])
  useEffect(() => () => request.current?.abort(), [])
  useEffect(() => {
    if (!menu) return
    const close = (event: MouseEvent) => { if (!menuRef.current?.contains(event.target as Node)) setMenu(null) }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [menu])

  const keyword = filter.trim()
  const visible = useMemo(() => {
    let rows = keyword ? nodes.filter(node => matchSearchFields(keyword, [node.title]).matched) : nodes
    if (onlyInternal && mode === 'topics') rows = rows.filter(node => kafkaInternalTopic(node.title))
    if (onlyEmpty && mode === 'groups') rows = rows.filter(node => {
      const stat = stats.groups[node.title]
      const members = stat?.members ?? Number(node.metadata?.members)
      return members === 0 || !!(node.metadata?.state && ['Empty', 'Dead'].includes(String(node.metadata.state)))
    })
    if (onlyLag) rows = rows.filter(node => {
      const lag = mode === 'topics' ? stats.topics[node.title]?.lag : stats.groups[node.title]?.lag
      if (!lag) return false
      try { return BigInt(lag) > 0n } catch { return false }
    })
    return rows
  }, [nodes, keyword, onlyInternal, onlyLag, onlyEmpty, mode, stats])
  const rowsNow = dataMode === mode ? visible : []
  const total = dataMode === mode ? nodes.length : 0
  const topics = mode === 'topics'
  const noun = topics ? 'Topic' : '消费组'
  const groupCount = stats.ready ? Object.keys(stats.groups).length : undefined
  const internalCount = topics ? nodes.filter(node => kafkaInternalTopic(node.title)).length : 0
  const lagStats = Object.values(topics ? stats.topics : stats.groups)
  let totalLag = 0n
  let lagComplete = stats.ready && !stats.partial
  for (const row of lagStats) {
    if (row.lag == null) { lagComplete = false; continue }
    try { totalLag += BigInt(row.lag); if (row.partial) lagComplete = false } catch { lagComplete = false }
  }
  const lagText = stats.ready ? `${lagComplete ? '' : '≥'}${totalLag.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')}` : '…'
  const hotRows = lagStats.filter(row => {
    if (!row.lag) return false
    try { return BigInt(row.lag) > 0n } catch { return false }
  }).length
  const activeGroups = stats.ready ? Object.values(stats.groups).filter(row => row.active != null && row.active > 0).length : undefined
  const summary = topics
    ? `${total}${next ? '+' : ''} 个 Topic${groupCount != null ? ` · ${groupCount} 个消费组` : ''}${internalCount ? ` · ${internalCount} 个内部主题` : ''}`
    : `${total}${next ? '+' : ''} 个消费组`
  const filteredNote = keyword || onlyLag || (onlyInternal && topics) || (onlyEmpty && !topics) ? ` · 当前显示 ${rowsNow.length}` : ''
  const open = (node: ExplorerNode) => { setPicked(node.ref); setMenu(null); onOpen(node) }
  const copyName = async (title: string) => {
    try { await navigator.clipboard.writeText(title); setNote(`已复制 ${title}`); setTimeout(() => setNote(''), 1500) } catch { setNote('复制失败') }
  }
  const lagCell = (stat?: { lag: string | null; partial?: boolean }) => {
    if (!stat) return <span className="db-muted">{stats.busy ? '…' : '—'}</span>
    const text = kafkaLowerBound(stat.lag, !stat.partial)
    if (text === '-') return <span className="db-muted">—</span>
    if (text === '0') return <span className="db-kfk-lag zero">0</span>
    const hint = stat.partial ? `部分分区未读到，已知下限 ${stat.lag}。` : undefined
    return Number(text.replace(/[^\d]/g, '')) >= 5000
      ? <span className="db-kfk-lag is-hot" title={hint}><i aria-hidden="true"/>{text}</span>
      : <span className="db-kfk-lag" title={hint}>{text}</span>
  }
  const rowMenu = (node: ExplorerNode) => <div className="db-kfk-menu-wrap" ref={menu === node.ref ? menuRef : undefined}>
    <button type="button" className="db-kfk-iconbtn" aria-label={`更多操作 ${node.title}`} aria-expanded={menu === node.ref} onClick={event => { event.stopPropagation(); setMenu(menu === node.ref ? null : node.ref) }}><span aria-hidden="true">···</span></button>
    {menu === node.ref && <div className="db-kfk-menu" role="menu" onClick={event => event.stopPropagation()}>
      <button type="button" role="menuitem" onClick={() => open(node)}>{topics ? '查看分区' : '查看成员'}</button>
      {topics && onUse && <button type="button" role="menuitem" onClick={() => { setMenu(null); onUse(kafkaPeekCommand(node.title, 0)) }}>读取最新消息</button>}
      {onUse && <button type="button" role="menuitem" onClick={() => { setMenu(null); onUse(topics ? `DESCRIBE ${JSON.stringify(node.title)}` : `GROUP ${JSON.stringify(node.title)} TOPICS`) }}>在命令台查看</button>}
      <button type="button" role="menuitem" onClick={() => { setMenu(null); void copyName(node.title) }}><Copy size={13} aria-hidden="true"/>复制名称</button>
    </div>}
  </div>

  const columns = topics ? [
    { key: 'title', title: 'Topic', width: 'auto', render: (node: ExplorerNode) => <div className="db-kfk-row-name">
      <span className={`db-kfk-row-ic${kafkaInternalTopic(node.title) ? ' amber' : ''}`}><Database size={15} aria-hidden="true"/></span>
      <span className="db-kfk-row-txt"><b className="mono">{node.title}{kafkaInternalTopic(node.title) && <span className="db-kfk-tag">内部</span>}</b>
        <span className="db-kfk-row-sub">{kafkaInternalTopic(node.title) ? '系统主题' : '业务主题'}</span></span>
    </div> },
    { key: 'partitions', title: '分区', width: '72px', align: 'right' as const, className: 'db-kfk-col-optional', render: (node: ExplorerNode) => <span className="db-num">{String(node.metadata?.partitionCount ?? '—')}</span> },
    { key: 'replication', title: 'RF', width: '56px', align: 'right' as const, className: 'db-kfk-col-optional', render: (node: ExplorerNode) => <span className="db-num">{String(node.metadata?.replicationFactor ?? '—')}</span> },
    { key: 'lag', title: <span title="该 Topic 上所有关联消费组的积压合计；数据不完整时显示 ≥N（已知下限），无从判定显示 —。">积压</span>, width: '112px', align: 'right' as const, className: 'db-kfk-col-lag', render: (node: ExplorerNode) => lagCell(stats.topics[node.title]) },
    { key: 'groups', title: <span title="当前关联到该 Topic 的消费组数量；统计未完成时显示 …。">关联组</span>, width: '78px', align: 'right' as const, className: 'db-kfk-col-optional', render: (node: ExplorerNode) => {
      const stat = stats.topics[node.title]
      return <span className="db-num">{stat ? `${stat.groups}${stats.partial ? '+' : ''}` : (stats.busy ? '…' : '—')}</span>
    } },
    { key: 'health', title: '状态', width: '88px', className: 'db-kfk-col-status', render: (node: ExplorerNode) => {
      const health = String(node.metadata?.health ?? '未知')
      const stat = stats.topics[node.title]
      if (stat?.lag && Number(stat.lag.replace(/[^\d]/g, '')) > 0) return <span className="db-kfk-pill warn sm">有积压</span>
      if (health === '正常') return <span className="db-kfk-pill ok sm">正常</span>
      return <ResourceStatus tone={kafkaHealthTone(node.metadata?.health)}>{health}</ResourceStatus>
    } },
    { key: 'more', title: '', width: '40px', render: (node: ExplorerNode) => rowMenu(node) },
  ] : [
    { key: 'title', title: '消费组', width: 'auto', render: (node: ExplorerNode) => {
      const stat = stats.groups[node.title]
      return <div className="db-kfk-row-name">
        <span className="db-kfk-row-ic indigo"><Layers size={15} aria-hidden="true"/></span>
        <span className="db-kfk-row-txt"><b className="mono">{node.title}</b>
          <span className="db-kfk-row-sub">{stat ? `${stat.topics} 个 Topic` : '统计中'}</span></span>
      </div>
    } },
    { key: 'state', title: '状态', width: '96px', className: 'db-kfk-col-status', render: (node: ExplorerNode) => <ResourceStatus tone={kafkaStateTone(node.metadata?.state)} title={String(node.metadata?.state ?? '')}>{kafkaStateLabel(node.metadata?.state)}</ResourceStatus> },
    { key: 'members', title: <span title="活跃成员数 · 总成员数；活跃 = 在线且当前持有分区。">成员</span>, width: '92px', align: 'right' as const, className: 'db-kfk-col-optional', render: (node: ExplorerNode) => {
      const stat = stats.groups[node.title]
      const listed = Number(node.metadata?.members)
      const members = stat?.members ?? (Number.isFinite(listed) ? listed : null)
      return <span className="db-num">{members != null ? `${stat?.active ?? '—'}/${members}` : (stats.busy ? '…' : '—')}</span>
    } },
    { key: 'topics', title: <span title="该组消费的 Topic 数量。">Topic 数</span>, width: '84px', align: 'right' as const, className: 'db-kfk-col-optional', render: (node: ExplorerNode) => {
      const stat = stats.groups[node.title]
      return <span className="db-num">{stat ? String(stat.topics) : (stats.busy ? '…' : '—')}</span>
    } },
    { key: 'lag', title: <span title="该组在全部 Topic 上的积压合计；数据不完整时显示 ≥N（已知下限），无从判定显示 —。">积压</span>, width: '112px', align: 'right' as const, className: 'db-kfk-col-lag', render: (node: ExplorerNode) => lagCell(stats.groups[node.title]) },
    { key: 'more', title: '', width: '40px', render: (node: ExplorerNode) => rowMenu(node) },
  ]

  const submitSearch = () => {
    const term = filter
    setFilter(''); setNodes([]); setNext(undefined)
    void load(undefined, term)
  }
  const refresh = () => { setStatsRetry(value => value + 1); void load(undefined, filter) }
  const toggleLag = () => setOnlyLag(value => !value)

  return <div className="db-kfk-root db-kfk-page db-kafka-catalog-list">
    <div className="db-kfk-pagehead">
      <span className={`db-kfk-title-ic ${topics ? '' : 'indigo'}`}>{topics ? <Database size={20} strokeWidth={1.8} aria-hidden="true"/> : <Layers size={20} strokeWidth={1.8} aria-hidden="true"/>}</span>
      <div className="db-kfk-title-txt">
        <h3>{noun}</h3>
        <div className="db-kfk-title-meta"><span>{summary}{filteredNote}</span></div>
      </div>
      <div className="db-kfk-head-right">
        <span className="db-kfk-pill">{connection.environment === 'sit' ? 'SIT' : (connection.environment || 'PROD').toUpperCase()}</span>
        <button type="button" className="db-kfk-iconbtn" title={busy ? '刷新中…' : '刷新列表与统计'} aria-label="刷新列表与统计" disabled={busy} onClick={refresh}>
          <RefreshCw size={15} strokeWidth={1.8} className={busy ? 'db-spin' : undefined} aria-hidden="true"/>
        </button>
      </div>
    </div>
    <div className="db-kfk-kpis">
      {topics ? <>
        <div className="db-kfk-kpi"><span className="db-kfk-kpi-ic"><Database size={17} aria-hidden="true"/></span><div className="db-kfk-kpi-m"><span className="db-kfk-kpi-k">Topic 总数</span><b className="db-kfk-kpi-v">{stats.busy && !total ? '…' : String(total)}</b></div></div>
        <button type="button" className="db-kfk-kpi" aria-pressed={onlyLag} onClick={toggleLag} title="筛出有积压的 Topic"><span className="db-kfk-kpi-ic amber"><SlidersHorizontal size={17} aria-hidden="true"/></span><div className="db-kfk-kpi-m"><span className="db-kfk-kpi-k">有积压 Topic</span><b className="db-kfk-kpi-v amber">{stats.ready ? hotRows : '…'}</b></div></button>
        <div className="db-kfk-kpi"><span className="db-kfk-kpi-ic sky"><SlidersHorizontal size={17} aria-hidden="true"/></span><div className="db-kfk-kpi-m"><span className="db-kfk-kpi-k">消费组</span><b className="db-kfk-kpi-v">{groupCount ?? (stats.busy ? '…' : '—')}</b></div></div>
        <div className="db-kfk-kpi"><span className="db-kfk-kpi-ic green"><SlidersHorizontal size={17} aria-hidden="true"/></span><div className="db-kfk-kpi-m"><span className="db-kfk-kpi-k">总积压</span><b className="db-kfk-kpi-v">{lagText}</b></div></div>
      </> : <>
        <div className="db-kfk-kpi"><span className="db-kfk-kpi-ic indigo"><Layers size={17} aria-hidden="true"/></span><div className="db-kfk-kpi-m"><span className="db-kfk-kpi-k">消费组总数</span><b className="db-kfk-kpi-v">{stats.busy && !total ? '…' : String(total)}</b></div></div>
        <div className="db-kfk-kpi"><span className="db-kfk-kpi-ic green"><SlidersHorizontal size={17} aria-hidden="true"/></span><div className="db-kfk-kpi-m"><span className="db-kfk-kpi-k">活跃消费组</span><b className="db-kfk-kpi-v green">{activeGroups ?? '…'}</b></div></div>
        <button type="button" className="db-kfk-kpi" aria-pressed={onlyLag} onClick={toggleLag} title="筛出有积压的消费组"><span className="db-kfk-kpi-ic amber"><SlidersHorizontal size={17} aria-hidden="true"/></span><div className="db-kfk-kpi-m"><span className="db-kfk-kpi-k">有积压消费组</span><b className="db-kfk-kpi-v amber">{stats.ready ? hotRows : '…'}</b></div></button>
        <div className="db-kfk-kpi"><span className="db-kfk-kpi-ic sky"><SlidersHorizontal size={17} aria-hidden="true"/></span><div className="db-kfk-kpi-m"><span className="db-kfk-kpi-k">总积压</span><b className="db-kfk-kpi-v">{lagText}</b></div></div>
      </>}
    </div>
    <div className="db-kfk-tabbar" role="tablist" aria-label="Kafka 对象分类">
      {(tabs || [{ id: 'topics', label: 'Topic' }, { id: 'groups', label: '消费组' }]).map(tab => <button key={tab.id} type="button" role="tab" aria-selected={mode === tab.id} className={`db-kfk-tab${mode === tab.id ? ' is-on' : ''}`} onClick={() => onCategory?.(tab.id as Mode)}>{tab.label}</button>)}
    </div>
    <div className="db-kfk-toolbar">
      <label className="db-kfk-search">
        <Search size={14} strokeWidth={1.8} aria-hidden="true"/>
        <input aria-label={`筛选 ${noun} 列表`} placeholder={`筛选 ${noun}`} value={filter} onChange={event => setFilter(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') submitSearch() }}/>
        {filter && <button type="button" className="db-kfk-iconbtn" style={{width:20,height:20}} aria-label="清空筛选" onClick={() => setFilter('')}>×</button>}
      </label>
      <button type="button" className={`db-kfk-chip${!onlyLag && !onlyInternal && !onlyEmpty ? ' on' : ''}`} onClick={() => { setOnlyLag(false); setOnlyInternal(false); setOnlyEmpty(false) }}>全部 <em>{dataMode === mode ? nodes.length : 0}</em></button>
      <button type="button" className={`db-kfk-chip${onlyLag ? ' on' : ''}`} disabled={!stats.ready && !onlyLag} onClick={toggleLag}>有积压 <em>{stats.ready ? hotRows : '…'}</em></button>
      {topics && <button type="button" className={`db-kfk-chip${onlyInternal ? ' on' : ''}`} onClick={() => setOnlyInternal(value => !value)}>内部主题 <em>{internalCount}</em></button>}
      {!topics && <button type="button" className={`db-kfk-chip${onlyEmpty ? ' on' : ''}`} onClick={() => setOnlyEmpty(value => !value)}>空组</button>}
      <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--kfk-ink3)' }}>{note || (collectedAt ? `采集 ${collectedAt}` : '')}</span>
    </div>
    {error && <p className="db-warning-note" role="alert">读取失败：{error}</p>}
    {warning && <p className="db-warning-note">{warning}</p>}
    <div className="db-kfk-table-card">
      <DbTable fixed rows={rowsNow} rowKey={node => node.ref} activeKey={selectedRef || picked}
        onRowClick={open} onRowDoubleClick={open}
        empty={busy && !rowsNow.length ? `正在读取 ${noun}…` : error ? '读取失败' : (keyword || onlyLag || onlyInternal || onlyEmpty) ? `没有符合筛选条件的 ${noun}。` : `没有可见的 ${noun}。`}
        columns={columns}/>
      <div className="db-kfk-table-foot" role="status" aria-label={`${noun}汇总`}>
        <strong>{total} 个 {noun}</strong>
        <span><em>有积压</em>{stats.ready ? hotRows : '…'}</span>
        {topics && <span><em>内部主题</em>{internalCount}</span>}
        <span className="tail"><span className="db-kfk-pill">Kafka · {connection.name || connection.id}</span></span>
      </div>
      {next && <div style={{ padding: '0 14px 10px' }}><button type="button" className="db-text-button" disabled={busy} onClick={() => void load(next)}>{busy ? '正在读取…' : '加载更多'}</button></div>}
    </div>
  </div>
}