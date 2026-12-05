import React, { useEffect, useRef, useState } from 'react'
import { Copy, GitCompare, PenLine, Plus, RefreshCw, Terminal, Trash2 } from 'lucide-react'
import type { Connection, WorkspaceBridge } from '../../shared/workbench.ts'
import { DbTable, type DbColumn } from '../workspace/parts/layout/db-table.tsx'
import { ResourceActions, type ResourceAction } from '../workspace/parts/controls/resource-actions.tsx'
import { SearchField } from '../workspace/parts/controls/search-field.tsx'
import { ResourceError } from '../workspace/parts/feedback/resource-error.tsx'
import { copyText } from '../workspace/parts/feedback/clipboard.ts'
import { KnowledgeTidyBanner, KnowledgeTidyReview } from '../workspace/knowledge/knowledge-tidy.tsx'
import { useKnowledgeTidy } from '../workspace/knowledge/use-knowledge-tidy.ts'
import { DialogFrame } from '../workspace/parts/overlay/dialog-frame.tsx'
import { ObjectListShell, type ObjectListShellTab } from '../workspace/parts/layout/object-list-shell.tsx'
import { TreeMenu } from '../workspace/tree/tree-menu.tsx'
import type { MenuAnchor } from '../workspace/parts/overlay/floating-surface.tsx'
import type { TemplateEntry } from './knowledge-dialogs.tsx'
import { bumpKnowledge, useKnowledgeRevision } from './knowledge-revision.ts'

/** 列表行所需的最小摘要；字段与宿主回执一致，不在前端拼装额外语义。 */
export type QuerySummary = {
  id: string
  title: string
  version: number
  updatedAt: string
  /** 保存时所在的库；历史条目可能缺失。 */
  schema?: string
  summary?: string
  tags?: string[]
  mergedFrom?: string[]
  lineageAmbiguous?: boolean
  features?: { tables?: string[] }
}

type SortKey = 'updated' | 'title' | 'version'
type Status = 'loading' | 'ready' | 'error'

const STATUS_LABEL: Record<SortKey, string> = { updated: '最近更新', title: '标题', version: '版本' }

