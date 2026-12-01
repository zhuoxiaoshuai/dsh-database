import type {CatalogObjectSelection, WorkspaceAction} from '../workspace-action.ts'
import {useWorkspaceCatalogs} from '../../sql/workspace-catalogs.ts'
import {ConfirmationHost} from '../parts/overlay/confirm.tsx'
import {RetainedWorkspaces} from '../parts/retained-workspace.tsx'
import {SchemaCache} from '../../schema/schema-cache.ts'
import type {WorkspaceSourceContext} from '../../workspace-sources.tsx'
import {SearchField} from '../parts/controls/search-field.tsx'
import {WorkbenchTooltips} from '../parts/overlay/tooltip.tsx'
import {DrawerBackdrop,DrawerClose} from '../parts/layout/drawer-chrome.tsx'
import type {MenuAnchor} from '../parts/overlay/floating-surface.tsx'
import {SqlConnectionTree} from '../../sql/connection-tree.tsx'
import {refreshCatalogLayer} from '../../schema/refresh.ts'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { FolderTree } from 'lucide-react'
import { useSqlCatalogController } from '../../sql/catalog-controller.ts'
import { ConnectionTreeBranch } from './connection-tree-branch.tsx'
import { ConnectionTreeList } from './connection-tree-list.tsx'
import { PaneGutter, PANE_GUTTER, PANE_RAIL } from './pane-gutter.tsx'
import { workspaceSources } from '../../workspace-sources.tsx'
import {createConnectionWorkspaceBridge} from '../connection-workspace-bridge.ts'
import { clientModules } from '../../data-sources/registry.ts'
import { useDragResize } from '../parts/hooks/use-drag-resize.ts'
import { coerceVisibleSchemas, preferredCatalogRoot, schemaCatalogChildren, type Connection, type ConnectionFolder, type ConnectionWorkbench, type WorkspaceBridge } from '../../../shared/workbench.ts'
import { connectionIdOf, errorCodeOf, isAbortError, shouldMarkConnectionOffline } from '../../../shared/connection-errors.ts'
import { clientWorkspaceDescriptor } from '../../../shared/data-sources/registry.ts'
import { dialectCapabilities } from '../../../shared/dialect-capabilities.ts'
import { catalogFilterCopy, sqlCatalogFilterCopy } from './catalog-filter-copy.ts'
import { VisibleCatalogDialog } from './visible-catalog-dialog.tsx'
import { usePanelSize } from '../parts/hooks/use-panel-size.ts'
import { useDrawerFocus } from '../parts/overlay/use-drawer-focus.ts'
import { ConnectionSearchNotice, useConnectionSearch } from './connection-search.tsx'
import { WorkspaceTabs, type WorkspaceTab } from '../parts/layout/workspace-tabs.tsx'
import { useWorkspaceNavigation } from '../source/workspace-navigation.ts'
import type { PersistedWorkbenchTab } from '../../../shared/workbench-tabs.ts'
import { resolveTabTarget } from '../../../shared/workbench-tabs.ts'
import { copyText } from '../parts/feedback/clipboard.ts'
import { DialogFrame } from '../parts/overlay/dialog-frame.tsx'
import { allowNavigation } from '../parts/navigation-guard.ts'

function catalogChildren(item: Connection) {
  const tree = clientModules.get(item.dialect).tree
  return [...(tree?.nodes?.(item) ?? tree?.roots ?? [])]
}

const noArrange = () => undefined

