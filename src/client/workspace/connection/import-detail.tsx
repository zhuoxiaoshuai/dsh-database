import { useEffect, useMemo, useRef, useState } from 'react'
import { CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, LoaderCircle, Search } from 'lucide-react'
import { DialogFrame } from '../parts/overlay/dialog-frame.tsx'
import { Button, IconButton } from '../parts/controls/button.tsx'
import { SelectionCheckbox } from '../parts/controls/selection-checkbox.tsx'
import { checkState, toggleIds } from '../../selection-model.ts'
import { ResourceError } from '../parts/feedback/resource-error.tsx'
import { clientModules } from '../../data-sources/registry.ts'
import { environmentLabel, type Environment, type WorkspaceBridge } from '../../../shared/workbench.ts'
import type { NavicatChangeStatus, NavicatImportItem, NavicatQueryItem, NavicatScanResult } from '../../../shared/navicat.ts'
import { normalizeNavicatScan } from '../../../shared/navicat.ts'
import { formatClock } from '../../sql-file-import.ts'
import { CONNECTION_ENVIRONMENTS } from '../../../shared/connection-permission.ts'

export type ImportSource = 'navicat' | 'dbeaver'

const ENVIRONMENTS: readonly Environment[] = CONNECTION_ENVIRONMENTS
const STATUS_LABEL: Record<NavicatChangeStatus, string> = {
  new: '新增', updated: '更新', unchanged: '未变化', conflict: '冲突', invalid: '有问题',
}
const BADGE_TONE: Record<NavicatChangeStatus, string> = {
  new: 'accent', updated: 'info', conflict: 'warn', unchanged: 'muted', invalid: 'err',
}
type NavFilter = 'all' | 'ok' | 'conflict' | 'unchanged' | 'invalid'
const FILTERS: { value: NavFilter; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'ok', label: '可导入' },
  { value: 'conflict', label: '冲突' },
  { value: 'unchanged', label: '未变化' },
  { value: 'invalid', label: '有问题' },
]

const SOURCE_TEXT: Record<ImportSource, {
  title: string
  ariaLabel: string
  loading: string
  empty: string
  noMatch: string
  unsupported: string
  searchPlaceholder: string
  searchLabel: string
  filterLabel: string
  hasQueries: boolean
}> = {
  navicat: {
    title: '从 Navicat 导入',
    ariaLabel: '从 Navicat 导入数据库连接与查询',
    loading: '正在读取 Navicat 配置…',
    empty: '没有找到可导入的 Navicat 连接或查询。',
    noMatch: '没有匹配的 Navicat 连接或查询',
    unsupported: '当前版本不支持从 Navicat 导入。',
    searchPlaceholder: '搜索连接、主机、用户或 SQL',
    searchLabel: '搜索 Navicat 项',
    filterLabel: '筛选 Navicat 项',
    hasQueries: true,
  },
  dbeaver: {
    title: '从 DBeaver 导入',
    ariaLabel: '从 DBeaver 导入数据库连接',
    loading: '正在读取 DBeaver 配置…',
    empty: '没有找到可导入的 DBeaver 连接。',
    noMatch: '没有匹配的 DBeaver 连接',
    unsupported: '当前版本不支持从 DBeaver 导入。',
    searchPlaceholder: '搜索连接、主机或用户',
    searchLabel: '搜索 DBeaver 项',
    filterLabel: '筛选 DBeaver 项',
    hasQueries: false,
  },
}

type ImportOutcome = {
  created: string[]
  updated: string[]
  unchanged: number
  foldersCreated: number
  connectionSkipped: { name: string; message?: string }[]
  queries?: {
    imported: { name: string; connectionName: string; merged: boolean; version?: number }[]
    unchanged: number
    skipped: { name: string; connectionName: string; message: string }[]
  }
  appliedRows: { name: string; kind: '连接' | '查询'; meta: string }[]
  appliedCount: number
  summary: string
  env: string
  finishedAt: Date
}

