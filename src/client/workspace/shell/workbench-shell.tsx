import type {CatalogObjectSelection, WorkspaceAction} from '../workspace-action.ts'
import {useWorkspaceCatalogs} from '../../sql/workspace-catalogs.ts'
import {ConfirmationHost} from '../parts/overlay/confirm.tsx'
import {SearchField} from '../parts/controls/search-field.tsx'
import {WorkbenchTooltips} from '../parts/overlay/tooltip.tsx'
import {DrawerBackdrop,DrawerClose} from '../parts/layout/drawer-chrome.tsx'
import type {MenuAnchor} from '../parts/overlay/floating-surface.tsx'
import {SqlConnectionTree} from '../../sql/connection-tree.tsx'
import {refreshCatalogLayer} from '../../schema/refresh.ts'
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { FolderTree, Sparkles, Table2, TableProperties, Pencil, RefreshCw, Copy, Trash2, Eraser, Plus } from 'lucide-react'
import { disposeSqlCatalogController, getSqlCatalogController, useSqlCatalogController } from '../../sql/catalog-controller.ts'
import { ConnectionTreeBranch } from './connection-tree-branch.tsx'
import { ConnectionTreeList } from './connection-tree-list.tsx'
import { ConnectionPreview } from '../parts/controls/connection-preview.tsx'
import { advanceLiveConnections } from './connection-tree-model.ts'
import { PaneGutter, PANE_GUTTER, PANE_RAIL } from './pane-gutter.tsx'
import { createWorkspaceHost } from './workspace-host.ts'
import { usePersistedTabsWriter } from './use-persisted-tabs-writer.ts'
import { usePersistedTabRestore } from './use-persisted-tab-restore.ts'
import { catalogChildren, noArrange } from './workspace-tree.ts'
import { describeOwnedWorkspaceTab } from './workbench-tab-description.tsx'
import {createConnectionWorkspaceBridge} from '../connection-workspace-bridge.ts'
import { clientModules } from '../../data-sources/registry.ts'
import { useDragResize } from '../parts/hooks/use-drag-resize.ts'
import { coerceVisibleSchemas, preferredCatalogRoot, schemaCatalogChildren, type Connection, type ConnectionFolder, type ConnectionWorkbench, type WorkspaceBridge } from '../../../shared/workbench.ts'
import { clientWorkspaceDescriptor } from '../../../shared/data-sources/registry.ts'
import { dialectCapabilities } from '../../../shared/dialect-capabilities.ts'
import { catalogFilterCopy, sqlCatalogFilterCopy } from './catalog-filter-copy.ts'
import { VisibleCatalogDialog } from './visible-catalog-dialog.tsx'
import { SqlFileImportDialog } from '../../sql-file-import-dialog.tsx'
import { usePanelSize } from '../parts/hooks/use-panel-size.ts'
import { useDrawerFocus } from '../parts/overlay/use-drawer-focus.ts'
import { ConnectionSearchNotice, useConnectionSearch } from './connection-search.tsx'
import { WorkspaceTabs, type WorkspaceTab, type WorkspaceTaskAction } from '../parts/layout/workspace-tabs.tsx'
import { useWorkspaceNavigation, type NavigationItem } from '../source/workspace-navigation.ts'
import type { PersistedWorkbenchTab } from '../../../shared/workbench-tabs.ts'
import { applyVisibleOrder, resolveTabTarget, WORKBENCH_TAB_MAX } from '../../../shared/workbench-tabs.ts'
import { kafkaObjectTab } from '../../kafka/object-tab.ts'
import { copyText } from '../parts/feedback/clipboard.ts'
import { DialogFrame } from '../parts/overlay/dialog-frame.tsx'
import { allowNavigation } from '../parts/navigation-guard.ts'
import { OBJECT_LIST_TAB_ID, OBJECT_LIST_TAB_KIND, aiTabId, listStateFromFocus, patchHomeList, readHomeList, type ObjectListState } from '../source/object-list.ts'
import { openQueryTab } from '../source/source-workspace.tsx'
import { connectionDefaultTabs, selectStripTabs, tabConnectionId, tabCloseMode } from '../source/navigation-policy.ts'
import { TabHost } from '../tab-host.tsx'
import { PageFind } from '../page-find/page-find.tsx'
import { TabBackButton, TabLocateProvider, type TabLocateController } from '../tab-back.tsx'
import { resolveTabLocateTarget } from './tab-locate.ts'
import { useExecutionItems } from '../../ai-query-bus.ts'
import { isUnavailableSqlEntry } from '../../sql/use-sql-tab-knowledge.ts'
import { SqlObjectListTab, SqlObjectTab, SqlQueryTab, SqlAiTab, useSqlBrowsingCatalogs, useSqlWorkbenchTools, resolveTabSchema, tabSchemas, type ResultStatus } from '../../sql/workspace-bindings.tsx'
import { KafkaAiTab, KafkaCommandTab, KafkaObjectListTab, KafkaObjectTab } from '../../data-sources/kafka.tsx'
import { RedisAiTab, RedisCommandTab, RedisObjectListTab } from '../../redis/workspace.tsx'
import { NacosObjectListTab, NacosPageTab } from '../../nacos/workspace.tsx'
import { WorkspaceDetailDock } from '../../workspace-detail-dock.tsx'
import { WorkspaceStructureProvider } from '../../workspace-structure-context.tsx'
import { resolveDockScopeBase } from '../../workspace-structure-scope.ts'
import { NoticeToast } from '../parts/feedback/notice-toast.tsx'
import { TreeMenu, TreeMenuSeparator } from '../tree/tree-menu.tsx'
import { composeTableSelect } from '../../../shared/workbench.ts'
import { canManualWrite } from '../../../shared/workbench.ts'