/** 相对时间只用于扫读；悬停 title 给完整时间，避免列宽被长日期撑开。 */
function relativeTime(iso: string): string {
  const time = Date.parse(iso)
  if (!Number.isFinite(time)) return '—'
  const minutes = Math.max(0, Math.floor((Date.now() - time) / 60000))
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return `${minutes} 分钟前`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} 小时前`
  const days = Math.floor(hours / 24)
  if (days < 30) return `${days} 天前`
  return new Date(time).toLocaleDateString('zh-CN')
}

function absoluteTime(iso: string): string {
  const time = Date.parse(iso)
  return Number.isFinite(time) ? new Date(time).toLocaleString('zh-CN') : '—'
}

function errText(caught: unknown): string {
  return caught instanceof Error && caught.message ? caught.message : '读取查询失败'
}

function statusOf(row: QuerySummary): string {
  if (row.mergedFrom?.length) return '合并结果'
  if (row.lineageAmbiguous) return '血缘不明确'
  return '普通'
}

/**
 * 「查询」列表页：左树点分组即打开。列表只负责发现与轻量操作，
 * 打开后仍是普通 SQL 页签；搜索/排序/刷新都在本页完成。
 */
export function QueriesPage({ bridge, connection, active, schema, onOpen, onNew, onSimilar, onArchive, onInsert, tabs, activeTab, onTab }: {
  bridge: WorkspaceBridge
  connection: Connection
  active: boolean
  /** 列表只看这个库；查询只挂在库下，不存在连接级列表。 */
  schema: string
  onOpen(id: string): void
  onNew(): void
  onSimilar(row: QuerySummary): void
  onArchive(row: QuerySummary): void
  onInsert(row: QuerySummary): void
  /** 类型筛选（表/视图/查询）由对象页签统一提供。 */
  tabs?: readonly ObjectListShellTab[]
  activeTab?: string
  onTab?(id: string): void
}): React.ReactElement {
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<SortKey>('updated')
  const [rows, setRows] = useState<QuerySummary[]>([])
  const [status, setStatus] = useState<Status>('loading')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [selectedId, setSelectedId] = useState<string>()
  const [menu, setMenu] = useState<(MenuAnchor & { row: QuerySummary })>()
  const [showUnassigned, setShowUnassigned] = useState(false)
  const [tick, setTick] = useState(0)
  const seq = useRef(0)
  const revision = useKnowledgeRevision(connection.id)
  const reload = () => setTick(value => value + 1)
  const tidy = useKnowledgeTidy(bridge, connection, active, 'template', () => { reload(); bumpKnowledge(connection.id) })
  const tidyChange = tidy.changes.find(change => change.id === tidy.selectedId)

  useEffect(() => {
    if (!bridge.templates) {
      setStatus('error')
      setError('当前工作台不支持查询操作。')
      return
    }
    const id = ++seq.current
    const timer = window.setTimeout(() => {
      setStatus('loading')
      setError('')
      void bridge.templates!('template-search', { query, dialect: connection.dialect, connectionId: connection.id }).then(raw => {
        if (id !== seq.current) return
        setRows((raw as { items?: QuerySummary[] }).items || [])
        setStatus('ready')
      }).catch(caught => {
        if (id !== seq.current) return
        setStatus('error')
        setError(errText(caught))
      })
    }, query ? 300 : 0)
    return () => window.clearTimeout(timer)
  }, [bridge, connection.id, connection.dialect, query, tick, revision])

  const unassigned = rows.filter(row => !row.schema)
  const scoped = rows.filter(row => row.schema === schema)
  const shown = [...scoped, ...(showUnassigned ? unassigned : [])].sort((left, right) => {
    if (sort === 'title') return left.title.localeCompare(right.title)
    if (sort === 'version') return right.version - left.version
    return (right.updatedAt || '').localeCompare(left.updatedAt || '')
  })

  const copySql = async (row: QuerySummary) => {
    if (!bridge.templates) return
    try {
      const raw = await bridge.templates('template-get', { id: row.id, connectionId: connection.id }) as TemplateEntry
      setNotice(await copyText(raw.originalSql || '') ? '已复制 SQL' : '复制失败，请选中文字复制')
    } catch (caught) {
      setNotice(errText(caught))
    }
  }
  const copyTitle = async (row: QuerySummary) => {
    setNotice(await copyText(row.title) ? '已复制标题' : '复制失败，请选中文字复制')
  }
  const rowActions = (row: QuerySummary): ResourceAction[] => [
    { id: 'open', label: '打开查询', priority: 'overflow', onClick: () => onOpen(row.id) },
    { id: 'insert', label: '插入到当前 SQL 页签', priority: 'overflow', onClick: () => onInsert(row) },
    { id: 'similar', label: '查看相似…', icon: <GitCompare size={14} />, priority: 'overflow', onClick: () => onSimilar(row) },
    { id: 'copy-title', label: '复制标题', icon: <Copy size={14} />, priority: 'overflow', onClick: () => void copyTitle(row) },
    { id: 'copy-sql', label: '复制 SQL', icon: <Copy size={14} />, priority: 'overflow', onClick: () => void copySql(row) },
    { id: 'archive', label: '删除…', icon: <Trash2 size={14} />, priority: 'overflow', danger: true, onClick: () => onArchive(row) },
  ]

  const columns: DbColumn<QuerySummary>[] = [
    {
      key: 'title', title: '标题', width: '30%',
      render: row => <span className="db-queries-title" title={row.title}>
        <PenLine size={13} className="db-tree-icon db-tree-icon-query" aria-hidden />
        <span>{row.title || '未命名查询'}</span>
        <span className="db-queries-version">v{row.version}</span>
      </span>,
    },
    {
      key: 'tables', title: '表', width: '16%', className: 'db-queries-col-tables',
      render: row => {
        const tables = row.features?.tables || []
        return <span className="db-similar-cell" title={tables.join('、') || undefined}>{tables.length ? `${tables.slice(0, 2).join('、')}${tables.length > 2 ? ` +${tables.length - 2}` : ''}` : '—'}</span>
      },
    },
    {
      key: 'tags', title: '标签', width: '15%', className: 'db-queries-col-tags',
      render: row => {
        const tags = row.tags || []
        return <span className="db-similar-cell" title={tags.join('、') || undefined}>{tags.length ? `${tags.slice(0, 2).join('、')}${tags.length > 2 ? ` +${tags.length - 2}` : ''}` : '—'}</span>
      },
    },
    { key: 'status', title: '状态', width: 92, render: row => row.schema
      ? <span className={`db-queries-status${row.mergedFrom?.length ? ' is-merged' : ''}`}>{statusOf(row)}</span>
      : <span className="db-queries-status is-unassigned" title="保存时未记录所属库；再次保存会归入当前库">未归属</span> },
    {
      key: 'updated', title: '更新', width: 108,
      render: row => <span className="db-similar-cell" title={absoluteTime(row.updatedAt)}>{relativeTime(row.updatedAt)}</span>,
    },
    {
      key: 'actions', title: '操作', width: 132, align: 'right', className: 'db-queries-col-actions',
      render: row => <div className="db-queries-actions">
        <button type="button" className="db-text-button" onClick={event => { event.stopPropagation(); onOpen(row.id) }}>打开</button>
        <ResourceActions items={rowActions(row)} label={`${row.title || '未命名查询'} 更多操作`} />
      </div>,
    },
  ]

  return <div className="db-queries-page">
    <ObjectListShell
      title="查询"
      summary={`${schema} · ${connection.dialect} · ${connection.name}`}
      count={shown.length}
      tabs={tabs}
      activeTab={activeTab}
      onTab={onTab}
      tools={<div className="db-queries-head db-queries-head-tools">
        <SearchField label="搜索查询" value={query} onChange={setQuery} placeholder="搜索标题、表或标签" clearLabel="清空搜索" />
        <select className="db-queries-sort" aria-label="排序查询" value={sort} onChange={event => setSort(event.target.value as SortKey)}>
          {(['updated', 'title', 'version'] as SortKey[]).map(key => <option key={key} value={key}>{STATUS_LABEL[key]}</option>)}
        </select>
        {!!unassigned.length && <button type="button" className="db-sql-toolbar-btn" aria-pressed={showUnassigned}
          title="历史查询保存时未记录所属库；再次保存会归入当前库"
          onClick={() => setShowUnassigned(value => !value)}>{showUnassigned ? '隐藏未归属' : `未归属 ${unassigned.length}`}</button>}
        <button type="button" className="db-sql-toolbar-btn db-primary" onClick={onNew}><Plus size={14} />新建查询</button>
        <button type="button" className="db-sql-toolbar-btn" onClick={reload}><RefreshCw size={14} />刷新</button>
      </div>}>
    <KnowledgeTidyBanner tidy={tidy} />
    {!!tidy.changes.length && <div className="db-catalog-tools db-queries-tidy-picks" aria-label="待审批变更">
      {tidy.changes.slice(0, 3).map(change => <button key={change.id} type="button" className="db-text-button" onClick={() => tidy.select(change.id)}>
        {change.kind === 'archive' ? '归档' : '更新'}「{change.before.title || '未命名查询'}」
      </button>)}
      {tidy.changes.length > 3 && <span className="db-muted">还有 {tidy.changes.length - 3} 条…</span>}
    </div>}
    {notice && <p className="db-info-note" role="status">{notice}</p>}
    {status === 'error' && <ResourceError message={error} actions={<button type="button" className="db-text-button" onClick={reload}>重试</button>} />}
    <DbTable
      columns={columns}
      rows={shown}
      rowKey={row => row.id}
      loading={status === 'loading'}
      activeKey={selectedId}
      empty={query ? '没有匹配的查询。' : '这个库还没有查询。'}
      onRowClick={row => setSelectedId(row.id)}
      onRowDoubleClick={row => onOpen(row.id)}
      onRowContextMenu={(row, _index, event) => setMenu({ element: event.currentTarget, x: event.clientX, y: event.clientY, row })}
    />
    {status === 'ready' && !shown.length && query && <div className="db-catalog-tools">
      <button type="button" className="db-text-button" onClick={() => setQuery('')}>清除搜索</button>
    </div>}
    {menu && <TreeMenu anchor={menu} label={`${menu.row.title || '未命名查询'} 操作`} close={() => setMenu(undefined)}>
      <button type="button" role="menuitem" onClick={() => { setMenu(undefined); onOpen(menu.row.id) }}><PenLine size={14} />打开查询</button>
      <button type="button" role="menuitem" onClick={() => { setMenu(undefined); onInsert(menu.row) }}><Terminal size={14} />插入到当前 SQL 页签</button>
      <button type="button" role="menuitem" onClick={() => { setMenu(undefined); onSimilar(menu.row) }}><GitCompare size={14} />查看相似…</button>
      <button type="button" role="menuitem" onClick={() => { setMenu(undefined); void copyTitle(menu.row) }}><Copy size={14} />复制标题</button>
      <button type="button" role="menuitem" onClick={() => { setMenu(undefined); void copySql(menu.row) }}><Copy size={14} />复制 SQL</button>
      <button type="button" role="menuitem" onClick={() => { setMenu(undefined); onArchive(menu.row) }}><Trash2 size={14} />删除…</button>
    </TreeMenu>}
    {tidyChange && <DialogFrame title="待审批变更" close={() => tidy.select('')} size="wide" busy={tidy.busy}
      footer={<button type="button" className="db-sql-toolbar-btn" disabled={tidy.busy} onClick={() => tidy.select('')}>关闭</button>}>
      <KnowledgeTidyReview change={tidyChange} busy={tidy.busy} onApprove={() => tidy.approve(tidyChange.id)} onReject={() => tidy.reject(tidyChange.id)} />
    </DialogFrame>}
    </ObjectListShell>
  </div>
}
