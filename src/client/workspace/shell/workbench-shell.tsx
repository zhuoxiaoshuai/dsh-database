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
import { catalogSchemaName, coerceVisibleSchemas, pickDefaultSchema, preferredCatalogRoot, schemaCatalogChildren, type Connection, type ConnectionFolder, type ConnectionWorkbench, type WorkspaceBridge } from '../../../shared/workbench.ts'
import { connectionIdOf, errorCodeOf, isAbortError, shouldMarkConnectionOffline } from '../../../shared/connection-errors.ts'
import { clientWorkspaceDescriptor } from '../../../shared/data-sources/registry.ts'
import { dialectCapabilities } from '../../../shared/dialect-capabilities.ts'
import { catalogFilterCopy, sqlCatalogFilterCopy } from './catalog-filter-copy.ts'
import { VisibleCatalogDialog } from './visible-catalog-dialog.tsx'
import { usePanelSize } from '../parts/hooks/use-panel-size.ts'
import { useDrawerFocus } from '../parts/overlay/use-drawer-focus.ts'
import { ConnectionSearchNotice, useConnectionSearch } from './connection-search.tsx'
import { WorkspaceTabs, type WorkspaceTab, type WorkspaceTaskAction } from '../parts/layout/workspace-tabs.tsx'
import { useWorkspaceNavigation } from '../source/workspace-navigation.ts'
import type { PersistedWorkbenchTab } from '../../../shared/workbench-tabs.ts'
import { applyVisibleOrder, resolveTabTarget, nextQueryTabName, nextTabSequence, queryTabDisplayName } from '../../../shared/workbench-tabs.ts'
import { DialectLogo } from './dialect-logo.tsx'
import { copyText } from '../parts/feedback/clipboard.ts'
import { DialogFrame } from '../parts/overlay/dialog-frame.tsx'
import { allowNavigation } from '../parts/navigation-guard.ts'
import { OBJECT_LIST_TAB_ID, OBJECT_LIST_TAB_KIND, aiTabId, ensureHomeTab, listStateFromFocus, newQueryTabId, patchHomeList, readHomeList, type ObjectListState } from '../source/object-list.ts'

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
  // 新查询页签的序号按连接各自从 1 起：连接 A 的「a 1」不会把连接 B 顶成「b 3」。
  const querySequence = useRef<Record<string, number>>({})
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
      target: tab.target, sequence: tab.sequence, binding: tab.binding, bindingConnectionId: tab.bindingConnectionId,
      ownerConnectionId: tab.target.connectionId,
    }))
    // 持久化只恢复 SQL 页签；数据源工作区（Redis/Nacos/Kafka…）会在这条 effect 之前
    // 由子组件的 layout effect 补上自己的默认页签（overview 等）。这里必须合并而不是覆盖，
    // 否则首屏恢复会把源页签整表清空，工作区只剩空壳。
    // 恢复项追加在已有默认页之后：首页签是每个连接的固定首项，不能被恢复的 SQL 页签顶到末尾。
    workbenchTabs.setTabs(previous => {
      const kept = previous.filter(tab => !restored.some(item => item.id === tab.id))
      return kept.length ? [...kept, ...restored] : restored
    })
    workbenchTabs.setActive(current => {
      if (persistedActiveTabId && restored.some(tab => tab.id === persistedActiveTabId)) return persistedActiveTabId
      return current || restored[0]?.id || ''
    })
  }, [persistedTabs, persistedActiveTabId, workbenchTabs])
  // 只有查询页签的内容变化才值得落盘：命令台把文本存在页签上，不入持久化，别跟着触发写盘。
  const savedSignature = useRef('')
  useEffect(() => {
    if (!tabSeeded.current) return
    const rows = workbenchTabs.tabs.flatMap(item => {
      const tab = item as { id: string; kind?: string; name?: string; sql?: string; sequence?: unknown; target?: { connectionId: string; schema: string }; binding?: { entryId: string; version: number; title: string }; bindingConnectionId?: string }
      if (tab.kind !== 'sql' || !tab.target) return []
      return [{ id: tab.id, name: tab.name || '未命名查询', sql: tab.sql || '', target: tab.target,
        sequence: typeof tab.sequence === 'number' && Number.isInteger(tab.sequence) && tab.sequence > 0 ? tab.sequence : 0,
        ...(tab.binding ? { binding: tab.binding } : {}),
        ...(tab.binding && tab.bindingConnectionId ? { bindingConnectionId: tab.bindingConnectionId } : {}) }]
    })
    const signature = JSON.stringify(rows) + '\0' + (workbenchTabs.active || '')
    if (signature === savedSignature.current) return
    savedSignature.current = signature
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
  const catalogRoot = catalogRoots[connection.id] || preferredCatalogRoot(catalogChildren(connection), '', connection.workbench?.visibleSchemas)
  const setCatalogRoot = (root: string | ((previous:string)=>string), id=connection.id) => setCatalogRoots(old=>{const next=typeof root==='function'?root(old[id] || ''):root;return old[id]===next?old:{...old,[id]:next}})
  /** 对象列表唯一写入：只 ensure(对象页签)+patch(state.lists)，不改 active、不改顺序。 */
  const updateHomeList = (id: string, list: ObjectListState) => {
    workbenchTabs.setTabs(previous => patchHomeList(previous, id, list))
  }
  const catalogCategory = (root: string): 'topics' | 'groups' => root === 'groups' ? 'groups' : 'topics'
  /** 左树具体对象：Topic 打开/复用详情并激活；消费组只更新列表选中。 */
  const selectCatalogObject = (item: Connection, root: string, selection: CatalogObjectSelection) => {
    const category = catalogCategory(root)
    if (selection.kind === 'topic') {
      updateHomeList(item.id, { category: 'topics', name: selection.title })
      setCatalogRoot('topics', item.id)
      workbenchTabs.open({ id: `object:${item.id}:topics:topic:${selection.title}`, kind: 'object', ownerConnectionId: item.id, schema: 'topics', name: selection.title, objectKind: 'topic' } as { id: string })
      return
    }
    updateHomeList(item.id, { category, name: selection.title })
    setCatalogRoot(category, item.id)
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
  /** 关闭页签的唯一入口：脏态确认、保存并关闭都在这里做；返回值告诉批量关闭是否继续。 */
  const requestCloseTab = async (id: string): Promise<boolean> => {
    const tab = workbenchTabs.tabs.find(item => item.id === id) as
      { id: string; kind?: string; name?: string; dirty?: boolean; binding?: unknown; target?: { connectionId: string }; ownerConnectionId?: string } | undefined
    if (!tab) return false
    const ownerId = tab.target?.connectionId || tab.ownerConnectionId || connection.id
    if (tab.kind === 'object' && tab.dirty) {
      const ok = await allowNavigation({ connectionId: ownerId, pageId: id }, 'close-page')
      if (ok) void workbenchTabs.close(id)
      return ok
    }
    if (tab.kind === 'sql' && tab.binding && tab.dirty) {
      const ok = await new Promise<boolean>(resolve => setCloseAsk({ id, name: tab.name || '未命名查询', kind: 'sql', resolve }))
      if (ok) void workbenchTabs.close(id)
      return ok
    }
    void workbenchTabs.close(id)
    return true
  }
  /** 批量关闭严格串行：前一个页签的脏态确认被取消时，后面的页签保持原样。 */
  const requestCloseTabs = async (ids: readonly string[]) => {
    for (const id of ids) if (!await requestCloseTab(id)) break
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
  /**
   * 查询页签的唯一实现：所有数据源共用同一套壳——同样的 id 规则、命名、归属与关闭行为，
   * 只有页签内容按 family 不同（SQL 是 SQL 编辑器，Kafka/Redis 是命令台）。
   */
  const createQueryTab = (target: Connection, targetSchema: string, draft = '') => {
    // 序号按连接分别顺延：重挂会丢内存里的计数，所以还要跳过已存在的同名页签。
    const sequence = querySequence.current[target.id] || 1
    const { name, nextSequence } = nextQueryTabName(target.name, sequence, workbenchTabs.tabs.map(tab => (tab as { name?: string }).name || ''))
    querySequence.current[target.id] = nextSequence
    const isSql = clientWorkspaceDescriptor(target.dialect).family === 'sql'
    workbenchTabs.open({
      id: newQueryTabId(),
      kind: isSql ? 'sql' : 'query',
      name,
      sequence: nextTabSequence(workbenchTabs.tabs as { sequence?: unknown }[]),
      sql: isSql ? draft : '',
      text: isSql ? '' : draft,
      ownerConnectionId: target.id,
      target: { connectionId: target.id, schema: targetSchema },
    } as { id: string })
  }
  /** 连接的可执行库：该连接控制器当前库 → 上次保存的库 → 目录里的默认库。 */
  const schemaForConnection = (target: Connection) => {
    const live = controllers[target.id]?.schema
    if (live) return live
    if (target.workbench?.schema) return target.workbench.schema
    const names = (cache.schemasSnapshot(target) || []).map(row => catalogSchemaName(row)).filter(Boolean)
    if (!names.length) return ''
    const visible = coerceVisibleSchemas(target.workbench?.visibleSchemas)
    const usable = visible.length ? names.filter(name => visible.includes(name)) : names
    return pickDefaultSchema({
      dialect: target.dialect, schemas: usable.length ? usable : names,
      savedSchema: target.workbench?.schema, database: target.database,
    })
  }
  const openQuery = (targetSchema?: string, sqlText = '') => createQueryTab(connection, targetSchema ?? schema, sqlText)
  /**
   * 连接右键的「新建查询」：与「＋」同源。
   * 先让目标连接成为浏览上下文；SQL 源再确保库列表已加载——
   * 从未打开过的连接解析不出库，页签建出来右侧就没有编辑器。
   */
  const openQueryFor = async (connectionId: string) => {
    const target = connections.find(row => row.id === connectionId)
    if (!target) return
    await pickConnection(connectionId)
    if (clientWorkspaceDescriptor(target.dialect).family !== 'sql') { createQueryTab(target, ''); return }
    const resolved = schemaForConnection(target)
    if (resolved) { createQueryTab(target, resolved); return }
    if (target.live) await refreshCatalogLayer(cache, target, { layer: 'connection' }).catch(() => {})
    createQueryTab(target, schemaForConnection(target))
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
  // 页签条是工作台级的稳定集合（查询跨连接常驻），点连接不再改 active，因此不需要「每连接上次页签」。
  const tabsRef = useRef(workbenchTabs.tabs)
  tabsRef.current = workbenchTabs.tabs
  /** 每个连接的家与常量页签：对象（全局唯一）+ AI（按连接唯一），缺了就补。 */
  const ensureConnectionTabs = (id: string) => workbenchTabs.setTabs(previous => {
    const withHome = ensureHomeTab(previous)
    const aiId = aiTabId(id)
    return withHome.some(tab => tab.id === aiId)
      ? withHome
      : [...withHome, { id: aiId, kind: 'ai', ownerConnectionId: id } as never]
  })
  useEffect(() => {
    ensureConnectionTabs(connection.id)
  }, [connection.id, connection.dialect, workbenchTabs.setTabs])
  const pickConnection = async (id: string) => {
    const result = await onPick(id)
    if (result === false) return false
    ensureConnectionTabs(id)
    // 点连接只切「后台上下文」（左树高亮、对象页签内容、状态行、后续动作的目标连接），
    // 前台页签不动：正在看的查询/详情不会被抢走，也不会因为换连接而乱跳。
    return result
  }
  const dispatch = async (item: Connection, payload: WorkspaceAction['payload']) => {
    const actionId = ++actionSequence.current
    if (item.id !== connection.id && await pickConnection(item.id) === false) return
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
  // 工作台级页签条：查询页签跨连接常驻，其余按归属过滤。对象与 AI 单独钉在最前。
  /** 查询页签的展示信息：图标归属连接 + 「序号 + 名称」，名称规则与持久化状态行共用。 */
  const queryTabText = (tab: { name?: string; target?: { connectionId: string; schema: string }; ownerConnectionId?: string; binding?: { title?: string; version: number }; sequence?: unknown }) => {
    const connectionId = tab.target?.connectionId || tab.ownerConnectionId || ''
    const owner = connectionId ? connections.find(row => row.id === connectionId) : undefined
    const displayText = queryTabDisplayName(tab, owner ? { connectionName: owner.name, schema: tab.target?.schema } : undefined)
    const sequence = typeof tab.sequence === 'number' && Number.isInteger(tab.sequence) && tab.sequence > 0 ? tab.sequence : 0
    return { owner, displayText, sequence }
  }
  const describeOwnedTab = (item: unknown): WorkspaceTab | undefined => {
    const tab = item as { id: string; kind?: string; name?: string; label?: string; dirty?: boolean; schema?: string; dataId?: string; serviceName?: string; ownerConnectionId?: string; sequence?: number; target?: { connectionId: string; schema: string }; binding?: { version: number; title?: string } }
    // 查询页签（SQL 查询与命令台）统一为「图标 + 序号 + 名称」；目标连接已删除时隐藏图标。
    if (tab.kind === 'sql' || tab.kind === 'query') {
      const { owner, displayText, sequence } = queryTabText(tab)
      // title 保留完整目标信息；已保存查询带条目标题与版本，未保存带目标连接与库。
      const title = [
        sequence > 0 ? String(sequence) : '',
        tab.binding && owner ? `查询《${displayText}》` : displayText,
        tab.binding ? `v${tab.binding.version}` : '',
        tab.dirty ? '未保存' : '',
        tab.binding && owner ? `${owner.name}${tab.target?.schema ? ` · ${tab.target.schema}` : ''}` : '',
      ].filter(Boolean).join(' · ')
      return { id: tab.id, dirty: !!tab.dirty, kind: tab.kind, closable: true,
        label: <span className="db-task-query">
          {owner && <DialectLogo dialect={owner.dialect} className="db-task-dialect" compact />}
          {sequence > 0 && <span className="db-task-seq">{sequence}</span>}
          <span className="db-task-name">{displayText}</span>
        </span>,
        title }
    }
    const label = tab.kind === 'object' ? `${tab.schema ? `${tab.schema}.` : ''}${tab.name || '详情'}`
      : tab.kind === 'config' ? (tab.dataId || '配置')
      : tab.kind === 'service' ? (tab.serviceName || '服务')
      : tab.kind === 'activity' ? '操作记录'
      : tab.label || tab.name || tab.id
    // 走到这里的都是连接级服务页签（详情/配置/经验库），一律可关。
    return { id: tab.id, dirty: !!tab.dirty, kind: tab.kind, closable: true, label, title: tab.label || tab.name }
  }
  const ownedStrip: WorkspaceTab[] = workbenchTabs.tabs.flatMap(item => {
    const tab = item as { kind?: string; ownerConnectionId?: string; target?: { connectionId?: string } }
    if (tab.kind === OBJECT_LIST_TAB_KIND) return []
    // AI 是钉在最左的常驻页签，由 stripTabs 单独拼装，这里不再出条。
    if (tab.kind === 'ai') return []
    // 查询页签跨连接常驻：所有连接的查询排在同一条上，点连接不改动它们。
    if (tab.kind === 'sql' || tab.kind === 'query') {
      const described = describeOwnedTab(item)
      return described ? [described] : []
    }
    const owner = tab.target?.connectionId || tab.ownerConnectionId
    if (owner !== connection.id) return []
    const described = describeOwnedTab(item)
    return described ? [described] : []
  })
  // 内容区跟着活跃查询页签走：页签属哪个连接，就显示哪个连接的容器。
  const activeSqlTab = workbenchTabs.tabs.find(item => item.id === workbenchTabs.active && ((item as { kind?: string }).kind === 'sql' || (item as { kind?: string }).kind === 'query')) as
    { id: string; kind?: string; sql?: string; target?: { connectionId: string; schema: string }; binding?: { title: string }; bindingConnectionId?: string } | undefined
  const activeSqlOwner = activeSqlTab?.target?.connectionId
  const activeTab = workbenchTabs.tabs.find(item => item.id === workbenchTabs.active) as
    { id: string; kind?: string; ownerConnectionId?: string } | undefined
  // 主区跟随活跃页签的归属；点连接时由 pickConnection 把 active 切到该连接。
  const activeTabOwner = activeSqlOwner || activeTab?.ownerConnectionId
  const activeTarget = activeSqlTab?.target ? resolveTabTarget(activeSqlTab.target, connections) : undefined
  const targetIssue = activeTarget && activeTarget.status !== 'ready' ? activeTarget : undefined
  // 知识库条目按连接隔离：页签切到别的连接后，原条目仍属原连接，保存会在新连接下新建一条。
  const foreignBinding = activeSqlTab?.binding && activeSqlTab.bindingConnectionId && activeSqlTab.bindingConnectionId !== activeSqlTab.target?.connectionId
    ? { title: activeSqlTab.binding.title, owner: connections.find(row => row.id === activeSqlTab.bindingConnectionId)?.name || '已删除的连接' }
    : undefined
  const visibleScope = activeTabOwner || contextKey
  // 对象页签是全局唯一的家：内容跟随当前浏览连接，所有数据源都有（取不到对象列表的源整块换成概览）。
  // 对象与 AI 都钉在页签条最左（pinned）：查询再多、滚到哪一段，它们都不动。
  const objectListTab: WorkspaceTab = { id: OBJECT_LIST_TAB_ID, kind: OBJECT_LIST_TAB_KIND, closable: false, pinned: true, label: '对象', title: connection.name }
  const aiTab = workbenchTabs.tabs.find(item => (item as { kind?: string; ownerConnectionId?: string }).kind === 'ai' && (item as { ownerConnectionId?: string }).ownerConnectionId === connection.id)
  const aiStripTab: WorkspaceTab | undefined = aiTab
    ? { id: aiTab.id, kind: 'ai', closable: false, pinned: true, label: 'AI', title: `AI 查询 · ${connection.name}` }
    : undefined
  const stripTabs = [objectListTab, ...(aiStripTab ? [aiStripTab] : []), ...ownedStrip]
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
    const family = clientWorkspaceDescriptor(connection.dialect).family
    // Nacos 没有独立的查询编辑器：动作只占位不显示，避免切到 Nacos 时页签条左右跳动。
    return [{ id: 'query', label: '新建查询', disabled: !connection.live || (family === 'sql' && !schema), hidden: family === 'nacos', onOpen: () => openQuery() }]
  })()
  // 页签容器按需创建：活跃页签可能指向左侧从未选中的连接，不能只在当前连接上建上下文。
  const buildContext = (item: Connection) => {
    const family = clientWorkspaceDescriptor(item.dialect).family
    const usesList = family === 'sql' || family === 'kafka'
    return {
      host: workspaceHostFor(item), connection: item, cache,
      // 分类根只驱动左树高亮；对象列表由 onHomeList 单独写入，Redis/Nacos 不写。
      onCatalogRoot: (root: string) => setCatalogRoot(root, item.id),
      onHomeList: (list: ObjectListState) => { if (usesList) updateHomeList(item.id, list) },
      navigation: workbenchTabs,
      connections,
      hostFor: (id: string) => workspaceHostFor(connections.find(row => row.id === id) || item),
      openQuery,
      requestCloseTab: (id: string) => { void requestCloseTab(id) },
      registerSaveHandle: (tabId: string, handler?: () => Promise<boolean>) => { if (handler) tabSavers.current.set(tabId, handler); else tabSavers.current.delete(tabId) },
      onCatalogObject: (root: string, selection: CatalogObjectSelection) => { if (family === 'kafka') selectCatalogObject(item, root, selection) },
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
              sourceTree={SourceTree && expandedIds.includes(item.id) ? <SourceTree bridge={host} connection={item} selectedId={selected ? catalogRoot : undefined} selection={(() => {
                if (!selected) return undefined
                const list = readHomeList(workbenchTabs.tabs, item.id)
                if (!list?.name || (list.category !== 'topics' && list.category !== 'groups')) return undefined
                return { ref: `${list.category === 'topics' ? 'topic' : 'group'}:${encodeURIComponent(list.name)}`, title: list.name, kind: list.category === 'topics' ? 'topic' as const : 'group' as const, root: list.category }
              })()} refreshToken={sourceRefresh[item.id] || 0} onSelect={id => {void dispatch(item,{kind:"catalog",root:id})}} onSelectObject={(root, selection) => { void dispatch(item,{kind:"catalog",root,selection}) }} /> : clientWorkspaceDescriptor(item.dialect).showsSchemaTree && expanded ? <SqlConnectionTree item={item} cache={cache} selected={selected} schema={selected?schema:""} search={activeSearch} searchHit={searchHit} treeFocus={selected?treeFocus:undefined} onPick={()=>{void onPick(item.id)}}
                            onFocus={next => {
                void dispatch(item,{kind:'focus',focus:next})
              }}
              onOpen={(schemaName, tableName, kind) => {
                void dispatch(item,{kind:'open-object',schema:schemaName,name:tableName,objectKind:kind})

              }}
              onMenu={(event, schemaName, tableName, kind) => {
                void dispatch(item,{kind:'menu',schema:schemaName,name:tableName,objectKind:kind,event:{clientX:event.clientX,clientY:event.clientY,currentTarget:event.currentTarget}})
              }}
              bridge={host}
              onQueries={scope => { void dispatch(item,{kind:'queries',scope}) }}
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
              onPick={() => { ++actionSequence.current; setActions({}); void pickConnection(item.id) }}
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
              })}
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
        {stripTabs.length > 0 && <WorkspaceTabs label="查询页签" tabs={stripTabs} active={workbenchTabs.active}
          reorderable
          onReorder={reorderStripTabs}
          onActivate={id => workbenchTabs.setActive(id)}
          onClose={id => { void requestCloseTab(id) }}
          onCloseMany={ids => { void requestCloseTabs(ids) }}
          actions={newTaskActions} />}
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
        <RetainedWorkspaces scope={visibleScope} connectionId={visibleScope} knownIds={connections.map(row=>row.id)} mounted={[contextKey]} render={key=>{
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
      context.onCatalogRoot?.(action.payload.root)
      if(action.payload.selection)context.onCatalogObject?.(action.payload.root, action.payload.selection)
      else context.onHomeList?.({category:action.payload.root==='groups'?'groups':'topics'})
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
      // 连接/库/分组/对象行只更新对象列表，不切页签、不激活。
      context.onHomeList?.(listStateFromFocus(payload.focus))
      controller?.focusTree(payload.focus)
    }
    else if(payload.kind==='menu'){context.onHomeList?.({category:payload.objectKind==='view'?'views':'tables',schema:payload.schema,name:payload.name});controller?.focusTree({kind:'table',schema:payload.schema,table:payload.name,objectKind:payload.objectKind});controller?.openContextMenu(payload.event,payload.schema,payload.name,payload.objectKind)}
    else if(payload.kind==='queries')controller?.openQueries(payload.scope)
    else if(payload.kind==='new-query')controller?.openNewQuery()
    else if(payload.kind==='knowledge')controller?.knowledge(payload.id,payload.action)
    acknowledge(action.connectionId,action.actionId)
  })
  return workspaceSources.get(context.connection.dialect).render({...context,sql})
}
