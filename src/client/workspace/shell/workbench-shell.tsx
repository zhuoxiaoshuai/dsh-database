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
import { createWorkspaceHost } from './workspace-host.ts'
import { usePersistedTabsWriter } from './use-persisted-tabs-writer.ts'
import { ConnectionContent } from './workbench-source-content.tsx'
import { usePersistedTabRestore } from './use-persisted-tab-restore.ts'
import { catalogChildren, noArrange } from './workspace-tree.ts'
import { resolveConnectionSchema } from './connection-schema.ts'
import { describeOwnedWorkspaceTab } from './workbench-tab-description.tsx'
import {createConnectionWorkspaceBridge} from '../connection-workspace-bridge.ts'
import { clientModules } from '../../data-sources/registry.ts'
import { useDragResize } from '../parts/hooks/use-drag-resize.ts'
import { coerceVisibleSchemas, preferredCatalogRoot, schemaCatalogChildren, type Connection, type ConnectionFolder, type ConnectionWorkbench, type WorkspaceBridge } from '../../../shared/workbench.ts'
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
import { applyVisibleOrder, resolveTabTarget, nextQueryTabName, nextTabSequence } from '../../../shared/workbench-tabs.ts'
import { kafkaObjectTab } from '../../kafka/object-tab.ts'
import { copyText } from '../parts/feedback/clipboard.ts'
import { DialogFrame } from '../parts/overlay/dialog-frame.tsx'
import { allowNavigation } from '../parts/navigation-guard.ts'
import { OBJECT_LIST_TAB_ID, OBJECT_LIST_TAB_KIND, aiTabId, ensureHomeTab, newQueryTabId, patchHomeList, readHomeList, type ObjectListState } from '../source/object-list.ts'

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
  const tabsRef = useRef(workbenchTabs.tabs)
  tabsRef.current = workbenchTabs.tabs
  const connectionsRef = useRef(connections)
  connectionsRef.current = connections
  // 新查询页签的序号按连接各自从 1 起：连接 A 的「a 1」不会把连接 B 顶成「b 3」。
  const querySequence = useRef<Record<string, number>>({})
  const { tabSeeded } = usePersistedTabRestore(persistedTabs, persistedActiveTabId, workbenchTabs.setTabs, workbenchTabs.setActive)
  // 关闭确认上移到工作台：页签混排后，连接各自的 beforeClose 会互相覆盖。
  const tabSavers = useRef(new Map<string, () => Promise<boolean>>())
  const [closeAsk, setCloseAsk] = useState<{ id: string; name: string; kind: string; resolve(close: boolean): void }>()
  const [discardAsk, setDiscardAsk] = useState<{ id: string; name: string; resolve(close: boolean): void }>()
  const [closeBusy, setCloseBusy] = useState(false)
  usePersistedTabsWriter(workbenchTabs.tabs, workbenchTabs.active, tabSeeded.current, onSaveTabs)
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
  /** 左树具体对象：Topic / 消费组都打开/复用详情页签并激活。 */
  const selectCatalogObject = (item: Connection, root: string, selection: CatalogObjectSelection) => {
    const category = catalogCategory(root)
    if (selection.kind === 'topic') {
      updateHomeList(item.id, { category: 'topics', name: selection.title })
      setCatalogRoot('topics', item.id)
      workbenchTabs.open(kafkaObjectTab(item.id, 'topic', selection.title) as { id: string })
      return
    }
    updateHomeList(item.id, { category, name: selection.title })
    setCatalogRoot(category, item.id)
    workbenchTabs.open(kafkaObjectTab(item.id, 'group', selection.title) as { id: string })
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
      { id: string; kind?: string; name?: string; dataId?: string; dirty?: boolean; binding?: unknown; target?: { connectionId: string }; ownerConnectionId?: string } | undefined
    if (!tab) return false
    const ownerId = tab.target?.connectionId || tab.ownerConnectionId || connection.id
    if (tab.kind === 'object' && tab.dirty) {
      const ok = await allowNavigation({ connectionId: ownerId, pageId: id }, 'close-page')
      if (ok) void workbenchTabs.close(id)
      return ok
    }
    // Nacos 配置类页签的脏态确认走工作台顶层弹窗：Nacos pane 可能隐藏，不能依赖其内部 confirmation。
    if ((tab.kind === 'config' || tab.kind === 'detail' || tab.kind === 'history' || tab.kind === 'listeners') && tab.dirty) {
      const ok = await new Promise<boolean>(resolve => setDiscardAsk({ id, name: tab.dataId || tab.name || '配置', resolve }))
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
    const { name, nextSequence } = nextQueryTabName(target.name, sequence, tabsRef.current.map(tab => (tab as { name?: string }).name || ''))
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
  const schemaForConnection = (target: Connection) => resolveConnectionSchema(target, controllers, cache)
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
    if (target.live) await refreshCatalogLayer(cache, target, { layer: 'connection' }, undefined, { cascade: false }).catch(() => {})
    createQueryTab(target, schemaForConnection(target))
  }
  const treeBusy=sql?.treeBusy || false, treeFocus=sql?.treeFocus
  useEffect(() => {
    setExpandedIds(ids => {
      // 断开/连接失败的连接不保留展开记录：离线目录没有可用数据，重连后由用户重新展开。
      const next = ids.filter(id => {
        const item = connections.find(row => row.id === id)
        if (!item) return false
        const recovering = item.lifecycle?.kind === 'recover' || item.lifecycle?.status === 'queued' || item.lifecycle?.status === 'running'
        return !!item.live || recovering
      })
      return next.length===ids.length && next.every((id,index)=>id===ids[index])?ids:next
    })
  }, [connections])
  // 连接成功后不自动展开：所有连接默认折叠，由用户点开或一键展开。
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
   * 侧栏外框里除了内容之外的固定开销：5px 拖拽线 + 滚动条槽 + 1px 边框。
   * 三块都由 CSS 常量决定，从渲染结果反算，避免 state 与真实宽度脱节。
   */
  const sidebarChromeWidth = () => {
    const node = sideRef.current
    if (!node) return PANE_GUTTER + 15 + 1
    const styles = window.getComputedStyle(node)
    const scrollbar = Number.parseFloat(styles.getPropertyValue('--db-scrollbar-gutter')) || 15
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
      // 收起轨外宽 40，展开后内容宽 = 40 + delta − 固定开销；不减去这 21px 会让分隔条比指针多跑一截。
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
  const [actions, setActions] = useState<Record<string, WorkspaceAction>>({})
  const acknowledge=useCallback((key:string,id:number)=>setActions(old=>{if(old[key]?.actionId!==id)return old;const next={...old};delete next[key];return next}),[])
  const actionSequence = useRef(0)
  // 页签条是工作台级的稳定集合（查询跨连接常驻），点连接不再改 active，因此不需要「每连接上次页签」。
  /** 每个连接的家与常量页签：对象（全局唯一）+ AI（按连接唯一，Nacos 除外），缺了就补。 */
  const ensureConnectionTabs = (id: string) => workbenchTabs.setTabs(previous => {
    const aiId = aiTabId(id)
    const withHome = ensureHomeTab(previous.filter(tab => tab.id !== aiId))
    const target = connections.find(row => row.id === id)
    const family = target ? clientWorkspaceDescriptor(target.dialect).family : 'sql'
    if (family === 'nacos') return withHome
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
  const describeOwnedTab = (item: unknown) => describeOwnedWorkspaceTab(item, connections)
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
    // 所属连接已删除的页签仍要出现在页签条上，用户才能点开看到提示并关闭。
    if (owner !== connection.id && !(owner && !connections.some(row => row.id === owner))) return []
    const described = describeOwnedTab(item)
    return described ? [described] : []
  })
  // 内容区跟着活跃查询页签走：页签属哪个连接，就显示哪个连接的容器。
  const activeSqlTab = workbenchTabs.tabs.find(item => item.id === workbenchTabs.active && ((item as { kind?: string }).kind === 'sql' || (item as { kind?: string }).kind === 'query')) as
    { id: string; kind?: string; sql?: string; target?: { connectionId: string; schema: string }; binding?: { title: string }; bindingConnectionId?: string } | undefined
  const activeSqlOwner = activeSqlTab?.target?.connectionId
  const activeTab = workbenchTabs.tabs.find(item => item.id === workbenchTabs.active) as
    { id: string; kind?: string; name?: string; sql?: string; text?: string; ownerConnectionId?: string } | undefined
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
  const currentFamily = clientWorkspaceDescriptor(connection.dialect).family
  const aiTab = currentFamily === 'nacos' ? undefined : workbenchTabs.tabs.find(item => (item as { kind?: string; ownerConnectionId?: string }).kind === 'ai' && (item as { ownerConnectionId?: string }).ownerConnectionId === connection.id)
  const aiStripTab: WorkspaceTab | undefined = aiTab
    ? { id: aiTab.id, kind: 'ai', closable: false, pinned: true, label: 'AI', title: `AI 查询 · ${connection.name}` }
    : undefined
  const stripTabs: WorkspaceTab[] = [objectListTab, ...(aiStripTab ? [aiStripTab] : []), ...ownedStrip]
  // 点连接不改 active：正在看的详情/配置页签属于别的连接时，也要留在条上并保持高亮。
  if (activeTab && !stripTabs.some(tab => tab.id === activeTab.id)) {
    const activeStripTab: WorkspaceTab | undefined = activeTab.kind === 'ai'
      ? { id: activeTab.id, kind: 'ai', closable: false, pinned: true, label: 'AI', title: `AI 查询 · ${connections.find(row => row.id === activeTab.ownerConnectionId)?.name || '已删除的连接'}` }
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
    return [{ id: 'query', label: '新建查询', disabled: !connection.live || (currentFamily === 'sql' && !schema), hidden: currentFamily === 'nacos', onOpen: () => openQuery() }]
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
      // pane 内动作绑定本 pane 的连接，不跟随当前浏览连接（active 可能属于别的连接）。
      openQuery: (targetSchema?: string, sqlText = '') => {
        const latest = connectionsRef.current.find(row => row.id === item.id) || item
        createQueryTab(latest, targetSchema ?? schemaForConnection(latest), sqlText)
      },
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
        {targetIssue && targetIssue.status !== 'missing' && <div className="db-info-note" role="status">
          <>页签目标「{targetIssue.connection.name}」未连接。
            <button type="button" className="db-text-button" onClick={() => onConnect?.(targetIssue.connection.id)}>连接</button>
          </>
        </div>}
        {foreignBinding && <div className="db-info-note" role="status">
          已绑定查询《{foreignBinding.title}》，条目属于「{foreignBinding.owner}」。保存会在当前目标连接下新建条目，原条目保持不变。
        </div>}
        <RetainedWorkspaces scope={visibleScope} connectionId={visibleScope} knownIds={connections.map(row=>row.id)} mounted={[contextKey]} render={key=>{
          const existing = contexts.current.get(key)
          const target = existing ? undefined : connections.find(row => row.id === key)
          const context = existing || (target ? buildContext(target) : undefined)
          if (context && !existing) contexts.current.set(key, context)
          // 目标连接确实不存在时不建容器、也不解引用；保留只读正文与关闭入口，不能变成空白。
          if (!context) {
            const missingTab = activeTab && ((activeTab.kind === 'sql' || activeTab.kind === 'query') ? activeSqlOwner === key || activeTab.ownerConnectionId === key : activeTab.ownerConnectionId === key) ? activeTab : undefined
            if (missingTab && (missingTab.kind === 'sql' || missingTab.kind === 'query')) {
              const sqlText = missingTab.sql ?? missingTab.text ?? ''
              return <div style={{display:'flex',flexDirection:'column',gap:8,padding:16,height:'100%',minHeight:0,overflow:'auto'}}>
                <div className="db-info-note" role="status">页签的目标连接已删除，正文已只读保留，可复制或另存后关闭此页签。</div>
                <div style={{display:'flex',gap:8,flexWrap:'wrap'}}>
                  <button type="button" className="db-text-button" onClick={() => { void copyText(sqlText) }}>复制 SQL</button>
                  <button type="button" className="db-text-button" onClick={() => saveSqlFile(missingTab.name || 'query', sqlText)}>另存为 .sql</button>
                  <button type="button" className="db-text-button" onClick={() => { void requestCloseTab(missingTab.id) }}>关闭页签</button>
                </div>
                <pre style={{margin:0,padding:12,borderRadius:6,background:'var(--db-surface-sunken, rgba(127,127,127,0.08))',overflow:'auto',whiteSpace:'pre-wrap',wordBreak:'break-word',fontFamily:'var(--db-font-mono, ui-monospace, monospace)',fontSize:13,lineHeight:1.5}}>{sqlText}</pre>
              </div>
            }
            return <div style={{display:'flex',flexDirection:'column',gap:8,padding:16}}>
              <div className="db-info-note" role="status">页签的目标连接已删除{missingTab?.name ? `（${missingTab.name}）` : ''}，内容无法恢复，仅可关闭此页签。</div>
              {missingTab && <div><button type="button" className="db-text-button" onClick={() => { void requestCloseTab(missingTab.id) }}>关闭页签</button></div>}
            </div>
          }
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
    {discardAsk && <DialogFrame title="未保存的修改" size="confirm" close={() => { discardAsk.resolve(false); setDiscardAsk(undefined) }} footer={<>
      <button type="button" className="db-btn" onClick={() => { discardAsk.resolve(false); setDiscardAsk(undefined) }}>取消</button>
      <button type="button" className="db-btn" onClick={() => { discardAsk.resolve(true); setDiscardAsk(undefined) }}>放弃并关闭</button>
    </>}>
      <p>《{discardAsk.name}》有未保存的修改，确定放弃并关闭？</p>
    </DialogFrame>}
  </section></ConfirmationHost>
}

