import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ObjectWorkspace, type ObjectSub } from '../object-workspace.tsx'
import { SqlWorkspaceTab } from '../sql-workspace-tab.tsx'
import { AiActivityBanner, AiExecutions } from '../ai-executions.tsx'
import { QueriesPage, type QuerySummary } from './queries-page.tsx'
import { KnowledgeArchiveDialog, KnowledgeMergeDialog, SimilarPanel, type SimilarHit, type TemplateEntry } from './knowledge-dialogs.tsx'
import { bumpKnowledge } from '../workspace/knowledge/knowledge-revision.ts'
import { ObjectHome } from '../object-home.tsx'
import { StructureForm } from '../structure-form.tsx'
import { useExecutionDocument } from '../workspace/source/use-execution-document.ts'
import { useDocumentResultBus } from '../ai-query-bus.ts'
import { type ObjectKind } from '../tree-pane-actions.ts'
import { patchHomeList, readHomeList, type ObjectListCategory, type ObjectListState } from '../workspace/source/object-list.ts'
import type {} from '../tree-focus.ts'
import { catalogSchemaName, coerceVisibleSchemas, canManualWrite, pickDefaultSchema, type SharedQuery } from '../../shared/workbench.ts'
import { dialectCapabilities } from '../../shared/dialect-capabilities.ts'
import { appendSqlText } from '../../shared/sql-text.ts'
import { isAbortError } from '../../shared/connection-errors.ts'
import type { ConnectionWorkspaceBridge } from '../workspace/connection-workspace-bridge.ts'
import type { SchemaCache } from '../schema/schema-cache.ts'
import type { WorkspaceNavigation, NavigationItem } from '../workspace/source/workspace-navigation.ts'
import { useTabBackLocation, TabBackButton } from '../workspace/tab-back.tsx'
import { selectSqlInsertTarget } from '../workspace/source/navigation-policy.ts'
import type { SqlCatalogControllerHandle } from './catalog-controller.ts'
import { getSqlCatalogController } from './catalog-controller.ts'
import type { Connection } from '../../shared/workbench.ts'

/** 状态行第二组的数据来源：活动页签最近一次结果/错误摘要。 */
export type ResultStatus = { rows?: number; elapsedMs?: number; failed?: boolean; message?: string }

export type SqlBrowsingCatalogs = {
  schemas: Record<string, unknown>[]
  displayedTables: ReturnType<SchemaCache['tablesSnapshot']>
  tableSnapshot: ReturnType<SchemaCache['tablesSnapshot']>
  objects: { name: string; record: Record<string, unknown> }[]
  sqlSchemaNames: string[]
}

type KbDialog =
  | { kind: 'similar'; entryId: string; hits: SimilarHit[]; initiator?: string; connectionId: string; schema: string }
  | { kind: 'merge'; targetId: string; sourceId?: string; initiator?: string; connectionId: string; schema: string }
  | { kind: 'archive'; row: QuerySummary; connectionId: string; schema: string }

type StructureDraft = { connectionId: string; schema?: string; table?: string; intent?: 'rename' | 'truncate' | 'drop' }

/**
 * 浏览连接级目录状态：每连接一份 SchemaCache + 每连接 id 一个 controller。
 * 左树和对象列表共用；不是连接 pane，不挂载任何页签。
 */