type NavRow = {
  key: string
  kind: 'connection' | 'query'
  name: string
  groupPath: string
  meta: string
  detail: string
  status: NavicatChangeStatus
  sql: string
  connectionIndex?: number
  queryIndex?: number
  search: string
}

function shortEnv(value: Environment): string {
  return environmentLabel[value].split(' · ')[0]
}

function matchesFilter(status: NavicatChangeStatus, filter: NavFilter): boolean {
  if (filter === 'all') return true
  if (filter === 'ok') return status === 'new' || status === 'updated'
  return status === filter
}

function selectable(status: NavicatChangeStatus): boolean {
  return status === 'new' || status === 'updated'
}

function buildRows(items: NavicatImportItem[], queries: NavicatQueryItem[]): NavRow[] {
  const rows: NavRow[] = []
  const connectionGroup = new Map<string, string>()
  items.forEach((item, index) => {
    const dialectLabel = clientModules.get(item.dialect).connection.displayName
    const groupPath = item.groupPath || ''
    connectionGroup.set(`${item.dialect}\0${item.name}`, groupPath)
    const status = item.status ?? 'new'
    const meta = `${dialectLabel} · ${item.host || '（空）'}:${item.port} · ${item.username || '（空）'}`
    rows.push({
      key: `c:${index}`, kind: 'connection', name: item.name, groupPath, meta,
      detail: item.detail || '', status, sql: '', connectionIndex: index,
      search: [item.name, dialectLabel, item.dialect, item.host, item.username, item.database, item.detail].filter(Boolean).join(' ').toLowerCase(),
    })
  })
  queries.forEach((query, index) => {
    const dialectLabel = clientModules.get(query.dialect).connection.displayName
    const groupPath = connectionGroup.get(`${query.dialect}\0${query.connectionName}`) || ''
    const status = query.status ?? 'new'
    const meta = `查询 · ${query.connectionName}${query.schema ? ` / ${query.schema}` : ''}`
    rows.push({
      key: `q:${index}`, kind: 'query', name: query.name, groupPath, meta,
      detail: query.detail || '', status, sql: query.sql || '', queryIndex: index,
      search: [query.name, query.connectionName, query.schema, query.dialect, dialectLabel, query.detail, query.sql].filter(Boolean).join(' ').toLowerCase(),
    })
  })
  return rows
}

function defaultSelection(scan: NavicatScanResult, hasQueries: boolean): Set<string> {
  const rows = buildRows(scan.items, hasQueries ? scan.queries : [])
  return new Set(rows.flatMap(row => selectable(row.status) ? [row.key] : []))
}

function skipSummary(scan: NavicatScanResult): { text: string; title: string } | undefined {
  const parts: string[] = []
  const titles: string[] = []
  const unsupported = scan.skipped.filter(entry => entry.reason === 'unsupported')
  if (unsupported.length) {
    const counts = unsupported.reduce((sum, entry) => {
      const match = /(\d+)/.exec(entry.message)
      return sum + (match ? Number(match[1]) : 1)
    }, 0)
    parts.push(`不在扫描范围：${unsupported.map(entry => entry.name).join(' / ')} · ${counts} 条已跳过`)
    titles.push(...unsupported.map(entry => `${entry.name}：${entry.message}`))
  }
  const invalidConnections = scan.skipped.filter(entry => entry.reason !== 'unsupported')
  if (invalidConnections.length) {
    parts.push(`${invalidConnections.length} 条连接配置无效已跳过`)
    titles.push(...invalidConnections.map(entry => `${entry.name}：${entry.message}`))
  }
  if (scan.querySkipped.length) {
    parts.push(`${scan.querySkipped.length} 条查询已跳过`)
    titles.push(...scan.querySkipped.map(entry => `${entry.name}：${entry.message}`))
  }
  if (scan.removed.length) {
    parts.push(`${scan.removed.length} 条 Navicat 已移除（插件内保留）`)
    titles.push(...scan.removed.map(entry => `${entry.name}：${entry.detail}`))
  }
  return parts.length ? { text: parts.join(' · '), title: titles.join('\n') } : undefined
}

