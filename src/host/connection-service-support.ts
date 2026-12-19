import { Worker } from 'node:worker_threads'
import { AI_EXECUTE_MAX_STATEMENTS } from '../shared/limits.ts'
import { CONNECTION_ERROR_CODES, ServiceError, type ConnectionErrorCode } from '../shared/connection-errors.ts'
import { authorizeStatement } from './query-policy.mjs'
import type { SourceConnectionInput, Result, SharedQueryLastRun } from '../shared/workbench.ts'
import type { StoredDatabaseConnection } from './saved-connections.ts'
import { sourceFingerprint } from './connection-import.ts'
import { hostModules } from './data-sources/modules.ts'
import type { ExecutionRecord } from '../shared/execution.ts'
import { isUserVisibleQueryType } from '../shared/execution.ts'
import { nativeErrorText } from './connect-error.mjs'
import type { PasswordProtector } from '../password-protector.ts'
import type { ExecutionStore } from './execution-store.ts'
import type { SqlTemplateStore } from './sql-template-store.ts'

export const MAX_LIVE = 20
export const STABLE_RECOVERY_MS = 60_000
export const MAX_AI_STATEMENTS = AI_EXECUTE_MAX_STATEMENTS
export const MAX_READONLY = 3
export const MAX_GLOBAL_READONLY = 16
export const MAX_AI_READONLY = MAX_READONLY - 1
export const MAX_GLOBAL_AI_READONLY = MAX_GLOBAL_READONLY - 2
/**
 * 轻源共享 worker 白名单：纯 JS 驱动、无 native 段错误与句柄泄漏风险的方言，
 * 同方言多连接复用一个 worker 线程（按 connectionId 分桶）。kafka/nacos 待同构改造后加入。
 */
export const LIGHTWEIGHT_WORKER_ENTRIES = new Set(['redis-worker.mjs'])
export const fail = (message: string, code: typeof CONNECTION_ERROR_CODES[keyof typeof CONNECTION_ERROR_CODES]) => new ServiceError(message, code)
/** 失败域分级（host 侧单一事实源）：query:* 前缀为请求级资源，抖动可由下次请求自然重建，不触发全局 revive。 */
export const isRequestScopedResource = (resourceId: unknown): boolean => typeof resourceId === 'string' && resourceId.startsWith('query:')
/**
 * 与 worker 侧 resourceFor 对齐的连接级动作：这些请求即使只读，清理是否成功也会影响后续请求，
 * 必须保留隔离与关载体守卫。browse 仅当带 filterSql 时降级为请求级。
 */
export const CONNECTION_SCOPED_ACTIONS = new Set(['catalog', 'revive', 'reconnect', 'maintenance'])
export const isRequestScopedReadOnly = (action: string, input: ServiceRequest, readOnly: boolean): boolean =>
  readOnly && !CONNECTION_SCOPED_ACTIONS.has(action) && !(action === 'browse' && !Object.hasOwn(input, 'filterSql'))
export const publicErrorCodes = new Set<string>(Object.values(CONNECTION_ERROR_CODES))
export const workerError = (message: string, code?: string): Error =>
  code && publicErrorCodes.has(code) ? new ServiceError(message, code as ConnectionErrorCode) : new Error(message)

export type AuthorizedStatement = Awaited<ReturnType<typeof authorizeStatement>>
export type TrustedAuthorization = Pick<AuthorizedStatement, 'kind' | 'sql' | 'tables'> & {
  targets?: { schema: string; name: string }[]
}
export function sameLogin(a: StoredDatabaseConnection['settings'], b: SourceConnectionInput): boolean {
  if (a.dialect !== b.dialect) return false
  const connection = hostModules.get(a.dialect).connection
  return connection.sameLogin ? connection.sameLogin(a, b) : sourceFingerprint(a) === sourceFingerprint(b)
}
export function keepVisibleSchemas(previous: StoredDatabaseConnection | undefined, next: StoredDatabaseConnection): StoredDatabaseConnection {
  return previous?.visibleSchemas?.length ? { ...next, visibleSchemas: [...previous.visibleSchemas] } : next
}
export function sameSavedConnection(current: StoredDatabaseConnection | undefined, original: StoredDatabaseConnection | undefined): boolean {
  return !!current && !!original && current.settings === original.settings && current.desiredState === original.desiredState
    && current.protectedPassword === original.protectedPassword && current.protectedCa === original.protectedCa
}
export type LastRunMatch = { connectionId: string; generation?: string; revision: number; text: string; schema: string; controller: 'ai' | 'user' }
/**
 * lastRun 的唯一算法：按当前执行文档（revision/text/schema/controller）在执行记录里找最近一次用户可见执行，再取结果摘要。
 * getSharedQuery 与快照公共投影都走这里，两处 lastRun 完全同源；只现算，不落盘、不新造来源。
 */
export function lastRunFromExecutions(records: readonly ExecutionRecord[], match: LastRunMatch, readResult: (executionId: string) => Result | undefined): { lastExecutionId: string; lastRun: SharedQueryLastRun } | undefined {
  const record = records.find(r => r.connectionId === match.connectionId && r.generation === match.generation
    && r.queryRevision === match.revision && (r.identity?.documentText ?? r.documentText) === match.text && r.schema === match.schema
    && isUserVisibleQueryType(r.type || '') && !(r.initiator === 'ai' && match.controller === 'user'))
  if (!record) return
  const result = readResult(record.executionId)
  return { lastExecutionId: record.executionId, lastRun: { executionId: record.executionId, columns: result?.columns || [], rowCount: result?.rows.length || 0,
    truncated: result?.truncated || false, elapsedMs: result?.elapsedMs || 0, message: record.message || result?.message, at: record.updatedAt } }
}
export type ServiceRequest = {
  background?: boolean
  kind?: string
  schema?: string
  table?: string
  search?: string
  schemas?: string[]
  offset?: number
  page?: number
  refresh?: boolean
  sql?: string
  limit?: number
  executionId?: string
  operation?: Record<string, unknown>
  operations?: unknown[]
  confirmed?: boolean
  enabled?: boolean
  id?: string
  targetName?: string
  command?: string
  text?: string
  args?: string[]
  cursor?: string
  match?: string
  prefix?: string
  key?: string
  value?: string
  seconds?: number
  database?: string
  lane?: 'manual' | 'query'
}

export async function waitWhile(blocked: () => boolean, timeoutMs: number, timeoutError: () => Error, started = Date.now()): Promise<number> {
  while (blocked()) {
    if (Date.now() - started > timeoutMs) throw timeoutError()
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  return Date.now() - started
}

export function workerInitFailureMessage(error: unknown): string {
  const detail = nativeErrorText(error)
  const base = '数据库驱动初始化失败，请检查插件依赖。'
  return detail && !detail.includes('数据库驱动初始化失败') ? `${base}（${detail}）` : base
}

export interface ConnectionServiceOptions {
  sessionValid?: (session: string) => boolean
  storageDirectory?: string
  workerUrl?: URL
  protector?: PasswordProtector
  executions?: ExecutionStore
  templates?: SqlTemplateStore
  workerFactory?: (url: URL) => Worker
  warmOptions?: { enabled?: boolean; maxIdle?: number; idleMs?: number }
  /** 首屏快照返回后延迟多少毫秒在后台预热已保存凭据；不配置则只在连接时按需解密。 */
  credentialWarmDelayMs?: number
}
export const defaultWorkerFactory = (url: URL): Worker => new Worker(url, { resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 32 } })