export function useSqlBrowsingCatalogs(options: {
  connection?: Connection
  cache: SchemaCache
  catalog: SqlCatalogControllerHandle
  showHint(text: string, tone?: 'info' | 'error'): void
}): SqlBrowsingCatalogs {
  const { connection, cache, catalog, showHint } = options
  const { schema, onSchema: setSchema, onTreeBusy: setTreeBusy, onTreeFocus: setTreeFocus } = catalog
  const [schemas, setSchemas] = useState<Record<string, unknown>[]>(() => connection && (connection.dialect === 'mysql' || connection.dialect === 'oracle' || connection.dialect === 'postgresql' || connection.dialect === 'sqlite' || connection.dialect === 'sqlserver' || connection.dialect === 'oceanbase-mysql' || connection.dialect === 'oceanbase-oracle') ? cache.schemasSnapshot(connection) || [] : [])
  const [cacheTick, setCacheTick] = useState(0)
  const schemaSeen = useRef(schema)
  const treeSeq = useRef(0)
  const initialSchema = connection?.workbench?.schema || ''
  useEffect(() => cache.subscribe(() => setCacheTick(value => value + 1)), [cache])
  useEffect(() => {
    if (!connection) return
    setSchema(initialSchema)
    setTreeFocus(initialSchema ? { kind: 'schema', schema: initialSchema } : undefined)
  }, [connection?.id])
  useEffect(() => {
    if (!connection) return
    const listed = cache.schemasSnapshot(connection)
    if (listed) setSchemas(listed)
  }, [cache, cacheTick, connection?.id, connection?.generation, connection?.live, connection?.health, schema])
  useEffect(() => {
    if (!connection?.live) return
    const controller = new AbortController()
    const loadTree = async () => {
      const seq = ++treeSeq.current
      const targetSchema = schema || initialSchema
      const storedSchemas = cache.schemasSnapshot(connection)
      if (targetSchema && cache.tablesStatus(connection, targetSchema)?.status === 'ready' && cache.tablesStatus(connection, targetSchema)?.value !== undefined && storedSchemas?.length) {
        setSchemas(storedSchemas)
        setTreeBusy(false)
        return
      }
      if (!storedSchemas?.length) setTreeBusy(true)
      try {
        const items = storedSchemas?.length ? storedSchemas : await cache.loadSchemas(connection, { signal: controller.signal })
        if (seq !== treeSeq.current) return
        setSchemas(items)
        const picked = pickDefaultSchema({ dialect: connection.dialect, schemas: items, savedSchema: targetSchema, database: connection.database, username: connection.settings?.username })
        if (!picked) return
        const names = items.map(row => catalogSchemaName(row)).filter(Boolean)
        if (!names.includes(picked) && !(dialectCapabilities(connection.dialect).namespaceCaseInsensitive && names.some(name => name.toLowerCase() === picked.toLowerCase()))) return
        await cache.loadTables(connection, picked, { signal: controller.signal })
        if (seq !== treeSeq.current) return
        // 放在 loadTables 之后：schema 变化触发 effect 重跑时表查询已完成，不再打断在途请求。
        if (picked !== schema) setSchema(picked)
      } catch (error) {
        if (isAbortError(error, controller.signal) || seq !== treeSeq.current) return
        showHint(error instanceof Error ? error.message : '无法读取对象')
      } finally {
        if (seq === treeSeq.current) setTreeBusy(false)
      }
    }
    void loadTree()
    return () => controller.abort()
  }, [cache, connection?.id, connection?.generation, connection?.live, schema])
  useEffect(() => {
    if (schemaSeen.current && schemaSeen.current !== schema) {
      setTreeFocus(schema ? { kind: 'schema', schema } : undefined)
    }
    schemaSeen.current = schema
  }, [schema])
  const tableSnapshot = connection ? cache.tablesSnapshot(connection, schema) : undefined
  const tableIdentity = JSON.stringify([connection?.id || '', schema])
  const lastTables = useRef({ identity: tableIdentity, snapshot: tableSnapshot })
  if (tableSnapshot || lastTables.current.identity !== tableIdentity) lastTables.current = { identity: tableIdentity, snapshot: tableSnapshot }
  const displayedTables = tableSnapshot ?? lastTables.current.snapshot
  const statsRevision = cache.statsRevision()
  const objects = useMemo(() => displayedTables?.map(item => {
    const stats = connection ? cache.statsSnapshot(connection, schema, item.name) : undefined
    return stats ? { ...item.record, ...stats } : item.record
  }) || [], [displayedTables, cache, connection?.id, schema, statsRevision])
  const allSchemaNames = schemas.map(row => catalogSchemaName(row)).filter(Boolean)
  const visible = connection ? coerceVisibleSchemas(connection.workbench?.visibleSchemas) : []
  const sqlSchemaNames = visible.length ? [...visible].sort((a, b) => a.localeCompare(b)) : allSchemaNames
  return { schemas, displayedTables, tableSnapshot, objects: objects as { name: string; record: Record<string, unknown> }[], sqlSchemaNames }
}

