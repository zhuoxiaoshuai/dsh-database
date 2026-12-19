import React, { useEffect, useRef, useState } from 'react'
import type { KnowledgeItem } from '../../../shared/knowledge.ts'
import type { Connection, WorkspaceBridge } from '../../../shared/workbench.ts'
import { DbTable, type DbColumn } from '../parts/layout/db-table.tsx'
import { ObjectListShell } from '../parts/layout/object-list-shell.tsx'
import { ResourceActions, type ResourceAction } from '../parts/controls/resource-actions.tsx'
import { SearchField } from '../parts/controls/search-field.tsx'
import { ResourceError } from '../parts/feedback/resource-error.tsx'
import { copyText } from '../parts/feedback/clipboard.ts'
import { DialogFrame } from '../parts/overlay/dialog-frame.tsx'
import { KnowledgeListShell } from './knowledge-list-shell.tsx'
import { KnowledgeTidyReview } from './knowledge-tidy.tsx'
import { useKnowledgeTidy } from './use-knowledge-tidy.ts'
import { bumpKnowledge, useKnowledgeRevision } from './knowledge-revision.ts'
import { InlineRenameInput } from '../parts/controls/inline-rename.tsx'
import { useWorkbenchConfirm } from '../parts/overlay/confirm.tsx'
import { absoluteTime, relativeTime } from './knowledge-time.ts'
import { KNOWLEDGE_SORT_KEYS, KNOWLEDGE_SORT_LABEL, type KnowledgeSortKey } from './knowledge-sort.ts'

type Status = 'loading' | 'ready' | 'error'

function errText(caught: unknown): string {
  return caught instanceof Error && caught.message ? caught.message : '读取查询失败'
}

