import React from 'react'
import { DetailAiHint, ObjectDetailResizer, ObjectDetailSurface, ObjectFacts, useObjectDetailState } from './object-detail-pane.tsx'
import { FieldDetailPane } from './field-detail-pane.tsx'
import type { Connection } from '../shared/workbench.ts'
import type { SchemaCache } from './schema/schema-cache.ts'
import type { TreeFocus } from './tree-focus.ts'

/**
 * 工作区级右栏 dock：SQL / AI / 查询页签右侧常驻，默认 40 图标轨、点图标展开 264。
 * 状态属于本组件且组件常驻挂载，切页签不卸载 → 收起/展开在会话内跨页签保持。
 * 表 / 视图对象页签由 ObjectHome 自带 264 详情区，这里返回 null（仍挂载）避免出现两条右栏。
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
  // 默认收起：与对象页（默认展开）刻意分开，补 dock 不推翻对象页已验收的 264。
  const detail = useObjectDetailState({ defaultCollapsed: true, containerWidth })
  if (hidden) return null
  // 右栏跟着「当前关注的表」走：对象列表选中优先，其次是左树焦点；仅当前 schema 内匹配。
  const focusedTable = treeFocus && (treeFocus.kind === 'table' || treeFocus.kind === 'column' || treeFocus.kind === 'index') ? treeFocus.table : ''
  const selected = objects.find(item => String(item.name) === (highlight || focusedTable))
  return <>
    {/* 展开态才给拖拽缝：200–520 的夹取在 useObjectDetailState 的 startResize 内完成。 */}
    {!detail.compact && !detail.collapsed && <ObjectDetailResizer onPointerDown={detail.startResize}/>}
    <ObjectDetailSurface state={detail} label="工作区右栏页签" railInCompact renderTab={tab => tab === 'field'
      ? <FieldDetailPane connection={connection} cache={cache} schema={schema} treeFocus={treeFocus} tableRecord={selected as Record<string, unknown> | undefined}/>
      : tab === 'object'
        ? <ObjectFacts selected={selected as Record<string, unknown> | undefined} stats={selected ? cache.statsStatus(connection, schema, String(selected.name)) : undefined} folder="table" empty="在左树或对象列表选择一张表查看对象信息。"/>
        : <DetailAiHint/>}/>
  </>
}