/** SQL 工作区级弹窗与知识库动作：不挂在连接 pane 上，由工作台单份持有。 */
export function useSqlWorkbenchTools(options: {
  connections: readonly Connection[]
  hostFor(connectionId: string): ConnectionWorkspaceBridge | undefined
  cache: SchemaCache
  navigation: WorkspaceNavigation
  createSqlTab(connectionId: string, input: { schema?: string; sql?: string; title?: string; binding?: NavigationItem['binding']; fromTabId?: string }): void
  openObjectTab(connectionId: string, schema: string, name: string, objectKind: ObjectKind, sub?: ObjectSub): void
  showHint(text: string, tone?: 'info' | 'error'): void
}) {
  const { connections, hostFor, cache, navigation, createSqlTab, openObjectTab, showHint } = options
  const [kbDialog, setKbDialog] = useState<KbDialog>()
  const [archiveBusy, setArchiveBusy] = useState(false)
  const [structureDraft, setStructureDraft] = useState<StructureDraft>()
  const [templateEpoch, setTemplateEpoch] = useState(0)
  const openingEntries = useRef(new Set<string>())
  const optionsRef = useRef(options)
  optionsRef.current = options

  const refreshAfterWrite = useCallback((connectionId: string) => {
    setTemplateEpoch(value => value + 1)
    bumpKnowledge(connectionId)
  }, [])

  const openKnowledgeTab = useCallback(async (connectionId: string, entryId: string, schema = '') => {
    const fromTabId = navigation.currentActive()
    const current = navigation.currentTabs()
    const hit = current.find(tab => tab.kind === 'sql' && tab.binding?.entryId === entryId)
    if (hit) { navigation.activateFromPage(hit.id, fromTabId); return }
    if (openingEntries.current.has(entryId)) return
    const host = hostFor(connectionId)
    if (!host?.templates) return
    openingEntries.current.add(entryId)
    try {
      const raw = await host.templates('knowledge-template-get', { id: entryId, connectionId })
      const item = raw as TemplateEntry
      if (!item || !item.id) throw new Error('条目不存在')
      createSqlTab(connectionId, { schema, title: item.title, sql: item.originalSql || '', binding: { entryId: item.id, version: item.version, title: item.title }, fromTabId })
    } catch (error) {
      showHint(error instanceof Error ? error.message : '无法打开条目')
    } finally {
      openingEntries.current.delete(entryId)
    }
  }, [createSqlTab, hostFor, navigation, showHint])

  /** 「插入到 SQL」（P2）：只选同连接的 active SQL，其次该连接最后一个 SQL；否则在目标连接新开，绝不改其它连接。 */
  const insertIntoSql = useCallback((connectionId: string, schema: string, text: string) => {
    const fromTabId = navigation.currentActive()
    const current = navigation.currentTabs()
    const target = selectSqlInsertTarget(current, connectionId, fromTabId)
    if (!target) { createSqlTab(connectionId, { schema, sql: text, fromTabId }); return }
    const merged = appendSqlText(navigation.readDraft(target.id), text)
    navigation.writeDraft(target.id, merged)
    navigation.patchTab(target.id, tab => ({ ...tab, savedExperience: false, contentEpoch: (tab.contentEpoch || 0) + 1 }))
    navigation.activateFromPage(target.id, fromTabId)
  }, [createSqlTab, navigation])

  const insertKnowledge = useCallback(async (connectionId: string, schema: string, entryId: string) => {
    const host = hostFor(connectionId)
    if (!host?.templates) return
    try {
      const raw = await host.templates('knowledge-template-get', { id: entryId, connectionId }) as TemplateEntry
      insertIntoSql(connectionId, schema, raw.originalSql || '')
    } catch (error) {
      showHint(error instanceof Error ? error.message : '无法读取条目')
    }
  }, [hostFor, insertIntoSql, showHint])

  const openSimilarHits = useCallback((entryId: string, hits: SimilarHit[], initiator: string | undefined, context: { connectionId: string; schema: string }) => {
    setKbDialog({ kind: 'similar', entryId, hits, initiator, ...context })
  }, [])

  const openMergeDialog = useCallback((targetId: string, sourceId: string | undefined, initiator: string | undefined, context: { connectionId: string; schema: string }) => {
    setKbDialog({ kind: 'merge', targetId, sourceId, initiator, ...context })
  }, [])

  const openSimilarForEntry = useCallback(async (connectionId: string, entryId: string, schema = '', initiator?: string) => {
    const connection = optionsRef.current.connections.find(item => item.id === connectionId)
    const host = hostFor(connectionId)
    if (!connection || !host?.templates) { showHint('当前工作台不支持查询操作。'); return }
    try {
      const raw = await host.templates('knowledge-template-get', { id: entryId, connectionId }) as TemplateEntry
      if (!raw) throw new Error('条目不存在')
      const preview = await host.templates('knowledge-template-preview', { sql: raw.originalSql || '', dialect: connection.dialect, connectionId }) as { similar?: SimilarHit[] }
      const hits = (preview.similar || []).filter(hit => hit.id !== entryId)
      if (!hits.length) { showHint('没有相似条目。', 'info'); return }
      openSimilarHits(entryId, hits, initiator, { connectionId, schema })
    } catch (error) {
      showHint(error instanceof Error ? error.message : '无法读取相似条目')
    }
  }, [hostFor, openSimilarHits, showHint])

  const runArchive = useCallback(async (row: QuerySummary, orphan: boolean, context: { connectionId: string; schema: string }) => {
    const host = hostFor(context.connectionId)
    if (!host?.templates) return
    setArchiveBusy(true)
    try {
      const raw = await host.templates('knowledge-template-get', { id: row.id, connectionId: context.connectionId }) as TemplateEntry
      if (!raw) throw new Error('条目不存在')
      await host.templates('knowledge-template-archive', { id: row.id, connectionId: context.connectionId, archiveGuard: raw.archiveGuard, ...(orphan ? { orphan: true } : {}) })
      setKbDialog(undefined)
      refreshAfterWrite(context.connectionId)
    } catch (error) {
      showHint(error instanceof Error ? error.message : '归档失败')
    } finally {
      setArchiveBusy(false)
    }
  }, [hostFor, refreshAfterWrite, showHint])

  const requestArchive = useCallback((row: QuerySummary, context: { connectionId: string; schema: string }) => {
    if (row.mergedFrom?.length) { setKbDialog({ kind: 'archive', row, ...context }); return }
    void runArchive(row, false, context)
  }, [runArchive])

  const rebindMerged = useCallback(async (connectionId: string, initiator: string | undefined, resultId: string) => {
    const host = hostFor(connectionId)
    if (!initiator || !host?.templates) return
    try {
      const raw = await host.templates('knowledge-template-get', { id: resultId, connectionId }) as TemplateEntry
      const item = raw
      if (!item || !item.id) throw new Error('合并结果不存在')
      const previous = navigation.currentTabs()
      const duplicateIds = new Set(previous.filter(tab => tab.id !== initiator && tab.kind === 'sql' && tab.binding?.entryId === item.id).map(tab => tab.id))
      if (duplicateIds.size) {
        navigation.setTabs(old => old.filter(tab => tab.id === initiator || !duplicateIds.has(tab.id)))
        for (const id of duplicateIds) navigation.releaseRuntime(id)
      }
      navigation.writeDraft(initiator, item.originalSql || '')
      navigation.patchTab(initiator, tab => ({
        ...tab, name: item.title, savedExperience: true, dirty: false,
        contentEpoch: (tab.contentEpoch || 0) + 1,
        binding: { entryId: item.id, version: item.version, title: item.title },
      }))
    } catch (error) {
      showHint(error instanceof Error ? error.message : '合并结果无法读取')
    }
  }, [hostFor, navigation, showHint])

  const handleTreeKnowledge = useCallback((connectionId: string, schema: string, id: string, action: 'open' | 'similar' | 'insert' | 'archive') => {
    if (action === 'open') { void openKnowledgeTab(connectionId, id, schema); return }
    if (action === 'similar') { void openSimilarForEntry(connectionId, id, schema); return }
    if (action === 'insert') { void insertKnowledge(connectionId, schema, id); return }
    const connection = optionsRef.current.connections.find(item => item.id === connectionId)
    const host = hostFor(connectionId)
    if (!connection || !host?.templates) return
    void host.templates('knowledge-template-search', { query: '', dialect: connection.dialect, connectionId }).then(raw => {
      const row = ((raw as { items?: QuerySummary[] }).items || []).find(item => item.id === id)
      if (!row) { showHint('条目不存在或已归档。'); return }
      requestArchive(row, { connectionId, schema })
    }).catch(error => showHint(error instanceof Error ? error.message : '无法读取条目'))
  }, [hostFor, insertKnowledge, openKnowledgeTab, openSimilarForEntry, requestArchive, showHint])

  const renameKnowledge = useCallback(async (connectionId: string, id: string, title: string) => {
    const connection = optionsRef.current.connections.find(item => item.id === connectionId)
    const host = hostFor(connectionId)
    if (!connection || !host?.templates) throw new Error('当前工作台不支持查询操作。')
    await host.templates('knowledge-template-rename', { id, connectionId, dialect: connection.dialect, title })
    refreshAfterWrite(connectionId)
  }, [hostFor, refreshAfterWrite])

  const openStructure = useCallback((connectionId: string, schema: string, table?: string, intent?: StructureDraft['intent']) => {
    setStructureDraft({ connectionId, schema, table, intent })
  }, [])

  const dialogConnection = kbDialog ? connections.find(item => item.id === kbDialog.connectionId) : undefined
  const dialogHost = kbDialog ? hostFor(kbDialog.connectionId) : undefined
  const structureConnection = structureDraft ? connections.find(item => item.id === structureDraft.connectionId) : undefined
  const structureHost = structureDraft ? hostFor(structureDraft.connectionId) : undefined

  const overlays = <>
    {kbDialog?.kind === 'similar' && <SimilarPanel connectionName={connections.find(item => item.id === kbDialog.connectionId)?.name || ''} hits={kbDialog.hits} onClose={() => setKbDialog(undefined)} onPick={hit => openMergeDialog(kbDialog.entryId, hit.id, kbDialog.initiator, { connectionId: kbDialog.connectionId, schema: kbDialog.schema })} />}
    {kbDialog?.kind === 'merge' && dialogConnection && dialogHost && <KnowledgeMergeDialog bridge={dialogHost} connectionId={dialogConnection.id} dialect={dialogConnection.dialect} schema={kbDialog.schema} targetId={kbDialog.targetId} sourceId={kbDialog.sourceId} onClose={() => setKbDialog(undefined)}
      onMerged={id => { const dialog = kbDialog; setKbDialog(undefined); refreshAfterWrite(dialog.connectionId); void rebindMerged(dialog.connectionId, dialog.initiator, id) }}
      onUnmerged={restored => { const dialog = kbDialog; setKbDialog(undefined); refreshAfterWrite(dialog.connectionId); showHint(restored.length ? `已撤销合并，恢复 ${restored.length} 条。` : '已撤销合并。', 'info') }} />}
    {kbDialog?.kind === 'archive' && <KnowledgeArchiveDialog title={kbDialog.row.title || '未命名查询'} count={kbDialog.row.mergedFrom?.length || 0} busy={archiveBusy}
      onCancel={() => setKbDialog(undefined)} onConfirm={orphan => { const dialog = kbDialog; void runArchive(dialog.row, orphan, { connectionId: dialog.connectionId, schema: dialog.schema }) }} />}
    {structureDraft && structureConnection && structureHost && <StructureForm bridge={structureHost} connection={structureConnection} schema={structureDraft.schema || ''} table={structureDraft.table} intent={structureDraft.intent} onClose={() => setStructureDraft(undefined)} onChanged={() => {
      const draft = structureDraft
      void cache.loadTables(structureConnection, draft.schema || '', { refresh: true }).catch(() => {})
    }} onRenamed={nextName => {
      const draft = structureDraft
      if (!draft?.table || !draft.schema) return
      const tabId = `object:${structureConnection.id}:${draft.schema}:table:${draft.table}`
      navigation.setTabs(old => old.filter(tab => tab.id !== tabId))
      navigation.releaseRuntime(tabId)
      openObjectTab(structureConnection.id, draft.schema, nextName, 'table')
    }} />}
  </>

  return {
    templateEpoch, overlays, refreshAfterWrite, openKnowledgeTab, insertIntoSql, insertKnowledge, openSimilarHits, openMergeDialog,
    openSimilarForEntry, requestArchive, handleTreeKnowledge, renameKnowledge, openStructure, rebindMerged,
  }
}

