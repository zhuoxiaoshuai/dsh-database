import type React from 'react'
import type { ResultCatalog } from '../sql/result-columns.ts'
import type { Connection, WorkspaceBridge } from '../../shared/workbench.ts'
import type { DataSourceId } from '../../shared/data-sources/types.ts'
import type { KafkaClientDescriptor, NacosClientDescriptor, RedisClientDescriptor, SqlClientDescriptor } from '../../shared/data-sources/types.ts'
import type { ConnectionFormSource } from '../workspace/connection/connection-form-types.ts'
import type { WorkspaceSourceContext } from '../workspace-sources.tsx'
import type { SourceWorkspaceProps } from '../workspace/source/source-workspace.tsx'
import type { CatalogObjectSelection } from '../workspace/workspace-action.ts'
import type { ExecutionRecord } from '../../shared/execution.ts'
import type { ExecutionResultEnvelope } from '../../shared/execution-result.ts'

export type CatalogRoot = { id: string; label: string }

export type SourceLogo = {
  viewBox: string
  className?: string
  artwork: React.ReactNode
  compact?: { viewBox: string; artwork: React.ReactNode }
}

type ClientSourceBase = {
  id: DataSourceId
  descriptor: SqlClientDescriptor | RedisClientDescriptor | KafkaClientDescriptor | NacosClientDescriptor
  connection: ConnectionFormSource
  logo: SourceLogo
  tree?: {
    render?: React.ComponentType<{
      bridge: WorkspaceBridge
      connection: Connection
      onSelect(id: string): void
      /** 选中具体对象时由数据源树自己上报，工作区据此打开详情。 */
      onSelectObject?(root: string, selection: CatalogObjectSelection): void
      selectedId?: string
      /** 当前选中的具体对象，用于高亮与重载；root/sequence 由工作区维护。 */
      selection?: CatalogObjectSelection & { root?: string; sequence?: number }
      refreshToken?: number
    }>
    roots?: readonly CatalogRoot[]
    nodes?(connection: Connection): readonly CatalogRoot[]
    filterNoun?: string
  }
  history?: HistoryDetailSource
}

type SourceBindings<T> = T extends unknown ? Omit<T, 'bridge' | 'connection' | 'navigation'> : never
export type StandardSourceBindings = SourceBindings<SourceWorkspaceProps>
export type HistoryDetailSource = {
  id: DataSourceId
  legacyHistoryVisible?(record: ExecutionRecord): boolean
  renderText(record: ExecutionRecord, onUse?: (text: string, schema?: string) => void): React.ReactNode
  resultEnvelope(record: ExecutionRecord, value: unknown): ExecutionResultEnvelope
  renderResult(envelope: ExecutionResultEnvelope, catalog?: ResultCatalog): React.ReactNode
}
export type ClientSourceModule = ClientSourceBase & {
  workspace: { mode: 'standard'; useBindings(context: WorkspaceSourceContext): StandardSourceBindings }
}
