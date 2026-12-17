import React, { useEffect, useRef, useState } from 'react'
import { Copy, GitCompare, MoreHorizontal, PenLine, Plus, Search, Terminal, Trash2, X } from 'lucide-react'
import type { Connection, WorkspaceBridge } from '../../shared/workbench.ts'
import { IconButton } from '../workspace/parts/controls/button.tsx'
import { SearchField } from '../workspace/parts/controls/search-field.tsx'
import { copyText } from '../workspace/parts/feedback/clipboard.ts'
import { KnowledgeTidyReview } from '../workspace/knowledge/knowledge-tidy.tsx'
import { KnowledgeListShell } from '../workspace/knowledge/knowledge-list-shell.tsx'
import { useKnowledgeTidy } from '../workspace/knowledge/use-knowledge-tidy.ts'
import { absoluteTime, relativeTime } from '../workspace/knowledge/knowledge-time.ts'
import { KNOWLEDGE_SORT_KEYS, KNOWLEDGE_SORT_LABEL, type KnowledgeSortKey } from '../workspace/knowledge/knowledge-sort.ts'
import { DialogFrame } from '../workspace/parts/overlay/dialog-frame.tsx'
import { ObjectListShell, type ObjectListShellTab } from '../workspace/parts/layout/object-list-shell.tsx'
import { connectionTypeTag } from '../workspace/shell/connection-meta.ts'
import { TreeMenu } from '../workspace/tree/tree-menu.tsx'
import type { MenuAnchor } from '../workspace/parts/overlay/floating-surface.tsx'
import type { TemplateEntry } from './knowledge-dialogs.tsx'
import { bumpKnowledge, useKnowledgeRevision } from './knowledge-revision.ts'
import { queryStatusChip, queryTablesText, sqlPreviewLines } from './query-list-view.ts'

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
 * 版式（2026-12-17 设计稿）：两行头部 + 两行条目 + 点开详情栏（窄屏抽屉）。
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
  const [sort, setSort] = useState<KnowledgeSortKey>('updated')
  const [rows, setRows] = useState<QuerySummary[]>([])
  const [status, setStatus] = useState<Status>('loading')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [selectedId, setSelectedId] = useState<string>()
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

  const detailChip = (row: QuerySummary) => {
    const chip = queryStatusChip(row)
    return <span className={`db-queries-status${statusClass(chip.tone, chip.label)}`} title={chip.label === '未归属' ? '保存时未记录所属库；再次保存会归入当前库' : undefined}>{chip.label}</span>
  }

  return <div className={`db-queries-page${narrow ? ' is-narrow' : ''}`} ref={pageRef}>
    <ObjectListShell
      title="查询"
      summary={`${schema} · ${dialectTag}`}
      count={shown.length}
      tabs={tabs}
      activeTab={activeTab ?? 'queries'}
      onTab={onTab}
      filters={<select className="db-queries-sort" aria-label="排序查询" value={sort} onChange={event => setSort(event.target.value as KnowledgeSortKey)}>
        {KNOWLEDGE_SORT_KEYS.map(key => <option key={key} value={key}>{KNOWLEDGE_SORT_LABEL[key]}</option>)}
      </select>}
      tools={<>
        <SearchField label="搜索查询" value={query} onChange={setQuery} placeholder="搜索标题、表或标签" clearLabel="清空搜索" />
        {!!unassigned.length && <button type="button" className={`db-text-button db-queries-unassigned${showUnassigned ? ' is-on' : ''}`} aria-pressed={showUnassigned}
          title="历史查询保存时未记录所属库；再次保存会归入当前库"
          onClick={() => setShowUnassigned(value => !value)}>{showUnassigned ? '隐藏未归属' : `未归属 ${unassigned.length}`}</button>}
      </>}
      actions={[
        { id: 'refresh', label: '刷新', onClick: reload },
        { id: 'new', label: '新建查询', priority: 'primary', icon: <Plus size={14} strokeWidth={1.8} aria-hidden="true" />, onClick: onNew },
      ]}>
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
                    <i className="is-icon" /><span className="db-queries-skeleton-lines"><i className="is-title" /><i className="is-meta" /></span>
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
                  : <ul className="db-queries-list" aria-label="查询列表">
                    {shown.map(row => {
                      const chip = queryStatusChip(row)
                      const tables = row.features?.tables || []
                      const tablesText = queryTablesText(tables)
                      const tags = row.tags || []
                      return <li key={row.id} className={`db-queries-row${selectedId === row.id ? ' is-selected' : ''}`}
                        onContextMenu={event => { event.preventDefault(); setMenu({ element: event.currentTarget, x: event.clientX, y: event.clientY, row }) }}>
                        <button type="button" className="db-queries-row-main"
                          onClick={() => setSelectedId(row.id)}
                          onDoubleClick={() => onOpen(row.id)}
                          onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); onOpen(row.id) } }}>
                          <span className="db-queries-icon" aria-hidden="true"><PenLine size={14} strokeWidth={1.7} /></span>
                          <span className="db-queries-main">
                            <span className="db-queries-line">
                              <span className="db-queries-title" title={row.title}>
                                <span>{row.title || '未命名查询'}</span>
                                <span className="db-queries-version">v{row.version}</span>
                              </span>
                              {chip.tone !== 'normal' && detailChip(row)}
                            </span>
                            <span className="db-queries-meta">
                              <span className="db-queries-table" title={tablesText || undefined}>{tablesText || '—'}</span>
                              {tags.slice(0, 2).map((tag, index) => <span className="db-queries-tag" key={`${tag}-${index}`}>{tag}</span>)}
                              {tags.length > 2 && <span className="db-queries-tag is-more" title={tags.join('、')}>+{tags.length - 2}</span>}
                            </span>
                          </span>
                          <span className="db-queries-time" title={absoluteTime(row.updatedAt)}>{relativeTime(row.updatedAt)}</span>
                        </button>
                        <IconButton className="db-queries-more" label={`${row.title || '未命名查询'} 更多操作`} aria-haspopup="menu"
                          onClick={event => setMenu({ element: event.currentTarget, row })}><MoreHorizontal size={15} strokeWidth={1.7} aria-hidden="true" /></IconButton>
                      </li>
                    })}
                  </ul>}
          </div>
          {selected && <>
            {narrow && <div className="db-queries-scrim" aria-hidden="true" onClick={() => setSelectedId(undefined)} />}
            <aside className="db-queries-detail" aria-label="查询详情">
              <div className="db-queries-detail-head">
                <span>查询详情</span>
                <IconButton label="关闭详情" onClick={() => setSelectedId(undefined)}><X size={14} strokeWidth={1.8} aria-hidden="true" /></IconButton>
              </div>
              <div className="db-queries-detail-body">
                <div className="db-queries-detail-titleblock">
                  <h2 className="db-queries-detail-title">{selected.title || '未命名查询'}</h2>
                  <div className="db-queries-detail-flags">
                    <span className="db-queries-version">v{selected.version}</span>
                    {detailChip(selected)}
                    <span className="db-queries-detail-updated" title={absoluteTime(selected.updatedAt)}>更新于 {relativeTime(selected.updatedAt)}</span>
                  </div>
                </div>
                <section className="db-queries-detail-section">
                  <h3>简介</h3>
                  <p className={selected.summary ? undefined : 'is-empty'}>{selected.summary || '暂无简介'}</p>
                </section>
                <dl className="db-queries-detail-kv">
                  <div><dt>归属</dt><dd>{selected.schema ? `${selected.schema} · ${dialectTag}` : '未归属'}</dd></div>
                  <div><dt>涉及表</dt><dd>{queryTablesText(selected.features?.tables) || '—'}</dd></div>
                  <div><dt>标签</dt><dd>{(selected.tags || []).length ? (selected.tags || []).map(tag => <span className="db-queries-tag" key={tag}>{tag}</span>) : '—'}</dd></div>
                  <div><dt>更新时间</dt><dd>{absoluteTime(selected.updatedAt)}</dd></div>
                </dl>
                <section className="db-queries-detail-section">
                  <div className="db-queries-detail-sql-head">
                    <h3>SQL 预览</h3>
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
              <div className="db-queries-detail-foot">
                <button type="button" className="db-primary db-queries-detail-open" onClick={() => onOpen(selected.id)}><PenLine size={13} strokeWidth={1.7} aria-hidden="true" />打开查询</button>
                <button type="button" className="db-btn db-queries-detail-insert" onClick={() => onInsert(selected)}><Terminal size={13} strokeWidth={1.7} aria-hidden="true" />插入 SQL</button>
                <IconButton label={`${selected.title || '未命名查询'} 更多操作`} aria-haspopup="menu"
                  onClick={event => setMenu({ element: event.currentTarget, row: selected })}><MoreHorizontal size={15} strokeWidth={1.7} aria-hidden="true" /></IconButton>
              </div>
            </aside>
          </>}
        </div>
      </KnowledgeListShell>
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