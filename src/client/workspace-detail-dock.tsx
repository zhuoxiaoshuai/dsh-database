import React, { useEffect, useRef } from 'react'
import { ObjectDetailResizer, ObjectDetailSurface, useObjectDetailState } from './object-detail-pane.tsx'
import { DatabaseChatPanelHost } from './database-chat.tsx'
import { EmptyState } from './workspace/parts/feedback/empty-state.tsx'
import { TableStructurePane } from './table-structure-pane.tsx'
import { useWorkspaceStructure } from './workspace-structure-context.tsx'
import { resolveDockTarget, type DockScopeBase } from './workspace-structure-scope.ts'
import type { SchemaCache } from './schema/schema-cache.ts'

/**
 * 工作区级右栏 dock：SQL / AI 页签右侧常驻，默认 40 图标轨、点图标展开表结构面板（默认 470，可拖 200–520）。
 * 顶层只保留「表结构 / AI」；作用域由 WorkbenchShell 按当前页签归属连接解析后传入，不读取侧边栏浏览连接。
 * 状态属于本组件且组件常驻挂载，切页签不卸载 → 收起/展开与宽度在会话内跨页签保持。
 * 表 / 视图对象页签由 ObjectHome 自带右栏，这里不渲染，避免出现两条右栏。
 */
export function WorkspaceDetailDock({ scope, cache, containerWidth }: {
  scope: DockScopeBase
  cache: SchemaCache
  containerWidth: number
}): React.ReactElement {
  // 默认收起，由图标轨或动作显式展开；表结构 470 / AI 聊天 480，与设计稿一致。
  const detail = useObjectDetailState({ defaultCollapsed: true, containerWidth, defaultWidth: 480 })
  const structure = useWorkspaceStructure(scope.tabId)
  const target = resolveDockTarget(scope, structure)
  const lastReveal = useRef<Record<string, number>>({})
  useEffect(() => {
    const previous = lastReveal.current[scope.key] ?? 0
    if (structure.reveal > previous) {
      // 跨库右键「查看详情」会先切库再写入目标：这里按原始目标决定展开，别等 schema 同步后再开。
      const raw = structure.target
      if (raw && raw.connectionId === scope.connection.id) detail.reveal('structure')
      else detail.hidePanel()
    }
    lastReveal.current[scope.key] = structure.reveal
  }, [scope.key, scope.connection.id, structure.reveal, structure.target?.connectionId])
  return <>
    {/* 展开态才给拖拽缝：200–520 的夹取在 useObjectDetailState 的 startResize 内完成。 */}
    {!detail.compact && !detail.collapsed && <ObjectDetailResizer onPointerDown={detail.startResize}/>}
    <ObjectDetailSurface state={detail} label="工作区右栏" renderTab={tab => tab === 'structure'
      ? target
        ? <TableStructurePane key={`${scope.connection.id}:${target.schema}.${target.table}`} embedded cache={cache} connection={scope.connection} schema={target.schema} table={target.table} onClose={() => detail.hidePanel()}/>
        : <div className="db-detail-empty"><EmptyState>在 SQL 工具栏选择表，或在左侧、对象列表选中表查看表结构。</EmptyState></div>
      : <DatabaseChatPanelHost/>}/>
  </>
}