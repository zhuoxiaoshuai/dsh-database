import type React from 'react'
import type { ResultCatalog } from '../sql/result-columns.ts'
import type { Connection, WorkspaceBridge } from '../../shared/workbench.ts'
import type { DataSourceId } from '../../shared/data-sources/types.ts'
import type { KafkaClientDescriptor, NacosClientDescriptor, RedisClientDescriptor, SqlClientDescriptor } from '../../shared/data-sources/types.ts'
import type { ConnectionFormSource } from '../workspace/connection/connection-form-types.ts'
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

export type HistoryDetailSource = {
  id: DataSourceId
  legacyHistoryVisible?(record: ExecutionRecord): boolean
  renderText(record: ExecutionRecord, onUse?: (text: string, schema?: string) => void): React.ReactNode
  resultEnvelope(record: ExecutionRecord, value: unknown): ExecutionResultEnvelope
  renderResult(envelope: ExecutionResultEnvelope, catalog?: ResultCatalog): React.ReactNode
}

/**
 * 数据源客户端模块只描述「连接 + 左树 + 历史」。
 * 工作区正文由页签渲染器按数据源模块提供的组件直接渲染，不再携带 workspace.mode/useBindings 旧 pane 契约。
 */
export type ClientSourceModule = {
  id: DataSourceId
  descriptor: SqlClientDescriptor | RedisClientDescriptor | KafkaClientDescriptor | NacosClientDescriptor
  connection: ConnectionFormSource
  logo: SourceLogo
  tree?: {
    render?: React.ComponentType<{
      bridge: WorkspaceBridge
      connection: Connection
      onSelect(id: string): void
      onSelectObject?(root: string, selection: CatalogObjectSelection): void
      onOpenObject?(root: string, selection: CatalogObjectSelection): void
      onOpenQuery?(item: import('../../shared/knowledge.ts').KnowledgeItem): void
      selectedQueryId?: string
      selectedId?: string
      selection?: CatalogObjectSelection & { root?: string; sequence?: number }
      refreshToken?: number
    }>
    roots?: readonly CatalogRoot[]
    nodes?(connection: Connection): readonly CatalogRoot[]
    filterNoun?: string
  }
  history?: HistoryDetailSource
}