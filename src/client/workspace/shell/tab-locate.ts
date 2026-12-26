import type { Connection } from '../../../shared/workbench.ts'
import { resolveTabTarget } from '../../../shared/workbench-tabs.ts'
import { clientWorkspaceDescriptor } from '../../../shared/data-sources/registry.ts'
import type { NavigationItem } from '../source/workspace-navigation.ts'
import { OBJECT_LIST_TAB_ID } from '../source/object-list.ts'

export type TabLocateTarget = {
  connectionId: string
  connectionName: string
  /** SQL 数据库名；只有解析到数据库的 SQL 页签才有。 */
  schema?: string
  /** Kafka 左树分类（topics/groups）；用于定位时同步分类根。 */
  root?: string
  /** 提示文案里的目标名称（连接名，或连接名 / 数据库、分类）。 */
  label: string
}

export type TabLocateInput = {
  tab: NavigationItem
  connections: readonly Connection[]
  /** 当前浏览连接（对象页签跟随它）。 */
  browsing: Connection
  browsingSchema: string
  catalogRoots: Readonly<Record<string, string>>
  schemaFor(connection: Connection, tab: NavigationItem): string
}

const kafkaRootLabels: Record<string, string> = { topics: 'Topic', groups: '消费组' }

function kafkaRootLabel(root: string | undefined): string {
  if (!root) return ''
  return kafkaRootLabels[root] || ''
}

function targetFor(connection: Connection, input: { schema?: string; root?: string; category?: string }): TabLocateTarget {
  const schema = input.schema || undefined
  const root = input.root || undefined
  const detail = schema || kafkaRootLabel(root) || input.category || ''
  return {
    connectionId: connection.id,
    connectionName: connection.name,
    ...(schema ? { schema } : {}),
    ...(root ? { root } : {}),
    label: detail ? `${connection.name} / ${detail}` : connection.name,
  }
}

/**
 * 把当前页签解析成左树里的定位目标。
 * SQL 类页签尽量到数据库；Redis/Nacos 只到连接；Kafka 附带当前分类根 topics/groups。
 * 连接被删除或页签没有可归属的连接时返回 undefined（定位按钮禁用）。
 */
export function resolveTabLocateTarget({
  tab,
  connections,
  browsing,
  browsingSchema,
  catalogRoots,
  schemaFor,
}: TabLocateInput): TabLocateTarget | undefined {
  const find = (id: string | undefined) => (id ? connections.find(row => row.id === id) : undefined)

  if (tab.id === OBJECT_LIST_TAB_ID || tab.kind === 'objects') {
    const family = clientWorkspaceDescriptor(browsing.dialect).family
    if (family === 'sql') {
      const schema = browsingSchema || schemaFor(browsing, tab) || browsing.workbench?.schema || ''
      return targetFor(browsing, { schema })
    }
    if (family === 'kafka') return targetFor(browsing, { root: catalogRoots[browsing.id] || browsing.workbench?.schema || '' })
    return targetFor(browsing, {})
  }

  if (tab.kind === 'sql') {
    if (!tab.target) return undefined
    const resolved = resolveTabTarget(tab.target, connections)
    if (resolved.status === 'missing') return undefined
    const connection = resolved.connection
    const schema = schemaFor(connection, tab) || resolved.schema || connection.workbench?.schema || ''
    return targetFor(connection, { schema })
  }

  const owner = find(tab.target?.connectionId || tab.ownerConnectionId)
  if (!owner) return undefined
  const family = clientWorkspaceDescriptor(owner.dialect).family

  if (tab.kind === 'object') {
    if (!tab.name) return undefined
    if (family === 'sql') return targetFor(owner, { schema: schemaFor(owner, tab) || tab.schema || '' })
    if (family === 'kafka') return targetFor(owner, { root: tab.schema || catalogRoots[owner.id] || '' })
    return targetFor(owner, {})
  }

  if (tab.kind === 'query') {
    if (family === 'sql') return targetFor(owner, { schema: tab.target?.schema || tab.schema || '' })
    if (family === 'kafka') return targetFor(owner, { root: tab.target?.schema || tab.schema || catalogRoots[owner.id] || '' })
    return targetFor(owner, {})
  }

  if (tab.kind === 'ai') {
    if (family === 'sql') return targetFor(owner, { schema: schemaFor(owner, tab) || tab.target?.schema || '' })
    if (family === 'kafka') return targetFor(owner, { root: catalogRoots[owner.id] || owner.workbench?.schema || '' })
    return targetFor(owner, {})
  }

  // Nacos 配置/服务页签等：至少定位到所属连接。
  return targetFor(owner, {})
}