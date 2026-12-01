import React, { useEffect, useMemo, useRef, useState } from 'react'
import type { ExplorerNode, ExplorerPage } from '../../shared/explorer.ts'
import type { Connection, WorkspaceBridge } from '../../shared/workbench.ts'
import { DbTable } from '../workspace/parts/layout/db-table.tsx'
import { ResourceStatus } from '../workspace/parts/feedback/resource-status.tsx'
import { kafkaHealthTone, kafkaStateTone } from './group-summary.ts'
import { kafkaInternalTopic } from './describe.ts'
import { useKafkaCatalogStats } from './catalog-stats.ts'

type Mode = 'topics' | 'groups'

/**
 * 分类列表页：左树点分类（Topics / 消费组）后占满右侧，替代原来的空白引导。
 * 与左树的分工：左树做定位（窄、只放名称与一行摘要），列表页做浏览与比较（全宽、可搜索、列更全）。
 * 单击只选中，双击才进详情——避免误触把列表顶掉。
 */
export function KafkaCatalogList({ bridge, connection, mode, refreshToken = 0, active = true, onOpen, selectedRef }: {
  bridge: WorkspaceBridge
  connection: Connection
  mode: Mode
  refreshToken?: number
  active?: boolean
  onOpen(node: ExplorerNode): void
  /** 与左树选中态同步：从左树点进来的对象在列表里高亮 */
  selectedRef?: string
}): React.ReactElement {
  const [nodes, setNodes] = useState<ExplorerNode[]>([])
  const [next, setNext] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [warning, setWarning] = useState('')
  const [filter, setFilter] = useState('')
  const [statsRetry, setStatsRetry] = useState(0)
  const [picked, setPicked] = useState<string>()
  /** 当前 nodes 属于哪个分类：切分类的瞬间不能拿上一类的行去填新表头。 */
  const [dataMode, setDataMode] = useState<Mode>()
  // 消费组 / Topic 的积压都来自同一份目录统计（catalog-stats 会话缓存，与左树共用）
  const stats = useKafkaCatalogStats(bridge, connection, refreshToken, true, statsRetry)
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
  const visible = useMemo(() => keyword
    ? nodes.filter(node => node.title.toLowerCase().includes(keyword))
    : nodes, [nodes, keyword])
  // 数据属于当前分类才渲染：单实例下切换分类不会先闪过上一类的行
  const rowsNow = dataMode === mode ? visible : []
  const total = dataMode === mode ? nodes.length : 0
  const topics = mode === 'topics'
  const counter = `${rowsNow.length}/${total} 个${topics ? ' Topic' : '组'}${next ? '+' : ''}`
  const open = (node: ExplorerNode) => { setPicked(node.ref); onOpen(node) }
  // 两种分类共用同一张表、同一套列槽位（名称 40% / 状态 14% / 数量 14% / 数量 14% / 积压 18%），
  // 切分类只是换数据：列边界、行高、表头位置都不动。
  const lagCell = (stat?: { lag: string | null; partial?: boolean }) => {
    if (!stat) return <span className="db-muted">{stats.busy ? '…' : '-'}</span>
    if (stat.lag == null) return <span className="db-muted">-</span>
    const value = `${stat.lag}${stat.partial ? '+' : ''}`
    return stat.lag !== '0' && stat.lag !== ''
      ? <span className="db-kafka-lag-chip">{value}</span>
      : <span className="db-kafka-lag-zero">{value}</span>
  }
  const columns = topics ? [
    { key: 'title', title: 'Topic', width: '40%', render: (node: ExplorerNode) => <span>{node.title}{kafkaInternalTopic(node.title) && <span className="db-kafka-catalog-tag">系统</span>}</span> },
    { key: 'health', title: '健康', width: '14%', render: (node: ExplorerNode) => <ResourceStatus tone={kafkaHealthTone(node.metadata?.health)}>{String(node.metadata?.health ?? '未知')}</ResourceStatus> },
    { key: 'partitions', title: '分区', width: '14%', align: 'right' as const, render: (node: ExplorerNode) => <span className="db-num">{String(node.metadata?.partitionCount ?? '-')}</span> },
    { key: 'replication', title: '副本', width: '14%', align: 'right' as const, render: (node: ExplorerNode) => <span className="db-num">{String(node.metadata?.replicationFactor ?? '-')}</span> },
    // 积压 = 该 Topic 上所有关联消费组的分区 Lag 之和；数据不完整时带 +（已知下限）
    { key: 'lag', title: <span title="该 Topic 上所有关联消费组的积压合计；数据不完整时带 +，表示已知下限。">积压</span>, width: '18%', align: 'right' as const, render: (node: ExplorerNode) => lagCell(stats.topics[node.title]) },
  ] : [
    { key: 'title', title: '消费组', width: '40%', render: (node: ExplorerNode) => <span>{node.title}</span> },
    { key: 'state', title: '状态', width: '14%', render: (node: ExplorerNode) => <ResourceStatus tone={kafkaStateTone(node.metadata?.state)}>{String(node.metadata?.state ?? '未知')}</ResourceStatus> },
    { key: 'members', title: <span title="活跃成员数 · 总成员数；活跃 = 在线且当前持有分区。">成员</span>, width: '14%', align: 'right' as const, render: (node: ExplorerNode) => {
      const stat = stats.groups[node.title]
      const listed = Number(node.metadata?.members)
      const members = stat?.members ?? (Number.isFinite(listed) ? listed : null)
      return <span className="db-num">{members != null ? `${stat?.active ?? '-'}·${members}` : (stats.busy ? '…' : '-')}</span>
    } },
    { key: 'topics', title: <span title="该组消费的 Topic 数量。">Topic 数</span>, width: '14%', align: 'right' as const, render: (node: ExplorerNode) => {
      const stat = stats.groups[node.title]
      return <span className="db-num">{stat ? String(stat.topics) : (stats.busy ? '…' : '-')}</span>
    } },
    { key: 'lag', title: <span title="该组在全部 Topic 上的积压合计；数据不完整时带 +。">积压</span>, width: '18%', align: 'right' as const, render: (node: ExplorerNode) => lagCell(stats.groups[node.title]) },
  ]
  const noun = topics ? 'Topic' : '消费组'

  return <div className="db-kafka-panel db-kafka-catalog-list">
    <div className="db-kafka-filter-bar">
      <input aria-label={`筛选 ${noun} 列表`} placeholder={`筛选 ${noun}（回车在服务端搜索）`}
        value={filter} onChange={event => setFilter(event.target.value)}
        onKeyDown={event => {
          if (event.key !== 'Enter') return
          event.preventDefault()
          // 回车把词交给服务端，同时清掉本地过滤，避免两个条件叠在一起
          const term = event.currentTarget.value
          setFilter(''); setNodes([]); setNext(undefined)
          void load(undefined, term)
        }}/>
      {/* 计数固定宽度：文案从「个 Topic」换成「个组」时不会推着搜索框改宽 */}
      <span className="db-muted db-kafka-list-count">{counter}</span>
      <button type="button" className="db-text-button" disabled={busy} onClick={() => { setStatsRetry(value => value + 1); void load(undefined, filter) }}>{busy ? '刷新中…' : '刷新'}</button>
    </div>
    {warning && <p className="db-warning-note">{warning}</p>}
    {error && <p className="db-error" role="alert">{error}</p>}
    <div style={{ minHeight: 360 }}>
      <DbTable fixed rows={rowsNow} rowKey={node => node.ref} activeKey={selectedRef || picked}
        onRowClick={node => setPicked(node.ref)} onRowDoubleClick={open}
        empty={busy && !rowsNow.length ? `正在读取 ${noun}…` : error ? '读取失败' : keyword ? `没有匹配的 ${noun}。` : `没有可见的 ${noun}。`}
        columns={columns}/>
    </div>
    {next && <button type="button" className="db-text-button" disabled={busy} onClick={() => void load(next)}>{busy ? '正在读取…' : '加载更多'}</button>}
  </div>
}