/** 缺失目标的 SQL 页签另存：纯前端落一个 .sql 文件，不依赖已删除的连接。 */
function saveSqlFile(name: string, sql: string) {
  if (typeof document === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return
  const safe = (name || 'query').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 80) || 'query'
  const url = URL.createObjectURL(new Blob([sql], { type: 'text/plain;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = `${safe}.sql`
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 0)
}


/** 状态行只订阅自己的页签状态，执行结果落盘不带着整个工作台重渲染。 */
function ActiveTabStatus({ navigation, activeTab, connections }: {
  navigation: ReturnType<typeof useWorkspaceNavigation>
  activeTab?: NavigationItem
  connections: Connection[]
}) {
  const [, force] = useReducer((value: number, _action: number) => value + 1, 0)
  useEffect(() => navigation.subscribeStatus(() => force(1)), [navigation.subscribeStatus])
  if (!activeTab) return null
  const status = navigation.runtimeFor(activeTab.id).memory.get('status') as ResultStatus | undefined
  const detail = status?.failed ? (status.message || '执行失败')
    : status && status.rows !== undefined ? `${status.rows} 行${status.elapsedMs !== undefined ? ` · ${status.elapsedMs} ms` : ''}`
    : status?.elapsedMs !== undefined ? `${status.elapsedMs} ms`
    : activeTab.kind === 'sql' ? (activeTab.target && resolveTabTarget(activeTab.target, connections).status === 'ready' ? '就绪' : '目标不可用')
    : activeTab.kind === 'query' ? '命令台' : ''
  return detail ? <>
    <span className="db-shell-status-vsep" aria-hidden="true"/>
    <span className="db-shell-status-detail" style={status?.failed ? { color: 'var(--db-danger, #e03131)' } : undefined}>{detail}</span>
  </> : null
}


/** 复用当前页签的执行订阅。重试只交给工作台，不能向单连接桥开放全局动作。 */
function HistoryStorageNotice({ source, retry }: {
  source: WorkspaceBridge
  retry(): Promise<Record<string, unknown>>
}) {
  const { storage } = useExecutionItems(source)
  const degraded = storage?.executionHistory?.degraded
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const [recovered, setRecovered] = useState(false)
  const previous = useRef(false)
  useEffect(() => {
    if (degraded === undefined) return
    if (!degraded && previous.current) {
      setFailure('')
      setRecovered(true)
    }
    if (degraded) setRecovered(false)
    previous.current = degraded
  }, [degraded])
  useEffect(() => {
    if (!recovered) return
    const timer = setTimeout(() => setRecovered(false), 4000)
    return () => clearTimeout(timer)
  }, [recovered])
  const retrySave = async () => {
    setBusy(true)
    setFailure('')
    try {
      const response = await retry()
      if (response.saved !== true) throw new Error('执行历史保存失败，请稍后重试。')
      setRecovered(true)
    } catch (error) {
      setFailure(error instanceof Error ? error.message : '执行历史保存失败，请稍后重试。')
    } finally { setBusy(false) }
  }
  if (recovered) return <div className="db-info-note" role="status">执行历史已可靠落盘。</div>
  if (!degraded) return null
  return <div className="db-info-note" role="alert">
    <span>{failure || '执行历史尚未保存。'}</span>
    <button className="db-text-button" type="button" disabled={busy} onClick={() => void retrySave()}>
      {busy ? '正在重试…' : '重试历史保存'}
    </button>
  </div>
}

export function WorkbenchShell({
  bridge, connection, connections, folders, busyConnections, startingConnections, onPick, onAdd, onEdit, onCopy, onConnect, onCancelConnect, onRecovery, onDisconnect, onDelete, onDeleteMany, onUnavailable, onVisibleSchemas, onArrange, onOpenBrowser, onReturnDsh,
  tabs: persistedTabs, activeTabId: persistedActiveTabId, onSaveTabs,
}: {
  bridge: WorkspaceBridge
  connection: Connection
  connections: Connection[]
  folders?: ConnectionFolder[]
  busyConnections?: Set<string>
  /** 本窗口已发起连接请求、但回执或快照还没回来的连接：立即按“连接中”呈现。 */
  startingConnections?: ReadonlySet<string>
  onCancelConnect?(id: string): void
  onRecovery?(id:string,resume:boolean):void
  onPick(id: string): void | boolean | Promise<void | boolean>
  /** folderId：在该文件夹内新建连接（落位由工作区完成）。 */
  onAdd(folderId?: string): void
  onEdit(id: string): void
  onCopy?(command: string): void
  onConnect?(id: string): void
  onDisconnect?(id: string): void
  onDelete?(id: string): void
  /** 批量删除选中项（连接 + 文件夹，确认与落盘由工作区负责）。 */
  onDeleteMany?(selection: { connections: string[]; folders: string[] }): void
  onUnavailable?(message: string, connectionId?: string): void
  onVisibleSchemas?(id: string, visibleSchemas: string[]): Promise<void>
  onWorkbench?(id: string, patch: ConnectionWorkbench): void
  onArrange?(nextConnections: Connection[], nextFolders: ConnectionFolder[], localIds?: readonly string[]): Promise<boolean | void> | boolean | void
  /** 在系统浏览器新页签打开独立工作台；不传则连接树不显示入口。 */
  onOpenBrowser?(): void
  /** 窗口页的「收回 DSH」；不传则显示正常的弹出入口。 */
  onReturnDsh?(): void
  /** 工作台级查询页签：与连接无关，来自工作区布局。 */
  tabs?: PersistedWorkbenchTab[]
  activeTabId?: string
  onSaveTabs?(input: { tabs: PersistedWorkbenchTab[]; activeTabId?: string }): Promise<boolean> | void
}) {
  const gestureTarget = useRef<string>()
  const [search, setSearch] = useState('')
  // 页签按 id 独立：导航 store 只保存轻量元数据，草稿/保存句柄/缓存额度在 tab runtime。
  const workbenchTabs = useWorkspaceNavigation()
  const tabsRef = useRef(workbenchTabs.tabs)
  tabsRef.current = workbenchTabs.tabs
  const connectionsRef = useRef(connections)
  connectionsRef.current = connections
  const { tabSeeded } = usePersistedTabRestore(persistedTabs, persistedActiveTabId, workbenchTabs)
  const [closeAsk, setCloseAsk] = useState<{ id: string; name: string; mode: 'save' | 'discard' | 'grid'; resolve(close: boolean): void }>()
  const [sqlFileTarget, setSqlFileTarget] = useState<{ connectionId: string; schema: string }>()
  const askingClose = useRef(false)
  const [closeBusy, setCloseBusy] = useState(false)
  usePersistedTabsWriter(workbenchTabs, tabSeeded.current, onSaveTabs)
  const [hint, setHint] = useState<{ text: string; tone: 'info' | 'error' }>()
  const showHint = useCallback((text: string, tone: 'info' | 'error' = 'info') => setHint({ text, tone }), [])
  useEffect(() => {
    if (!hint || hint.tone !== 'info') return
    const timer = setTimeout(() => setHint(current => current === hint ? undefined : current), 3500)
    return () => clearTimeout(timer)
  }, [hint])
  // 状态行驻留在页签 runtime：执行结果更新不触发 WorkbenchShell / 页签条重渲染。
  const setStatus = useCallback((id: string, next: ResultStatus) => {
    workbenchTabs.runtimeFor(id).memory.set('status', next)
    workbenchTabs.notifyStatus()
  }, [workbenchTabs.runtimeFor, workbenchTabs.notifyStatus])
  const shellRef = useRef<HTMLElement>(null)
  const sideRef = useRef<HTMLElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const {width: shellWidth} = usePanelSize(shellRef)
  const narrow = shellWidth > 0 && shellWidth < 640
  // v4 窄屏档（≤1024）：左栏内容固定 176；14px 拖拽缝与 15px 滚动条槽另占，不再从内容宽里扣。
  const compactTier = shellWidth > 0 && shellWidth <= 1024
  const [drawerOpen, setDrawerOpen] = useState(false)
  const closeDrawer = () => setDrawerOpen(false)
  useDrawerFocus(narrow && drawerOpen, sideRef, triggerRef, closeDrawer)
  const [collapsed, setCollapsed] = useState(false)
  // 左栏默认 180（可拖 180–320）；拖到 180 以下进入 40 图标轨，轨道仍可拖回。
  // 默认内容宽 236（外框 257）：连接行两行（名称 13 / 类型简写 10）不再折行。
  // 2026-12-11 视觉改版；此前 180 会把「MySQL · local」折成三行。
  // undefined = 用户还没拖过：≤1024 走紧凑默认 176，拖过之后以用户宽度为准，
  // 否则紧凑档会把拖拽结果吞掉（分隔条能按下却纹丝不动）。
  const [sideWidth, setSideWidth] = useState<number>()
  const resizeOrigin = useRef<{ width: number; collapsed: boolean }>()
  const SIDEBAR_MAX = 360, SIDEBAR_FLOOR = 200, SIDEBAR_COLLAPSE = 72
  // 无极缩放：拖拽可连续变窄到 SIDEBAR_COLLAPSE；窄容器仍按 FLOOR 保底，默认布局不变。
  const sidebarContent = Math.min(sideWidth ?? (compactTier ? 176 : 236), Math.max(SIDEBAR_FLOOR, shellWidth - 400))
  // 初次进入页面保持折叠；连接成功后由下方 effect 自动展开第一级，之后由用户控制。
  const [expandedIds, setExpandedIds] = useState<string[]>(() => [])
  // 挂载时已在线的不算新上线：避免首屏把所有在线连接的目录树一并挂载重复拉取。
  const previousLive = useRef<Set<string> | null>(null)
  if (previousLive.current === null) previousLive.current = new Set(connections.filter(item => item.live).map(item => item.id))
  const [catalogRoots, setCatalogRoots] = useState<Record<string,string>>({})
  const [pickedConnectionId, setPickedConnectionId] = useState<string>()
  const [locateRequest, setLocateRequest] = useState<{ connectionId: string; schema?: string; root?: string; nonce: number }>()
  const [locateReveal, setLocateReveal] = useState<{ connectionId: string; nonce: number }>()
  const locateNonce = useRef(0)
  const locatePickAttemptRef = useRef<{ nonce: number; fromId: string }>()
  const locateRunRef = useRef<{ cancel(): void }>()
  const locateResolverRef = useRef<(tabId: string) => ReturnType<typeof resolveTabLocateTarget>>(() => undefined)
  const locateTab = useCallback((tabId: string) => {
    const target = locateResolverRef.current(tabId)
    if (!target) return
    setLocateRequest({ connectionId: target.connectionId, ...(target.schema ? { schema: target.schema } : {}), ...(target.root ? { root: target.root } : {}), nonce: ++locateNonce.current })
  }, [])
  const catalogRoot = catalogRoots[connection.id] || preferredCatalogRoot(catalogChildren(connection), '', connection.workbench?.visibleSchemas)
  const setCatalogRoot = (root: string | ((previous:string)=>string), id=connection.id) => setCatalogRoots(old=>{const next=typeof root==='function'?root(old[id] || ''):root;return old[id]===next?old:{...old,[id]:next}})
  /** 对象列表唯一写入：只 ensure(对象页签)+patch(state.lists)，不改 active、不改顺序。 */
  const updateHomeList = (id: string, list: ObjectListState) => {
    workbenchTabs.setTabs(previous => patchHomeList(previous, id, list))
  }
  const catalogCategory = (root: string): 'topics' | 'groups' => root === 'groups' ? 'groups' : 'topics'
  /** 从其他页签进入全局对象页签时记录来源，用于返回上一页面；对象页签内部操作不记历史。 */
  const activateObjectList = (fromTabId?: string) => {
    const source = fromTabId ?? workbenchTabs.currentActive()
    if (source && source !== OBJECT_LIST_TAB_ID) workbenchTabs.recordOrigin(OBJECT_LIST_TAB_ID, source)
    workbenchTabs.setActive(OBJECT_LIST_TAB_ID)
  }
  /** 左树单击对象：只更新右侧对象列表的选中项，不切换连接、不激活页签、不创建详情页签。 */
  const focusCatalogObject = (item: Connection, root: string, selection: CatalogObjectSelection) => {
    const category = catalogCategory(root)
    const nextCategory = selection.kind === 'topic' ? 'topics' : category
    updateHomeList(item.id, { category: nextCategory, name: selection.title })
    setCatalogRoot(nextCategory, item.id)
  }
  /** 左树双击对象：打开/复用详情页签（不先切到对象列表页签）。 */
  const openCatalogObject = (item: Connection, root: string, selection: CatalogObjectSelection, fromTabId?: string) => {
    const source = fromTabId ?? workbenchTabs.currentActive()
    focusCatalogObject(item, root, selection)
    workbenchTabs.open(kafkaObjectTab(item.id, selection.kind === 'topic' ? 'topic' : 'group', selection.title) as { id: string }, { fromTabId: source })
  }
  useEffect(()=>{const prune=(old:Record<string,any>)=>{const entries=Object.entries(old).filter(([key])=>connections.some(c=>c.id===key));return entries.length===Object.keys(old).length?old:Object.fromEntries(entries)};setCatalogRoots(prune);setSourceRefresh(prune)},[connections])
  const [filterTarget, setFilterTarget] = useState<string>()
  useEffect(()=>{if(filterTarget && !connections.some(row=>row.id===filterTarget))setFilterTarget(undefined)},[connections,filterTarget])
  const [filterDraft, setFilterDraft] = useState<string[]>([])
  const [filterSearch, setFilterSearch] = useState('')
  const [filterSaving, setFilterSaving] = useState(false)
  const [filterError, setFilterError] = useState('')
  const [sourceRefresh, setSourceRefresh] = useState<Record<string, number>>({})
  const [connectionMenu, setConnectionMenu] = useState<MenuAnchor & {id:string}>()
  const onUnavailableRef = useRef(onUnavailable)
  onUnavailableRef.current = onUnavailable
  const host = useMemo(() => createWorkspaceHost(bridge, (message, id) => onUnavailableRef.current?.(message, id)), [bridge])
  // 渲染期就会被 useSqlWorkbenchTools 调用的 hostFor 闭包引用这里，声明必须早于任何调用方。
  const scopedHosts = useRef(new Map<string,{source:WorkspaceBridge;generation?:string;host:ReturnType<typeof createConnectionWorkspaceBridge>}>())
  const workspaceHostFor = (item: Connection) => {
    const cached = scopedHosts.current.get(item.id)
    if (cached?.source === host && cached.generation === item.generation) return cached.host
    const scoped = createConnectionWorkspaceBridge(host,item)
    scopedHosts.current.set(item.id,{source:host,generation:item.generation,host:scoped})
    return scoped
  }
  for(const key of scopedHosts.current.keys())if(!connections.some(row=>row.id===key))scopedHosts.current.delete(key)
  const catalogs = useWorkspaceCatalogs(host,connections)
  const folderList = useMemo(() => folders || [], [folders])
  // 搜索分两层：即时层只读缓存，全量搜索必须由「搜索全部」显式触发。
  const searchState = useConnectionSearch({connections, folders: folderList, cache: catalogs.cache, cacheTick: catalogs.cacheTick, query: search})
  const activeSearch = searchState.query
  /** 名称不命中、但已加载子级命中的连接：搜索时保留在树里并自动展开。 */
  const searchKeepIds = useMemo(() => new Set(searchState.index.connections.keys()), [searchState.index])
  const {cache,cacheTick}=catalogs
  // 当前浏览连接只共享一份目录控制器；页签执行按自己的 id 解析目标连接与 generation。
  const sqlController = useSqlCatalogController(connection, cache)
  const connectionFamily = clientWorkspaceDescriptor(connection.dialect).family
  const sqlCatalogs = useSqlBrowsingCatalogs({ connection: connectionFamily === 'sql' ? connection : undefined, cache, catalog: sqlController, showHint })
  const refreshConnection = useCallback((target: Connection) => {
    if (clientWorkspaceDescriptor(target.dialect).showsSchemaTree) void refreshCatalogLayer(cache, target, { layer: 'connection' }).catch(() => {})
    setSourceRefresh(previous => ({ ...previous, [target.id]: (previous[target.id] || 0) + 1 }))
  }, [cache])
  const schema = sqlController.schema || connection.workbench?.schema || ''
  // 单个与批量关闭共用同一入口。弹窗在工作台顶层，隐藏页签也能确认。
  const requestCloseTab = async (id: string): Promise<boolean> => {
    const tab = workbenchTabs.currentTabs().find(item => item.id === id)
    if (!tab || askingClose.current) return false
    const runtime = workbenchTabs.runtimeMap.current.get(id)
    const draft = workbenchTabs.readDraft(id)
    let candidate = tab
    let canSave = !!runtime?.saveHandle
    if (tab.unverified && tab.binding && !tab.gridDirty) {
      askingClose.current = true
      try {
        const target = connectionsRef.current.find(row => row.id === tabConnectionId(tab))
        // 比对恢复时的确切版本。远端已换版也不能把未改动的旧正文误判为本地修改。
        const saved = target && await workspaceHostFor(target).templates?.('knowledge-template-get', {
          id: tab.binding.entryId, connectionId: target.id,
        }) as { id: string; version: number; originalSql?: string } | undefined
        const current = workbenchTabs.currentTabs().find(row => row.id === id)
        if (!current || runtime !== workbenchTabs.runtimeMap.current.get(id) || draft !== workbenchTabs.readDraft(id)
          || current.binding?.entryId !== tab.binding.entryId || current.binding.version !== tab.binding.version) return false
        const matches = saved?.id === tab.binding.entryId && saved.version === tab.binding.version && saved.originalSql === draft
        candidate = { ...current, dirty: current.dirty || !matches }
      } catch (error) {
        if (!isUnavailableSqlEntry(error)) {
          showHint('无法核对知识库正文，已保留页签，请打开后重试。', 'error')
          return false
        }
        candidate = { ...tab, dirty: true }
        canSave = false
      } finally {
        askingClose.current = false
      }
    }
    const mode = tabCloseMode(candidate, draft, canSave)
    if (mode !== 'close') {
      askingClose.current = true
      try {
        const name = tab.binding?.title || tab.dataId || tab.name || '未命名查询'
        const ok = mode === 'guard'
          ? await allowNavigation({ connectionId: tabConnectionId(tab) || connection.id, pageId: id }, 'close-page')
          : await new Promise<boolean>(resolve => setCloseAsk({ id, name, mode, resolve }))
        if (!ok || runtime !== workbenchTabs.runtimeMap.current.get(id)) return false
        const current = workbenchTabs.currentTabs().find(item => item.id === id)
        if (!current || (current.gridDirty && !tab.gridDirty) || draft !== workbenchTabs.readDraft(id)) return false
      } finally {
        askingClose.current = false
      }
    }
    workbenchTabs.close(id)
    return true
  }
  const requestCloseTabs = async (ids: readonly string[]) => {
    for (const id of ids) if (!await requestCloseTab(id)) break
  }
  const finishClose = (ok: boolean) => {
    closeAsk?.resolve(ok)
    setCloseAsk(undefined)
  }
  const saveThenClose = async () => {
    if (!closeAsk || closeBusy) return
    const runtime = workbenchTabs.runtimeMap.current.get(closeAsk.id)
    setCloseBusy(true)
    let ok = false
    try {
      ok = !!(await runtime?.saveHandle?.()) && !!runtime?.saveHandle
    } catch {
      // 保存异常与未保存成功都保留页签，终止批量关闭。
    } finally {
      setCloseBusy(false)
      if (!ok) showHint('未能确认全部修改已保存，已保留页签。', 'error')
      finishClose(ok)
    }
  }
  /** 页签目标连接的可执行库：共享控制器当前库 → 页签已保存库 → 目录默认库。 */
  const schemaForConnection = (target: Connection) => {
    if (clientWorkspaceDescriptor(target.dialect).family !== 'sql') return ''
    return getSqlCatalogController(target, cache).schema || resolveTabSchema(target, { id: '', kind: 'sql', target: { connectionId: target.id, schema: '' } } as NavigationItem, cache)
  }
  /**
   * 查询页签的唯一实现：所有数据源共用同一套壳——同样的 id 规则、命名、归属与关闭行为，
   * 只有页签内容按 family 不同（SQL 是 SQL 编辑器，Kafka/Redis 是命令台）。
   * 草稿写在 tab runtime，不进入结构 store；关闭后 runtime 一并删除。
   */
  const createQueryTab = (target: Connection, targetSchema: string, draft = '', extra?: { title?: string; binding?: NavigationItem['binding']; fromTabId?: string }) => {
    const kind = clientWorkspaceDescriptor(target.dialect).family === 'sql' ? 'sql' : 'query'
    if (kind === 'sql' && workbenchTabs.currentTabs().filter(tab => tab.kind === 'sql').length >= WORKBENCH_TAB_MAX) {
      showHint(`最多打开 ${WORKBENCH_TAB_MAX} 个 SQL 页签，请先关闭不需要的页签。`)
      return
    }
    return openQueryTab(workbenchTabs, target, {
      kind,
      schema: targetSchema,
      text: draft,
      ...extra,
      connectionNameOf: id => connectionsRef.current.find(row => row.id === id)?.name,
    }).id
  }
  const createSqlTab = (connectionId: string, input: { schema?: string; sql?: string; title?: string; binding?: NavigationItem['binding']; fromTabId?: string }) => {
    const target = connectionsRef.current.find(row => row.id === connectionId)
    if (!target) return
    createQueryTab(target, input.schema ?? schemaForConnection(target), input.sql || '', { title: input.title, binding: input.binding, fromTabId: input.fromTabId })
  }
  const openObjectTab = (connectionId: string, schemaName: string, name: string, objectKind: 'table' | 'view', sub?: string, fromTabId?: string) => {
    const id = `object:${connectionId}:${schemaName}:${objectKind}:${name}`
    const source = fromTabId ?? workbenchTabs.currentActive()
    const existing = workbenchTabs.currentTabs().find(tab => tab.id === id)
    if (existing) {
      if (sub && existing.sub !== sub) workbenchTabs.patchTab(id, tab => ({ ...tab, sub }))
      workbenchTabs.activateFromPage(id, source)
      return
    }
    workbenchTabs.open({ id, kind: 'object', schema: schemaName, name, objectKind, ownerConnectionId: connectionId, ...(sub ? { sub } : {}) }, { fromTabId: source })
  }
  const savedQueryOpening = useRef(new Set<string>())
  const openCommandQueryFor = async (connectionId: string, text = '', binding?: { entryId: string; version: number; title: string }) => {
    const fromTabId = workbenchTabs.currentActive()
    const target = connectionsRef.current.find(row => row.id === connectionId)
    if (!target) return
    if (!binding) { createQueryTab(target, '', text, { fromTabId }); return }
    const openingKey = `${connectionId}\0${binding.entryId}`
    if (savedQueryOpening.current.has(openingKey)) return
    savedQueryOpening.current.add(openingKey)
    try {
      let latest = { id: binding.entryId, version: binding.version, title: binding.title, text }
      const host = workspaceHostFor(target)
      if (host.templates) {
        try {
          const raw = await host.templates('knowledge-get', { id: binding.entryId, connectionId: target.id }) as { id?: string; version?: number; title?: string; text?: string }
          if (raw?.id && typeof raw.text === 'string') latest = { id: raw.id, version: raw.version ?? binding.version, title: raw.title || binding.title, text: raw.text }
        } catch { /* 快照仍可打开；页签激活时会再次校验远端版本。 */ }
      }
      const existing = workbenchTabs.currentTabs().find(tab => tab.kind === 'query' && tabConnectionId(tab) === connectionId && tab.binding?.entryId === binding.entryId)
      if (existing) {
        if (!existing.dirty) {
          workbenchTabs.writeDraft(existing.id, latest.text)
          workbenchTabs.patchTab(existing.id, tab => ({
            ...tab, name: latest.title,
            binding: { entryId: latest.id, version: latest.version, title: latest.title },
            bindingConnectionId: connectionId, savedExperience: true, dirty: false,
            contentEpoch: (tab.contentEpoch || 0) + 1,
          }))
        }
        workbenchTabs.activateFromPage(existing.id, fromTabId)
        return
      }
      createQueryTab(target, '', latest.text, { title: latest.title, binding: { entryId: latest.id, version: latest.version, title: latest.title }, fromTabId })
    } finally {
      savedQueryOpening.current.delete(openingKey)
    }
  }
  const openQuery = (targetSchema?: string, sqlText = '') => createQueryTab(connection, targetSchema ?? schema, sqlText)
  /**
   * 连接右键的「新建查询」：与「＋」同源。
   * 先让目标连接成为浏览上下文；SQL 源再确保库列表已加载——
   * 从未打开过的连接解析不出库，页签建出来右侧就没有编辑器。
   */
  const openQueryFor = async (connectionId: string, fromTabOverride?: string, requestedSchema?: string) => {
    const fromTabId = fromTabOverride ?? workbenchTabs.currentActive()
    const target = connectionsRef.current.find(row => row.id === connectionId)
    if (!target) return
    await pickConnection(connectionId)
    if (clientWorkspaceDescriptor(target.dialect).family !== 'sql') { createQueryTab(target, '', '', { fromTabId }); return }
    if (requestedSchema) { createQueryTab(target, requestedSchema, '', { fromTabId }); return }
    const resolved = schemaForConnection(target)
    if (resolved) { createQueryTab(target, resolved, '', { fromTabId }); return }
    if (target.live) await refreshCatalogLayer(cache, target, { layer: 'connection' }, undefined, { cascade: false }).catch(() => {})
    createQueryTab(target, schemaForConnection(target), '', { fromTabId })
  }
  const sqlTools = useSqlWorkbenchTools({
    connections,
    hostFor: connectionId => {
      const target = connectionsRef.current.find(row => row.id === connectionId)
      return target ? workspaceHostFor(target) : undefined
    },
    cache, navigation: workbenchTabs, createSqlTab, openObjectTab, showHint,
  })
  const treeBusy = sqlController.treeBusy
  useEffect(() => {
    setExpandedIds(ids => {
      // 断开/连接失败的连接不保留展开记录：离线目录没有可用数据，重连成功后自动展开第一级。
      const next = ids.filter(id => {
        const item = connections.find(row => row.id === id)
        if (!item) return false
        const recovering = item.lifecycle?.kind === 'recover' || item.lifecycle?.status === 'queued' || item.lifecycle?.status === 'running'
        return !!item.live || recovering
      })
      return next.length===ids.length && next.every((id,index)=>id===ids[index])?ids:next
    })
  }, [connections])
  // 连接从离线变为在线时自动展开该连接的第一级；用户手动折叠后 previousLive 仍记录在线，不会被后续更新重新展开。
  useEffect(() => {
    const previous = previousLive.current ?? new Set<string>()
    const { newlyLive, nextLive } = advanceLiveConnections(previous, connections)
    previousLive.current = nextLive
    if (!newlyLive.length) return
    setExpandedIds(ids => {
      const next = [...ids, ...newlyLive.filter(id => !ids.includes(id))]
      return next.length === ids.length ? ids : next
    })
  }, [connections])
  // SQL 等无显式目录树根来源的连接，按可用数据库归一化默认根。
  useEffect(() => {
    const roots = catalogChildren(connection)
    if (!clientModules.get(connection.dialect).tree?.render) setCatalogRoot(current => preferredCatalogRoot(roots, current, connection.workbench?.visibleSchemas))
  }, [connection.id, connection.dialect, connection.generation, connection.databases, connection.workbench?.visibleSchemas])
  const searchNeedle = activeSearch.trim().toLocaleLowerCase()
  const match = (name: string) => !searchNeedle || name.toLocaleLowerCase().includes(searchNeedle)
  const visibleConnections = connections.filter(item => match(item.name) || item.id === connection.id || searchKeepIds.has(item.id))
  const visibleConnectionIds = visibleConnections.map(item => item.id).join('\0')
  useEffect(() => { if (collapsed) setConnectionMenu(undefined) }, [collapsed])
  useEffect(() => {
    setConnectionMenu(current => current && visibleConnectionIds.split('\0').includes(current.id) ? current : undefined)
  }, [visibleConnectionIds])
  const filterConnection = filterTarget ? connections.find(item => item.id === filterTarget) : undefined
  const filterItems = useMemo(() => {
    if (!filterConnection) return []
    if (clientWorkspaceDescriptor(filterConnection.dialect).showsSchemaTree) return schemaCatalogChildren(cache.schemasSnapshot(filterConnection) || [])
    return catalogChildren(filterConnection)
  }, [cache, cacheTick, filterConnection])
  const filterCopy = filterConnection && !clientWorkspaceDescriptor(filterConnection.dialect).showsSchemaTree
    ? catalogFilterCopy(clientModules.get(filterConnection.dialect).tree?.filterNoun || '项')
    : sqlCatalogFilterCopy
  const filterCaseInsensitive = !!filterConnection && clientWorkspaceDescriptor(filterConnection.dialect).showsSchemaTree && dialectCapabilities(filterConnection.dialect).namespaceCaseInsensitive
  /**
   * 侧栏外框里除了内容之外的固定开销：5px 拖拽线 + 滚动条槽 + 1px 卡片描边预留。
   * 三块都由 CSS 常量决定，从渲染结果反算，避免 state 与真实宽度脱节。
   */
  const sidebarChromeWidth = () => {
    const node = sideRef.current
    if (!node) return PANE_GUTTER + 15 + 1
    const styles = window.getComputedStyle(node)
    const scrollbar = Number.parseFloat(styles.getPropertyValue('--db-scrollbar-gutter')) || 15
    // 浮卡描边改由 box-shadow 绘制（borderRightWidth 为 0），1px 仍由 padding-left 预留在内容侧。
    const border = Number.parseFloat(styles.borderRightWidth) || 1
    return PANE_GUTTER + scrollbar + border
  }
  const renderedSideContentWidth = () => {
    const node = sideRef.current
    if (!node) return sideWidth ?? (compactTier ? 176 : 236)
    return Math.max(0, node.getBoundingClientRect().width - sidebarChromeWidth())
  }
  const startResize = useDragResize((start, next) => {
    const origin = resizeOrigin.current
    if (!origin) return
    const delta = next.clientX - start.clientX
    if (origin.collapsed) {
      if (delta <= 0) return
      setCollapsed(false)
      // 收起浮卡宽 25（描边由 box-shadow 绘制，不占布局），展开后内容宽 = 25 + delta − 固定开销（含左侧 1px 预留）；不减去这 21px 会让分隔条比指针多跑一截。
      setSideWidth(Math.round(Math.min(SIDEBAR_MAX, Math.max(0, PANE_RAIL + delta - sidebarChromeWidth()))))
      return
    }
    const width = origin.width + delta
    // 只有拖到最左才收起；其余宽度连续生效，不再一越线就折叠。
    if (width <= SIDEBAR_COLLAPSE) { setCollapsed(true); return }
    setCollapsed(false)
    // 宽度取整：clientX 在缩放屏上是小数，侧栏宽度带小数会把右侧主区整体推到半像素。
    setSideWidth(Math.round(Math.min(SIDEBAR_MAX, width)))
  }, () => {
    if (!resizeOrigin.current) return
    resizeOrigin.current = undefined
    // 从收起轨拖出来时宽度保持连续（可能落在 0–72 的过渡带），松手才决定是否回落到图标轨。
    if (renderedSideContentWidth() < SIDEBAR_COLLAPSE) setCollapsed(true)
  })
  const beginResize = (event: React.PointerEvent) => {
    // 起始宽度取实际渲染值，而不是 state：侧栏有「保底主区宽」上限，state 被夹住时
    // 用旧 state 会让前几十像素空拖，表现为「拖了没反应 / 位置不准」。
    resizeOrigin.current = { width: renderedSideContentWidth(), collapsed }
    startResize(event)
  }
  const actionSequence = useRef(0)
  const [sqlMenu, setSqlMenu] = useState<MenuAnchor & { connectionId: string; schema: string; name: string; objectKind: 'table' | 'view' }>()
  // 页签条是工作台级的稳定集合（查询跨连接常驻），点连接不再改 active，因此不需要「每连接上次页签」。
  /** 每个连接首次访问时补齐默认页签（对象列表 + 非 Nacos 的 AI）；同一连接关闭后的默认页签不重复补回。 */
  const ensuredConnectionTabs = useRef(new Set<string>())
  const ensureConnectionTabs = (id: string) => {
    const target = connectionsRef.current.find(row => row.id === id)
    const family = target ? clientWorkspaceDescriptor(target.dialect).family : 'sql'
    const key = `${id}\0${family}`
    if (ensuredConnectionTabs.current.has(key)) return
    ensuredConnectionTabs.current.add(key)
    workbenchTabs.setTabs(previous => connectionDefaultTabs(previous, { connectionId: id, family, homeId: OBJECT_LIST_TAB_ID, homeKind: OBJECT_LIST_TAB_KIND, aiId: aiTabId(id) }))
  }
  useEffect(() => {
    for (const key of [...ensuredConnectionTabs.current]) {
      const [id, family] = key.split('\0')
      const row = connections.find(item => item.id === id)
      if (!row || clientWorkspaceDescriptor(row.dialect).family !== family) ensuredConnectionTabs.current.delete(key)
    }
  }, [connections])
  useEffect(() => {
    ensureConnectionTabs(connection.id)
  }, [connection.id, connection.dialect])
  useEffect(() => {
    if (!workbenchTabs.active && workbenchTabs.tabs.some(tab => tab.id === OBJECT_LIST_TAB_ID)) workbenchTabs.setActive(OBJECT_LIST_TAB_ID)
  }, [workbenchTabs.active, workbenchTabs.tabs, workbenchTabs.setActive])
  const pickConnection = async (id: string) => {
    const result = await onPick(id)
    if (result === false) return false
    ensureConnectionTabs(id)
    // 点连接只切「后台上下文」（左树高亮、对象页签内容、状态行、后续动作的目标连接），
    // 前台页签不动：正在看的查询/详情不会被抢走，也不会因为换连接而乱跳。
    return result
  }
  /** 双击连接行：切到该连接并打开/复用全局对象页签。 */
  const openConnectionHome = async (id: string) => {
    const target = connectionsRef.current.find(row => row.id === id)
    if (!target || !target.live) return
    if (await pickConnection(id) === false) return
    setPickedConnectionId(undefined)
    activateObjectList()
  }
  // 连接被删除后释放其共享目录控制器；仍在的连接改配置或断开都不清目录控制器。
  const knownConnectionIds = useRef<Set<string>>(new Set(connections.map(row => row.id)))
  useEffect(() => {
    const nextIds = new Set(connections.map(row => row.id))
    for (const id of knownConnectionIds.current) if (!nextIds.has(id)) disposeSqlCatalogController(cache, id)
    knownConnectionIds.current = nextIds
  }, [connections, cache])
  // 页签「定位」：只动左树，不切走当前页签。请求一次性消费；连接不在当前浏览上下文时先切换，等 connection 提交后只应用一次。
  useEffect(() => {
    if (!locateRequest) return
    const request = locateRequest
    const target = connectionsRef.current.find(row => row.id === request.connectionId)
    if (!target) {
      setLocateRequest(current => current?.nonce === request.nonce ? undefined : current)
      return
    }
    // 左栏收起时先展开；窄屏打开抽屉，保证目标行有真实布局可供滚动。
    if (narrow) setDrawerOpen(true)
    else setCollapsed(false)
    if (connection.id !== request.connectionId) {
      const attempt = locatePickAttemptRef.current
      if (attempt?.nonce === request.nonce) {
        // 等待切换期间用户已切到第三个连接：作废本次定位，不把用户拉回去。
        if (connection.id !== attempt.fromId) setLocateRequest(current => current?.nonce === request.nonce ? undefined : current)
        return
      }
      locatePickAttemptRef.current = { nonce: request.nonce, fromId: connection.id }
      const clearOnFailure = () => setLocateRequest(current => current?.nonce === request.nonce ? undefined : current)
      void pickConnection(request.connectionId).then(result => { if (result === false) clearOnFailure() }).catch(clearOnFailure)
      return
    }
    locatePickAttemptRef.current = undefined
    // 清空树内搜索，避免过滤条件把目标连接/数据库藏起来。
    setSearch('')
    setPickedConnectionId(undefined)
    setExpandedIds(ids => ids.includes(target.id) ? ids : [...ids, target.id])
    setLocateReveal({ connectionId: request.connectionId, nonce: request.nonce })
    const family = clientWorkspaceDescriptor(target.dialect).family
    if (family === 'sql' && request.schema) {
      const controller = getSqlCatalogController(target, cache)
      if (controller.schema !== request.schema) controller.onSchema(request.schema)
      const focus = controller.treeFocus
      if (!focus || focus.kind !== 'schema' || focus.schema !== request.schema) {
        controller.onTreeFocus({ kind: 'schema', schema: request.schema })
      }
    }
    if (family === 'kafka' && request.root) setCatalogRoot(request.root, target.id)
    // 请求立即消费：后续连接切换 / 窗口尺寸变化不再重放本次定位。
    setLocateRequest(undefined)
    locateRunRef.current?.cancel()
    let done = false
    let observer: MutationObserver | undefined
    let frame: number | undefined
    let schemaDeadline: ReturnType<typeof setTimeout> | undefined
    let hardDeadline: ReturnType<typeof setTimeout> | undefined
    let flashTimer: ReturnType<typeof setTimeout> | undefined
    let flashedRow: HTMLElement | undefined
    const startedAt = Date.now()
    const disableWatch = () => {
      observer?.disconnect()
      observer = undefined
      if (frame !== undefined) { cancelAnimationFrame(frame); frame = undefined }
      if (schemaDeadline) { clearTimeout(schemaDeadline); schemaDeadline = undefined }
      if (hardDeadline) { clearTimeout(hardDeadline); hardDeadline = undefined }
    }
    const cancelRun = () => {
      done = true
      disableWatch()
      if (flashTimer) { clearTimeout(flashTimer); flashTimer = undefined }
      flashedRow?.classList.remove('db-locate-flash')
      flashedRow = undefined
      if (locateRunRef.current?.cancel === cancelRun) locateRunRef.current = undefined
    }
    const rowVisible = (row: HTMLElement | undefined) => {
      if (!row) return false
      const rect = row.getBoundingClientRect()
      return rect.width > 0 && rect.height > 0
    }
    // 只在目标连接卡片内部找行，避免在大目录下反复扫描整棵树。
    const findRows = () => {
      const side = sideRef.current
      if (!side) return {}
      let card: HTMLElement | undefined
      for (const node of side.querySelectorAll<HTMLElement>('[data-tree-kind="connection"][data-tree-id]')) {
        if (node.dataset.treeId === request.connectionId) { card = node; break }
      }
      if (!card) return {}
      const connectionRow = card.querySelector<HTMLElement>(':scope > .db-tree-branch > .db-tree-row') || card
      let schemaTarget: HTMLElement | undefined
      if (request.schema) {
        for (const node of card.querySelectorAll<HTMLElement>('.db-tree-row[data-tree-schema]')) {
          if (node.dataset.treeSchema === request.schema) { schemaTarget = node; break }
        }
      }
      return { connectionRow, schemaTarget }
    }
    const reveal = (row: HTMLElement) => {
      if (done) return
      done = true
      disableWatch()
      row.scrollIntoView({ block: 'center', inline: 'nearest' })
      row.classList.remove('db-locate-flash')
      void row.offsetWidth
      row.classList.add('db-locate-flash')
      flashedRow = row
      flashTimer = setTimeout(() => {
        row.classList.remove('db-locate-flash')
        if (flashedRow === row) flashedRow = undefined
        flashTimer = undefined
      }, 1200)
    }
    const scan = () => {
      if (done) return
      const { connectionRow, schemaTarget } = findRows()
      if (!rowVisible(connectionRow)) return
      if (request.schema && rowVisible(schemaTarget)) {
        reveal(schemaTarget!)
        return
      }
      // SQL 数据库行随目录异步渲染：等待期过后回退到连接行。
      if (request.schema && family === 'sql' && target.live && Date.now() - startedAt < 1500) return
      reveal(connectionRow!)
    }
    locateRunRef.current = { cancel: cancelRun }
    const side = sideRef.current
    if (side) {
      if (typeof MutationObserver === 'function') {
        observer = new MutationObserver(() => { scan() })
        observer.observe(side, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'aria-hidden'] })
      }
      if (request.schema && family === 'sql' && target.live) {
        schemaDeadline = setTimeout(() => { schemaDeadline = undefined; scan() }, 1500)
      }
      hardDeadline = setTimeout(() => { if (!done) cancelRun() }, 3000)
      frame = requestAnimationFrame(() => { frame = undefined; scan() })
    }
  }, [locateRequest, connection.id, narrow, cache])
  // 卸载时停止仍在等待的定位观察者与高亮定时器。
  useEffect(() => () => { locateRunRef.current?.cancel() }, [])
  /** 左树动作直接作用在动作所属连接上：先切后台浏览上下文，但页签内容与草稿不依赖浏览连接。 */
  const treeAction = async (item: Connection, payload: WorkspaceAction['payload']) => {
    const family = clientWorkspaceDescriptor(item.dialect).family
    // Kafka 左树单击只更新本地选中/分类，不切浏览连接、不激活对象页签。
    if (family === 'kafka' && payload.kind === 'catalog') {
      setCatalogRoot(payload.root, item.id)
      if (payload.selection) focusCatalogObject(item, payload.root, payload.selection)
      else updateHomeList(item.id, { category: catalogCategory(payload.root) })
      return
    }
    const actionId = ++actionSequence.current
    const fromTabId = workbenchTabs.currentActive()
    if (item.id !== connection.id && await pickConnection(item.id) === false) return
    if (actionSequence.current !== actionId) return
    const controller = getSqlCatalogController(item, cache)
    if (payload.kind === 'catalog') {
      setCatalogRoot(payload.root, item.id)
      if (payload.selection) {
        focusCatalogObject(item, payload.root, payload.selection)
        return
      }
      if (family === 'kafka') updateHomeList(item.id, { category: catalogCategory(payload.root) })
      activateObjectList(fromTabId)
      return
    }
    if (payload.kind === 'open-catalog-object') {
      openCatalogObject(item, payload.root, payload.selection, fromTabId)
      return
    }
    if (payload.kind === 'focus') {
      controller.onTreeFocus(payload.focus)
      if (payload.focus) {
        controller.onSchema(payload.focus.schema)
        // 左树点表 / 视图 / 查询只切对象页内的列表分类与选中行，始终落在全局唯一的对象页签。
        updateHomeList(item.id, listStateFromFocus(payload.focus))
        activateObjectList(fromTabId)
      }
      return
    }
    if (payload.kind === 'open-object') {
      controller.onSchema(payload.schema)
      controller.onTreeFocus({ kind: 'table', schema: payload.schema, table: payload.name, objectKind: payload.objectKind })
      updateHomeList(item.id, { category: payload.objectKind === 'view' ? 'views' : 'tables', schema: payload.schema, name: payload.name })
      openObjectTab(item.id, payload.schema, payload.name, payload.objectKind, undefined, fromTabId)
      return
    }
    if (payload.kind === 'queries') {
      const schemaName = payload.scope.schema || controller.schema
      if (schemaName) controller.onSchema(schemaName)
      updateHomeList(item.id, { category: 'queries', schema: schemaName })
      activateObjectList(fromTabId)
      return
    }
    if (payload.kind === 'new-query') { void openQueryFor(item.id, fromTabId, payload.schema); return }
    if (payload.kind === 'knowledge') { sqlTools.handleTreeKnowledge(item.id, controller.schema || item.workbench?.schema || '', payload.id, payload.action); return }
    if (payload.kind === 'menu') {
      controller.onSchema(payload.schema)
      controller.onTreeFocus({ kind: 'table', schema: payload.schema, table: payload.name, objectKind: payload.objectKind })
      setSqlMenu({ connectionId: item.id, schema: payload.schema, name: payload.name, objectKind: payload.objectKind, element: payload.event.currentTarget as HTMLElement | null, x: payload.event.clientX, y: payload.event.clientY })
    }
  }
  const describeOwnedTab = (item: NavigationItem) => describeOwnedWorkspaceTab(item, connections)
  const stripExtraTabs: WorkspaceTab[] = selectStripTabs(workbenchTabs.tabs, {
    browsingConnectionId: connection.id,
    knownConnectionIds: new Set(connections.map(row => row.id)),
    excludeKinds: new Set([OBJECT_LIST_TAB_KIND, 'ai']),
    describe: describeOwnedTab,
  })
  // 页签目标按 id 解析当前连接；连接改配置/断开都不改变页签的显示与草稿。
  const activeTab = workbenchTabs.tabs.find(item => item.id === workbenchTabs.active)
  const activeSqlTab = activeTab && (activeTab.kind === 'sql' || activeTab.kind === 'query') ? activeTab : undefined
  const activeTarget = activeSqlTab?.target ? resolveTabTarget(activeSqlTab.target, connections) : undefined
  const targetIssue = activeTarget && activeTarget.status !== 'ready' ? activeTarget : undefined
  // 知识库条目按连接隔离：页签切到别的连接后，原条目仍属原连接，保存会在新连接下新建一条。
  const foreignBinding = activeSqlTab?.binding && activeSqlTab.bindingConnectionId && activeSqlTab.bindingConnectionId !== activeSqlTab.target?.connectionId
    ? { title: activeSqlTab.binding.title, owner: connections.find(row => row.id === activeSqlTab.bindingConnectionId)?.name || '已删除的连接' }
    : undefined
  // 对象页签是全局唯一的家：内容跟随当前浏览连接，所有数据源都有（取不到对象列表的源整块换成概览）。
  // 对象与 AI 都钉在页签条最左（pinned）：查询再多、滚到哪一段，它们都不动。
  const objectPinnedLabel = <span className="db-task-pinned"><Table2 className="db-task-pinned-icon" size={14} strokeWidth={1.7} aria-hidden="true" /><span className="db-task-fit" data-label="对象"><span className="db-task-fit-text">对象</span></span></span>
  const aiPinnedLabel = <span className="db-task-pinned"><Sparkles className="db-task-pinned-icon" size={14} strokeWidth={1.7} aria-hidden="true" /><span className="db-task-fit" data-label="AI"><span className="db-task-fit-text">AI</span></span></span>
  const objectListTab: WorkspaceTab = { id: OBJECT_LIST_TAB_ID, kind: OBJECT_LIST_TAB_KIND, closable: false, pinned: true, label: objectPinnedLabel, labelText: '对象', title: connection.name }
  const currentFamily = clientWorkspaceDescriptor(connection.dialect).family
  const aiTab = currentFamily === 'nacos' ? undefined : workbenchTabs.tabs.find(item => (item as { kind?: string; ownerConnectionId?: string }).kind === 'ai' && (item as { ownerConnectionId?: string }).ownerConnectionId === connection.id)
  const aiStripTab: WorkspaceTab | undefined = aiTab
    ? { id: aiTab.id, kind: 'ai', closable: false, pinned: true, label: aiPinnedLabel, labelText: 'AI', title: `AI 查询 · ${connection.name}` }
    : undefined
  const stripTabs: WorkspaceTab[] = [objectListTab, ...(aiStripTab ? [aiStripTab] : []), ...stripExtraTabs]
  // 点连接不改 active：正在看的详情/配置页签属于别的连接时，也要留在条上并保持高亮。
  if (activeTab && !stripTabs.some(tab => tab.id === activeTab.id)) {
    const activeStripTab: WorkspaceTab | undefined = activeTab.kind === 'ai'
      ? { id: activeTab.id, kind: 'ai', closable: false, pinned: true, label: aiPinnedLabel, labelText: 'AI', title: `AI 查询 · ${connections.find(row => row.id === activeTab.ownerConnectionId)?.name || '已删除的连接'}` }
      : describeOwnedTab(activeTab)
    if (activeStripTab) stripTabs.push(activeStripTab)
  }
  // 拖拽排序只回填可见页签的槽位：钉住页签与其他未出条的页签位置不变，序号也不动。
  const reorderStripTabs = useCallback((orderedIds: string[]) => {
    workbenchTabs.setTabs(previous => {
      const next = applyVisibleOrder(previous, orderedIds)
      return next === previous ? previous : [...next]
    })
  }, [workbenchTabs.setTabs])
  // 「新建」入口的唯一出口：只有一项，点 ＋ 直接执行，不再弹菜单。
  // 「新建查询」是所有数据源共用的同一个动作：同一个壳，内容按 family 不同。
  const newTaskActions: WorkspaceTaskAction[] = (() => {
    // Nacos 没有独立的查询编辑器：动作只占位不显示，避免切到 Nacos 时页签条左右跳动。
    return [{ id: 'query', label: '新建查询', shortLabel: '查询', disabled: !connection.live || (currentFamily === 'sql' && !schema), hidden: currentFamily === 'nacos', onOpen: () => openQuery() }]
  })()
  const rowRef = useRef<HTMLDivElement>(null)
  const tabStageRef = useRef<HTMLDivElement>(null)
  const { width: rowWidth } = usePanelSize(rowRef)
  const activeOwnerConnection = activeTab
    ? connections.find(row => row.id === (tabConnectionId(activeTab) || connection.id))
    : connection
  const activeConnection = activeOwnerConnection || connection
  const renderMissingTab = (tab: NavigationItem) => {
    const text = tab.kind === 'sql' || tab.kind === 'query' ? workbenchTabs.readDraft(tab.id) : ''
    const readable = tab.kind === 'sql' || tab.kind === 'query'
    return <div style={{display:'flex',flexDirection:'column',gap:8,padding:16,height:'100%',minHeight:0,overflow:'auto'}}>
      <div style={{display:'flex',alignItems:'flex-start',gap:8}}><TabBackButton /><div className="db-info-note" role="status">{readable ? '页签的目标连接已删除，正文已只读保留，可复制或另存后关闭此页签。' : `页签的目标连接已删除${tab.name ? `（${tab.name}）` : ''}，内容无法恢复，仅可关闭此页签。`}</div></div>
      <div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
        {readable && <><button type="button" className="db-text-button" onClick={() => { void copyText(text) }}>复制{tab.kind === 'sql' ? ' SQL' : '内容'}</button>
          {tab.kind === 'sql' && <button type="button" className="db-text-button" onClick={() => saveSqlFile(tab.name || 'query', text)}>另存为 .sql</button>}</>}
        <button type="button" className="db-text-button" onClick={() => { void requestCloseTab(tab.id) }}>关闭页签</button>
      </div>
      {readable && <pre style={{margin:0,padding:12,borderRadius:6,background:'var(--db-surface-sunken, rgba(127,127,127,0.08))',overflow:'auto',whiteSpace:'pre-wrap',wordBreak:'break-word',fontFamily:'var(--db-font-mono, ui-monospace, monospace)',fontSize:13,lineHeight:1.5}}>{text}</pre>}
    </div>
  }
  const commandOpen = (connectionId: string, text = '', binding?: { entryId: string; version: number; title: string }) => { void openCommandQueryFor(connectionId, text, binding) }
  // 基础修订只随连接目标/目录数据变化；浏览连接切换只影响全局对象页签，避免让所有隐藏页签跟着重渲染。
  const tabHostBaseRevision = `${connections.map(item => `${item.id}:${item.generation || ''}:${item.live ? 1 : 0}:${item.name}:${item.dialect}:${item.environment || ''}:${JSON.stringify(item.workbench?.schema ?? '')}:${JSON.stringify(item.workbench?.visibleSchemas ?? [])}:${JSON.stringify(item.databases ?? [])}`).join('|')}\0${cacheTick}\0${sqlTools.templateEpoch}\0${JSON.stringify(sourceRefresh)}`
  const tabHostRevision = (tab: NavigationItem) => {
    if (tab.kind === OBJECT_LIST_TAB_KIND) {
      return `${tabHostBaseRevision}\0${connection.id}:${connection.generation || ''}:${connection.live ? 1 : 0}:${connection.dialect}\0${sqlController.schema}\0${JSON.stringify(catalogRoots)}`
    }
    const ownerId = tabConnectionId(tab)
    const owner = ownerId ? connections.find(item => item.id === ownerId) : undefined
    return owner && clientWorkspaceDescriptor(owner.dialect).family === 'kafka'
      ? `${tabHostBaseRevision}\0${JSON.stringify(catalogRoots)}`
      : tabHostBaseRevision
  }
  const renderTab = (tab: NavigationItem, active: boolean) => {
    const kind = tab.kind
    if (kind === OBJECT_LIST_TAB_KIND) {
      const family = connectionFamily
      const host = workspaceHostFor(connection)
      if (family === 'sql') return <SqlObjectListTab tab={tab} connection={connection} host={host} cache={cache} catalogs={sqlCatalogs} catalog={sqlController} navigation={workbenchTabs} active={active} tools={sqlTools} createSqlTab={createSqlTab} openObjectTab={openObjectTab} showHint={showHint}/>
      if (family === 'kafka') return <KafkaObjectListTab connection={connection} host={host} refreshToken={sourceRefresh[connection.id] || 0} active={active} navigation={workbenchTabs} onCatalogRoot={root => setCatalogRoot(root, connection.id)} openCommandQuery={commandOpen}/>
      if (family === 'redis') return <RedisObjectListTab connection={connection} host={host} refreshToken={sourceRefresh[connection.id] || 0} active={active} navigation={workbenchTabs} root={catalogRoots[connection.id] || connection.workbench?.schema || ''} openCommandQuery={commandOpen} onOpenConnection={() => { void pickConnection(connection.id) }}/>
      if (family === 'nacos') return <NacosObjectListTab connection={connection} host={host} root={catalogRoots[connection.id] || ''} active={active} navigation={workbenchTabs}/>
      return null
    }
    if (kind === 'sql') {
      if (!tab.target) return renderMissingTab(tab)
      const resolved = resolveTabTarget(tab.target, connections)
      if (resolved.status === 'missing') return renderMissingTab(tab)
      const target = resolved.connection
      return <SqlQueryTab tab={tab} connection={target} host={workspaceHostFor(target)} cache={cache} schema={resolveTabSchema(target, tab, cache)} schemas={tabSchemas(target, cache)} navigation={workbenchTabs} active={active} tools={sqlTools} setStatus={setStatus} requestCloseTab={id => { void requestCloseTab(id) }} onConnect={onConnect ? () => onConnect(target.id) : undefined}/>
    }
    const ownerId = tabConnectionId(tab)
    const owner = ownerId ? connections.find(row => row.id === ownerId) : undefined
    if (kind === 'query') {
      if (!owner) return renderMissingTab(tab)
      const family = clientWorkspaceDescriptor(owner.dialect).family
      const host = workspaceHostFor(owner)
      if (family === 'kafka') return <KafkaCommandTab tab={tab} connection={owner} host={host} navigation={workbenchTabs} active={active} openCommandQuery={commandOpen}/>
      if (family === 'redis') return <RedisCommandTab tab={tab} connection={owner} host={host} navigation={workbenchTabs} active={active} openCommandQuery={commandOpen}/>
    }
    if (kind === 'object') {
      if (!owner || !tab.name) return owner ? null : renderMissingTab(tab)
      const family = clientWorkspaceDescriptor(owner.dialect).family
      const host = workspaceHostFor(owner)
      if (family === 'sql') return <SqlObjectTab tab={tab} connection={owner} host={host} cache={cache} navigation={workbenchTabs} active={active} setStatus={setStatus}/>
      if (family === 'kafka') return <KafkaObjectTab tab={tab} connection={owner} host={host} refreshToken={sourceRefresh[owner.id] || 0} active={active} openCommandQuery={commandOpen}/>
      return null
    }
    if (kind === 'ai') {
      if (!owner) return renderMissingTab(tab)
      const family = clientWorkspaceDescriptor(owner.dialect).family
      const host = workspaceHostFor(owner)
      if (family === 'sql') return <SqlAiTab tab={tab} connection={owner} host={host} cache={cache} schema={resolveTabSchema(owner, tab, cache)} schemas={tabSchemas(owner, cache)} active={active} tools={sqlTools} createSqlTab={createSqlTab}
        onSchemaChange={next => workbenchTabs.patchTab(tab.id, current => current.target?.schema === next ? current : { ...current, target: { connectionId: current.target?.connectionId || owner.id, schema: next } } as NavigationItem)}/>
      if (family === 'kafka') return <KafkaAiTab connection={owner} host={host} createCommandQuery={commandOpen}/>
      if (family === 'redis') return <RedisAiTab connection={owner} host={host} createCommandQuery={commandOpen}/>
      return null
    }
    if (kind === 'activity') {
      // 「操作记录」页签已移除；恢复/残留的旧页签回退到对象列表页签，避免空白页。
      const ownerId = tabConnectionId(tab)
      const owner = ownerId ? connections.find(row => row.id === ownerId) : undefined
      if (owner && clientWorkspaceDescriptor(owner.dialect).family === 'nacos') return <NacosObjectListTab connection={owner} host={workspaceHostFor(owner)} root={catalogRoots[owner.id] || ''} active={active} navigation={workbenchTabs}/>
      return null
    }
    if (kind === 'config' || kind === 'detail' || kind === 'history' || kind === 'listeners' || kind === 'service') {
      if (!owner) return renderMissingTab(tab)
      if (clientWorkspaceDescriptor(owner.dialect).family !== 'nacos') return null
      return <NacosPageTab tab={tab} connection={owner} host={workspaceHostFor(owner)} navigation={workbenchTabs}/>
    }
    return null
  }
  const dockHighlight = readHomeList(workbenchTabs.tabs, connection.id)?.name || ''
  // 右栏连接/库/目标都按当前页签归属解析；左侧切换浏览连接只影响浏览侧兜底数据，不再隐藏已打开的页签 dock。
  const dockScope = resolveDockScopeBase({
    activeTab,
    connections,
    browsingConnection: connection,
    resolveSchema: (owner, tab) => resolveTabSchema(owner, tab, cache),
    browsing: {
      schema: sqlController.schema || connection.workbench?.schema || '',
      treeFocus: sqlController.treeFocus,
      objects: sqlCatalogs.objects as unknown as Record<string, unknown>[],
      highlight: dockHighlight,
    },
  })
  locateResolverRef.current = tabId => {
    const tab = tabsRef.current.find(row => row.id === tabId)
    if (!tab) return undefined
    return resolveTabLocateTarget({
      tab,
      connections: connectionsRef.current,
      browsing: connection,
      browsingSchema: sqlController.schema || connection.workbench?.schema || '',
      catalogRoots,
      schemaFor: (owner, row) => resolveTabSchema(owner, row, cache),
    })
  }
  // 稳定上下文：resolve 读最新 ref，组件只随所属页签自己的 revision 重渲染，不因 cacheTick/连接数组变化扩散到所有页签。
  const tabLocate = useMemo<TabLocateController>(() => ({
    resolve: tabId => {
      const target = locateResolverRef.current(tabId)
      return target
        ? { available: true, title: `定位到 ${target.label}` }
        : { available: false, title: '当前页面没有可定位的左侧连接' }
    },
    locate: locateTab,
  }), [locateTab])
  const menuConnection = sqlMenu ? connections.find(row => row.id === sqlMenu.connectionId) : undefined
  const menuCanWrite = !!menuConnection && menuConnection.live && canManualWrite(menuConnection.environment)
    && !!workspaceHostFor(menuConnection).maintenance && dialectCapabilities(menuConnection.dialect).supportsStructureMaintenance !== false
  return <ConfirmationHost><WorkspaceStructureProvider tabId={activeTab?.id || ''} liveTabIds={workbenchTabs.tabs.map(tab => tab.id)}><TabLocateProvider value={tabLocate}><section ref={shellRef} className={`db-shell${connectionFamily === 'kafka' ? ' db-kfk-shell' : ''}${narrow ? ' is-connection-compact' : ''}${drawerOpen ? ' is-connection-open' : ''}`} aria-label="数据库工作台">
    <WorkbenchTooltips/>
    <div className="db-shell-body">
      {narrow && drawerOpen && <DrawerBackdrop className="db-connection-backdrop" label="关闭连接导航" close={closeDrawer}/>}
      <aside onMouseDownCapture={event=>{if(event.detail===1)gestureTarget.current=(event.target as Element).closest<HTMLElement>('[data-connection-id]')?.dataset.connectionId}}
        onClickCapture={event=>{if(event.detail>1 && (event.target as Element).closest<HTMLElement>('[data-connection-id]')?.dataset.connectionId!==gestureTarget.current){event.preventDefault();event.stopPropagation()}}}
        onDoubleClickCapture={event=>{if((event.target as Element).closest<HTMLElement>('[data-connection-id]')?.dataset.connectionId!==gestureTarget.current){event.preventDefault();event.stopPropagation()}}}
        ref={sideRef} tabIndex={-1} className={`db-object-sidebar ${collapsed && !narrow ? 'is-collapsed' : ''} ${!narrow && sidebarContent <= 220 ? 'is-sidebar-narrow' : ''}`} style={collapsed && !narrow ? { width: PANE_RAIL } : { width: narrow ? 280 : `calc(${sidebarContent}px + ${PANE_GUTTER}px + var(--db-scrollbar-gutter) + var(--db-border-width))` }} aria-label="我的连接" aria-hidden={narrow && !drawerOpen ? true : undefined}>
        {narrow && <DrawerClose className="db-connection-drawer-close" label="关闭连接导航" close={closeDrawer}/>}
        <div hidden={collapsed && !narrow} style={{display:collapsed && !narrow?"none":"flex",flexDirection:"column",gridColumn:1,gridRow:2,minHeight:0,overflow:"visible"}}><ConnectionTreeList
          connections={connections}
          folders={folderList}
          activeId={connection.id}
          search={activeSearch}
          searchKeepIds={searchKeepIds}
          searchNotice={activeSearch.trim() ? <ConnectionSearchNotice query={activeSearch} index={searchState.index} status={searchState.status} onStart={searchState.start} onCancel={searchState.cancel}/> : undefined}
          searchControl={<SearchField label="搜索连接或对象" value={search} onChange={setSearch}/>}
          onAddConnection={onAdd}
          onRefreshCatalog={() => refreshConnection(connection)}
          onCollapse={() => setCollapsed(true)}
          onOpenBrowser={onOpenBrowser}
          onReturnDsh={onReturnDsh}
          onArrange={onArrange || noArrange}
          onDeleteMany={onDeleteMany}
          onCollapseAll={() => setExpandedIds([])}
          reveal={locateReveal}
          renderConnection={(item, drag, depth, picked, togglePick) => {
            const connecting = item.lifecycle?.status === 'queued' || item.lifecycle?.status === 'running' || !!startingConnections?.has(item.id)
            const selected = item.id === connection.id
            const SourceTree = clientModules.get(item.dialect).tree?.render
            const searchHit = searchState.index.connections.get(item.id)
            // 只有已加载子级命中时才由搜索展开，避免为了搜索去请求远端目录。
            const searchOpen = !!searchNeedle && !!searchHit && searchHit.schemas.size > 0
            const expanded = expandedIds.includes(item.id) || searchOpen
            return <ConnectionTreeBranch
              drag={onArrange ? drag : undefined}
              onMove={onArrange ? drag.onMove : undefined}
              key={item.id}
              item={item}
              depth={depth}
              sourceTree={SourceTree && expandedIds.includes(item.id) ? <SourceTree bridge={host} connection={item} selectedId={selected ? catalogRoot : undefined} selection={(() => {
                if (!selected) return undefined
                const list = readHomeList(workbenchTabs.tabs, item.id)
                if (!list?.name || (list.category !== 'topics' && list.category !== 'groups')) return undefined
                return { ref: `${list.category === 'topics' ? 'topic' : 'group'}:${encodeURIComponent(list.name)}`, title: list.name, kind: list.category === 'topics' ? 'topic' as const : 'group' as const, root: list.category }
              })()} refreshToken={sourceRefresh[item.id] || 0}
              onOpenQuery={queryItem => { void openCommandQueryFor(item.id, queryItem.text, { entryId: queryItem.id, version: queryItem.version, title: queryItem.title }) }}
              selectedQueryId={(() => {
                if (!selected) return undefined
                const current = workbenchTabs.tabs.find(tab => tab.id === workbenchTabs.active)
                if (current?.kind !== 'query' || !current.binding) return undefined
                if (tabConnectionId(current) !== item.id) return undefined
                return current.binding.entryId
              })()}
              onSelect={id => {void treeAction(item,{kind:"catalog",root:id})}}
              onOpenObject={(root, selection) => { void treeAction(item,{kind:"open-catalog-object",root,selection}) }} /> : clientWorkspaceDescriptor(item.dialect).showsSchemaTree && expanded ? <SqlConnectionTree item={item} cache={cache} selected={selected} schema={selected?schema:""} search={activeSearch} searchHit={searchHit} treeFocus={selected?sqlController.treeFocus:undefined} onPick={()=>{void onPick(item.id)}}
                            onFocus={next => {
                void treeAction(item,{kind:'focus',focus:next})
              }}
              onOpen={(schemaName, tableName, kind) => {
                void treeAction(item,{kind:'open-object',schema:schemaName,name:tableName,objectKind:kind})

              }}
              onMenu={(event, schemaName, tableName, kind) => {
                void treeAction(item,{kind:'menu',schema:schemaName,name:tableName,objectKind:kind,event:{clientX:event.clientX,clientY:event.clientY,currentTarget:event.currentTarget}})
              }}
              bridge={host}
              onQueries={scope => { void treeAction(item,{kind:'queries',scope}) }}
              onNewQuery={schemaName => { void treeAction(item,{kind:'new-query', ...(schemaName ? {schema:schemaName} : {})}) }}
              onKnowledge={(id, action) => { void treeAction(item,{kind:'knowledge',id,action}) }}
              onRenameKnowledge={(id, title) => sqlTools.renameKnowledge(item.id, id, title)}
 /> : undefined}
              selected={selected || pickedConnectionId === item.id}
              picked={picked}
              onTogglePick={togglePick}
              connecting={connecting}
              actionBlocked={busyConnections?.has(item.id) ? '此连接正在处理请求。' : undefined}
              treeBusy={!!item.live && (cache.schemasStatus(item)?.status === 'loading' || !!cache.schemasStatus(item)?.refreshing || selected && treeBusy)}
              search={activeSearch}
              expanded={expanded}
              overflow={connectionMenu?.id === item.id ? connectionMenu : undefined}
              {...(clientWorkspaceDescriptor(item.dialect).family === 'kafka'
                // Kafka 连接行：单击只做本地高亮，双击才提交连接并打开对象页签。
                ? { onPick: () => { setPickedConnectionId(item.id) }, onOpenConnection: () => { void openConnectionHome(item.id) } }
                // 其他数据源保持原有连接单击切换语义，不改变共享树默认行为。
                : { onPick: () => { void pickConnection(item.id) } })}
              onConnect={() => onConnect?.(item.id)}
              onRecovery={resume=>onRecovery?.(item.id,resume)}
              onCancelConnect={() => onCancelConnect?.(item.id)}
              onEdit={() => onEdit(item.id)}
              onCopy={command => onCopy?.(command)}
              onDisconnect={() => onDisconnect?.(item.id)}
              onDelete={() => onDelete?.(item.id)}
              onToggleExpanded={() => setExpandedIds(ids => ids.includes(item.id) ? ids.filter(id => id !== item.id) : [...ids, item.id])}
              onRefresh={() => refreshConnection(item)}
              // 连接右键的「新建」入口：SQL/Kafka 新建查询，Redis 新建命令台，Nacos 不提供（配置走对象页签）。
              {...(clientWorkspaceDescriptor(item.dialect).family === 'nacos' ? {} : {
                onNewQuery: () => { void openQueryFor(item.id) },
                newQueryLabel: clientWorkspaceDescriptor(item.dialect).family === 'redis' ? '新建命令台' : '新建查询',
                ...(clientWorkspaceDescriptor(item.dialect).family === 'sql' ? {
                  onRunSqlFile: () => setSqlFileTarget({ connectionId: item.id, schema: item.workbench?.schema || (selected ? schema : '') || '' }),
                } : {}),
              })}
              onFilter={() => {
                setFilterDraft(coerceVisibleSchemas(item.workbench?.visibleSchemas))
                setFilterSearch('')
                setFilterTarget(item.id)
              }}
              catalogRoot={selected ? catalogRoot : ''}
              onActivateRoot={id => {
                void treeAction(item,{kind:"catalog",root:id})
              }}
              onOpenOverflow={next => setConnectionMenu({id:item.id,...next})}
              onCloseOverflow={() => setConnectionMenu(current => current?.id === item.id ? undefined : current)}
            />
          }}
        /></div>
        <PaneGutter
          axis="x"
          collapsed={collapsed}
          onToggle={() => setCollapsed(value => !value)}
          onExpand={() => setCollapsed(false)}
          onResize={narrow ? undefined : beginResize}
        />
      </aside>
      <div className="db-shell-pane">
        {narrow && <button ref={triggerRef} type="button" className="db-icon-button db-connection-trigger" aria-label="打开连接导航" title="连接" aria-expanded={drawerOpen} onClick={()=>setDrawerOpen(value=>!value)}><FolderTree size={16}/></button>}
        {stripTabs.length > 0 && <WorkspaceTabs label="查询页签" tabs={stripTabs} active={workbenchTabs.active}
          reorderable
          onReorder={reorderStripTabs}
          onActivate={id => workbenchTabs.setActive(id)}
          onClose={id => { void requestCloseTab(id) }}
          onCloseMany={ids => { void requestCloseTabs(ids) }}
          actions={newTaskActions} />}
        {targetIssue && targetIssue.status !== 'missing' && activeSqlTab?.kind !== 'sql' && <div className="db-info-note" role="status">
          <>页签目标「{targetIssue.connection.name}」未连接。
            <button type="button" className="db-text-button" onClick={() => onConnect?.(targetIssue.connection.id)}>连接</button>
          </>
        </div>}
        {activeTab?.kind === 'ai' && activeOwnerConnection?.live && bridge.executions &&
          <HistoryStorageNotice key={activeTab.id} source={workspaceHostFor(activeOwnerConnection)}
            retry={() => bridge.executions!('execution-persistence-retry')} />}
        {foreignBinding && <div className="db-info-note" role="status">
          已绑定查询《{foreignBinding.title}》，条目属于「{foreignBinding.owner}」。保存会在当前目标连接下新建条目，原条目保持不变。
        </div>}
        <div ref={rowRef} className="db-shell-row">
          <div ref={tabStageRef} className="db-tab-stage">
            <TabHost tabs={workbenchTabs.tabs} active={workbenchTabs.active} navigation={workbenchTabs} revision={tabHostRevision} renderTab={renderTab}/>
            <PageFind scopeRef={shellRef} activeKey={workbenchTabs.active}/>
          </div>
          {dockScope && <WorkspaceDetailDock scope={dockScope} cache={cache} containerWidth={rowWidth}/>}
        </div>
        <footer className="db-shell-status" role="status">
          <ConnectionPreview connection={activeConnection}><span className="db-shell-status-conn">
            <span className={`db-shell-status-dot${activeConnection.live ? ' is-live' : ''}`} aria-hidden="true"/>
            <span className="db-shell-status-state">{activeConnection.live ? '已连接' : '未连接'}</span>
            <span className="db-shell-status-sep" aria-hidden="true">·</span>
            <b className="db-shell-status-name" aria-label={`当前连接 ${activeConnection.name}`}>{activeConnection.name}</b>
            <span className="db-shell-status-env">/ {activeConnection.environment.toUpperCase()}</span>
          </span></ConnectionPreview>
          <ActiveTabStatus navigation={workbenchTabs} activeTab={activeTab} connections={connections}/>
        </footer>
      </div>
    </div>
    {sqlMenu && menuConnection && <TreeMenu anchor={sqlMenu} label={`${sqlMenu.name} 操作`} close={() => setSqlMenu(undefined)}>
      <button type="button" role="menuitem" onClick={() => { setSqlMenu(undefined); createSqlTab(menuConnection.id, { schema: sqlMenu.schema, sql: composeTableSelect(menuConnection.dialect, sqlMenu.schema, sqlMenu.name, {}) }) }}><Plus size={14} />新建查询</button>
      <button type="button" role="menuitem" onClick={() => { setSqlMenu(undefined); openObjectTab(menuConnection.id, sqlMenu.schema, sqlMenu.name, sqlMenu.objectKind, 'columns') }}><TableProperties size={14} />查看结构</button>
      <TreeMenuSeparator />
      {menuCanWrite && <>
        <button type="button" role="menuitem" onClick={() => { setSqlMenu(undefined); sqlTools.openStructure(menuConnection.id, sqlMenu.schema, sqlMenu.name) }}><Pencil size={14} />编辑表</button>
        <TreeMenuSeparator />
      </>}
      <button type="button" role="menuitem" onClick={() => { setSqlMenu(undefined); void copyText(sqlMenu.name); showHint('已复制名称') }}><Copy size={14} />复制名称</button>
      <TreeMenuSeparator />
      <button type="button" role="menuitem" onClick={() => { setSqlMenu(undefined); refreshConnection(menuConnection) }}><RefreshCw size={14} />刷新</button>
      {menuCanWrite && <>
        <TreeMenuSeparator />
        {sqlMenu.objectKind === 'table' && <button type="button" role="menuitem" className="db-stop" onClick={() => { setSqlMenu(undefined); sqlTools.openStructure(menuConnection.id, sqlMenu.schema, sqlMenu.name, 'truncate') }}><Eraser size={14} />清空表</button>}
        <button type="button" role="menuitem" className="db-stop" onClick={() => { setSqlMenu(undefined); sqlTools.openStructure(menuConnection.id, sqlMenu.schema, sqlMenu.name, 'drop') }}><Trash2 size={14} />删除{sqlMenu.objectKind === 'view' ? '视图' : '表'}</button>
      </>}
    </TreeMenu>}
    {hint && <NoticeToast text={hint.text} tone={hint.tone} onClose={() => setHint(undefined)}/>}
    {sqlFileTarget && (() => {
      const targetConnection = connections.find(row => row.id === sqlFileTarget.connectionId)
      return targetConnection && targetConnection.live
        ? <SqlFileImportDialog bridge={bridge} connection={targetConnection} schema={sqlFileTarget.schema} onClose={() => setSqlFileTarget(undefined)} />
        : null
    })()}
    {filterConnection && <VisibleCatalogDialog
      open
      items={filterItems}
      draft={filterDraft}
      search={filterSearch}
      caseInsensitive={filterCaseInsensitive}
      copy={filterCopy}
      onDraft={setFilterDraft}
      onSearch={setFilterSearch}
      onClose={() => setFilterTarget(undefined)}
      saving={filterSaving} error={filterError}
      onSave={async () => {
        if (filterSaving) return
        setFilterSaving(true); setFilterError('')
        try {
          if (!onVisibleSchemas) throw new Error('当前版本不支持保存过滤设置。')
          await onVisibleSchemas(filterConnection.id, coerceVisibleSchemas(filterDraft))
          setFilterTarget(undefined)
        } catch (error) { setFilterError(error instanceof Error ? error.message : '无法保存过滤设置。') }
        finally { setFilterSaving(false) }
      }}
    />}
    {closeAsk && <DialogFrame title="未保存的修改" size="confirm" busy={closeBusy} close={() => { if (!closeBusy) finishClose(false) }} footer={<>
      <button type="button" className="db-btn" disabled={closeBusy} onClick={() => finishClose(false)}>取消</button>
      {closeAsk.mode === 'save' ? <>
        <button type="button" className="db-btn" disabled={closeBusy} onClick={() => finishClose(true)}>不保存关闭</button>
        <button type="button" className="db-primary" disabled={closeBusy} onClick={() => void saveThenClose()}>{closeBusy ? '正在保存…' : '保存并关闭'}</button>
      </> : <button type="button" className="db-btn" onClick={() => finishClose(true)}>放弃并关闭</button>}
    </>}>
      <p>《{closeAsk.name}》{closeAsk.mode === 'grid'
        ? '的结果表格有未提交的修改。确定放弃此页签的所有修改并关闭？'
        : closeAsk.mode === 'save' ? '有未保存的修改，关闭前要保存吗？' : '有未保存的修改，确定放弃并关闭？'}</p>
    </DialogFrame>}
  </section></TabLocateProvider></WorkspaceStructureProvider></ConfirmationHost>
}