export type SqlWorkbenchTools = ReturnType<typeof useSqlWorkbenchTools>

export function SqlObjectListTab({ connection, host, cache, catalogs, catalog, navigation, active, tools, createSqlTab, openObjectTab }: {
  tab: NavigationItem
  connection: Connection
  host: ConnectionWorkspaceBridge
  cache: SchemaCache
  catalogs: SqlBrowsingCatalogs
  catalog: SqlCatalogControllerHandle
  navigation: WorkspaceNavigation
  active: boolean
  tools: SqlWorkbenchTools
  createSqlTab: (connectionId: string, input: { schema?: string; sql?: string }) => void
  openObjectTab: (connectionId: string, schema: string, name: string, objectKind: ObjectKind, sub?: ObjectSub) => void
  showHint(text: string, tone?: 'info' | 'error'): void
}) {
  const { schema, treeBusy, treeFocus, onTreeFocus: setTreeFocus } = catalog
  const tabs = navigation.tabs
  const listState = readHomeList(tabs, connection.id)
  const category: ObjectListCategory = listState?.category === 'views' || listState?.category === 'queries' ? listState.category : 'tables'
  const highlight = listState?.name || ''
  const patchList = (list: ObjectListState) => navigation.setTabs(old => patchHomeList(old, connection.id, list))
  const canStructure = connection.live && canManualWrite(connection.environment) && !!host.maintenance && dialectCapabilities(connection.dialect).supportsStructureMaintenance !== false
  const pickHighlight = (name: string, kind: ObjectKind) => {
    patchList({ category: kind === 'view' ? 'views' : 'tables', schema, name })
    if (schema) setTreeFocus({ kind: 'table', schema, table: name, objectKind: kind })
  }
  const { objects, displayedTables, tableSnapshot } = catalogs
  return <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
    {category === 'queries'
      ? <QueriesPage bridge={host} connection={connection} active={active} schema={schema} onOpen={id => void tools.openKnowledgeTab(connection.id, id, schema)} onNew={() => createSqlTab(connection.id, { schema })} onRename={(row, title) => tools.renameKnowledge(connection.id, row.id, title)} onSimilar={row => void tools.openSimilarForEntry(connection.id, row.id, schema)} onArchive={row => tools.requestArchive(row, { connectionId: connection.id, schema })} onInsert={row => void tools.insertKnowledge(connection.id, schema, row.id)} />
      : <ObjectHome schema={schema} folder={category === 'views' ? 'view' : 'table'} objects={objects as never} historical={!tableSnapshot && !!displayedTables} busy={treeBusy} highlight={highlight} connection={connection} bridge={host} cache={cache} treeFocus={treeFocus} onHighlight={pickHighlight} onCreateTable={canStructure ? () => tools.openStructure(connection.id, schema) : undefined} onOpen={(name, kind) => { if (connection.live && tableSnapshot) openObjectTab(connection.id, schema, name, kind) }} />}
  </div>
}

