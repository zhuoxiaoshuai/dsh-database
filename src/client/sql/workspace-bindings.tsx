import {copyText} from '../workspace/parts/feedback/clipboard.ts'
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ObjectWorkspace, objectWorkspaceMemoryKey, type ObjectSub } from '../object-workspace.tsx'
import { useForgetWorkspaceMemory } from '../workspace/parts/retained-workspace.tsx'
import { SqlWorkspaceTab } from '../sql-workspace-tab.tsx'
import { AiActivityBanner, AiExecutions } from '../ai-executions.tsx'
import { QueriesPage, type QuerySummary } from './queries-page.tsx'
import { KnowledgeArchiveDialog, KnowledgeMergeDialog, SimilarPanel, type SimilarHit, type TemplateEntry } from './knowledge-dialogs.tsx'
import { bumpKnowledge } from './knowledge-revision.ts'
import { ObjectHome } from '../object-home.tsx'
import { WorkspaceDetailDock } from '../workspace-detail-dock.tsx'
import { StructureForm } from '../structure-form.tsx'
import { useExecutionDocument } from '../workspace/source/use-execution-document.ts'
import { useDocumentResultBus } from '../ai-query-bus.ts'
import { type ObjectKind } from '../tree-pane-actions.ts'
import type { QueriesScope } from '../workspace/workspace-action.ts'
import type {} from '../tree-focus.ts'
import { refreshCatalogLayer } from '../schema/refresh.ts'
import { catalogSchemaName, coerceVisibleSchemas, composeTableSelect, pickDefaultSchema, type CatalogResult, type ConnectionWorkbench, type KnowledgeTabBinding, type SharedQuery } from '../../shared/workbench.ts'
import { dialectCapabilities } from '../../shared/dialect-capabilities.ts'
import { appendSqlText } from '../../shared/sql-text.ts'
import type {MenuAnchor} from '../workspace/parts/overlay/floating-surface.tsx'
import {TreeMenu, TreeMenuSeparator} from '../workspace/tree/tree-menu.tsx'
import {Columns3, BookMarked, Copy, KeyRound, RefreshCw, Table2, TableProperties, Terminal} from 'lucide-react'
import { NoticeToast } from '../workspace/parts/feedback/notice-toast.tsx'
import { isAbortError } from '../../shared/connection-errors.ts'
import type { NavigationConfig } from '../workspace/source/workspace-navigation.ts'
import type { StandardSourceBindings } from '../data-sources/types.ts'
import type { WorkspaceSourceContext } from '../workspace-sources.tsx'

/** 状态行第二组的数据来源：活动页签最近一次结果/错误摘要。 */
type ResultStatus = { rows?: number; elapsedMs?: number; failed?: boolean; message?: string }

type Tab = (
  | { id: string; kind: 'home' }
  | { id: string; kind: 'object'; schema: string; name: string; objectKind: ObjectKind; sub: ObjectSub }
  | { id: string; kind: 'sql'; name: string; sql: string; target?: { connectionId: string; schema: string }; savedExperience?: boolean; binding?: KnowledgeTabBinding; bindingConnectionId?: string; contentEpoch?: number }
  | { id: string; kind: 'ai' }
  | { id: string; kind: 'queries'; schema: string }
) & { dirty?: boolean; ownerConnectionId?: string }

/** 页签 id 必须带连接维度：工作台级页签条里多个连接的页签会同时存在。 */
const homeTabId = (connectionId: string) => `home:${connectionId}`
const aiTabId = (connectionId: string) => `ai:${connectionId}`

/** 工作区级知识弹窗：相似列表 / 合并 / 归档确认，三处入口共用同一份实现。 */
type KbDialog =
  | { kind: 'similar'; entryId: string; hits: SimilarHit[]; initiator?: string }
  | { kind: 'merge'; targetId: string; sourceId?: string; initiator?: string }
  | { kind: 'archive'; row: QuerySummary }

