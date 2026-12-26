import React from 'react'
import { CirclePlay, Copy, Ellipsis, FolderInput, LoaderCircle, Pencil, Plug, Plus, Power, RefreshCw, Settings2, Trash2 } from 'lucide-react'
import { TreeBranch } from '../tree/tree-branch.tsx'
import { TreePick } from '../tree/tree-pick.tsx'
import { visibleCatalogChildren, type Connection } from '../../../shared/workbench.ts'
import type {RowDragBinding} from './connection-tree-drag.ts'
import {TreeMenu, TreeMenuSeparator} from '../tree/tree-menu.tsx'
import {useTreeCapabilities} from '../tree/tree-capabilities.tsx'
import type {MenuAnchor} from '../parts/overlay/floating-surface.tsx'
import { DialectLogo } from './dialect-logo.tsx'
import { clientWorkspaceDescriptor } from '../../../shared/data-sources/registry.ts'
import { clientModules } from '../../data-sources/registry.ts'
import { singleLineText } from '../../../shared/connection-test-text.ts'
import { CatalogRootNode } from './catalog-root-node.tsx'
import { catalogFilterCopy, sqlCatalogFilterCopy } from './catalog-filter-copy.ts'
import { HighlightText } from '../tree/highlight-text.tsx'
import { ResourceStatus } from '../parts/feedback/resource-status.tsx'
import { formatConnectionText } from '../../../shared/connection-text.ts'
import { ConnectionPreview } from '../parts/controls/connection-preview.tsx'

/* 状态点改为贴在方言图标右下角（对齐 exec）：几何与配色统一由样式分片给，组件不再写内联定位。 */