export function SqlObjectTab({ tab, connection, host, cache, navigation, active, setStatus }: {
  tab: NavigationItem
  connection: Connection
  host: ConnectionWorkspaceBridge
  cache: SchemaCache
  navigation: WorkspaceNavigation
  active: boolean
  setStatus(id: string, next: ResultStatus): void
}) {
  const sub: ObjectSub = String(tab.sub) === 'structure' ? 'columns' : (tab.sub as ObjectSub) || 'data'
  const backSnapshot = useMemo(() => ({
    key: sub,
    data: { sub },
    label: sub === 'columns' ? '字段' : sub === 'indexes' ? '索引' : '数据',
  }), [sub])
  useTabBackLocation('sql-object:sub', backSnapshot, data => {
    const next = (data as { sub?: ObjectSub } | undefined)?.sub
    if (next !== 'data' && next !== 'columns' && next !== 'indexes') return false
    if (tab.objectKind === 'view' && next === 'indexes') return false
    navigation.patchTab(tab.id, current => (current.sub || 'data') === next ? current : { ...current, sub: next })
    return true
  })
  return <ObjectWorkspace key={tab.id} bridge={host} connection={connection} schema={tab.schema || ''} table={tab.name || ''} isView={tab.objectKind === 'view'} sub={sub} cache={cache} active={active}
    onSub={sub => navigation.patchTab(tab.id, tab => tab.sub === sub ? tab : { ...tab, sub })}
    onStatus={next => setStatus(tab.id, next)}
    onDirty={value => navigation.patchTab(tab.id, tab => !!tab.dirty === value ? tab : { ...tab, dirty: value } as NavigationItem)}
    navigationId={tab.id} />
}

