import type { WorkspaceTab } from '../parts/layout/workspace-tabs.tsx'
import { queryTabDisplayName } from '../../../shared/workbench-tabs.ts'
import { DialectLogo } from './dialect-logo.tsx'
import type { Connection } from '../../../shared/workbench.ts'

/** 查询页签统一为「图标 + 序号 + 名称」；其余连接级服务页签一律可关。 */
export function describeOwnedWorkspaceTab(item: unknown, connections: readonly Connection[]): WorkspaceTab | undefined {
  const tab = item as { id: string; kind?: string; name?: string; label?: string; dirty?: boolean; schema?: string; dataId?: string; serviceName?: string; ownerConnectionId?: string; sequence?: number; target?: { connectionId: string; schema: string }; binding?: { version: number; title?: string } }
  if (tab.kind === 'sql' || tab.kind === 'query') {
    const connectionId = tab.target?.connectionId || tab.ownerConnectionId || ''
    const owner = connectionId ? connections.find(row => row.id === connectionId) : undefined
    const commandQuery = tab.kind === 'query' && !tab.target && owner
    const displayText = commandQuery
      ? (typeof tab.name === 'string' && tab.name.trim()) || owner.name
      : queryTabDisplayName(tab, owner ? { connectionName: owner.name, schema: tab.target?.schema } : undefined)
    const sequence = typeof tab.sequence === 'number' && Number.isInteger(tab.sequence) && tab.sequence > 0 ? tab.sequence : 0
    const title = [
      sequence > 0 ? String(sequence) : '',
      tab.binding && owner ? `查询《${displayText}》` : displayText,
      tab.binding ? `v${tab.binding.version}` : '',
      tab.dirty ? '未保存' : '',
      (tab.binding || commandQuery) && owner ? `${owner.name}${tab.target?.schema ? ` · ${tab.target.schema}` : ''}` : '',
    ].filter(Boolean).join(' · ')
    return { id: tab.id, dirty: !!tab.dirty, kind: tab.kind, closable: true,
      label: <span className="db-task-query">
        {owner && <DialectLogo dialect={owner.dialect} className="db-task-dialect" compact />}
        {sequence > 0 && <span className="db-task-seq">{sequence}</span>}
        <span className="db-task-name">{displayText}</span>
      </span>,
      title }
  }
  const ownerOf = tab.ownerConnectionId ? connections.find(row => row.id === tab.ownerConnectionId) : undefined
  const label = tab.kind === 'object' ? `${tab.schema ? `${tab.schema}.` : ''}${tab.name || '详情'}`
    : tab.kind === 'config' ? (tab.dataId || '配置')
    : tab.kind === 'service' ? (tab.serviceName || '服务')
    : tab.kind === 'activity' ? '操作记录'
    : tab.label || tab.name || tab.id
  // 对象页签在不同连接可能同名：悬停标题带上连接名，避免两个 «app.orders» 无法区分。
  const title = tab.ownerConnectionId && !ownerOf ? '目标已删除'
    : tab.kind === 'object' && ownerOf ? `${ownerOf.name} · ${label}` : (tab.label || tab.name)
  return { id: tab.id, dirty: !!tab.dirty, kind: tab.kind, closable: true, label, title }
}
