import React from 'react'
import { WorkbenchShell } from '../../src/client/workspace/shell/workbench-shell.tsx'
import { clientWorkspaceDescriptor } from '../../src/shared/data-sources/registry.ts'
import type { ClientSourceModule } from '../../src/client/data-sources/types.ts'
import type { Connection, ConnectionWorkbench, WorkspaceBridge } from '../../src/shared/workbench.ts'
import type { PersistedWorkbenchTab } from '../../src/shared/workbench-tabs.ts'

/**
 * 验收夹具：旧 `src/client/workspace-sources.tsx` 在页签宿主改版时删除后，
 * 把各验收脚本中的 `StandardSourceMount` 统一挂到真实 WorkbenchShell，避免再往生产目录放测试夹具。
 */
type FixtureContext = {
  host: WorkspaceBridge
  connection: Connection
  connections?: readonly Connection[]
  onPick?(id: string): void | boolean | Promise<void | boolean>
  onWorkbench?(id: string, patch: ConnectionWorkbench): void
  tabs?: PersistedWorkbenchTab[]
  activeTabId?: string
  onSaveTabs?(input: { tabs: PersistedWorkbenchTab[]; activeTabId?: string }): void
  [key: string]: unknown
}

function workspaceLabel(module: ClientSourceModule): string {
  const family = clientWorkspaceDescriptor(module.id)?.family
  if (family === 'kafka') return 'Kafka 工作区'
  if (family === 'redis') return 'Redis 工作区'
  if (family === 'nacos') return 'Nacos 工作区'
  const names: Record<string, string> = {
    mysql: 'MySQL', oracle: 'Oracle', 'oceanbase-mysql': 'OceanBase MySQL', 'oceanbase-oracle': 'OceanBase Oracle',
    postgresql: 'PostgreSQL', sqlite: 'SQLite', sqlserver: 'SQL Server',
  }
  return `${names[module.id] || module.id} 工作区`
}

/** 旧夹具把连接级 queryTabs 放在 connection.workbench；当前壳层从工作区布局的持久化页签恢复。 */
function legacyTabs(connection: Connection): PersistedWorkbenchTab[] | undefined {
  const tabs = (connection.workbench as { queryTabs?: { id: string; name: string; sql: string; binding?: PersistedWorkbenchTab['binding'] }[] } | undefined)?.queryTabs
  if (!Array.isArray(tabs) || !tabs.length) return undefined
  const schema = connection.workbench?.schema || ''
  return tabs.map((tab, index) => ({
    id: tab.id,
    name: tab.name,
    sql: tab.sql,
    target: { connectionId: connection.id, schema },
    sequence: index + 1,
    ...(tab.binding ? { binding: tab.binding } : {}),
  }))
}

export function StandardSourceMount({ module, context }: { module: ClientSourceModule & { workspace?: unknown }; context: FixtureContext }) {
  if (module.workspace) {
    // 旧 mock-source 契约（已从生产 ClientSourceModule 移除）只保留占位，避免旧脚本构建中断。
    return <div aria-label={workspaceLabel(module)} data-legacy-source={module.id} />
  }
  const connection = context.connection
  const connections = context.connections?.length ? context.connections : [connection]
  const legacy = legacyTabs(connection)
  const activeTabId = (connection.workbench as { activeTabId?: string } | undefined)?.activeTabId
  return <div aria-label={workspaceLabel(module)} style={{ height: '100%', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
    <WorkbenchShell
      bridge={context.host}
      connection={connection}
      connections={[...connections]}
      tabs={context.tabs ?? legacy}
      activeTabId={context.tabs ? context.activeTabId : legacy ? activeTabId : undefined}
      onSaveTabs={context.onSaveTabs}
      onPick={context.onPick || (() => {})}
      onAdd={() => {}}
      onEdit={() => {}}
      onCopy={() => {}}
      onConnect={() => {}}
      onDisconnect={() => {}}
      onDelete={() => {}}
      onWorkbench={context.onWorkbench}
      onVisibleSchemas={async () => {}}
    />
  </div>
}
