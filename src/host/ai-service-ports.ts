import type { SourceNativeTargetRequest } from './data-sources/module-types.ts'
import type { Connection, DatabaseWorkspaceSnapshot, SharedQuery } from '../shared/workbench.ts'
import type { ConnectionRef } from './connection-view.ts'
import type { ExecutionDocument } from '../shared/execution-document.ts'
import type { TextExecutionRequest } from './text-operation-runner.ts'
import type { WriteIntent } from './write-approval.ts'
import type { SqlTemplateStore } from './sql-template-store.ts'
import type { CatalogToolInput } from './sql-catalog-operation.ts'
import type { RedisReadTool } from './data-sources/redis/read-operation.ts'

export interface AiConnectionPort {
  /** 身份读模型：AI 路由/状态工具用它，不读 workbench、不读执行记录。 */
  refs(): ConnectionRef[]
  /** 连接视图：带 lastRun，但不带 sharedQuery.sql；工具体需要连接字段时用它。 */
  list(): Connection[]
}
export interface AiDocumentPort extends AiConnectionPort {
  /** 尾参 conversationId 传 toolOwner 会话：AI 读写的是该会话的 AI 文档（L2）。 */
  getExecutionDocument(id: string, generation?: unknown, conversationId?: string): ExecutionDocument
  updateExecutionDocument(id: string, text: string, source: 'ai' | 'user' | 'system', expectedRevision?: number, generation?: unknown, context?: unknown, conversationId?: string): ExecutionDocument
  executeText(request: TextExecutionRequest): Promise<Record<string, unknown>>
}
export interface RedisAiPort extends AiDocumentPort {
  executeRedisReadTool(owner: string, id: string, generation: unknown, operation: RedisReadTool, input: Record<string, unknown>, signal?: AbortSignal, callId?: string, rootCallId?: string): Promise<Record<string, unknown>>
}
export interface NacosAiPort extends AiConnectionPort {
  sourceNative(request: SourceNativeTargetRequest): Promise<unknown>
}
export interface SqlAiPort extends AiDocumentPort {
  readonly storageDegraded: boolean
  readonly templates: Pick<SqlTemplateStore, 'list' | 'get' | 'search' | 'publishFromSql' | 'libraryCount' | 'getTidy' | 'proposeTidy' | 'searchKnowledge' | 'getKnowledge' | 'publishKnowledge' | 'clusterKnowledge' | 'clusterPublished'>
  snapshot(): DatabaseWorkspaceSnapshot
  importConnections(items: unknown): { created: Connection[]; skipped: unknown[] }
  getSharedQuery(id: string, conversationId?: string): SharedQuery
  runSharedQuery(input: { connectionId: string; generation: unknown; schema: string; sql: string; revision?: number; initiator: 'ai' | 'user'; taskId?: string; callId?: string; rootCallId?: string; limit?: number; purpose?: string; owner?: string; conversationId?: string; confirmWrite?: (intent: WriteIntent) => Promise<void> }, signal?: AbortSignal): Promise<Record<string, unknown>>
  executeCatalogTool(owner: string, id: string, generation: unknown, input: CatalogToolInput, signal?: AbortSignal, callId?: string, rootCallId?: string): Promise<Record<string, unknown>>
}
/** Composition supplies the intersection; each module sees only its own capabilities. */
export type SourceAiPort = SqlAiPort & RedisAiPort & NacosAiPort