/** 命令源（Redis/Kafka）的「查询」列表：与 MySQL 查询页同构，发现与轻量操作留在列表，打开后进入命令台页签。 */
export function CommandQueriesPage({ bridge, connection, active, sourceName, onOpen, onNew }: {
  bridge: WorkspaceBridge
  connection: Connection
  active: boolean
  sourceName: string
  onOpen(text: string, item?: KnowledgeItem): void
  onNew(): void
}): React.ReactElement {
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<KnowledgeSortKey>('updated')
  const [rows, setRows] = useState<KnowledgeItem[]>([])
  const [status, setStatus] = useState<Status>('loading')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [selectedId, setSelectedId] = useState<string>()
  const [editingId, setEditingId] = useState<string>()
  const [tick, setTick] = useState(0)
  const revision = useKnowledgeRevision(connection.id)
  const archiveRunning = useRef(false)
  const seq = useRef(0)
  const { confirm, confirmation } = useWorkbenchConfirm()
  const reload = () => setTick(value => value + 1)
  const tidy = useKnowledgeTidy(bridge, connection, active, 'knowledge', reload)
  const tidyChange = tidy.changes.find(change => change.id === tidy.selectedId)

  useEffect(() => {
    if (!active) return
    const templates = bridge.templates
    if (!templates) {
      setStatus('error')
      setError('当前工作台不支持查询操作。')
      return
    }
    const id = ++seq.current
    const timer = window.setTimeout(() => {
      setStatus('loading')
      setError('')
      void templates('knowledge-search', { connectionId: connection.id, generation: connection.generation, query }).then(raw => {
        if (id !== seq.current) return
        setRows(((raw as { items?: KnowledgeItem[] }).items) || [])
        setStatus('ready')
      }).catch(caught => {
        if (id !== seq.current) return
        setStatus('error')
        setError(errText(caught))
      })
    }, query ? 300 : 0)
    return () => { window.clearTimeout(timer); seq.current++ }
  }, [active, bridge, connection.id, connection.generation, query, tick, revision])

  const shown = [...rows].sort((left, right) => {
    if (sort === 'title') return left.title.localeCompare(right.title)
    if (sort === 'version') return right.version - left.version
    return (right.updatedAt || '').localeCompare(left.updatedAt || '')
  })

  const copy = async (text: string, label: string) => {
    setNotice(await copyText(text) ? `已复制${label}` : '复制失败，请选中文字复制')
  }
  const startRename = (item: KnowledgeItem) => {
    setSelectedId(item.id)
    setNotice('')
    setEditingId(item.id)
  }
  const commitRename = async (item: KnowledgeItem, title: string): Promise<boolean> => {
    const templates = bridge.templates
    if (!templates) return false
    setNotice('')
    try {
      const updated = await templates('knowledge-rename', {
        connectionId: connection.id, generation: connection.generation, id: item.id, title,
      }) as KnowledgeItem
      setRows(previous => previous.map(row => row.id === item.id ? { ...row, ...updated } : row))
      setEditingId(undefined)
      bumpKnowledge(connection.id)
      return true
    } catch (caught) {
      setNotice(errText(caught))
      return false
    }
  }
  const requestArchive = async (item: KnowledgeItem) => {
    if (archiveRunning.current) return
    if (!await confirm({ title: '删除查询', body: `确定删除《${item.title || '未命名查询'}》？删除后不再出现在查询列表。`, confirmLabel: '删除', danger: true })) return
    const templates = bridge.templates
    if (!templates) return
    archiveRunning.current = true
    try {
      await templates('knowledge-archive', {
        connectionId: connection.id, generation: connection.generation, id: item.id, archiveGuard: item.archiveGuard,
      })
      reload()
      bumpKnowledge(connection.id)
    } catch (caught) {
      setNotice(errText(caught))
    } finally {
      archiveRunning.current = false
    }
  }
  const rowActions = (item: KnowledgeItem): ResourceAction[] => [
    { id: 'open', label: '打开查询', priority: 'overflow', onClick: () => onOpen(item.text, item) },
    { id: 'rename', label: '重命名', priority: 'overflow', onClick: () => startRename(item) },
    { id: 'copy-command', label: '复制命令', priority: 'overflow', onClick: () => void copy(item.text, '命令') },
    { id: 'copy-title', label: '复制标题', priority: 'overflow', onClick: () => void copy(item.title, '标题') },
    { id: 'archive', label: '删除…', priority: 'overflow', danger: true, onClick: () => void requestArchive(item) },
  ]

  const commandPreview = (text: string) => text.split(/\r?\n/).find(line => line.trim())?.trim() || '—'
  const columns: DbColumn<KnowledgeItem>[] = [
    {
      key: 'title', title: '标题', width: '30%',
      render: item => <span className="db-queries-title" title={item.title}>
        {editingId === item.id
          ? <InlineRenameInput initialValue={item.title || '未命名查询'} ariaLabel="重命名查询" maxLength={240}
            onCommit={title => commitRename(item, title)} onCancel={() => setEditingId(undefined)} />
          : <span onDoubleClick={event => { event.preventDefault(); event.stopPropagation(); startRename(item) }}>{item.title || '未命名查询'}</span>}
        <span className="db-queries-version">v{item.version}</span>
      </span>,
    },
    {
      key: 'command', title: '命令', width: '34%',
      render: item => <span className="db-similar-cell db-mono" title={item.text}>{commandPreview(item.text)}</span>,
    },
    {
      key: 'tags', title: '标签', width: '15%',
      render: item => {
        const tags = item.tags || []
        return <span className="db-similar-cell" title={tags.join('、') || undefined}>{tags.length ? `${tags.slice(0, 2).join('、')}${tags.length > 2 ? ` +${tags.length - 2}` : ''}` : '—'}</span>
      },
    },
    {
      key: 'updated', title: '更新', width: 108,
      render: item => <span className="db-similar-cell" title={absoluteTime(item.updatedAt)}>{relativeTime(item.updatedAt)}</span>,
    },
    {
      key: 'actions', title: '操作', width: 132, align: 'right',
      render: item => <div className="db-queries-actions">
        <button type="button" className="db-text-button" onClick={event => { event.stopPropagation(); onOpen(item.text, item) }}>打开</button>
        <ResourceActions items={rowActions(item)} label={`${item.title || '未命名查询'} 更多操作`} />
      </div>,
    },
  ]

  return <div className="db-queries-page">
    <ObjectListShell
      title="查询"
      summary={`${sourceName} · ${connection.name}`}
      count={shown.length}
      showBack={false}
      tools={<div className="db-queries-head db-queries-head-tools">
        <SearchField label="搜索查询" value={query} onChange={setQuery} placeholder="搜索标题、命令或标签" clearLabel="清空搜索" />
        <select className="db-queries-sort" aria-label="排序查询" value={sort} onChange={event => setSort(event.target.value as KnowledgeSortKey)}>
          {KNOWLEDGE_SORT_KEYS.map(key => <option key={key} value={key}>{KNOWLEDGE_SORT_LABEL[key]}</option>)}
        </select>
        <button type="button" className="db-sql-toolbar-btn db-primary" onClick={onNew}>新建查询</button>
        <button type="button" className="db-sql-toolbar-btn" onClick={reload}>刷新</button>
      </div>}>
      <KnowledgeListShell tidy={tidy} showTidyPicks>
        {notice && <p className="db-info-note" role="status">{notice}</p>}
        {status === 'error' && <ResourceError message={error} actions={<button type="button" className="db-text-button" onClick={reload}>重试</button>} />}
        <DbTable
          columns={columns}
          rows={shown}
          rowKey={item => item.id}
          loading={status === 'loading'}
          activeKey={selectedId}
          empty={query ? '没有匹配的查询。' : '这个连接还没有查询。'}
          onRowClick={item => setSelectedId(item.id)}
          onRowDoubleClick={item => onOpen(item.text, item)}
        />
      </KnowledgeListShell>
    </ObjectListShell>
    {tidyChange && <DialogFrame title="待审批变更" close={() => tidy.select('')} size="wide" busy={tidy.busy}
      footer={<button type="button" className="db-sql-toolbar-btn" disabled={tidy.busy} onClick={() => tidy.select('')}>关闭</button>}>
      <KnowledgeTidyReview change={tidyChange} busy={tidy.busy} onApprove={() => tidy.approve(tidyChange.id)} onReject={() => tidy.reject(tidyChange.id)} />
    </DialogFrame>}
    {confirmation}
  </div>
}