export function ConnectionTreeBranch({
  item, depth, sourceTree, selected, picked, connecting, actionBlocked, treeBusy, search, catalogRoot, expanded, overflow, drag, onMove,
  onPick, onOpenConnection, onTogglePick, onConnect, onCancelConnect, onRecovery, onEdit, onCopy, onDisconnect, onDelete, onToggleExpanded, onRefresh, onNewQuery, newQueryLabel, onRunSqlFile, onFilter, onActivateRoot, onOpenOverflow, onCloseOverflow,
}: {
  depth: number
  sourceTree?: React.ReactNode
  item: Connection
  selected: boolean
  /** 多选态命中：与当前连接（selected）区分，用淡 accent 底。 */
  picked?: boolean
  connecting: boolean
  actionBlocked?: string
  treeBusy: boolean
  search: string
  catalogRoot: string
  expanded: boolean
  overflow?: MenuAnchor
  drag?: RowDragBinding
  onMove?(): void
  onPick(): void
  /** 双击已连接行：打开/复用该连接的对象页签。 */
  onOpenConnection?(): void
  /** 行首复选框：加入/移出批量选中集。 */
  onTogglePick?(): void
  onConnect(): void
  onCancelConnect?(): void
  onRecovery?(resume:boolean):void
  onEdit(): void
  onCopy?(command: string): void
  onDisconnect?(): void
  onDelete?(): void
  onToggleExpanded(): void
  onRefresh(): void
  /** 在该连接上新开一个服务页签（SQL 查询 / Redis 命令台 / Kafka 查询），文案见 newQueryLabel。 */
  onNewQuery?(): void
  newQueryLabel?: string
  /** SQL 连接：打开「运行 SQL 文件」对话框。 */
  onRunSqlFile?(): void
  onFilter(): void
  onActivateRoot(id: string): void
  onOpenOverflow(next: MenuAnchor): void
  onCloseOverflow(): void
}): React.ReactElement {
  const capabilities = useTreeCapabilities()
  const descriptor = clientWorkspaceDescriptor(item.dialect)
  const dialectName = descriptor.displayName
  const settings = item.settings
  // 类型与环境标识只在连接卡片 / 详情展示，树内连接行保持单行名称，不重复占位。
  const showsSchemaTree = descriptor.showsSchemaTree
  const tree = clientModules.get(item.dialect).tree
  const catalogRoots = tree?.nodes?.(item) ?? tree?.roots ?? []
  // 只有连接成功后才出现下一级入口：未连接 / 连接中 / 连接失败都不渲染箭头与子级。
  const hasChildren = showsSchemaTree || !!tree?.render || catalogRoots.length > 0
  const canExpand = hasChildren && (!!item.live || !!sourceTree)
  // 同代次排队、重连或短暂离线时保留已加载子树，避免整块卸载重读和视觉重置。
  const open = hasChildren && expanded && (!!item.live || !!sourceTree)
  const filterNoun = showsSchemaTree ? sqlCatalogFilterCopy.noun : (tree?.filterNoun || '项')
  const canFilterChildren = showsSchemaTree || catalogRoots.length > 0
  const visibleRoots = visibleCatalogChildren(catalogRoots, item.workbench?.visibleSchemas, { currentId: catalogRoot, search })
  const hasUseMenu = !!onNewQuery || !!onRunSqlFile
  const blocked = !!actionBlocked || !!item.closing
  const blockedReason = item.closing ? '连接正在关闭' : actionBlocked
  // 仅当设置能还原成可解析命令时才提供复制；哨兵/集群、TLS、自定义 CA 等无法完整表达的情况不出现该菜单项。
  const copyCommand = overflow && capabilities.menu && item.settings ? formatConnectionText(item.settings) : undefined
  // 行内只留一条信息线：状态文字全部收进角标 tooltip，不再占据行宽。
  const damaged = item.resources?.filter(resource => resource.state !== 'ready') || []
  const recovering = (item.lifecycle?.kind === 'recover' && (connecting || !!item.lifecycle?.nextRetryAt))
    || (item.live && damaged.some(resource => resource.id.startsWith('execution:')))
  const recoveryLabel = item.live
    ? damaged.some(resource => resource.id === 'catalog') ? '目录恢复中'
      : damaged.some(resource => resource.id === 'query' || resource.id.startsWith('execution:')) ? '查询资源恢复中' : '资源恢复中'
    : '连接重建中'
  const recoveryAction = recovering || !!item.lifecycle?.nextRetryAt
  const cancelLabel = recoveryAction ? '停止自动恢复' : '取消连接'
  const cancel = () => recoveryAction && onRecovery ? onRecovery(false) : onCancelConnect?.()
  // 状态点三态互斥；未连接态按设计 `.dot.idle` 降透明度。
  const statusKind = item.live ? 'is-live' : item.lifecycle?.status === 'failed' ? 'is-failed' : 'is-off'
  const showStatusDot = !(connecting || recovering)
  // 图标角标只有一个位置（方言图标右下外沿）：加载中放转圈，否则放状态点。
  // 加载中的三种来源——发起连接、自动恢复、目录读取——共用同一枚角标，
  // 且都不替换方言图标本身（旧实现用 TreeTypeIcon 直接换掉 logo，读目录时图标会"消失"）。
  const loading = connecting || recovering || (showsSchemaTree && treeBusy)
  const loadingLabel = recovering ? recoveryLabel
    : connecting ? (item.lifecycle?.status === 'queued' ? '等待连接' : item.lifecycle?.kind === 'recover' ? '恢复中' : '连接中')
      : '正在读取数据库列表'
  const lifecycleText = item.lifecycle?.message ? singleLineText(item.lifecycle.message) : ''
  const isConnecting = connecting || recovering
  const isFailed = !isConnecting && !item.live && !item.closing && item.lifecycle?.status === 'failed'
  // 无多选能力时连接行仍保留 14px 槽位，避免名称起点随状态左右跳（v2 布局契约）。
  const pickSlot = onTogglePick
    ? <TreePick checked={!!picked} label={`${picked ? '取消选择' : '选择'} ${item.name}`} onToggle={onTogglePick} />
    : <span className="db-tree-pick" aria-hidden="true" />
  const statusLabel = item.closing ? '正在关闭' : item.recoveryPaused ? '自动恢复已暂停' : recovering ? recoveryLabel : connecting
    ? (item.lifecycle?.status === 'queued' ? '等待连接' : item.lifecycle?.kind === 'recover' ? '恢复中' : '连接中')
    : item.lifecycle?.nextRetryAt
      ? `等待恢复${lifecycleText ? `：${lifecycleText}` : ''}`
      : item.health === 'degraded'
        ? '部分功能不可用'
        : item.lifecycle?.status === 'failed'
          ? `连接失败${lifecycleText ? `：${lifecycleText}` : ''}`
          : item.live ? '已连接' : '未连接'

  return <ConnectionPreview connection={item}><div
    className={`db-tree-conn-row db-tree-conn-${item.dialect}${item.live ? ' is-live' : ' is-off'}${isConnecting ? ' is-loading' : ''}${isFailed ? ' is-failed' : ''}${picked ? ' is-picked' : ''}${drag?.dragging ? ' is-drag-source' : ''}`}
    data-connection-id={item.id}
    data-tree-kind="connection"
    data-tree-id={item.id}
    data-tree-depth={depth}
    onPointerDown={drag?.onRowPointerDown}
  >
    <TreeBranch
      className="db-tree-conn"
      expanded={open}
      selected={selected}
      showTwist={canExpand || open}
      twistLabel={open ? `折叠 ${item.name}` : `展开 ${item.name}`}
      onToggle={onToggleExpanded}
      onSelect={() => onPick()}
      onMouseDown={event => { if (event.detail > 1) event.preventDefault() }}
      pick={pickSlot}
      onDoubleClick={event => {
        event.preventDefault()
        window.getSelection()?.removeAllRanges()
        // Kafka 已连接：双击打开/复用对象页签；未连接：双击发起连接（单击只选中，不发起连接）。
        // 其他数据源保持原语义：已连接双击展开/收起目录，未连接双击发起连接。
        if (onOpenConnection) {
          if (item.live) onOpenConnection()
          else if (!connecting) onConnect()
        } else if (canExpand) onToggleExpanded()
        else if (!item.live && !connecting) onConnect()
      }}
      onContextMenu={capabilities.menu ? event => {
        event.preventDefault()
        onOpenOverflow({element:event.currentTarget as HTMLElement,...(event.clientX || event.clientY ? {x:event.clientX,y:event.clientY}:{})})
      } : undefined}
      row={<>
        <span className="db-tree-dialect-mark" title={dialectName}>
          <DialectLogo dialect={item.dialect} className="db-tree-dialect" compact />
          {loading
            ? <span className="db-tree-conn-busy" role="status" title={loadingLabel} aria-label={loadingLabel}><LoaderCircle size={9} strokeWidth={2.5} className="db-spin" aria-hidden="true"/></span>
            : showStatusDot && <span className={`db-tree-status ${statusKind}`} role="img" title={statusLabel} aria-label={statusLabel}/>}
        </span>
        <span className="db-tree-conn-main">
          <span className="db-tree-conn-head">
            <span className="db-tree-label"><HighlightText text={item.name} query={search}/></span>
            {settings?.readOnly === true && <ResourceStatus title="只读锁优先于 SIT/UAT/PVT 环境分级，开启后所有写入被拒绝">只读</ResourceStatus>}
          </span>
        </span>
        {capabilities.hoverActions && <div className="db-tree-conn-actions" onDoubleClick={event => event.stopPropagation()}>
          {(connecting || !!item.lifecycle?.nextRetryAt) && <button type="button" className="db-icon-button is-pinned" aria-label={`${cancelLabel} ${item.name}`} title={cancelLabel} disabled={blocked} onPointerDown={event => event.stopPropagation()} onClick={event => { event.stopPropagation(); cancel() }}><Power size={14} /></button>}
          <button type="button" className="db-icon-button" aria-label={`更多 ${item.name} 操作`} title="更多" onPointerDown={event => event.stopPropagation()} onClick={event => { event.stopPropagation(); onOpenOverflow({element:event.currentTarget}) }}><Ellipsis size={14} /></button>
        </div>}
      </>}
    >
      {sourceTree}
      {!sourceTree && visibleRoots.map(root => <CatalogRootNode key={root.id} label={root.label} selected={selected && catalogRoot === root.id} onSelect={() => onActivateRoot(root.id)} />)}
      {!showsSchemaTree && open && catalogRoots.length > 0 && !visibleRoots.length && <p className="db-muted db-tree-hint">{catalogFilterCopy(filterNoun).emptyTree}</p>}
    </TreeBranch>
    {overflow && capabilities.menu && <TreeMenu anchor={overflow} label={`${item.name} 操作`} close={onCloseOverflow}>
      {onNewQuery && <button type="button" role="menuitem" onClick={() => { onCloseOverflow(); onNewQuery() }}><Plus size={14}/>{newQueryLabel || '新建查询'}</button>}
      {onRunSqlFile && <button type="button" role="menuitem" disabled={!item.live || blocked} title={!item.live ? '请先连接数据库' : blocked ? blockedReason : undefined} onClick={() => { onCloseOverflow(); onRunSqlFile() }}><CirclePlay size={14}/>运行 SQL 文件…</button>}
      {hasUseMenu && <TreeMenuSeparator />}
      <button type="button" role="menuitem" disabled={connecting || blocked} title={connecting ? '正在连接' : blocked ? blockedReason : undefined} onClick={() => { onCloseOverflow(); onEdit() }}><Pencil size={14} />编辑</button>
      {canFilterChildren && <button type="button" role="menuitem" onClick={() => { onCloseOverflow(); onFilter() }}><Settings2 size={14} />显示的{filterNoun}</button>}
      {onMove && <button type="button" role="menuitem" disabled={blocked} title={blocked ? blockedReason : undefined} onClick={() => { onCloseOverflow(); onMove() }}><FolderInput size={14} />移动到文件夹</button>}
      {copyCommand && <><TreeMenuSeparator /><button type="button" role="menuitem" onClick={() => { onCloseOverflow(); onCopy?.(copyCommand) }}><Copy size={14} />复制导入命令</button></>}
      <TreeMenuSeparator />
      {item.live && <button type="button" role="menuitem" disabled={treeBusy} title={treeBusy ? '目录正在刷新' : undefined} onClick={()=>{onCloseOverflow();onPick();onRefresh()}}><RefreshCw size={14}/>刷新</button>}
      {item.recoveryPaused && item.desiredState==='online' && <button type="button" role="menuitem" disabled={blocked} title={blocked ? blockedReason : undefined} onClick={()=>{onCloseOverflow();onRecovery?.(true)}}><RefreshCw size={14}/>继续自动恢复</button>}
      {!item.live && <button type="button" role="menuitem" disabled={connecting || blocked} title={connecting ? '正在连接' : blocked ? blockedReason : undefined} onClick={() => { onCloseOverflow(); onConnect() }}><Plug size={14} />连接</button>}
      {(connecting || !!item.lifecycle?.nextRetryAt) && <button type="button" role="menuitem" disabled={blocked} title={blocked ? blockedReason : undefined} onClick={() => { onCloseOverflow(); cancel() }}><Power size={14} />{cancelLabel}</button>}
      {(item.live || item.desiredState === 'online') && <button type="button" role="menuitem" disabled={blocked} title={blocked ? blockedReason : undefined} onClick={() => { onCloseOverflow(); onDisconnect?.() }}><Power size={14} />断开</button>}
      <TreeMenuSeparator />
      <button type="button" role="menuitem" className="db-stop" disabled={blocked} title={blocked ? blockedReason : undefined} onClick={() => { onCloseOverflow(); onDelete?.() }}><Trash2 size={14} />删除</button>
    </TreeMenu>}
  </div></ConnectionPreview>
}