export function WorkbenchShell({
  bridge, connection, connections, folders, busyConnections, onPick, onAdd, onEdit, onCopy, onConnect, onCancelConnect, onRecovery, onDisconnect, onDelete, onDeleteMany, onUnavailable, onWorkbench, onVisibleSchemas, onArrange, onOpenBrowser, onReturnDsh,
  tabs: persistedTabs, activeTabId: persistedActiveTabId, onSaveTabs,
}: {
  bridge: WorkspaceBridge
  connection: Connection
  connections: Connection[]
  folders?: ConnectionFolder[]
  busyConnections?: Set<string>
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
  onSaveTabs?(input: { tabs: PersistedWorkbenchTab[]; activeTabId?: string }): void
}) {
  const gestureTarget = useRef<string>()
  const [search, setSearch] = useState('')
  // 查询页签是工作台级的：一条页签条横跨所有连接，页签自带目标连接与库。
  const workbenchTabs = useWorkspaceNavigation()
  const [sqlSeq, setSqlSeq] = useState(1)
  const tabSeeded = useRef(false)
  const saveTabsRef = useRef(onSaveTabs)
  saveTabsRef.current = onSaveTabs
  // 关闭确认上移到工作台：页签混排后，连接各自的 beforeClose 会互相覆盖。
  const tabSavers = useRef(new Map<string, () => Promise<boolean>>())
  const [closeAsk, setCloseAsk] = useState<{ id: string; name: string; kind: string; resolve(close: boolean): void }>()
  const [closeBusy, setCloseBusy] = useState(false)
  useEffect(() => {
    if (tabSeeded.current || persistedTabs === undefined) return
    tabSeeded.current = true
    const restored = persistedTabs.map(tab => ({
      id: tab.id, kind: 'sql' as const, name: tab.name, sql: tab.sql,
      target: tab.target, binding: tab.binding, bindingConnectionId: tab.bindingConnectionId,
      ownerConnectionId: tab.target.connectionId,
    }))
    workbenchTabs.setTabs(restored)
    workbenchTabs.setActive(persistedActiveTabId && restored.some(tab => tab.id === persistedActiveTabId) ? persistedActiveTabId : restored[0]?.id || '')
  }, [persistedTabs, persistedActiveTabId, workbenchTabs])
  useEffect(() => {
    if (!tabSeeded.current) return
    const rows = workbenchTabs.tabs.flatMap(item => {
      const tab = item as { id: string; kind?: string; name?: string; sql?: string; target?: { connectionId: string; schema: string }; binding?: { entryId: string; version: number; title: string }; bindingConnectionId?: string }
      if (tab.kind !== 'sql' || !tab.target) return []
      return [{ id: tab.id, name: tab.name || '未命名查询', sql: tab.sql || '', target: tab.target,
        ...(tab.binding ? { binding: tab.binding } : {}),
        ...(tab.binding && tab.bindingConnectionId ? { bindingConnectionId: tab.bindingConnectionId } : {}) }]
    })
    const timer = setTimeout(() => saveTabsRef.current?.({ tabs: rows, activeTabId: workbenchTabs.active || undefined }), 500)
    return () => clearTimeout(timer)
  }, [workbenchTabs.tabs, workbenchTabs.active])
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
  const [sideWidth, setSideWidth] = useState(180)
  const resizeOrigin = useRef<{ width: number; collapsed: boolean }>()
  const SIDEBAR_MAX = 320, SIDEBAR_FLOOR = 180, SIDEBAR_COLLAPSE = 72
  // 无极缩放：拖拽可连续变窄到 SIDEBAR_COLLAPSE；窄容器仍按 FLOOR 保底，默认布局不变。
  const sidebarContent = compactTier ? 176 : Math.min(sideWidth, Math.max(SIDEBAR_FLOOR, shellWidth - 400))
  // 默认全折叠：连接子树由用户点开（或一键展开）后才挂载目录树。
  const [expandedIds, setExpandedIds] = useState<string[]>(() => [])
  const [catalogRoots, setCatalogRoots] = useState<Record<string,string>>({})
  // 左树点中的具体对象（Kafka 等 render 型目录树）：与分类根分开存，避免污染 catalogRoot 的合法性校验。
  const [catalogSelections, setCatalogSelections] = useState<Record<string,{root:string;sequence:number;selection:CatalogObjectSelection}>>({})
  const catalogRoot = catalogRoots[connection.id] || preferredCatalogRoot(catalogChildren(connection), '', connection.workbench?.visibleSchemas)
  const setCatalogRoot = (root: string | ((previous:string)=>string), id=connection.id) => setCatalogRoots(old=>{const next=typeof root==='function'?root(old[id] || ''):root;return old[id]===next?old:{...old,[id]:next}})
  const selectCatalogObject = (item: Connection, root: string, selection: CatalogObjectSelection) => {
    setCatalogRoot(root, item.id)
    setCatalogSelections(old => ({ ...old, [item.id]: { root, selection, sequence: (old[item.id]?.sequence || 0) + 1 } }))
  }
  useEffect(()=>{const prune=(old:Record<string,any>)=>{const entries=Object.entries(old).filter(([key])=>connections.some(c=>c.id===key));return entries.length===Object.keys(old).length?old:Object.fromEntries(entries)};setCatalogRoots(prune);setCatalogSelections(prune);setSourceRefresh(prune)},[connections])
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
  const host = useMemo(() => {
    const wrap = <T,>(item: Connection, run: () => Promise<T>) => run().catch(error => {
      const message = error instanceof Error ? error.message : '读取失败'
      const code = errorCodeOf(error)
      if (item.live && !isAbortError(error) && shouldMarkConnectionOffline(code, message)) onUnavailableRef.current?.(message, connectionIdOf(error) || item.id)
      throw error instanceof Error ? error : new Error(message)
    })
    const explorer = bridge.explorer
    return {
      ...bridge,
      catalog: (item: Connection, input: Parameters<NonNullable<WorkspaceBridge['catalog']>>[1], signal?: AbortSignal) => wrap(item, () => bridge.catalog!(item, input, signal)),
      browse: (item: Connection, input: Parameters<NonNullable<WorkspaceBridge['browse']>>[1], signal?: AbortSignal) => wrap(item, () => bridge.browse!(item, input, signal)),
      execute: (item: Connection, sql: string, signal: AbortSignal) => wrap(item, () => bridge.execute(item, sql, signal)),
      executeManual: (item: Connection, sql: string, signal: AbortSignal, options?: { page?: number }) => wrap(item, () => bridge.executeManual ? bridge.executeManual(item, sql, signal, options) : bridge.execute(item, sql, signal)),
      maintenance: (item: Connection, input: Record<string, unknown>) => wrap(item, () => bridge.maintenance!(item, input)),
      ...(bridge.executeText ? { executeText: (item: Connection, text: string, context?: Record<string, string>, signal?: AbortSignal) => wrap(item, () => bridge.executeText!(item, text, context, signal)) } : {}),
      ...(bridge.redis ? { redis: (item: Connection, action: Parameters<NonNullable<WorkspaceBridge['redis']>>[1], input: Record<string, unknown>, signal?: AbortSignal) => wrap(item, () => bridge.redis!(item, action, input, signal)) } : {}),
      ...(explorer ? { explorer: ((item: Connection, action: 'list' | 'read', input: object, signal?: AbortSignal) => wrap(item, () => (explorer as (connection: Connection, action: 'list' | 'read', input: object, signal?: AbortSignal) => Promise<unknown>)(item, action, input, signal))) as NonNullable<WorkspaceBridge['explorer']> } : {}),
    }
  }, [bridge])
  const catalogs = useWorkspaceCatalogs(host,connections)
  const folderList = useMemo(() => folders || [], [folders])
  // 搜索分两层：即时层只读缓存，全量搜索必须由「搜索全部」显式触发。
  const searchState = useConnectionSearch({connections, folders: folderList, cache: catalogs.cache, cacheTick: catalogs.cacheTick, query: search})
  const activeSearch = searchState.query
  /** 名称不命中、但已加载子级命中的连接：搜索时保留在树里并自动展开。 */
  const searchKeepIds = useMemo(() => new Set(searchState.index.connections.keys()), [searchState.index])
  const [controllers,setControllers] = useState<Record<string,ReturnType<typeof useSqlCatalogController>>>({})
  const registerController=useCallback((key:string,controller?:ReturnType<typeof useSqlCatalogController>)=>setControllers(old=>{if(old[key]===controller || (!controller && !old[key]))return old;const next={...old};if(controller)next[key]=controller;else delete next[key];return next}),[])
  const sql=controllers[connection.id]
  const {cache,cacheTick}=catalogs
  const refreshConnection = useCallback((target: Connection) => {
    if (clientWorkspaceDescriptor(target.dialect).showsSchemaTree) void refreshCatalogLayer(cache, target, { layer: 'connection' }).catch(() => {})
    setSourceRefresh(previous => ({ ...previous, [target.id]: (previous[target.id] || 0) + 1 }))
  }, [cache])
  const schema=sql?.schema || connection.workbench?.schema || ''
  /** 关闭页签的唯一入口：脏态确认、保存并关闭都在这里做。 */
  const requestCloseTab = async (id: string) => {
    const tab = workbenchTabs.tabs.find(item => item.id === id) as
      { id: string; kind?: string; name?: string; dirty?: boolean; binding?: unknown; target?: { connectionId: string }; ownerConnectionId?: string } | undefined
    if (!tab) return
    const ownerId = tab.target?.connectionId || tab.ownerConnectionId || connection.id
    if (tab.kind === 'object' && tab.dirty) {
      if (await allowNavigation({ connectionId: ownerId, pageId: id }, 'close-page')) void workbenchTabs.close(id)
      return
    }
    if (tab.kind === 'sql' && tab.binding && tab.dirty) {
      const ok = await new Promise<boolean>(resolve => setCloseAsk({ id, name: tab.name || '未命名查询', kind: 'sql', resolve }))
      if (ok) void workbenchTabs.close(id)
      return
    }
    void workbenchTabs.close(id)
  }
  /** 关闭确认里的「保存并关闭」：句柄由页签自己注册，工作台只负责调。 */
  const saveThenClose = () => {
    if (!closeAsk) return
    setCloseBusy(true)
    const save = tabSavers.current.get(closeAsk.id)
    void Promise.resolve(save ? save() : true).then(ok => {
      setCloseBusy(false)
      closeAsk.resolve(ok)
      setCloseAsk(undefined)
    })
  }
  const openQuery = (targetSchema?: string, sqlText = '') => {
    const name = `SQL-${sqlSeq}`
    setSqlSeq(value => value + 1)
    workbenchTabs.open({
      id: `sql:${crypto.randomUUID()}`, kind: 'sql', name, sql: sqlText,
      ownerConnectionId: connection.id, target: { connectionId: connection.id, schema: targetSchema ?? schema },
    } as { id: string })
  }
  const treeBusy=sql?.treeBusy || false, treeFocus=sql?.treeFocus
  useEffect(() => {
    setExpandedIds(ids => {
      const next = ids.filter(id => connections.some(item => item.id === id))
      return next.length===ids.length && next.every((id,index)=>id===ids[index])?ids:next
    })
  }, [connections])
  // 连接成功后自动展开该连接的下一级目录（只展开连接这一层，库/表等深层仍由用户点开）。
  // 只认「会话期间从离线变为在线」：页面加载时已在线的连接不抢展开；kind=recover 的自动恢复也不展开。
  const previousLive = useRef<Map<string, boolean>>(new Map())
  useEffect(() => {
    const newlyLive = connections.filter(item => !!item.live && previousLive.current.get(item.id) === false && item.lifecycle?.kind !== 'recover')
    for (const item of connections) previousLive.current.set(item.id, !!item.live)
    if (!newlyLive.length) return
    setExpandedIds(ids => {
      const missing = newlyLive.map(item => item.id).filter(id => !ids.includes(id))
      return missing.length ? [...ids, ...missing] : ids
    })
  }, [connections])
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
  const startResize = useDragResize((start, next) => {
    const origin = resizeOrigin.current
    if (!origin) return
    const delta = next.clientX - start.clientX
    if (origin.collapsed) {
      if (delta <= 0) return
      setCollapsed(false)
      setSideWidth(Math.round(Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_COLLAPSE, PANE_RAIL + delta))))
      return
    }
    const width = origin.width + delta
    // 只有拖到最左才收起；其余宽度连续生效，不再一越线就折叠。
    if (width <= SIDEBAR_COLLAPSE) { setCollapsed(true); return }
    setCollapsed(false)
    // 宽度取整：clientX 在缩放屏上是小数，侧栏宽度带小数会把右侧主区整体推到半像素。
    setSideWidth(Math.round(Math.min(SIDEBAR_MAX, width)))
  })
  const beginResize = (event: React.PointerEvent) => {
    // 每次手势只记录起始宽度，避免逐帧把已更新的宽度再叠加一次位移。
    resizeOrigin.current = { width: sideWidth, collapsed }
    startResize(event)
  }
  const [actions, setActions] = useState<Record<string, WorkspaceAction>>({})
  const acknowledge=useCallback((key:string,id:number)=>setActions(old=>{if(old[key]?.actionId!==id)return old;const next={...old};delete next[key];return next}),[])
  const actionSequence = useRef(0)
  const dispatch = async (item: Connection, payload: WorkspaceAction['payload']) => {
    const actionId = ++actionSequence.current
    if (item.id !== connection.id && await onPick(item.id) === false) return
    if (actionSequence.current !== actionId) return
    setActions(() => ({[item.id]: {connectionId:item.id,generation:item.generation,actionId,payload}}))
  }
  useEffect(()=>{setActions(old=>{const entries=Object.entries(old).filter(([,action])=>connections.some(row=>row.id===action.connectionId && row.generation===action.generation));return entries.length===Object.keys(old).length?old:Object.fromEntries(entries)})},[connections])
  const contexts = useRef(new Map<string, Omit<WorkspaceSourceContext,'catalogRoot'|'refreshToken'> & {cache:SchemaCache}>())
  const scopedHosts = useRef(new Map<string,{source:WorkspaceBridge;generation?:string;host:ReturnType<typeof createConnectionWorkspaceBridge>}>())
  const workspaceHostFor = (item: Connection) => {
    const cached = scopedHosts.current.get(item.id)
    if (cached?.source === host && cached.generation === item.generation) return cached.host
    const scoped = createConnectionWorkspaceBridge(host,item)
    scopedHosts.current.set(item.id,{source:host,generation:item.generation,host:scoped})
    return scoped
  }
  for(const [key,context] of contexts.current)if(!connections.some(row=>row.id===context.connection.id))contexts.current.delete(key)
  for(const key of scopedHosts.current.keys())if(!connections.some(row=>row.id===key))scopedHosts.current.delete(key)
  const contextKey = connection.id
  // 工作台级查询页签条：只列 SQL 页签，跨连接混排；对象/查询列表/AI 页签仍归各自连接。
  const sqlStrip: WorkspaceTab[] = workbenchTabs.tabs.flatMap(item => {
    const tab = item as { id: string; kind?: string; name?: string; dirty?: boolean; target?: { connectionId: string; schema: string }; binding?: { version: number } }
    if (tab.kind !== 'sql') return []
    // 页签头是目标的权威显示：连接名 · 库名，与左侧树允许不同步。
    const owner = connections.find(row => row.id === tab.target?.connectionId)
    const where = owner ? `${owner.name}${tab.target?.schema ? ` · ${tab.target.schema}` : ' · 默认库'}` : '目标已删除'
    return [{ id: tab.id, dirty: !!tab.dirty,
      label: <span>{tab.name || '未命名查询'}<span style={{ opacity: 0.55, marginLeft: 6 }}>{where}</span></span>,
      title: `${tab.name || '未命名查询'} · ${where}${tab.binding ? ` · v${tab.binding.version}` : ''}` }]
  })
  // 内容区跟着活跃查询页签走：页签属哪个连接，就显示哪个连接的容器。
  const activeSqlTab = workbenchTabs.tabs.find(item => item.id === workbenchTabs.active && (item as { kind?: string }).kind === 'sql') as
    { id: string; sql?: string; target?: { connectionId: string; schema: string }; binding?: { title: string }; bindingConnectionId?: string } | undefined
  const activeSqlOwner = activeSqlTab?.target?.connectionId
  const activeTarget = activeSqlTab?.target ? resolveTabTarget(activeSqlTab.target, connections) : undefined
  const targetIssue = activeTarget && activeTarget.status !== 'ready' ? activeTarget : undefined
  // 知识库条目按连接隔离：页签切到别的连接后，原条目仍属原连接，保存会在新连接下新建一条。
  const foreignBinding = activeSqlTab?.binding && activeSqlTab.bindingConnectionId && activeSqlTab.bindingConnectionId !== activeSqlTab.target?.connectionId
    ? { title: activeSqlTab.binding.title, owner: connections.find(row => row.id === activeSqlTab.bindingConnectionId)?.name || '已删除的连接' }
    : undefined
  const visibleScope = activeSqlOwner || contextKey
  // 页签容器按需创建：活跃页签可能指向左侧从未选中的连接，不能只在当前连接上建上下文。
  const buildContext = (item: Connection) => {
    const chosen = catalogSelections[item.id]
    return {
      host: workspaceHostFor(item), connection: item, cache,
      onCatalogRoot: (root: string) => setCatalogRoot(root, item.id),
      catalogSelection: chosen ? { ...chosen.selection, root: chosen.root, sequence: chosen.sequence } : undefined,
      navigation: workbenchTabs,
      connections,
      hostFor: (id: string) => workspaceHostFor(connections.find(row => row.id === id) || item),
      openQuery,
      requestCloseTab: (id: string) => { void requestCloseTab(id) },
      registerSaveHandle: (tabId: string, handler?: () => Promise<boolean>) => { if (handler) tabSavers.current.set(tabId, handler); else tabSavers.current.delete(tabId) },
      onCatalogObject: (root: string, selection: CatalogObjectSelection) => selectCatalogObject(item, root, selection),
      onWorkbench: (_id: string, patch: ConnectionWorkbench) => onWorkbench?.(item.id, patch),
    }
  }
  contexts.current.set(contextKey, buildContext(connection))
  return <ConfirmationHost><section ref={shellRef} className={`db-shell${narrow ? ' is-connection-compact' : ''}${drawerOpen ? ' is-connection-open' : ''}`} aria-label="数据库工作台">
    <WorkbenchTooltips/>
    <div className="db-shell-body">
      {narrow && drawerOpen && <DrawerBackdrop className="db-connection-backdrop" label="关闭连接导航" close={closeDrawer}/>}
      <aside onMouseDownCapture={event=>{if(event.detail===1)gestureTarget.current=(event.target as Element).closest<HTMLElement>('[data-connection-id]')?.dataset.connectionId}}
        onClickCapture={event=>{if(event.detail>1 && (event.target as Element).closest<HTMLElement>('[data-connection-id]')?.dataset.connectionId!==gestureTarget.current){event.preventDefault();event.stopPropagation()}}}
        onDoubleClickCapture={event=>{if((event.target as Element).closest<HTMLElement>('[data-connection-id]')?.dataset.connectionId!==gestureTarget.current){event.preventDefault();event.stopPropagation()}}}
        ref={sideRef} tabIndex={-1} className={`db-object-sidebar ${collapsed && !narrow ? 'is-collapsed' : ''}`} style={collapsed && !narrow ? { width: PANE_RAIL } : { width: narrow ? 280 : `calc(${sidebarContent}px + ${PANE_GUTTER}px + var(--db-scrollbar-gutter) + var(--db-border-width))` }} aria-label="我的连接" aria-hidden={narrow && !drawerOpen ? true : undefined}>
        {narrow && <DrawerClose className="db-connection-drawer-close" label="关闭连接导航" close={closeDrawer}/>}
        <div hidden={collapsed && !narrow} style={{display:collapsed && !narrow?"none":"flex",flexDirection:"column",gridColumn:1,gridRow:2,minHeight:0,overflow:"hidden"}}><ConnectionTreeList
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
          renderConnection={(item, drag, depth, picked, togglePick) => {
            const connecting = item.lifecycle?.status === 'queued' || item.lifecycle?.status === 'running'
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
              sourceTree={SourceTree && expandedIds.includes(item.id) ? <SourceTree bridge={host} connection={item} selectedId={selected ? catalogRoot : undefined} selection={selected && catalogSelections[item.id] ? {...catalogSelections[item.id].selection, root: catalogSelections[item.id].root, sequence: catalogSelections[item.id].sequence} : undefined} refreshToken={sourceRefresh[item.id] || 0} onSelect={id => {void dispatch(item,{kind:"catalog",root:id})}} onSelectObject={(root, selection) => { void dispatch(item,{kind:"catalog",root,selection}) }} /> : clientWorkspaceDescriptor(item.dialect).showsSchemaTree && expanded ? <SqlConnectionTree item={item} cache={cache} selected={selected} schema={selected?schema:""} search={activeSearch} searchHit={searchHit} treeFocus={selected?treeFocus:undefined} bridge={host} onPick={()=>{void onPick(item.id)}}
                            onFocus={next => {
                void dispatch(item,{kind:'focus',focus:next})
              }}
              onOpen={(schemaName, tableName, kind) => {
                void dispatch(item,{kind:'open-object',schema:schemaName,name:tableName,objectKind:kind})

              }}
              onMenu={(event, schemaName, tableName, kind) => {
                void dispatch(item,{kind:'menu',schema:schemaName,name:tableName,objectKind:kind,event:{clientX:event.clientX,clientY:event.clientY,currentTarget:event.currentTarget}})
              }}
              onQueries={(scope) => { void dispatch(item,{kind:'queries',scope}) }}
              onNewQuery={() => { void dispatch(item,{kind:'new-query'}) }}
              onKnowledge={(id, action) => { void dispatch(item,{kind:'knowledge',id,action}) }}
 /> : undefined}
              selected={selected}
              picked={picked}
              onTogglePick={togglePick}
              connecting={connecting}
              actionBlocked={busyConnections?.has(item.id) ? '此连接正在处理请求。' : undefined}
              treeBusy={!!item.live && (cache.schemasStatus(item)?.status === 'loading' || !!cache.schemasStatus(item)?.refreshing || selected && treeBusy)}
              search={activeSearch}
              expanded={expanded}
              overflow={connectionMenu?.id === item.id ? connectionMenu : undefined}
              onPick={() => { ++actionSequence.current; setActions({}); onPick(item.id) }}
              onConnect={() => onConnect?.(item.id)}
              onRecovery={resume=>onRecovery?.(item.id,resume)}
              onCancelConnect={() => onCancelConnect?.(item.id)}
              onEdit={() => onEdit(item.id)}
              onCopy={command => onCopy?.(command)}
              onDisconnect={() => onDisconnect?.(item.id)}
              onDelete={() => onDelete?.(item.id)}
              onToggleExpanded={() => setExpandedIds(ids => ids.includes(item.id) ? ids.filter(id => id !== item.id) : [...ids, item.id])}
              onRefresh={() => refreshConnection(item)}
              onFilter={() => {
                setFilterDraft(coerceVisibleSchemas(item.workbench?.visibleSchemas))
                setFilterSearch('')
                setFilterTarget(item.id)
              }}
              catalogRoot={selected ? catalogRoot : ''}
              onActivateRoot={id => {
                void dispatch(item,{kind:"catalog",root:id})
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
          onResize={beginResize}
        />
      </aside>
      <div className="db-shell-pane">
        {narrow && <button ref={triggerRef} type="button" className="db-icon-button db-connection-trigger" aria-label="打开连接导航" title="连接" aria-expanded={drawerOpen} onClick={()=>setDrawerOpen(value=>!value)}><FolderTree size={16}/></button>}
        {sqlStrip.length > 0 && <WorkspaceTabs label="查询页签" tabs={sqlStrip} active={workbenchTabs.active}
          onActivate={id => workbenchTabs.setActive(id)}
          onClose={id => { void requestCloseTab(id) }}
          actions={[{ id: 'query', label: '新建查询', disabled: !connection.live || !schema, onOpen: () => openQuery() }]} />}
        {targetIssue && <div className="db-info-note" role="status">
          {targetIssue.status === 'missing'
            ? <>页签的目标连接已删除，SQL 仍可复制或另存。
              <button type="button" className="db-text-button" onClick={() => { void copyText(activeSqlTab?.sql || '') }}>复制 SQL</button>
            </>
            : <>页签目标「{targetIssue.connection.name}」未连接。
              <button type="button" className="db-text-button" onClick={() => onConnect?.(targetIssue.connection.id)}>连接</button>
            </>}
        </div>}
        {foreignBinding && <div className="db-info-note" role="status">
          已绑定查询《{foreignBinding.title}》，条目属于「{foreignBinding.owner}」。保存会在当前目标连接下新建条目，原条目保持不变。
        </div>}
        <RetainedWorkspaces scope={visibleScope} connectionId={visibleScope} knownIds={connections.map(row=>row.id)} render={key=>{
          const existing = contexts.current.get(key)
          const target = existing ? undefined : connections.find(row => row.id === key)
          const context = existing || (target ? buildContext(target) : undefined)
          if (context && !existing) contexts.current.set(key, context)
          // 目标连接确实不存在时不建容器、也不解引用；给可见占位，正文仍可复制或另存。
          if (!context) return <div className="db-info-note" role="status">页签的目标连接已删除，内容已保留；请复制正文或另存后关闭此页签。</div>
          const latest=connections.find(row=>row.id===context.connection.id) || context.connection
          return <ConnectionContent context={{...context,host:workspaceHostFor(latest),catalogRoot:catalogRoots[key] ?? preferredCatalogRoot(catalogChildren(latest),'',latest.workbench?.visibleSchemas),refreshToken:sourceRefresh[key] || 0,connection:latest}} action={actions[key]} register={registerController} acknowledge={acknowledge}/>
        }}>{null}</RetainedWorkspaces>

      </div>
    </div>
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
    {closeAsk && <DialogFrame title="未保存的修改" size="confirm" busy={closeBusy} close={() => { closeAsk.resolve(false); setCloseAsk(undefined) }} footer={<>
      <button type="button" className="db-btn" disabled={closeBusy} onClick={() => { closeAsk.resolve(false); setCloseAsk(undefined) }}>取消</button>
      <button type="button" className="db-btn" disabled={closeBusy} onClick={() => { closeAsk.resolve(true); setCloseAsk(undefined) }}>不保存关闭</button>
      <button type="button" className="db-primary" disabled={closeBusy} onClick={saveThenClose}>{closeBusy ? '正在保存…' : '保存并关闭'}</button>
    </>}>
      <p>《{closeAsk.name}》有未保存的修改，关闭前要保存吗？</p>
    </DialogFrame>}
  </section></ConfirmationHost>
}

function ConnectionContent(props:Parameters<typeof SqlConnectionContent>[0]) {
  const {context}=props
  const sql=clientWorkspaceDescriptor(context.connection.dialect).showsSchemaTree
  return sql?<SqlConnectionContent {...props}/>:<SourceConnectionContent {...props}/>
}
function SourceConnectionContent({context,action,acknowledge}:Parameters<typeof SqlConnectionContent>[0]) {
  useEffect(()=>{
    if(!action)return
    if(action.connectionId===context.connection.id && action.generation===context.connection.generation && action.payload.kind==='catalog'){
      if(action.payload.selection)context.onCatalogObject?.(action.payload.root, action.payload.selection)
      else context.onCatalogRoot?.(action.payload.root)
    }
    acknowledge(action.connectionId,action.actionId)
  },[action])
  return workspaceSources.get(context.connection.dialect).render(context)
}
function SqlConnectionContent({context,action,register,acknowledge}:{context:WorkspaceSourceContext & {cache:SchemaCache};action?:WorkspaceAction;register(key:string,controller?:ReturnType<typeof useSqlCatalogController>):void;acknowledge(key:string,id:number):void}) {
  const sql=useSqlCatalogController(context.connection,context.cache)
  useEffect(()=>{register(context.connection.id,sql)},[register,context.connection.id,sql.schema,sql.treeBusy,sql.treeFocus,sql.cache])
  useEffect(()=>()=>register(context.connection.id),[register,context.connection.id])
  const consumed=useRef(0)
  useEffect(()=>{
    if(!action || consumed.current===action.actionId)return
    if(action.connectionId!==context.connection.id || action.generation!==context.connection.generation)return
    const payload=action.payload, controller=sql.actionsRef.current
    if(payload.kind!=='catalog' && !controller)return
    consumed.current=action.actionId
    if(payload.kind==='open-object'){controller?.activateSchema(payload.schema);controller?.focusTree({kind:'table',schema:payload.schema,table:payload.name,objectKind:payload.objectKind});controller?.openObject(payload.schema,payload.name,payload.objectKind)}else if(payload.kind==='catalog')context.onCatalogRoot?.(payload.root)
    else if(payload.kind==='focus'){
      controller?.activateSchema(payload.focus.schema)
      if(payload.focus.kind==='folder')controller?.showHomeFolder(payload.focus.folder)
      if(payload.focus.kind==='schema')controller?.showHomeFolder('table')
      if('table' in payload.focus)controller?.highlight(payload.focus.table,'objectKind' in payload.focus?payload.focus.objectKind:'table')
      controller?.focusTree(payload.focus)
    }
    else if(payload.kind==='menu'){controller?.highlight(payload.name,payload.objectKind);controller?.focusTree({kind:'table',schema:payload.schema,table:payload.name,objectKind:payload.objectKind});controller?.openContextMenu(payload.event,payload.schema,payload.name,payload.objectKind)}
    else if(payload.kind==='queries')controller?.openQueries(payload.scope)
    else if(payload.kind==='new-query')controller?.openNewQuery()
    else if(payload.kind==='knowledge')controller?.knowledge(payload.id,payload.action)
    acknowledge(action.connectionId,action.actionId)
  })
  return workspaceSources.get(context.connection.dialect).render({...context,sql})
}