function dbeaverSkipSummary(scan: NavicatScanResult): { text: string; title: string } | undefined {
  if (!scan.skipped.length) return undefined
  return {
    text: `已跳过 ${scan.skipped.length} 项连接：${scan.skipped.map(entry => `${entry.name}（${entry.message}）`).join('；')}。`,
    title: scan.skipped.map(entry => `${entry.name}：${entry.message}`).join('\n'),
  }
}

const DBEAVER_FAILURE_PREFIX = '读取 DBeaver 配置失败：'
function dbeaverFailure(error: unknown): string {
  const raw = error instanceof Error ? error.message : ''
  const reason = (raw.split('\n')[0] || '未知错误。').trim().slice(0, 120 - DBEAVER_FAILURE_PREFIX.length)
  return `${DBEAVER_FAILURE_PREFIX}${reason}`
}

export function ImportDetailDialog({ source, bridge, initialScan, onScanned, onBack, onClose, onImported }: {
  source: ImportSource
  bridge: WorkspaceBridge
  initialScan?: NavicatScanResult
  onScanned?(result: NavicatScanResult): void
  onBack(): void
  onClose(): void
  onImported(): void
}) {
  const text = SOURCE_TEXT[source]
  const [scan, setScan] = useState<NavicatScanResult | undefined>(initialScan)
  const [selected, setSelected] = useState<Set<string>>(() => initialScan ? defaultSelection(initialScan, text.hasQueries) : new Set())
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<NavFilter>('all')
  const [environment, setEnvironment] = useState<Environment>('sit')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [outcome, setOutcome] = useState<ImportOutcome>()
  const alive = useRef(true)
  useEffect(() => () => { alive.current = false }, [])

  useEffect(() => {
    if (initialScan) return
    const run = async () => {
      const runScan = source === 'navicat' ? bridge.navicatScan : bridge.dbeaverScan
      if (!runScan) { setMessage(text.unsupported); return }
      try {
        const value = await runScan()
        const normalized = normalizeNavicatScan(value)
        onScanned?.(normalized)
        if (!alive.current) return
        setScan(normalized)
        setSelected(defaultSelection(normalized, text.hasQueries))
      } catch (error) {
        if (!alive.current) return
        setMessage(source === 'dbeaver' ? dbeaverFailure(error) : error instanceof Error ? error.message : '读取 Navicat 配置失败。')
      }
    }
    void run()
  }, [bridge, source])

  const items = scan?.items ?? []
  const queries = text.hasQueries ? scan?.queries ?? [] : []
  const rows = useMemo(() => buildRows(items, queries), [scan, text.hasQueries])
  const counts = useMemo(() => ({
    all: rows.length,
    ok: rows.filter(row => matchesFilter(row.status, 'ok')).length,
    conflict: rows.filter(row => row.status === 'conflict').length,
    unchanged: rows.filter(row => row.status === 'unchanged').length,
    invalid: rows.filter(row => row.status === 'invalid').length,
  }), [rows])
  const query = search.trim().toLowerCase()
  const visible = rows.filter(row => matchesFilter(row.status, filter) && (!query || row.search.includes(query)))
  const groups = useMemo(() => {
    const map = new Map<string, NavRow[]>()
    for (const row of visible) {
      const list = map.get(row.groupPath) ?? []
      list.push(row)
      map.set(row.groupPath, list)
    }
    return [...map.entries()]
      .map(([path, list]) => ({ path, label: path || '未分组', rows: list }))
      .sort((left, right) => (left.path === '' ? 1 : 0) - (right.path === '' ? 1 : 0) || left.path.localeCompare(right.path))
  }, [visible, query, filter])
  const skipped = scan ? (source === 'navicat' ? skipSummary(scan) : dbeaverSkipSummary(scan)) : undefined
  const visibleSelectable = visible.filter(row => selectable(row.status))
  const visibleSelectedCount = visibleSelectable.filter(row => selected.has(row.key)).length
  const visibleState = checkState(visibleSelectedCount, visibleSelectable.length)

  const toggle = (key: string, status: NavicatChangeStatus) => {
    if (busy || !selectable(status)) return
    setSelected(previous => {
      const next = new Set(previous)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }
  const toggleKeys = (keys: readonly string[], checked: boolean) => {
    if (busy || !keys.length) return
    setSelected(previous => toggleIds(previous, keys, checked))
  }
  const toggleExpand = (key: string) => {
    setExpanded(previous => {
      const next = new Set(previous)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }
  const clearSelection = () => setSelected(new Set())

  const submit = async () => {
    if (busy || !selected.size) return
    const chosenItems = items.filter((_, index) => selected.has(`c:${index}`))
    const chosenQueries = queries.filter((_, index) => selected.has(`q:${index}`))
    if (!chosenItems.length && !chosenQueries.length) return
    setBusy(true); setMessage('')
    try {
      const created: string[] = []
      const updated: string[] = []
      let unchanged = 0
      let foldersCreated = 0
      const connectionSkipped: { name: string; message?: string }[] = []
      if (chosenItems.length) {
        const sync = source === 'navicat' ? bridge.syncNavicat : bridge.syncDbeaver
        const legacyImport = source === 'navicat' ? bridge.importConnections : undefined
        if (!sync && !legacyImport) throw new Error(text.unsupported)
        const payload = (sync ? [...chosenItems, ...items.filter(item => item.status === 'unchanged')] : chosenItems)
          .map(item => ({ ...item, environment }))
        if (sync) {
          const reply = await sync(payload)
          created.push(...reply.created.map(row => row.name))
          updated.push(...reply.updated.map(row => row.name))
          unchanged += reply.unchanged
          foldersCreated += reply.foldersCreated ?? 0
          connectionSkipped.push(...reply.skipped.map(row => ({ name: row.name, message: row.message })))
        } else if (legacyImport) {
          const reply = await legacyImport(payload)
          created.push(...reply.created.map(row => row.name))
          unchanged += reply.skipped.filter(row => row.reason === 'duplicate').length
          connectionSkipped.push(...reply.skipped.filter(row => row.reason !== 'duplicate').map(row => ({ name: row.name, message: row.message })))
        }
      }
      const queryPayload = bridge.importQueries ? [...chosenQueries, ...queries.filter(entry => entry.status === 'unchanged')] : chosenQueries
      const queryResult = queryPayload.length && bridge.importQueries ? await bridge.importQueries(queryPayload) : undefined
      if (!alive.current) return

      const envLabel = shortEnv(environment)
      const appliedRows: ImportOutcome['appliedRows'] = []
      for (const item of chosenItems) {
        const skippedRow = connectionSkipped.find(row => row.name === item.name)
        if (skippedRow) appliedRows.push({ name: item.name, kind: '连接', meta: `未导入：${skippedRow.message || '已跳过'}` })
        else if (updated.includes(item.name)) appliedRows.push({ name: item.name, kind: '连接', meta: '更新' })
        else if (created.includes(item.name)) appliedRows.push({ name: item.name, kind: '连接', meta: `新建（环境 ${envLabel}）` })
        else appliedRows.push({ name: item.name, kind: '连接', meta: item.status === 'updated' ? '更新' : `新建（环境 ${envLabel}）` })
      }
      let queryNew = 0
      let queryUpdated = 0
      for (const entry of chosenQueries) {
        const skippedRow = queryResult?.skipped.find(row => row.name === entry.name && row.connectionName === entry.connectionName)
        if (skippedRow) { appliedRows.push({ name: entry.name, kind: '查询', meta: `未导入：${skippedRow.message || '已跳过'}` }); continue }
        if (entry.status === 'updated') {
          queryUpdated += 1
          appliedRows.push({ name: entry.name, kind: '查询', meta: '更新 · 新增版本' })
        } else {
          queryNew += 1
          appliedRows.push({ name: entry.name, kind: '查询', meta: '已导入' })
        }
      }
      const appliedCount = created.length + updated.length + (queryResult?.imported.length ?? 0)
      const summaryParts = [
        created.length ? `新建 ${created.length} 个连接` : '',
        updated.length ? `更新 ${updated.length} 个连接` : '',
        queryNew ? `导入 ${queryNew} 条查询` : '',
        queryUpdated ? `更新 ${queryUpdated} 条查询（新增版本）` : '',
      ].filter(Boolean)
      setOutcome({
        created, updated, unchanged, foldersCreated, connectionSkipped,
        queries: queryResult ? {
          imported: queryResult.imported.map(row => ({ name: row.name, connectionName: row.connectionName, merged: row.merged, version: row.version })),
          unchanged: queryResult.unchanged?.length ?? 0,
          skipped: queryResult.skipped,
        } : undefined,
        appliedRows, appliedCount,
        summary: summaryParts.join(' · ') || '没有可应用的变更。',
        env: envLabel,
        finishedAt: new Date(),
      })
      onImported()
    } catch (error) {
      if (alive.current) setMessage(error instanceof Error ? error.message : '导入失败。')
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  const header = outcome ? null : <div className="db-nav-toolbar">
    <label className="db-nav-search">
      <Search size={13} aria-hidden="true" />
      <input value={search} disabled={!scan || busy} placeholder={text.searchPlaceholder} aria-label={text.searchLabel} onChange={event => setSearch(event.target.value)} />
    </label>
    <div className="db-nav-chips" role="group" aria-label={text.filterLabel}>
      {FILTERS.map(entry => <button
        key={entry.value} type="button" className={`db-nav-chip${filter === entry.value ? ' is-on' : ''}`}
        aria-pressed={filter === entry.value} disabled={!scan || busy}
        onClick={() => setFilter(entry.value)}
      >{entry.label} {counts[entry.value]}</button>)}
      <span className="db-nav-grow" />
      <label className="db-nav-pick-all" title="全选可导入（仅当前筛选与搜索结果）">
        <SelectionCheckbox
          checked={visibleState === 'checked'}
          indeterminate={visibleState === 'mixed'}
          disabled={!scan || busy || !visibleSelectable.length}
          aria-label="全选可导入"
          onChange={checked => toggleKeys(visibleSelectable.map(row => row.key), checked)}
        />全选可导入
      </label>
      <button type="button" className="db-nav-link is-muted" disabled={!scan || busy || !selected.size} onClick={clearSelection}>清空</button>
    </div>
  </div>

  const envId = `db-${source}-env`
  const footer = outcome
    ? <>
        <span className="db-dialog-lead">完成于 {formatClock(outcome.finishedAt)}</span>
        <Button variant="primary" onClick={onClose}>完成</Button>
      </>
    : <>
        <span className="db-dialog-lead" />
        <label className="db-nav-env" htmlFor={envId}>新连接环境</label>
        <select id={envId} className="db-nav-env-select" value={environment} disabled={busy} aria-label="新连接环境" onChange={event => setEnvironment(event.target.value as Environment)}>
          {ENVIRONMENTS.map(value => <option key={value} value={value}>{shortEnv(value)}</option>)}
        </select>
        <Button disabled={busy} onClick={onClose}>取消</Button>
        <Button variant="primary" disabled={busy || !selected.size} onClick={() => void submit()}>
          {busy ? '导入中…' : `应用所选（${selected.size}）`}
        </Button>
      </>

  return <DialogFrame
    title={text.title}
    ariaLabel={text.ariaLabel}
    context="只读扫描"
    close={onClose}
    busy={busy}
    size="form"
    lead={outcome ? undefined : <IconButton label="返回选择导入来源" disabled={busy} onClick={onBack}><ChevronLeft size={14}/></IconButton>}
    footer={footer}
  >
    {!scan && !message && <p className="db-iop-note" role="status"><LoaderCircle size={13} className="db-spin" aria-hidden="true" />{text.loading}</p>}
    {message && <ResourceError message={message} />}
    {scan && !outcome && <>
      {header}
      <div className="db-iop-list is-scroll db-nav-list">
        {groups.length ? groups.map(group => {
          const groupSelectable = group.rows.filter(row => selectable(row.status))
          const groupState = checkState(groupSelectable.filter(row => selected.has(row.key)).length, groupSelectable.length)
          return <div key={group.path || 'root'} className="db-nav-group">
            <label className={`db-nav-group-head${groupSelectable.length ? ' is-selectable' : ''}`}>
              {groupSelectable.length > 0
                ? <SelectionCheckbox
                    checked={groupState === 'checked'}
                    indeterminate={groupState === 'mixed'}
                    disabled={busy}
                    aria-label={`选择分组 ${group.label} 中 ${groupSelectable.length} 个可导入项`}
                    onChange={checked => toggleKeys(groupSelectable.map(row => row.key), checked)}
                  />
                : <span className="db-nav-group-pick-empty" aria-hidden="true" />}
              <ChevronDown size={12} aria-hidden="true" />
              <span>{group.label}</span>
              <span className="db-nav-cnt">{group.rows.length} 项</span>
            </label>
            {group.rows.map(row => {
            const isOpen = expanded.has(row.key)
            const canExpand = row.kind === 'query' && !!row.sql
            const isSelected = selected.has(row.key)
            return <div key={row.key} className={`db-nav-item${isSelected ? ' is-sel' : ''}${selectable(row.status) ? '' : ' is-disabled'}`}>
              <label className="db-pick-hit db-nav-pick-hit">
                <SelectionCheckbox
                  checked={isSelected} disabled={busy || !selectable(row.status)}
                  aria-label={row.name} onChange={() => toggle(row.key, row.status)}
                />
              </label>
              {canExpand
                ? <button type="button" className="db-nav-expand" title={isOpen ? '收起 SQL 预览' : '展开只读 SQL 预览'} aria-label={isOpen ? '收起 SQL 预览' : '展开只读 SQL 预览'} aria-expanded={isOpen} onClick={() => toggleExpand(row.key)}>
                    {isOpen ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
                  </button>
                : <span className="db-nav-expand-spacer" aria-hidden="true" />}
              <div className="db-iop-item-main">
                <div className="db-nav-l1">
                  <span className="db-nav-name" title={row.name}>{row.name}</span>
                  <span className="db-iop-badge is-muted">{row.kind === 'query' ? '查询' : '连接'}</span>
                  <span className={`db-iop-badge is-${BADGE_TONE[row.status]}`}>{STATUS_LABEL[row.status]}</span>
                </div>
                <span className="db-nav-meta" title={row.meta}>{row.meta}</span>
                {row.detail && <span className={`db-nav-meta is-${row.status === 'invalid' ? 'err' : 'warn'}`}>{row.detail}</span>}
                {canExpand && isOpen && <pre className="db-nav-sql">{row.sql}</pre>}
              </div>
            </div>
          })}
            </div>
          }) : <div className="db-nav-empty">{rows.length ? text.noMatch : (scan.message || text.empty)}</div>}
      </div>
      {skipped && <p className={`db-nav-skipped${source === 'dbeaver' ? ' is-wrap' : ''}`} title={skipped.title}>{skipped.text}</p>}
    </>}
    {outcome && <>
      <div className="db-iop-run">
        <div className="db-iop-run-top">
          <CheckCircle2 size={14} className="is-ok" aria-hidden="true" />
          <span className="is-ok">已应用 {outcome.appliedCount} 项</span>
          <span className="db-iop-run-time">{outcome.env}</span>
        </div>
        <span className="db-iop-run-sub">{outcome.summary}</span>
      </div>
      {outcome.appliedRows.length > 0 && <div className="db-iop-list is-scroll db-nav-list">
        {outcome.appliedRows.map((row, index) => <div className="db-iop-item" key={`${row.kind}:${row.name}:${index}`}>
          <div className="db-iop-item-main">
            <div className="db-nav-l1">
              <span className="db-nav-name" title={row.name}>{row.name}</span>
              <span className="db-iop-badge is-muted">{row.kind}</span>
            </div>
            <span className="db-nav-meta">{row.meta}</span>
          </div>
        </div>)}
      </div>}
    </>}
  </DialogFrame>
}