import React, { useEffect, useRef, useState } from 'react'
import { Plus, RefreshCw } from 'lucide-react'
import { SolidDatabase, SolidTable, SolidView } from './workspace/tree/solid-icons.tsx'
import { TreeBranch } from './workspace/tree/tree-branch.tsx'
import { TreeRetryHint, TreeTypeIcon } from './workspace/tree/tree-loading-icon.tsx'
import { TreeMenu, TreeMenuSeparator } from './workspace/tree/tree-menu.tsx'
import { useTreeCapabilities } from './workspace/tree/tree-capabilities.tsx'
import type { MenuAnchor } from './workspace/parts/overlay/floating-surface.tsx'
import { refreshCatalogLayer } from './schema/refresh.ts'
import type { SchemaCache } from './schema/schema-cache.ts'
import type { Connection } from '../shared/workbench.ts'
import { TableTreeNode } from './table-tree-node.tsx'
import { isTreeFocusSelected, type TreeFocus } from './tree-focus.ts'
import { HighlightText } from './workspace/tree/highlight-text.tsx'

type ObjectKind = 'table' | 'view'

export function SchemaTreeNode({
  name, connection, cache, active, search, treeFocus, historical, queryGroup,
  onFocus, onOpen, onMenu, onNewQuery,
}: {
  name: string
  connection: Connection
  cache: SchemaCache
  active: boolean
  search: string
  historical?: boolean
  treeFocus?: TreeFocus
  /** 由连接树装配好的「查询」分组，跟随所属库渲染在表/视图之后。 */
  queryGroup?: React.ReactNode
  onFocus(next: TreeFocus): void
  onOpen(schemaName: string, tableName: string, kind: ObjectKind): void
  onMenu(event: React.MouseEvent, schemaName: string, tableName: string, kind: ObjectKind): void
  /** 数据库行右键「新建查询」：传入库名，由工作台按目标库创建空查询。 */
  onNewQuery?(schemaName: string): void
}) {
  const [open, setOpen] = useState(false)
  const [menu, setMenu] = useState<MenuAnchor & {title: string; scope: 'schema' | 'group'}>()
  const capabilities = useTreeCapabilities()
  // 分类层常驻：表/视图默认折叠，双击行展开或收回；两者都不随数据是否为空而消失。
  const [tablesOpen, setTablesOpen] = useState(false)
  const [viewsOpen, setViewsOpen] = useState(false)
  const snapshot = cache.tablesSnapshot(connection, name)
  const previous = useRef(snapshot)
  if (snapshot) previous.current = snapshot
  const loadedObjects = snapshot ?? previous.current
  const objects = loadedObjects ?? []
  const historicalObjects = historical || (!snapshot && !!previous.current)
  const status = cache.tablesStatus(connection, name)
  const needle = search.trim().toLocaleLowerCase()
  const searching = !!needle
  const match = (value: string) => !needle || value.toLocaleLowerCase().includes(needle)
  const tableTotal = loadedObjects?.filter(item => item.kind === 'table').length ?? 0
  const viewTotal = loadedObjects?.filter(item => item.kind === 'view').length ?? 0
  const schemaMeta = !searching && loadedObjects
    ? (viewTotal > 0 ? `${tableTotal} 表 · ${viewTotal} 视图` : `${tableTotal} 表`)
    : ''
  const tables = objects.filter(item => item.kind === 'table' && match(item.name))
  const views = objects.filter(item => item.kind === 'view' && match(item.name))
  // 搜索命中对象时自动展开路径；用户手动展开的状态不被改写，清空搜索即恢复。
  const expanded = open || (searching && (tables.length > 0 || views.length > 0))
  const tablesExpanded = tablesOpen || (searching && tables.length > 0)
  const viewsExpanded = viewsOpen || (searching && views.length > 0)
  // 两态分开存：loading=无内容首载；refreshing=已有内容（可能来自落盘快照）正在后台刷新。
  const tablesRefreshing = !!status?.refreshing
  const tablesStale = !!status?.stale
  const tablesLoading = status?.status === 'loading' || tablesRefreshing
  const loadingLabel = tablesRefreshing ? '显示缓存数据，正在刷新' : tablesStale ? '显示缓存数据' : '正在读取表和视图'
  // 刷新失败时保留已渲染内容，但要明确告知可能过期，并提供重试入口。
  const tablesError = status?.status === 'error' ? (status.value ? `未能刷新，以下内容可能已过期。${status.error || ''}` : status.error || '') : ''
  const live = !!connection.live && !historical

  useEffect(() => {
    if (!open || !live) return
    // 折叠不取消在途读取：重新展开时直接命中同一任务，不再出现二次加载态。
    void cache.loadTables(connection, name).catch(() => {})
  }, [open, live, connection.id, connection.generation, cache, name])
  // 展开后若表目录来自落盘快照/换代缓存，在线时静默刷新一次，避免常驻过期提示。
  const autoRefreshed = useRef('')
  useEffect(() => {
    if (!open || !live) { autoRefreshed.current = ''; return }
    if (!tablesStale || tablesLoading || tablesError) return
    const token = `${connection.id}\0${connection.generation || ''}\0${name}`
    if (autoRefreshed.current === token) return
    autoRefreshed.current = token
    void refreshCatalogLayer(cache, connection, { layer: 'database', schema: name }).catch(() => {})
  }, [open, live, tablesStale, tablesLoading, tablesError, cache, connection.id, connection.generation, name])
  // 统计延后：表名/类型先渲染，统计从空闲窗口开始、按批补；列表增长时重排但已就绪的行不会重复请求。
  useEffect(() => {
    if (!live || !tables.length) return
    return cache.deferTableStats(connection, name, tables.map(item => item.name))
  }, [cache, live, connection.id, connection.generation, name, tables.length])

  const tableNode = (item: { name: string }, objectKind: ObjectKind) => <TableTreeNode
    key={`${objectKind}:${item.name}`}
    schemaName={name}
    tableName={item.name}
    objectKind={objectKind}
    query={search}
    connection={historicalObjects ? {...connection, live:false} : connection}
    cache={cache}
    treeFocus={treeFocus}
    onFocus={onFocus}
    onOpen={onOpen}
    onMenu={onMenu}
  />

  /** 只在右键落在本行时开菜单，避免子行事件冒泡覆盖。 */
  const openMenu = (event: React.MouseEvent, title: string, scope: 'schema' | 'group' = 'group') => {
    if (!capabilities.menu) return
    if ((event.target as Element).closest('.db-tree-row') !== event.currentTarget) return
    event.preventDefault()
    setMenu({element: event.currentTarget as HTMLElement, x: event.clientX, y: event.clientY, title, scope})
  }
  const refresh = () => { void refreshCatalogLayer(cache, connection, { layer: 'database', schema: name }).catch(() => {}) }

  return <><TreeBranch
    className="db-schema-node"
    expanded={expanded}
    selected={isTreeFocusSelected(treeFocus, `schema:${name}`)}
    showTwist={live || !!previous.current}
    twistLabel={expanded ? `折叠 ${name}` : `展开 ${name}`}
    onToggle={() => setOpen(value => !value)}
    onSelect={() => {
      onFocus({ kind: 'schema', schema: name })
    }}
    onContextMenu={event => openMenu(event, name, 'schema')}
    rowData={{ 'data-tree-connection': connection.id, 'data-tree-schema': name }}
    row={<>
      <span className="db-tree-mark">
        <TreeTypeIcon loading={(expanded) && tablesLoading} loadingLabel={loadingLabel}>
          <SolidDatabase size={14} className={`db-tree-icon db-tree-icon-schema ${active ? 'is-current' : ''}`} />
        </TreeTypeIcon>
      </span>
      <span className="db-tree-label" data-title={schemaMeta ? undefined : name} title={schemaMeta ? `${name} · ${schemaMeta}` : undefined}><HighlightText text={name} query={search}/></span>
    </>}
  >
    {/* 固定分类层：与 Navicat 一致，表/视图作为常驻名词节点，顺序恒定、空分类也显示。 */}
    <TreeBranch
      className="db-object-group"
      expanded={tablesExpanded}
      selected={isTreeFocusSelected(treeFocus, `folder:${name}:table`)}
      twistLabel={tablesExpanded ? '折叠表' : '展开表'}
      onToggle={() => setTablesOpen(value => !value)}
      onSelect={() => {
        onFocus({kind:'folder',schema:name,folder:'table'})
      }}
      onContextMenu={event => openMenu(event, `${name} · 表`)}
      row={<>
        <span className="db-tree-mark">
          <TreeTypeIcon loading={tablesExpanded && tablesLoading} loadingLabel={tablesRefreshing ? '显示缓存数据，正在刷新表' : tablesStale ? '显示缓存数据' : '正在读取表'}>
            <SolidTable size={14} className="db-tree-icon db-tree-icon-table" />
          </TreeTypeIcon>
        </span>
        <span className="db-tree-label">表</span>
        {!tablesExpanded && !searching && loadedObjects && <span className="db-tree-meta db-tree-meta-group" title={`共 ${tableTotal} 张表`}>{tableTotal}</span>}
      </>}
    >
      {tables.map(table => tableNode(table, 'table'))}
      {tablesLoading && !tables.length && <p className="db-muted db-tree-hint">正在读取表…</p>}
      {/* 在线展开时 stale 表目录会自动刷新一次；只有离线仍复用上次目录时才保留提示。 */}
      {tablesStale && !tablesLoading && !tablesError && !live && <TreeRetryHint text="显示上次读取的目录，可能已过期。" onRetry={refresh} action="刷新" />}
      {tablesError && <TreeRetryHint text={tablesError} onRetry={() => { void refreshCatalogLayer(cache, connection, { layer: 'database', schema: name }).catch(() => {}) }} />}
      {!searching && !tablesLoading && !tablesError && !tables.length && <p className="db-muted db-tree-hint">没有匹配的表</p>}
    </TreeBranch>
    <TreeBranch
      className="db-object-group"
      expanded={viewsExpanded}
      selected={isTreeFocusSelected(treeFocus, `folder:${name}:view`)}
      twistLabel={viewsExpanded ? '折叠视图' : '展开视图'}
      onToggle={() => setViewsOpen(value => !value)}
      onSelect={() => {
        onFocus({kind:'folder',schema:name,folder:'view'})
      }}
      onContextMenu={event => openMenu(event, `${name} · 视图`)}
      row={<>
        <span className="db-tree-mark"><SolidView size={14} className="db-tree-icon db-tree-icon-view" /></span>
        <span className="db-tree-label">视图</span>
        {!viewsExpanded && !searching && loadedObjects && <span className="db-tree-meta db-tree-meta-group" title={`共 ${viewTotal} 个视图`}>{viewTotal}</span>}
      </>}
    >
      {views.map(view => tableNode(view, 'view'))}
      {!searching && !tablesLoading && !tablesError && !views.length && <p className="db-muted db-tree-hint">没有匹配的视图</p>}
    </TreeBranch>
    {queryGroup}
  </TreeBranch>
  {menu && capabilities.menu && <TreeMenu anchor={menu} label={`${menu.title} 操作`} close={() => setMenu(undefined)}>
    {menu.scope === 'schema' && onNewQuery && <>
      <button type="button" role="menuitem" onClick={() => { setMenu(undefined); onNewQuery(name) }}><Plus size={14} />新建查询</button>
      <TreeMenuSeparator />
    </>}
    <button type="button" role="menuitem" disabled={tablesLoading} title={tablesLoading ? '目录正在刷新' : undefined} onClick={() => { setMenu(undefined); refresh() }}><RefreshCw size={14} />刷新</button>
  </TreeMenu>}
  </>}
