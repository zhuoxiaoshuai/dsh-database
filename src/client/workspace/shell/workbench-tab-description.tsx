import type { NavigationItem } from '../source/workspace-navigation.ts'
import { tabConnectionId } from '../source/navigation-policy.ts'
import type { WorkspaceTab } from '../parts/layout/workspace-tabs.tsx'
import { queryTabDisplayName } from '../../../shared/workbench-tabs.ts'
import { DialectLogo } from './dialect-logo.tsx'
import type { Connection } from '../../../shared/workbench.ts'

/** 查询页签统一为「图标 + 序号 + 名称」；其余连接级服务页签一律可关。 */
export function describeOwnedWorkspaceTab(tab: NavigationItem, connections: readonly Connection[]): WorkspaceTab | undefined {
  if (tab.kind === 'sql' || tab.kind === 'query') {
    const dirty = !!tab.dirty || !!tab.gridDirty
    const connectionId = tabConnectionId(tab)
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
      dirty ? '未保存' : '',
      (tab.binding || commandQuery) && owner ? `${owner.name}${tab.target?.schema ? ` · ${tab.target.schema}` : ''}` : '',
    ].filter(Boolean).join(' · ')
    return { id: tab.id, dirty, kind: tab.kind, closable: true,
      labelText: `${sequence > 0 ? sequence : ''}${displayText}`,
      label: <span className="db-task-query">
        {owner && <DialectLogo dialect={owner.dialect} className="db-task-dialect" compact />}
        {sequence > 0 && <span className="db-task-seq">{sequence}</span>}
        <span className="db-task-name db-task-fit" data-label={displayText}><span className="db-task-fit-text">{displayText}</span></span>
      </span>,
      title }
  }
  const ownerOf = tab.ownerConnectionId ? connections.find(row => row.id === tab.ownerConnectionId) : undefined
  // 配置页签的四种视图（详情/编辑/历史/监听者）共用同一个页签，名称统一显示配置文件 Data ID，切换视图不改名。
  const configTab = tab.kind === 'config' || tab.kind === 'detail' || tab.kind === 'history' || tab.kind === 'listeners'
  const label = tab.kind === 'object' ? `${tab.schema ? `${tab.schema}.` : ''}${tab.name || '详情'}`
    : configTab ? (tab.dataId || '配置')
    : tab.kind === 'service' ? (tab.serviceName || '服务')
    : tab.label || tab.name || tab.id
  // 对象页签在不同连接可能同名：悬停标题带上连接名，避免两个 «app.orders» 无法区分。
  const title = tab.ownerConnectionId && !ownerOf ? '目标已删除'
    : tab.kind === 'object' && ownerOf ? `${ownerOf.name} · ${label}` : (tab.label || tab.name)
  return { id: tab.id, dirty: !!tab.dirty, kind: tab.kind, closable: true, label, title }
}