export function SqlQueryTab({ tab, connection, host, cache, schema, schemas, navigation, active, tools, setStatus, requestCloseTab, onConnect }: {
  tab: NavigationItem
  connection: Connection
  host: ConnectionWorkspaceBridge
  cache: SchemaCache
  schema: string
  schemas: string[]
  navigation: WorkspaceNavigation
  active: boolean
  tools: SqlWorkbenchTools
  setStatus(id: string, next: ResultStatus): void
  requestCloseTab(id: string): void
  onConnect?(): void
}) {
  const initialSql = navigation.readDraft(tab.id)
  const backSnapshot = useMemo(() => schema ? { key: schema, data: { schema }, label: schema } : undefined, [schema])
  useTabBackLocation('sql-query:schema', backSnapshot, data => {
    const next = (data as { schema?: unknown } | undefined)?.schema
    if (typeof next !== 'string' || !next) return false
    navigation.patchTab(tab.id, current => current.target?.schema === next ? current : { ...current, target: { connectionId: current.target?.connectionId || connection.id, schema: next } })
    return true
  })
  return <SqlWorkspaceTab key={tab.id} bridge={host} connection={connection} schema={schema} schemas={schemas} cache={cache} initialSql={initialSql} tabId={tab.id} tabName={tab.name} savedExperience={tab.savedExperience} binding={tab.binding} contentEpoch={tab.contentEpoch} templateReloadKey={tools.templateEpoch} active={active}
    leading={<TabBackButton />}
    onStatus={next => setStatus(tab.id, next)}
    onSql={sql => navigation.writeDraft(tab.id, sql)}
    onSavedExperience={() => { tools.refreshAfterWrite(connection.id); navigation.patchTab(tab.id, tab => ({ ...tab, savedExperience: true })) }}
    onBound={receipt => { tools.refreshAfterWrite(connection.id); navigation.patchTab(tab.id, tab => ({ ...tab, name: receipt.title, savedExperience: true, binding: { entryId: receipt.entryId, version: receipt.version, title: receipt.title }, bindingConnectionId: connection.id })) }}
    onTitle={title => navigation.patchTab(tab.id, tab => tab.name === title ? tab : { ...tab, name: title })}
    onDirty={value => navigation.patchTab(tab.id, tab => !!tab.dirty === value ? tab : { ...tab, dirty: value } as NavigationItem)}
    onSaveHandle={handler => navigation.registerSaveHandle(tab.id, handler)}
    onCloseTab={() => requestCloseTab(tab.id)}
    onCompareMerge={(id, similarId) => tools.openMergeDialog(id, similarId, tab.id, { connectionId: connection.id, schema })}
    onOpenSimilar={id => void tools.openKnowledgeTab(connection.id, id, schema)}
    onSimilar={(entryId, hits) => tools.openSimilarHits(entryId, hits, tab.id, { connectionId: connection.id, schema })}
    onSchemaChange={next => navigation.patchTab(tab.id, tab => tab.target?.schema === next ? tab : { ...tab, target: { connectionId: tab.target?.connectionId || connection.id, schema: next } })}
    onConnect={onConnect} />
}

