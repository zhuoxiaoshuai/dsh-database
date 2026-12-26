import React, { useEffect, useRef, useState } from 'react'
import { Copy, GitCompare, MoreHorizontal, PenLine, Pencil, Plus, RefreshCw, Search, Terminal, Trash2, X } from 'lucide-react'
import type { Connection, WorkspaceBridge } from '../../shared/workbench.ts'
import { IconButton } from '../workspace/parts/controls/button.tsx'
import { SearchField } from '../workspace/parts/controls/search-field.tsx'
import { EmptyState } from '../workspace/parts/feedback/empty-state.tsx'
import { copyText } from '../workspace/parts/feedback/clipboard.ts'
import { KnowledgeTidyReview } from '../workspace/knowledge/knowledge-tidy.tsx'
import { KnowledgeListShell } from '../workspace/knowledge/knowledge-list-shell.tsx'
import { useKnowledgeTidy } from '../workspace/knowledge/use-knowledge-tidy.ts'
import { absoluteTime, relativeTime } from '../workspace/knowledge/knowledge-time.ts'
import { KNOWLEDGE_SORT_KEYS, KNOWLEDGE_SORT_LABEL, type KnowledgeSortKey } from '../workspace/knowledge/knowledge-sort.ts'
import { DialogFrame } from '../workspace/parts/overlay/dialog-frame.tsx'
import { ObjectListShell } from '../workspace/parts/layout/object-list-shell.tsx'
import { connectionTypeTag } from '../workspace/shell/connection-meta.ts'
import { TreeMenu, TreeMenuSeparator } from '../workspace/tree/tree-menu.tsx'
import type { MenuAnchor } from '../workspace/parts/overlay/floating-surface.tsx'
import type { TemplateEntry } from './knowledge-dialogs.tsx'
import { bumpKnowledge, useKnowledgeRevision } from '../workspace/knowledge/knowledge-revision.ts'
import { queryContextText, queryStatusChip, queryTablesText, sqlPreviewLines } from './query-list-view.ts'
import { InlineRenameInput } from '../workspace/parts/controls/inline-rename.tsx'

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

type Status = 'loading' | 'ready' | 'error'

function errText(caught: unknown): string {
  return caught instanceof Error && caught.message ? caught.message : '读取查询失败'
}

function statusClass(tone: 'normal' | 'merged' | 'warn', label: string): string {
  if (tone === 'merged') return ' is-merged'
  if (tone === 'normal') return ' is-normal'
  return label === '未归属' ? ' is-unassigned' : ' is-ambiguous'
}

/**
 * 「查询」列表页：左树点分组即打开。列表只负责发现与轻量操作，
 * 打开后仍是普通 SQL 页签；搜索/排序/刷新都在本页完成。
 * 版式（2026-12-17 设计稿）：统一两行页头 + 列头表格 + 340px 详情栏（窄屏抽屉）。
 */
