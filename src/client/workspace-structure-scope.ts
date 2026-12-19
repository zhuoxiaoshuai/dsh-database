import type { Connection } from '../shared/workbench.ts'
import { clientWorkspaceDescriptor } from '../shared/data-sources/registry.ts'
import type { NavigationItem } from './workspace/source/workspace-navigation.ts'
import type { TreeFocus } from './tree-focus.ts'

/** 表结构目标必须带归属连接：不同连接存在同名库表时不能靠 schema/table 猜。 */
export type StructureTarget = { connectionId: string; schema: string; table: string }

export type StructureEntry = {
  target: StructureTarget | null
  reveal: number
  /** 显式清空时记住 `${connectionId}:${schema}`，只抑制同一作用域 + 库的焦点回填。 */
  clearedScope?: string
}

export const EMPTY_STRUCTURE_ENTRY: StructureEntry = { target: null, reveal: 0 }

export function structureScopeKey(connectionId: string, schema: string): string {
  return `${connectionId}:${schema}`
}

export function targetMatchesScope(target: StructureTarget | null | undefined, connectionId: string, schema: string): target is StructureTarget {
  return !!target && target.connectionId === connectionId && target.schema === schema
}

export type DockScopeBase = {
  key: string
  tabId: string
  connection: Connection
  schema: string
  /** 仅当浏览连接 === 页签归属连接时，允许借用浏览侧树焦点 / 对象列表选中行兜底。 */
  fallbackTarget?: StructureTarget
}

export type ResolveDockScopeInput = {
  activeTab?: NavigationItem
  connections: readonly Connection[]
  browsingConnection: Connection
  /** 由调用方用 resolveTabSchema(owner, tab, cache) 解析；解析器本身保持纯函数。 */
  resolveSchema(owner: Connection, tab: NavigationItem): string
  browsing: {
    schema: string
    treeFocus?: TreeFocus
    objects: readonly Record<string, unknown>[]
    highlight: string
  }
}

/**
 * 计算右侧 dock 的作用域基础信息；返回 undefined 表示当前页签不显示工作区 dock（非 SQL/AI 或归属连接缺失）。
 * 页签归属连接只看页签自己（target.connectionId / ownerConnectionId），绝不使用侧边栏浏览连接。
 */
export function resolveDockScopeBase(input: ResolveDockScopeInput): DockScopeBase | undefined {
  const { activeTab, connections, browsingConnection, browsing, resolveSchema } = input
  if (!activeTab || (activeTab.kind !== 'sql' && activeTab.kind !== 'ai')) return undefined
  const ownerId = activeTab.target?.connectionId || activeTab.ownerConnectionId
  if (!ownerId) return undefined
  const owner = connections.find(connection => connection.id === ownerId)
  if (!owner) return undefined
  if (clientWorkspaceDescriptor(owner.dialect).family !== 'sql') return undefined
  const schema = resolveSchema(owner, activeTab)
  let fallbackTarget: StructureTarget | undefined
  // 跨连接浏览时，浏览侧的树焦点 / 列表选中行属于另一个连接，不能拿来兜底当前页签。
  if (browsingConnection.id === owner.id) {
    const focus = browsing.treeFocus
    if (focus && (focus.kind === 'table' || focus.kind === 'column' || focus.kind === 'index') && focus.schema === schema) {
      fallbackTarget = { connectionId: owner.id, schema: focus.schema, table: focus.table }
    } else if (browsing.highlight && browsing.schema === schema) {
      const selected = browsing.objects.find(item => String(item.name) === browsing.highlight)
      if (selected) fallbackTarget = { connectionId: owner.id, schema: browsing.schema, table: browsing.highlight }
    }
  }
  return { key: `tab:${activeTab.id}`, tabId: activeTab.id, connection: owner, schema, fallbackTarget }
}

/** 结合页签自己的 target / 清空标记与作用域兜底，得到最终要展示的表结构目标。 */
export function resolveDockTarget(base: DockScopeBase, entry: StructureEntry | undefined): StructureTarget | undefined {
  const picked = entry?.target
  if (targetMatchesScope(picked, base.connection.id, base.schema)) return picked
  if (entry?.clearedScope === structureScopeKey(base.connection.id, base.schema)) return undefined
  return base.fallbackTarget
}

export type ResolveObjectTargetInput = {
  connectionId: string
  schema: string
  treeFocus?: TreeFocus
  objects: readonly Record<string, unknown>[]
  highlight: string
}

/** 对象页作用域：只按浏览连接与当前对象页选中对象解析，不读取任何页签目标。 */
export function resolveObjectTarget(input: ResolveObjectTargetInput): StructureTarget | undefined {
  const { connectionId, schema, treeFocus, objects, highlight } = input
  if (!connectionId || !schema) return undefined
  if (treeFocus && (treeFocus.kind === 'table' || treeFocus.kind === 'column' || treeFocus.kind === 'index') && treeFocus.schema === schema) {
    return { connectionId, schema: treeFocus.schema, table: treeFocus.table }
  }
  if (!highlight) return undefined
  const selected = objects.find(item => String(item.name) === highlight)
  return selected ? { connectionId, schema, table: String(selected.name) } : undefined
}