export function useSqlWorkspaceBindings({
  host, connection, sql: catalog, onWorkbench, navigation, openQuery, connections, hostFor, requestCloseTab, registerSaveHandle,
}: WorkspaceSourceContext): StandardSourceBindings {
  if (!catalog) throw new Error('SQL 工作台缺少目录控制器。')
  const {cache,actionsRef} = catalog
  if (!navigation) throw new Error('SQL 工作台缺少公共导航。')
  const initialSchema = connection.workbench?.schema || ''
  const [schemas, setSchemas] = useState<Record<string, unknown>[]>(() => cache.schemasSnapshot(connection) || [])
  const {schema,treeBusy,treeFocus,onSchema:setSchema,onTreeBusy:setTreeBusy,onTreeFocus:setTreeFocus}=catalog
  const tableSnapshot = cache.tablesSnapshot(connection, schema)
  const tableIdentity = JSON.stringify([connection.id,schema])
  const lastTables = useRef({identity:tableIdentity, snapshot:tableSnapshot})
  if (tableSnapshot || lastTables.current.identity !== tableIdentity) lastTables.current = {identity:tableIdentity,snapshot:tableSnapshot}
  const displayedTables = tableSnapshot ?? lastTables.current.snapshot
  // 统计层与名字层版本独立：名字先到先渲染，统计到达后再增量合并。
  const statsRevision = cache.statsRevision()
  const objects = useMemo(() => displayedTables?.map(item => {
    const stats = cache.statsSnapshot(connection, schema, item.name)
    return stats ? { ...item.record, ...stats } : item.record
  }) || [], [displayedTables, cache, connection.id, schema, statsRevision])
  const [folder, setFolder] = useState<ObjectKind>('table')
  /**
   * 工作区提示（用户 2026-11-15 裁决）：不再在页签条下方占一行，改为浮动通知。
   * error 常驻到手动关闭；info（已复制等）3 秒自动消失。
   */
  const [hint, setHint] = useState<{ text: string; tone: 'info' | 'error' }>()
  const showHint = (text: string, tone: 'info' | 'error' = 'error') => setHint(text.trim() ? { text, tone } : undefined)
  useEffect(() => {
    if (hint?.tone !== 'info') return
    const timer = window.setTimeout(() => setHint(undefined), 3000)
    return () => window.clearTimeout(timer)
  }, [hint])
  const [initialNavigation] = useState<NavigationConfig>(() => {
    const sql = (connection.workbench?.queryTabs || []).map(tab => ({ id: tab.id, kind: 'sql' as const, name: tab.name, sql: tab.sql, binding: tab.binding }))
    const rows: Tab[] = [{ id: homeTabId(connection.id), kind: 'home' }, ...sql]
    const restored = connection.workbench?.activeTabId
    const initialActive = restored && sql.some(tab => tab.id === restored) ? restored : homeTabId(connection.id)
    return { initialItems: rows, initialActive, fallback: homeTabId(connection.id) }
  })
  const tabs = navigation.tabs as Tab[]
  const { active, setActive, open: openTab, close: closeTab } = navigation
  const setTabs: React.Dispatch<React.SetStateAction<Tab[]>> = update => navigation.setTabs(previous => typeof update === 'function' ? update(previous as Tab[]) : update)
  // 合并发起页签：只在本次导航会话内有效。关闭确认由工作台统一处理。
  const mergeInitiator = useRef<string>()
  const forgetWorkspaceMemory = useForgetWorkspaceMemory()
  const onClose = (item: { id: string }) => {
    const closing = item as Tab
    if (closing.kind === 'object') forgetWorkspaceMemory(objectWorkspaceMemoryKey(closing.schema, closing.name))
    // 关闭的 SQL 页签不保留任何副本：持久化集合只认当前打开的页签，重开工作区时不会把它加回来。
  }
  const [menu, setMenu] = useState<MenuAnchor & {schema:string;name:string;objectKind:ObjectKind}>()
  const [sqlSeq, setSqlSeq] = useState((connection.workbench?.queryTabs?.length || 0) + 1)
  // 结果状态按页签存：状态行只读活动页签自己那一格，避免被其它（保留挂载的）页签覆盖。
  const [status, setStatus] = useState<Record<string, ResultStatus>>({})
  const collab = useExecutionDocument(host, connection)
  const collabQuery: SharedQuery = { sql: collab.text, schema: collab.document.context.schema || '', revision: collab.document.revision, controller: collab.document.controller, controllerReason: collab.document.controllerReason }
  const [kbDialog, setKbDialog] = useState<KbDialog>()
  const [archiveBusy, setArchiveBusy] = useState(false)
  const [structureDraft, setStructureDraft] = useState<{ table?: string; metadata?: CatalogResult; executionId?: string }>()
  const [schemaFilter, setSchemaFilter] = useState<string[]>(() => coerceVisibleSchemas(connection.workbench?.visibleSchemas))
  const [templateEpoch, setTemplateEpoch] = useState(0)
  const [highlight, setHighlight] = useState('')
  const [cacheTick, setCacheTick] = useState(0)
  const schemaSeen = useRef(schema)
  // 会话初始值取文档派生的执行目标；公共投影的 schema 与文档 context.schema 一致。
  const collabSchemaSeen = useRef(connection.workbench?.aiDocument?.context.schema)
  const treeSeq = useRef(0)
  const persistPatch = useRef<ConnectionWorkbench>()
  const onWorkbenchRef = useRef(onWorkbench)
  onWorkbenchRef.current = onWorkbench
  const queryBus = useDocumentResultBus({ bridge: host, connection, document: collab.document, unsaved: collab.unsaved })
  useEffect(() => cache.subscribe(() => setCacheTick(n => n + 1)), [cache])

  // 页签属于工作台，不属于连接：schema 是左树导航状态，页签的 exec 目标由自身的 target 决定。
  const workbenchPatch = (): ConnectionWorkbench => ({ schema })
  persistPatch.current = workbenchPatch()

  useLayoutEffect(()=>{setSchema(initialSchema);setTreeFocus(initialSchema?{kind:'schema',schema:initialSchema}:undefined)},[connection.id])

  useEffect(() => {
    const save = onWorkbenchRef.current
    const id = connection.id
    const timer = setTimeout(() => save?.(id, persistPatch.current || workbenchPatch()), 400)
    return () => clearTimeout(timer)
  }, [schema, tabs, active, connection.id])
  useEffect(() => {
    setSchemaFilter(coerceVisibleSchemas(connection.workbench?.visibleSchemas))
  }, [connection.id, connection.workbench?.visibleSchemas])
  useEffect(() => {
    const id = connection.id
    const save = onWorkbenchRef.current
    return () => {
      const patch = persistPatch.current
      if (patch) save?.(id, patch)
    }
  }, [connection.id])
  useEffect(() => {
    if (schemaSeen.current && schemaSeen.current !== schema) {
      setTreeFocus(current => (current && 'schema' in current && current.schema === schema)
        ? current
        : (schema ? { kind: 'schema', schema } : undefined))
    }
    schemaSeen.current = schema
  }, [schema])
  const restoreSchema = (name: string) => {
    if (!name) return
    setSchema(name)
    setTreeFocus({ kind: 'schema', schema: name })
  }
  useEffect(() => {
    if (active !== aiTabId(connection.id)) return
    const qs = collabQuery.schema?.trim()
    if (!qs || qs === collabSchemaSeen.current) return
    collabSchemaSeen.current = qs
    if (qs !== schema) restoreSchema(qs)
  }, [active, collabQuery.schema, schema, connection.id])

  const loadTree = async (nextSchema: string, refresh = false, signal?: AbortSignal) => {
    const seq = ++treeSeq.current
    const targetSchema = nextSchema || schema
    const storedSchemas = !refresh ? cache.schemasSnapshot(connection) : undefined
    if (!refresh && targetSchema && connection.live) {
      // 只有“完整读取成功”才算命中缓存；部分发布或失败状态下必须继续加载，否则会永远停在半截列表。
      const cached = cache.tablesStatus(connection, targetSchema)
      if (cached?.status === 'ready' && cached.value !== undefined && storedSchemas?.length) {
        setSchemas(storedSchemas)
        setTreeBusy(false)

        return
      }
    }
    if (!storedSchemas?.length) setTreeBusy(true)
    try {
      const items = storedSchemas?.length ? storedSchemas : await cache.loadSchemas(connection, { refresh, signal })
      if (seq !== treeSeq.current) return
      setSchemas(items)
      const picked = pickDefaultSchema({
        dialect: connection.dialect,
        schemas: items,
        savedSchema: nextSchema,
        database: connection.database,
        username: connection.settings?.username,
      })
      if (picked && picked !== schema && seq === treeSeq.current) setSchema(picked)
      if (!picked) return
      const names = items.map(row => catalogSchemaName(row)).filter(Boolean)
      if (!names.includes(picked) && !(dialectCapabilities(connection.dialect).namespaceCaseInsensitive && names.some(name => name.toLowerCase() === picked.toLowerCase()))) return
      await cache.loadTables(connection, picked, { refresh, signal })
    } catch (error) {
      if (isAbortError(error, signal) || seq !== treeSeq.current) return
      showHint(error instanceof Error ? error.message : '无法读取对象')
    } finally {
      if (seq === treeSeq.current) setTreeBusy(false)
    }
  }
  useEffect(() => {
    if (!connection.live) return
    const controller = new AbortController()
    void loadTree(schema, false, controller.signal)
    return () => controller.abort()
  }, [cache, connection.id, connection.generation, connection.live, schema])
  useEffect(() => {
    if (connection.health === 'offline' && !connection.live) return
    const listed = cache.schemasSnapshot(connection)
    if (listed) setSchemas(listed)

  }, [cache, cacheTick, connection.id, connection.generation, connection.live, connection.health, schema])

  const allSchemaNames = schemas.map(row => catalogSchemaName(row)).filter(Boolean)
  const sqlSchemaNames = schemaFilter.length
    ? [...schemaFilter].sort((a, b) => a.localeCompare(b))
    : allSchemaNames
  const showHome = (next: ObjectKind) => {
    setFolder(next)
    setActive(homeTabId(connection.id))
  }
  const showHomeFolder = (next: ObjectKind) => {
    showHome(next)
    if (schema) setTreeFocus({ kind: 'folder', schema, folder: next })
  }
  const syncListHighlight = (name: string, kind: ObjectKind) => {
    setHighlight(name)
    setFolder(kind)
  }
  const pickHighlight = (name: string, kind: ObjectKind) => {
    syncListHighlight(name, kind)
    if (schema) setTreeFocus({ kind: 'table', schema, table: name, objectKind: kind })
  }
  const openObject = (schemaName: string, name: string, objectKind: ObjectKind, sub: ObjectSub = 'data') => {
    const id = `object:${connection.id}:${schemaName}:${objectKind}:${name}`
    setTabs(old => old.some(tab => tab.id === id)
      ? old.map(tab => tab.id === id && tab.kind === 'object' ? { ...tab, sub } : tab)
      : [...old, { id, kind: 'object', schema: schemaName, name, objectKind, sub, ownerConnectionId: connection.id }])
    setActive(id); setHighlight(name); setMenu(undefined)
  }
  const objectTabLabel = (tab: Tab & { kind: 'object' }) => `${tab.schema}.${tab.name}`
  // 新建查询必须始终开新页签：关闭即从工作台布局移除，任何入口都不能把旧页签顶回来。
  // 有工作台入口时由它统一创建（页签带目标连接与库，跨连接混排）。
  const openSql = (sql = '') => {
    if (openQuery) { openQuery(schema, sql); return }
    const name = `SQL-${sqlSeq}`
    const id = `sql:${crypto.randomUUID()}`
    setSqlSeq(n => n + 1)
    setTabs(old => [...old, { id, kind: 'sql', name, sql, ownerConnectionId: connection.id, target: { connectionId: connection.id, schema } }])
    setActive(id)
  }
  // 同一条目并发打开时的占位：await 期间另一次打开必须并到同一个页签，
  // 否则旧写法「先 setTabs 去重、再 setActive(id)」在命中去重时会把 active 指到没入列的临时 id，得到空白页签。
  const openingEntries = useRef(new Set<string>())
  // 打开条目的查询页签：命中已有绑定则只聚焦，脏态不重载；否则按条目正文新建页签。
  const openKnowledgeTab = async (entryId: string) => {
    const hit = tabs.find(tab => tab.kind === 'sql' && tab.binding?.entryId === entryId)
    if (hit) { setActive(hit.id); return }
    // 已在打开中：由发起方插入并激活页签，这里再动 active 只会指向尚未入列的 id。
    if (openingEntries.current.has(entryId)) return
    if (!host.templates) return
    const id = `sql:${crypto.randomUUID()}`
    openingEntries.current.add(entryId)
    try {
      const raw = await host.templates('template-get', { id: entryId, connectionId: connection.id })
      const item = raw as TemplateEntry
      if (!item || !item.id) throw new Error('条目不存在')
      // id 由本次占位确定且唯一，open 不会再把它挡在列外；入列与激活在同一个动作里完成。
      openTab({ id, kind: 'sql', name: item.title, sql: item.originalSql || '', binding: { entryId: item.id, version: item.version, title: item.title }, ownerConnectionId: connection.id, bindingConnectionId: connection.id } as Tab)
    } catch (error) {
      showHint(error instanceof Error ? error.message : '无法打开条目')
    } finally {
      openingEntries.current.delete(entryId)
    }
  }
  // 旧「复制到当前查询」：写入最近一个 SQL 页签，不新开页签。
  const insertIntoSql = (text: string) => {
    const target = [...tabs].reverse().find((tab): tab is Tab & { kind: 'sql' } => tab.kind === 'sql')
    if (!target) { openSql(text); return }
    const merged = appendSqlText(target.sql, text)
    setTabs(old => old.map(tab => tab.id === target.id && tab.kind === 'sql' ? { ...tab, sql: merged, savedExperience: false, contentEpoch: (tab.contentEpoch || 0) + 1 } : tab))
    setActive(target.id)
  }
  // 本页签发起的合并：结果条目原地改绑，不重建编辑器。
  const rebindMerged = async (resultId: string) => {
    const initiator = mergeInitiator.current
    mergeInitiator.current = undefined
    if (!initiator || !host.templates) return
    try {
      const raw = await host.templates('template-get', { id: resultId, connectionId: connection.id })
      const item = raw as TemplateEntry
      if (!item || !item.id) throw new Error('合并结果不存在')
      setTabs(old => old.filter(tab => tab.id === initiator || !(tab.kind === 'sql' && tab.binding?.entryId === item.id)).map(tab => tab.id === initiator && tab.kind === 'sql'
        ? { ...tab, name: item.title, sql: item.originalSql || '', savedExperience: true, dirty: false,
          contentEpoch: (tab.contentEpoch || 0) + 1,
          binding: { entryId: item.id, version: item.version, title: item.title } }
        : tab))
    } catch (error) {
      showHint(error instanceof Error ? error.message : '合并结果无法读取')
    }
  }
  const openNamed = (tab: Tab) => {
    openTab(tab)
  }
  // 每个库一个查询列表页签；连接级不再有查询列表。
  const openQueriesTab = (scope: QueriesScope) => {
    openNamed({ id: `queries:${connection.id}:${scope.schema}`, kind: 'queries', schema: scope.schema, ownerConnectionId: connection.id } as Tab)
  }
  /** 写操作成功后的统一刷新：列表/树靠版本广播，绑定页签靠 epoch。知识库按连接隔离，刷目标连接。 */
  const refreshAfterWrite = (targetId = connection.id) => {
    setTemplateEpoch(n => n + 1)
    bumpKnowledge(targetId)
  }
  const openMergeDialog = (targetId: string, sourceId?: string, initiator?: string) => {
    mergeInitiator.current = initiator
    setKbDialog({ kind: 'merge', targetId, sourceId, initiator })
  }
  const openSimilarHits = (entryId: string, hits: SimilarHit[], initiator?: string) => setKbDialog({ kind: 'similar', entryId, hits, initiator })
  const openSimilarForEntry = async (entryId: string) => {
    if (!host.templates) { showHint('当前工作台不支持查询操作。'); return }
    try {
      const raw = await host.templates('template-get', { id: entryId, connectionId: connection.id }) as TemplateEntry
      if (!raw) throw new Error('条目不存在')
      const preview = await host.templates('template-preview', { sql: raw.originalSql || '', dialect: connection.dialect, connectionId: connection.id }) as { similar?: SimilarHit[] }
      const hits = (preview.similar || []).filter(hit => hit.id !== entryId)
      if (!hits.length) { showHint('没有相似条目。', 'info'); return }
      openSimilarHits(entryId, hits)
    } catch (error) {
      showHint(error instanceof Error ? error.message : '无法读取相似条目')
    }
  }
  const archiveRequest = async (id: string) => {
    if (!host.templates) throw new Error('当前工作台不支持查询操作。')
    const raw = await host.templates('template-get', { id, connectionId: connection.id }) as TemplateEntry
    if (!raw) throw new Error('条目不存在')
    return raw.archiveGuard
  }
  const runArchive = async (row: QuerySummary, orphan: boolean) => {
    if (!host.templates) return
    setArchiveBusy(true)
    try {
      const guard = await archiveRequest(row.id)
      await host.templates('template-archive', { id: row.id, connectionId: connection.id, archiveGuard: guard, ...(orphan ? { orphan: true } : {}) })
      setKbDialog(undefined)
      refreshAfterWrite()
    } catch (error) {
      showHint(error instanceof Error ? error.message : '归档失败')
    } finally {
      setArchiveBusy(false)
    }
  }
  const requestArchive = (row: QuerySummary) => {
    if (row.mergedFrom?.length) { setKbDialog({ kind: 'archive', row }); return }
    void runArchive(row, false)
  }
  const insertKnowledge = async (entryId: string) => {
    if (!host.templates) return
    try {
      const raw = await host.templates('template-get', { id: entryId, connectionId: connection.id }) as TemplateEntry
      insertIntoSql(raw.originalSql || '')
    } catch (error) {
      showHint(error instanceof Error ? error.message : '无法读取条目')
    }
  }
  const copyName = async (name: string) => {
    const copied = await copyText(name)
    showHint(copied ? '已复制' : '复制失败，请选中文字复制', copied ? 'info' : 'error')
  }
  const activateSchema = (name: string) => {
    setSchema(name)

  }

  actionsRef.current = {
    activateSchema,
    showHomeFolder,
    focusTree: next => setTreeFocus(next),
    highlight: syncListHighlight,
    openObject,
    openContextMenu: (event, schemaName, tableName, kind) => {
      activateSchema(schemaName)
      setMenu({element:event.currentTarget as HTMLElement,...(event.clientX||event.clientY?{x:event.clientX,y:event.clientY}:{}),schema:schemaName,name:tableName,objectKind:kind})
    },
    refresh: () => { void refreshCatalogLayer(cache, connection, schema ? { layer: 'database', schema } : { layer: 'connection' }).catch(() => {}) },
    openQueries: openQueriesTab,
    openNewQuery: () => openSql(),
    knowledge: (id, action) => {
      if (action === 'open') { void openKnowledgeTab(id); return }
      if (action === 'similar') { void openSimilarForEntry(id); return }
      if (action === 'insert') { void insertKnowledge(id); return }
      if (host.templates) {
        void host.templates('template-search', { query: '', dialect: connection.dialect, connectionId: connection.id }).then(raw => {
          const row = ((raw as { items?: QuerySummary[] }).items || []).find(item => item.id === id)
          if (!row) { showHint('条目不存在或已归档。'); return }
          requestArchive(row)
        }).catch(error => showHint(error instanceof Error ? error.message : '无法读取条目'))
      }
    },
  }

  const activeTab = tabs.find(tab => tab.id === active)
  const activeStatus: ResultStatus = (activeTab && status[activeTab.id]) || {}

  return { sourceName: dialectCapabilities(connection.dialect).displayName, pages: {
    ...initialNavigation, onClose, keepMounted: true,
    // 查询页签由工作台统一渲染，这里只画对象/查询列表/AI 等连接级页签。
    stripFilter: item => (item as Tab).kind !== 'sql',
    requestClose: id => requestCloseTab ? requestCloseTab(id) : void closeTab(id),
    describe: item => {
      const tab = item as Tab
      const label = tab.kind === 'sql' && tab.binding
        ? <span className="db-task-binding"><BookMarked size={13} className="db-task-icon" aria-hidden /><span className="db-task-title">{tab.name.length > 22 ? `${tab.name.slice(0, 21)}…` : tab.name}</span><span className="db-task-version">v{tab.binding.version}</span></span>
        : tab.kind === 'home' ? (folder === 'view' ? '视图' : '表') : tab.kind === 'object' ? objectTabLabel(tab) : tab.kind === 'sql' ? tab.name : tab.kind === 'ai' ? 'AI 查询'
          : `查询 · ${tab.schema}`
      return { id: tab.id, label, dirty: !!tab.dirty, closable: tab.kind !== 'home',
        title: tab.kind === 'sql'
          ? (tab.binding ? `查询《${tab.name}》 · v${tab.binding.version}${tab.dirty ? ' · 未保存' : ''}` : tab.name)
          : undefined }
    },
    taskActions: [
      {id:'query',label:'新建查询',disabled:!connection.live || !schema,onOpen:()=>openSql()},
      {id:'table',label:'表',onOpen:()=>showHomeFolder('table')},
      {id:'view',label:'视图',onOpen:()=>showHomeFolder('view')},
      {id:'ai',label:'AI 查询',onOpen:()=>openNamed({id: aiTabId(connection.id),kind:'ai', ownerConnectionId: connection.id} as Tab)},
    ],
    notice: <>
      {hint && <NoticeToast text={hint.text} tone={hint.tone} onClose={() => setHint(undefined)} />}
      <AiActivityBanner items={queryBus.items} onOpen={() => { openNamed({ id: aiTabId(connection.id), kind: 'ai', ownerConnectionId: connection.id } as Tab); }} />
</>,
    // 工作区级右栏 dock：只有 SQL / AI / 查询页签出现；表、视图、表数据页签返回 null，沿用各自既有布局。
    // 右栏明细的数据源是本连接目录：页签目标是别的连接时宁可不显示，也不能显示错对象的表信息。
    side: containerWidth => <WorkspaceDetailDock connection={connection} cache={cache} schema={activeTab?.kind === 'sql' && activeTab.target?.schema ? activeTab.target.schema : schema} treeFocus={treeFocus} objects={objects} highlight={highlight} containerWidth={containerWidth} hidden={(activeTab?.kind === 'sql' && !!activeTab.target && activeTab.target.connectionId !== connection.id) || !(activeTab?.kind === 'sql' || activeTab?.kind === 'ai' || activeTab?.kind === 'queries')}/>,
    content: (item, isActive) => {
      const tab = item as Tab
      // 查询页签的目标可能与左侧连接不同：优先用页签自己的连接与库，缺省才回落到工作区。
      const target = 'target' in tab ? tab.target : undefined
      const targetConnection = (target && connections?.find(row => row.id === target.connectionId)) || connection
      const targetHost = (target && hostFor?.(target.connectionId)) || host
      const targetSchema = target?.schema || (targetConnection.id === connection.id ? schema : '')
      const targetSchemas = targetConnection.id === connection.id
        ? sqlSchemaNames
        : (() => {
            // 目标连接不是当前连接：用它的目录缓存，并按它自己的可见库过滤，不能套用当前连接的过滤。
            const names = (cache.schemasSnapshot(targetConnection) || []).map(row => catalogSchemaName(row)).filter(Boolean)
            const visible = coerceVisibleSchemas(targetConnection.workbench?.visibleSchemas)
            return visible.length ? names.filter(name => visible.includes(name)) : names
          })()
      return <>{tab.kind === 'home' && <ObjectHome schema={schema} folder={folder} objects={objects} historical={!tableSnapshot && !!displayedTables} busy={treeBusy} highlight={highlight} connection={connection} cache={cache} treeFocus={treeFocus} onHighlight={pickHighlight} onOpen={(name, kind) => { if (connection.live && tableSnapshot) openObject(schema, name, kind) }} onHint={text => showHint(text, 'info')} />}
        {tab.kind === 'object' && <ObjectWorkspace bridge={host} connection={connection} schema={tab.schema} table={tab.name} isView={tab.objectKind === 'view'} sub={tab.sub} cache={cache} active={isActive} onSub={sub => setTabs(old => old.map(item => item.id === tab.id && item.kind === 'object' ? { ...item, sub } : item))} onStatus={next => setStatus(old => ({ ...old, [tab.id]: next }))} onDirty={value => setTabs(old => old.map(item => item.id === tab.id && item.kind === 'object' && !!item.dirty !== value ? { ...item, dirty: value } : item))} navigationId={tab.id} />}
        {tab.kind === 'sql' && <SqlWorkspaceTab key={tab.id} bridge={targetHost} connection={targetConnection} schema={targetSchema} schemas={targetSchemas} cache={cache} initialSql={tab.sql} tabId={tab.id} tabName={tab.name} savedExperience={tab.savedExperience} binding={tab.binding} contentEpoch={tab.contentEpoch} templateReloadKey={templateEpoch} active={isActive} onStatus={next => setStatus(old => ({ ...old, [tab.id]: next }))} onSql={sql => setTabs(old => old.map(item => item.id === tab.id && item.kind === 'sql' ? { ...item, sql, savedExperience: item.sql === sql ? item.savedExperience : false } : item))} onSavedExperience={() => { refreshAfterWrite(targetConnection.id); setTabs(old => old.map(item => item.id === tab.id && item.kind === 'sql' ? { ...item, savedExperience: true } : item)) }} onBound={receipt => { refreshAfterWrite(targetConnection.id); setTabs(old => old.map(item => item.id === tab.id && item.kind === 'sql' ? { ...item, savedExperience: true, binding: { entryId: receipt.entryId, version: receipt.version, title: receipt.title }, bindingConnectionId: targetConnection.id } : item)) }} onTitle={title => setTabs(old => old.map(item => item.id === tab.id && item.kind === 'sql' ? { ...item, name: title } : item))} onDirty={value => setTabs(old => old.map(item => item.id === tab.id && item.kind === 'sql' && !!item.dirty !== value ? { ...item, dirty: value } : item))} onSaveHandle={handler => registerSaveHandle?.(tab.id, handler)} onCloseTab={() => requestCloseTab ? requestCloseTab(tab.id) : closeTab(tab.id)} onCompareMerge={(id, similarId) => openMergeDialog(id, similarId, tab.id)} onOpenSimilar={id => void openKnowledgeTab(id)} onSimilar={(entryId, hits) => openSimilarHits(entryId, hits, tab.id)} onSchemaChange={next => setTabs(old => old.map(row => row.id === tab.id && row.kind === 'sql' ? { ...row, target: { connectionId: row.target?.connectionId || connection.id, schema: next } } : row))} connections={connections} onConnectionChange={next => setTabs(old => old.map(row => row.id === tab.id && row.kind === 'sql' ? { ...row, ownerConnectionId: next, target: { connectionId: next, schema: '' } } : row))} />}
        {tab.kind === 'ai' && <AiExecutions hidden={!isActive} bridge={host} connection={connection} schema={schema} schemas={sqlSchemaNames} cache={cache} documentController={collab} templateReloadKey={templateEpoch} onOpenTemplates={id => { if(!id) return; refreshAfterWrite(); void openKnowledgeTab(id) }} onRestoreSchema={restoreSchema} items={queryBus.items} stale={queryBus.stale} display={queryBus.display} onRun={async text => { const reply = await collab.run(text); queryBus.accept(reply); return reply }} error={queryBus.error} onVerifyOriginal={record => { if (record.schema) restoreSchema(record.schema); openSql() }} onWriteSql={(sql, schemaName) => {
          const nextSchema = schemaName?.trim() || collab.document.context.schema || ''
          collab.edit(sql, { schema: nextSchema })
        }} />}
        {tab.kind === 'queries' && <QueriesPage bridge={host} connection={connection} active={isActive} schema={tab.schema} onOpen={id => void openKnowledgeTab(id)} onNew={() => openSql()} onSimilar={row => void openSimilarForEntry(row.id)} onArchive={requestArchive} onInsert={row => void insertKnowledge(row.id)} />}
</>
    },
    // 状态行第二组（设计 main-v2 L913「· 分隔」）：活动页签 → 执行目标库 → 结果行数 → 耗时。
    // 库取活动页签自己的目标（跨连接时不能显示当前左树的库）；对象页签仍按打开时的库。
    status: activeTab && (activeTab.kind === 'object' || activeTab.kind === 'sql') ? <>{[
      activeTab.kind === 'sql'
        ? ((activeTab.target?.schema || '').trim() || '默认库')
        : schema || '—',
      activeTab.kind === 'object' ? objectTabLabel(activeTab) : activeTab.name,
      activeStatus.message ? activeStatus.message : activeStatus.failed ? '失败' : activeStatus.rows !== undefined ? `${activeStatus.rows} 行` : '',
      activeStatus.message ? '' : activeStatus.elapsedMs !== undefined ? `${activeStatus.elapsedMs}ms` : '',
    ].filter(Boolean).join(' · ')}</> : undefined,
    extra: <>    {menu && <TreeMenu anchor={menu} label={`${menu.schema}.${menu.name} 操作`} close={()=>setMenu(undefined)}>
      <button type="button" role="menuitem" onClick={() => openObject(menu.schema, menu.name, menu.objectKind, 'data')}><Table2 size={14}/>打开数据</button>
      <button type="button" role="menuitem" onClick={() => openObject(menu.schema, menu.name, menu.objectKind, 'structure')}><TableProperties size={14}/>{menu.objectKind === 'view' ? '查看视图结构' : '查看表结构'}</button>
      <button type="button" role="menuitem" onClick={() => openObject(menu.schema, menu.name, menu.objectKind, 'columns')}><Columns3 size={14}/>查看字段</button>
      {menu.objectKind === 'table' && <button type="button" role="menuitem" onClick={() => openObject(menu.schema, menu.name, menu.objectKind, 'indexes')}><KeyRound size={14}/>查看索引</button>}
      <TreeMenuSeparator />
      <button type="button" role="menuitem" onClick={() => { openSql(`${composeTableSelect(connection.dialect, menu.schema, menu.name)};`); setMenu(undefined) }}><Terminal size={14}/>SQL查询</button>
      <TreeMenuSeparator />
      <button type="button" role="menuitem" onClick={() => { void copyName(menu.name); setMenu(undefined) }}><Copy size={14}/>复制表名</button>
      <button type="button" role="menuitem" onClick={() => { void refreshCatalogLayer(cache, connection, menu ? { layer: 'table', schema: menu.schema, table: menu.name } : { layer: 'connection' }).catch(() => {}); setMenu(undefined) }}><RefreshCw size={14}/>刷新</button>
    </TreeMenu>}
    {structureDraft && dialectCapabilities(connection.dialect).supportsStructureMaintenance !== false && <StructureForm bridge={host} connection={connection} schema={schema} table={structureDraft.table} metadata={structureDraft.metadata} executionId={structureDraft.executionId} onClose={() => setStructureDraft(undefined)} onChanged={() => setStructureDraft(undefined)} />}
    {kbDialog?.kind === 'similar' && <SimilarPanel connectionName={connection.name} hits={kbDialog.hits} onClose={() => setKbDialog(undefined)} onPick={hit => openMergeDialog(kbDialog.entryId, hit.id, kbDialog.initiator)} />}
    {kbDialog?.kind === 'merge' && <KnowledgeMergeDialog bridge={host} connectionId={connection.id} dialect={connection.dialect} schema={schema} targetId={kbDialog.targetId} sourceId={kbDialog.sourceId} onClose={() => setKbDialog(undefined)}
      onMerged={id => { setKbDialog(undefined); refreshAfterWrite(); void rebindMerged(id) }}
      onUnmerged={restored => { setKbDialog(undefined); refreshAfterWrite(); showHint(restored.length ? `已撤销合并，恢复 ${restored.length} 条。` : '已撤销合并。', 'info') }} />}
    {kbDialog?.kind === 'archive' && <KnowledgeArchiveDialog title={kbDialog.row.title || '未命名查询'} count={kbDialog.row.mergedFrom?.length || 0} busy={archiveBusy}
      onCancel={() => setKbDialog(undefined)} onConfirm={orphan => void runArchive(kbDialog.row, orphan)} />}</>,
  } }
}