export function SqlAiTab({ tab, connection, host, cache, schema, schemas, active, tools, createSqlTab, onSchemaChange }: {
  tab: NavigationItem
  connection: Connection
  host: ConnectionWorkspaceBridge
  cache: SchemaCache
  schema: string
  schemas: string[]
  active: boolean
  tools: SqlWorkbenchTools
  createSqlTab: (connectionId: string, input: { schema?: string; sql?: string }) => void
  onSchemaChange?: (schema: string) => void
}) {
  const collab = useExecutionDocument(host, connection)
  const collabQuery: SharedQuery = { sql: collab.text, schema: collab.document.context.schema || '', revision: collab.document.revision, controller: collab.document.controller, controllerReason: collab.document.controllerReason }
  const queryBus = useDocumentResultBus({ bridge: host, connection, document: collab.document, unsaved: collab.unsaved })
  const restoreSchema = (name: string) => { if (!name) return; getSqlCatalogController(connection, cache).onSchema(name); void cache.loadTables(connection, name).catch(() => {}) }
  useEffect(() => {
    if (!active) return
    const qs = collabQuery.schema?.trim()
    if (qs && qs !== connection.workbench?.schema) {
      void cache.loadSchemas(connection).catch(() => {})
      void cache.loadTables(connection, qs).catch(() => {})
    }
  }, [active, collabQuery.schema, connection.id, cache])
  // AI 文档当前库与页签目标库保持同步，右栏作用域按页签自己的库匹配。
  useEffect(() => {
    const next = collabQuery.schema?.trim()
    if (next) onSchemaChange?.(next)
  }, [collabQuery.schema])
  return <>
    {tab && <AiActivityBanner items={queryBus.items} onOpen={() => undefined} />}
    <AiExecutions hidden={!active} bridge={host} connection={connection} schema={schema} schemas={schemas} cache={cache} documentController={collab} templateReloadKey={tools.templateEpoch} structureTabId={tab.id}
      onOpenTemplates={id => { if (!id) return; tools.refreshAfterWrite(connection.id); void tools.openKnowledgeTab(connection.id, id, schema) }}
      onRestoreSchema={name => { restoreSchema(name); if (name) onSchemaChange?.(name) }} items={queryBus.items} stale={queryBus.stale} display={queryBus.display}
      onRun={async text => { const reply = await collab.run(text); queryBus.accept(reply); return reply }}
      error={queryBus.error}
      onVerifyOriginal={record => { if (record.schema) restoreSchema(record.schema); createSqlTab(connection.id, { schema: record.schema || schema }) }}
      onWriteSql={(sql, schemaName) => { const nextSchema = schemaName?.trim() || collab.document.context.schema || ''; collab.edit(sql, { schema: nextSchema }) }} />
  </>
}

export function resolveTabSchema(target: Connection, tab: NavigationItem, cache: SchemaCache): string {
  if (tab.target?.schema) return tab.target.schema
  if (target.workbench?.schema) return target.workbench.schema
  const names = (cache.schemasSnapshot(target) || []).map(row => catalogSchemaName(row)).filter(Boolean)
  if (!names.length) return ''
  const visible = coerceVisibleSchemas(target.workbench?.visibleSchemas)
  const usable = visible.length ? names.filter(name => visible.includes(name)) : names
  return pickDefaultSchema({ dialect: target.dialect, schemas: usable.length ? usable : names, savedSchema: target.workbench?.schema, database: target.database })
}

export function tabSchemas(target: Connection, cache: SchemaCache): string[] {
  const names = (cache.schemasSnapshot(target) || []).map(row => catalogSchemaName(row)).filter(Boolean)
  const visible = coerceVisibleSchemas(target.workbench?.visibleSchemas)
  return visible.length ? names.filter(name => visible.includes(name)) : names
}

