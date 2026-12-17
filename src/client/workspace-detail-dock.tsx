import React, { useEffect, useRef } from 'react'
import { DetailAiHint, ObjectDetailResizer, ObjectDetailSurface, useObjectDetailState } from './object-detail-pane.tsx'
import { EmptyState } from './workspace/parts/feedback/empty-state.tsx'
import { TableStructurePane } from './table-structure-pane.tsx'
import { useWorkspaceStructure, type StructureTarget } from './workspace-structure-context.tsx'
import type { Connection } from '../shared/workbench.ts'
import type { SchemaCache } from './schema/schema-cache.ts'
import type { TreeFocus } from './tree-focus.ts'

/**
 * 工作区级右栏 dock：SQL / AI 页签右侧常驻，默认 40 图标轨、点图标展开表结构面板（默认 470，可拖 200–520）。
 * 顶层只保留「表结构 / AI」；SQL 工具栏表结构下拉、编辑器右键表名与左树/对象列表选中表共用这一面板。
 * 状态属于本组件且组件常驻挂载，切页签不卸载 → 收起/展开与宽度在会话内跨页签保持。
 * 表 / 视图对象页签由 ObjectHome 自带右栏，这里返回 null（仍挂载）避免出现两条右栏。
 */
export function WorkspaceDetailDock({ connection, cache, schema, treeFocus, objects, highlight, containerWidth, hidden }: {
  connection: Connection
  cache: SchemaCache
  schema: string
  treeFocus?: TreeFocus
  objects: Record<string, unknown>[]
  highlight: string
  containerWidth: number
  hidden: boolean
}): React.ReactElement | null {
  // 默认收起：与对象页（默认展开）刻意分开；表结构面板默认 470 与旧独立结构面板同宽。
  const detail = useObjectDetailState({ defaultCollapsed: true, containerWidth, defaultWidth: 470 })
  const structure = useWorkspaceStructure()
  const picked = structure.target && structure.target.schema === schema ? structure.target : null
  const focusTarget: StructureTarget | undefined = treeFocus && (treeFocus.kind === 'table' || treeFocus.kind === 'column' || treeFocus.kind === 'index')
    ? { schema: treeFocus.schema, table: treeFocus.table }
    : undefined
  const listRow = highlight ? objects.find(item => String(item.name) === highlight) : undefined
  const listTarget: StructureTarget | undefined = listRow && schema ? { schema, table: String(listRow.name) } : undefined
  // 显式清空后不再被树焦点/列表选中回填；切换库后允许回落到新的焦点。
  const target = picked || (structure.clearedSchema === schema ? undefined : focusTarget || listTarget)
  const pickedTarget = structure.target
  const lastReveal = useRef<Record<string, number>>({})
  useEffect(() => {
    const id = structure.activeId
    if (!id) return
    const previous = lastReveal.current[id] ?? 0
    if (structure.reveal > previous) {
      // 跨库右键「显示表格」会先切库再写入目标：这里按原始目标决定展开，别等 schema 同步后再开。
      if (pickedTarget) detail.reveal('structure')
      else detail.hidePanel()
    }
    lastReveal.current[id] = structure.reveal
  }, [structure.activeId, structure.reveal, pickedTarget?.schema, pickedTarget?.table])
  if (hidden) return null
  return <>
    {/* 展开态才给拖拽缝：200–520 的夹取在 useObjectDetailState 的 startResize 内完成。 */}
    {!detail.compact && !detail.collapsed && <ObjectDetailResizer onPointerDown={detail.startResize}/>}
    <ObjectDetailSurface state={detail} label="工作区右栏" renderTab={tab => tab === 'structure'
      ? target
        ? <TableStructurePane key={`${target.schema}.${target.table}`} embedded cache={cache} connection={connection} schema={target.schema} table={target.table} onClose={() => detail.hidePanel()}/>
        : <div className="db-detail-empty"><EmptyState>在 SQL 工具栏选择表，或在左侧、对象列表选中表查看表结构。</EmptyState></div>
      : <DetailAiHint/>}/>
  </>
}