export function QueriesPage({ bridge, connection, active, schema, onOpen, onNew, onRename, onSimilar, onArchive, onInsert }: {
  bridge: WorkspaceBridge
  connection: Connection
  active: boolean
  /** 列表只看这个库；查询只挂在库下，不存在连接级列表。 */
  schema: string
  onOpen(id: string): void
  onNew(): void
  onRename(row: QuerySummary, title: string): Promise<void>
  onSimilar(row: QuerySummary): void
  onArchive(row: QuerySummary): void
  onInsert(row: QuerySummary): void
}): React.ReactElement {
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<KnowledgeSortKey>('updated')
  const [rows, setRows] = useState<QuerySummary[]>([])
  const [status, setStatus] = useState<Status>('loading')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [selectedId, setSelectedId] = useState<string>()
  const [editingId, setEditingId] = useState<string>()
  const [menu, setMenu] = useState<(MenuAnchor & { row: QuerySummary })>()
  const [showUnassigned, setShowUnassigned] = useState(false)
  const [tick, setTick] = useState(0)
  const [narrow, setNarrow] = useState(false)
  const [preview, setPreview] = useState<{ id: string; sql?: string; loading?: boolean; error?: string }>()
  const seq = useRef(0)
  const pageRef = useRef<HTMLDivElement>(null)
  const sqlCache = useRef(new Map<string, string>())
  const revision = useKnowledgeRevision(connection.id)
  const reload = () => setTick(value => value + 1)
  const tidy = useKnowledgeTidy(bridge, connection, active, 'template', () => { reload(); bumpKnowledge(connection.id) })
  const tidyChange = tidy.changes.find(change => change.id === tidy.selectedId)
  const dialectTag = connectionTypeTag(connection).code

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
      void bridge.templates!('knowledge-template-search', { query, dialect: connection.dialect, connectionId: connection.id }).then(raw => {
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

  // 详情栏 / 抽屉按列表自身宽度切换（不按视口）：< 760px 用右侧抽屉 + 遮罩。
  useEffect(() => {
    const node = pageRef.current
    if (!node || typeof ResizeObserver === 'undefined') return
    const sync = () => setNarrow(node.clientWidth < 760)
    sync()
    const observer = new ResizeObserver(sync)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  const unassigned = rows.filter(row => !row.schema)
  const scoped = rows.filter(row => row.schema === schema)
  const shown = [...scoped, ...(showUnassigned ? unassigned : [])].sort((left, right) => {
    if (sort === 'title') return left.title.localeCompare(right.title)
    if (sort === 'version') return right.version - left.version
    return (right.updatedAt || '').localeCompare(left.updatedAt || '')
  })
  const selected = selectedId ? shown.find(row => row.id === selectedId) : undefined

  // 搜索/筛选把当前选中条目藏掉时收起详情，避免清空搜索后又冒出来。
  useEffect(() => {
    setSelectedId(current => current && shown.some(row => row.id === current) ? current : undefined)
  }, [query, rows, showUnassigned, sort])

  useEffect(() => {
    if (!selectedId) return
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') setSelectedId(undefined) }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [selectedId])

  useEffect(() => {
    if (!selected) { setPreview(undefined); return }
    const cached = sqlCache.current.get(selected.id)
    if (cached !== undefined) { setPreview({ id: selected.id, sql: cached }); return }
    if (!bridge.templates) { setPreview({ id: selected.id, error: '当前工作台不支持查询操作。' }); return }
    let cancelled = false
    setPreview({ id: selected.id, loading: true })
    void bridge.templates('knowledge-template-get', { id: selected.id, connectionId: connection.id }).then(raw => {
      if (cancelled) return
      const sql = (raw as TemplateEntry).originalSql || ''
      sqlCache.current.set(selected.id, sql)
      setPreview({ id: selected.id, sql })
    }).catch(caught => {
      if (cancelled) return
      setPreview({ id: selected.id, error: errText(caught) })
    })
    return () => { cancelled = true }
  }, [selectedId, bridge, connection.id])

  const copySql = async (row: QuerySummary) => {
    if (!bridge.templates) return
    try {
      const raw = await bridge.templates('knowledge-template-get', { id: row.id, connectionId: connection.id }) as TemplateEntry
      const sql = raw.originalSql || ''
      sqlCache.current.set(row.id, sql)
      setNotice(await copyText(sql) ? '已复制 SQL' : '复制失败，请选中文字复制')
    } catch (caught) {
      setNotice(errText(caught))
    }
  }
  const copyTitle = async (row: QuerySummary) => {
    setNotice(await copyText(row.title) ? '已复制标题' : '复制失败，请选中文字复制')
  }
  const startRename = (row: QuerySummary) => {
    setMenu(undefined)
    setSelectedId(row.id)
    setNotice('')
    setEditingId(row.id)
  }
  const commitRename = async (row: QuerySummary, title: string): Promise<boolean> => {
    setNotice('')
    try {
      await onRename(row, title)
      setEditingId(undefined)
      return true
    } catch (caught) {
      setNotice(errText(caught))
      return false
    }
  }

  const detailChip = (row: QuerySummary) => {
    const chip = queryStatusChip(row)
    return <span className={`db-queries-status${statusClass(chip.tone, chip.label)}`} title={chip.label === '未归属' ? '保存时未记录所属库；再次保存会归入当前库' : undefined}>{chip.label}</span>
  }
  const tagCell = (row: QuerySummary) => {
    const chip = queryStatusChip(row)
    if (chip.tone !== 'normal') return detailChip(row)
    const tags = row.tags || []
    if (!tags.length) return <span className="db-queries-dash">—</span>
    return <span className="db-queries-tags">
      {tags.slice(0, 2).map((tag, index) => <span className="db-queries-tag" key={`${tag}-${index}`}>{tag}</span>)}
      {tags.length > 2 && <span className="db-queries-tag is-more" title={tags.join('、')}>+{tags.length - 2}</span>}
    </span>
  }

  return <div className={`db-queries-page${narrow ? ' is-narrow' : ''}`} ref={pageRef}>
    <ObjectListShell
      twoRow
      title="查询"
      summary={schema}
      count={shown.length}
      primaryAction={{ id: 'new', label: '新建查询', priority: 'primary', icon: <Plus size={14} strokeWidth={1.8} aria-hidden="true" />, onClick: onNew }}
      tools={<>
        <SearchField label="搜索查询" value={query} onChange={setQuery} placeholder="搜索标题、表或标签" clearLabel="清空搜索" />
        {!!unassigned.length && <button type="button" className={`db-text-button db-queries-unassigned${showUnassigned ? ' is-on' : ''}`} aria-pressed={showUnassigned}
          title="历史查询保存时未记录所属库；再次保存会归入当前库"
          onClick={() => setShowUnassigned(value => !value)}>{showUnassigned ? '隐藏未归属' : `未归属 ${unassigned.length}`}</button>}
      </>}
      headerActions={<>
        <select className="db-queries-sort" aria-label="排序查询" value={sort} onChange={event => setSort(event.target.value as KnowledgeSortKey)}>
          {KNOWLEDGE_SORT_KEYS.map(key => <option key={key} value={key}>{KNOWLEDGE_SORT_LABEL[key]}</option>)}
        </select>
        <IconButton label="刷新查询列表" title="刷新" disabled={status === 'loading'} onClick={reload}><RefreshCw size={15} strokeWidth={1.7} className={status === 'loading' ? 'db-spin' : undefined} aria-hidden="true" /></IconButton>
      </>}>
      <KnowledgeListShell tidy={tidy} showTidyPicks>
        {notice && <p className="db-info-note" role="status">{notice}</p>}
        <div className="db-queries-split">
          <div className="db-queries-pane">
            {status === 'error'
              ? <div className="db-queries-state" role="alert">
                <span className="db-queries-state-icon" aria-hidden="true"><Terminal size={18} strokeWidth={1.6} /></span>
                <b>查询列表读取失败</b>
                <p>{error}</p>
                <button type="button" className="db-btn db-queries-state-action" onClick={reload}>重试</button>
              </div>
              : status === 'loading'
                ? <div className="db-queries-skeleton" role="status" aria-label="正在加载查询">
                  {[0, 1, 2].map(index => <div className="db-queries-skeleton-row" key={index} aria-hidden="true">
                    <i className="is-title" /><i className="is-meta" />
                  </div>)}
                </div>
                : !shown.length
                  ? query
                    ? <div className="db-queries-state">
                      <span className="db-queries-state-icon" aria-hidden="true"><Search size={18} strokeWidth={1.6} /></span>
                      <b>没有匹配「{query}」的查询</b>
                      <p>换个关键词，或清除搜索后再看。</p>
                      <button type="button" className="db-text-button db-queries-state-action" onClick={() => setQuery('')}>清除搜索</button>
                    </div>
                    : <div className="db-queries-state">
                      <span className="db-queries-state-icon" aria-hidden="true"><PenLine size={18} strokeWidth={1.6} /></span>
                      <b>这个库还没有查询</b>
                      <p>执行 SQL 后保存为查询，就能在这里统一管理。</p>
                      <button type="button" className="db-primary db-queries-new" onClick={onNew}><Plus size={14} strokeWidth={1.8} aria-hidden="true" />新建查询</button>
                    </div>
                  : <div className="db-grid-scroll db-queries-table-scroll">
                    <table className="db-grid db-object-list db-queries-table" aria-label="查询列表">
                      <colgroup>
                        <col className="db-queries-col-title" />
                        <col className="db-queries-col-version" />
                        <col className="db-queries-col-tables" />
                        <col className="db-queries-col-tags" />
                        <col className="db-queries-col-context" />
                        <col className="db-queries-col-updated" />
                        <col className="db-queries-col-actions" />
                      </colgroup>
                      <thead><tr>
                        <th>标题</th>
                        <th>版本</th>
                        <th>关联表</th>
                        <th>标签</th>
                        <th>上下文</th>
                        <th>更新时间</th>
                        <th aria-label="操作" />
                      </tr></thead>
                      <tbody>
                        {shown.map(row => {
                          const tablesText = queryTablesText(row.features?.tables)
                          const context = queryContextText(row, schema, dialectTag)
                          return <tr key={row.id} className={selectedId === row.id ? 'is-active' : ''}
                            tabIndex={0}
                            onClick={() => setSelectedId(row.id)}
                            onDoubleClick={() => onOpen(row.id)}
                            onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); onOpen(row.id) } }}
                            onContextMenu={event => { event.preventDefault(); setMenu({ element: event.currentTarget, x: event.clientX, y: event.clientY, row }) }}>
                            <td>{editingId === row.id
                              ? <InlineRenameInput initialValue={row.title || '未命名查询'} ariaLabel="重命名查询" maxLength={40}
                                onCommit={title => commitRename(row, title)} onCancel={() => setEditingId(undefined)} />
                              : <span className="db-queries-title-cell" title={row.title}
                                onDoubleClick={event => { event.preventDefault(); event.stopPropagation(); startRename(row) }}>{row.title || '未命名查询'}</span>}</td>
                            <td><span className="db-queries-version">v{row.version}</span></td>
                            <td><span className="db-queries-table-cell" title={tablesText || undefined}>{tablesText || '—'}</span></td>
                            <td>{tagCell(row)}</td>
                            <td><span className="db-queries-context-cell" title={context}>{context}</span></td>
                            <td title={absoluteTime(row.updatedAt)}>{relativeTime(row.updatedAt)}</td>
                            <td className="db-queries-actions-cell">
                              <IconButton label={`${row.title || '未命名查询'} 更多操作`} title="更多" aria-haspopup="menu"
                                onClick={event => { event.stopPropagation(); setMenu({ element: event.currentTarget, row }) }}><MoreHorizontal size={15} strokeWidth={1.7} aria-hidden="true" /></IconButton>
                            </td>
                          </tr>
                        })}
                      </tbody>
                    </table>
                  </div>}
          </div>
          {(!narrow || selected) && <>
            {narrow && selected && <div className="db-queries-scrim" aria-hidden="true" onClick={() => setSelectedId(undefined)} />}
            <aside className="db-queries-detail" aria-label="查询详情">
              <div className="db-queries-detail-head db-object-detail-head">
                <span>查询详情</span>
                {selected && <IconButton label="关闭详情" onClick={() => setSelectedId(undefined)}><X size={14} strokeWidth={1.8} aria-hidden="true" /></IconButton>}
              </div>
              {selected
                ? <>
                  <div className="db-queries-detail-body db-object-detail-body">
                    <div className="db-queries-detail-titleblock db-object-detail-titleblock">
                      <h2 className="db-queries-detail-title db-object-detail-title">{selected.title || '未命名查询'}</h2>
                      <div className="db-queries-detail-flags db-object-detail-flags">
                        <span className="db-queries-version">v{selected.version}</span>
                        <span className="db-queries-tag">{dialectTag}</span>
                      </div>
                    </div>
                    {selected.summary && <section className="db-queries-detail-section db-object-detail-section">
                      <h3 className="db-object-detail-label">简介</h3>
                      <p>{selected.summary}</p>
                    </section>}
                    <dl className="db-queries-detail-kv db-object-detail-kv">
                      <div><dt>关联表</dt><dd>{queryTablesText(selected.features?.tables) || '—'}</dd></div>
                      <div><dt>标签</dt><dd>{(selected.tags || []).length ? (selected.tags || []).map(tag => <span className="db-queries-tag" key={tag}>{tag}</span>) : '—'}</dd></div>
                      <div><dt>上下文</dt><dd>{queryContextText(selected, schema, dialectTag)}</dd></div>
                      <div><dt>最近更新</dt><dd>{absoluteTime(selected.updatedAt)}</dd></div>
                    </dl>
                    <section className="db-queries-detail-section db-object-detail-section">
                      <div className="db-queries-detail-sql-head">
                        <h3 className="db-object-detail-label">SQL 预览</h3>
                        <IconButton label="复制 SQL" onClick={() => void copySql(selected)}><Copy size={13} strokeWidth={1.7} aria-hidden="true" /></IconButton>
                      </div>
                      {preview?.id === selected.id
                        ? preview.error
                          ? <p className="db-queries-detail-sql-note db-error">{preview.error}</p>
                          : preview.loading
                            ? <p className="db-queries-detail-sql-note">读取中…</p>
                            : <pre className="db-queries-detail-code">{sqlPreviewLines(preview.sql).join('\n')}</pre>
                        : <p className="db-queries-detail-sql-note">读取中…</p>}
                    </section>
                  </div>
                  <div className="db-queries-detail-foot db-object-detail-foot">
                    <button type="button" className="db-primary db-queries-detail-open db-object-detail-open" onClick={() => onOpen(selected.id)}><PenLine size={13} strokeWidth={1.7} aria-hidden="true" />打开查询</button>
                    <IconButton label="复制 SQL" title="复制 SQL" onClick={() => void copySql(selected)}><Copy size={14} strokeWidth={1.7} aria-hidden="true" /></IconButton>
                    <IconButton label={`${selected.title || '未命名查询'} 更多操作`} title="更多" aria-haspopup="menu"
                      onClick={event => setMenu({ element: event.currentTarget, row: selected })}><MoreHorizontal size={15} strokeWidth={1.7} aria-hidden="true" /></IconButton>
                  </div>
                </>
                : <div className="db-queries-detail-body db-object-detail-body is-empty">
                  <EmptyState>选择一条查询查看详情。</EmptyState>
                </div>}
            </aside>
          </>}
        </div>
      </KnowledgeListShell>
      {menu && <TreeMenu anchor={menu} label={`${menu.row.title || '未命名查询'} 操作`} close={() => setMenu(undefined)}>
        <button type="button" role="menuitem" onClick={() => { setMenu(undefined); onOpen(menu.row.id) }}><PenLine size={14} />打开查询</button>
        <button type="button" role="menuitem" onClick={() => { setMenu(undefined); onInsert(menu.row) }}><Terminal size={14} />插入到当前 SQL 页签</button>
        <button type="button" role="menuitem" onClick={() => { setMenu(undefined); onSimilar(menu.row) }}><GitCompare size={14} />查看相似…</button>
        <TreeMenuSeparator />
        <button type="button" role="menuitem" onClick={() => startRename(menu.row)}><Pencil size={14} />重命名</button>
        <TreeMenuSeparator />
        <button type="button" role="menuitem" onClick={() => { setMenu(undefined); void copyTitle(menu.row) }}><Copy size={14} />复制标题</button>
        <button type="button" role="menuitem" onClick={() => { setMenu(undefined); void copySql(menu.row) }}><Copy size={14} />复制 SQL</button>
        <TreeMenuSeparator />
        <button type="button" role="menuitem" className="db-stop" onClick={() => { setMenu(undefined); onArchive(menu.row) }}><Trash2 size={14} />删除…</button>
      </TreeMenu>}
      {tidyChange && <DialogFrame title="待审批变更" close={() => tidy.select('')} size="wide" busy={tidy.busy}
        footer={<button type="button" className="db-sql-toolbar-btn" disabled={tidy.busy} onClick={() => tidy.select('')}>关闭</button>}>
        <KnowledgeTidyReview change={tidyChange} busy={tidy.busy} onApprove={() => tidy.approve(tidyChange.id)} onReject={() => tidy.reject(tidyChange.id)} />
      </DialogFrame>}
    </ObjectListShell>
  </div>
}