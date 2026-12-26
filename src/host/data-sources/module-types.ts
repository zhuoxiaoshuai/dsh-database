import type { DataSourceId } from '../../shared/data-sources/types.ts'
import type { ExecutionDocument } from '../../shared/execution-document.ts'
import type { Connection, SourceConnectionInput, SourceConnectionSettings } from '../../shared/workbench.ts'
import type { ExplorerProvider } from '../explorer-provider.ts'
import type { ExecutionStore } from '../execution-store.ts'
import type { KnowledgeProvider } from '../knowledge-provider.ts'
import type { OperationLifecycle, OperationStatus } from '../operation-runtime.ts'


export interface HostSourceModule {
  id: DataSourceId
  family: 'sql' | 'redis' | 'kafka' | 'nacos'
  runtime: {
    id: DataSourceId
    workerEntry: string
    /** 仅支持按 connectionId 隔离、接管和释放的 Worker 可声明共享，默认独占。 */
    sharedWorker?: boolean
    requiredResources?: readonly string[]
    transport?(input: SourceConnectionInput): 'worker' | 'process'
    requiresPassword: boolean
    usesCustomCa(input: unknown): boolean
    actions: readonly string[]
    /** 可选：声明动作是否只读；未声明时由公共层按遗留名单兜底。 */
    readOnly?(action: string, input: unknown): boolean
    /** 同步驱动无法线程内打断：取消/超时由宿主终止载体（SQLite）。 */
    terminateOnCancel?: boolean
    documentKind?: 'sql' | 'command'
  }
  connection: {
    validate(input: unknown, options?: { passwordOptional?: boolean }): SourceConnectionInput
    fingerprint(input: SourceConnectionSettings | SourceConnectionInput): string
    sameLogin?(saved: SourceConnectionSettings, input: SourceConnectionInput): boolean
    requiresPassword?(input: SourceConnectionInput): boolean
    toSavedSettings?(input: SourceConnectionInput, caPem: string): SourceConnectionSettings
    normalizeStoredSettings(raw: SourceConnectionSettings): SourceConnectionSettings
  }
  explorer?: ExplorerProvider<DataSourceId>
  knowledge?: KnowledgeProvider<DataSourceId>
  execution?: StandardTextExecution
  /** 结构化专属入口：源自己的 action 语义留在这里，公共类只做准入与记录。 */
  native?: (deps: SourceNativeDeps) => SourceNativePort
}

export interface SourceNativeDeps {
  executions?: ExecutionStore
}

export type SourceNativeDispatch = (
  operation: string,
  input: Record<string, unknown>,
  signal?: AbortSignal,
  hooks?: { beforeDispatch?(): void; onDispatched?(): void },
) => Promise<Record<string, unknown>>

export interface SourceNativeRequest {
  owner?: string
  connection: Connection
  generation: unknown
  action: string
  input: Record<string, unknown>
  actor: 'user' | 'ai'
  signal?: AbortSignal
  callId?: string
  rootCallId?: string
  /** 每次取用前后都要复核连接仍在同一 generation。 */
  validate(): void
  readDocument(): ExecutionDocument
  dispatch: SourceNativeDispatch
}

export interface SourceNativePort {
  request(input: SourceNativeRequest): Promise<Record<string, unknown>>
}

/** 调用方给公共层的请求形状：只带目标句柄，不带任何源的业务字段。 */
export interface SourceNativeTargetRequest {
  /** 只有 AI 执行携带会话归属。 */
  owner?: string
  sourceId?: DataSourceId
  connectionId: string
  generation: unknown
  action: string
  input: Record<string, unknown>
  actor: 'user' | 'ai'
  signal?: AbortSignal
  callId?: string
  rootCallId?: string
  /**
   * 与连接代次一起组合进 `validate` 的额外复核（工作集方案版本）。
   * 源内部的多次 `validate()`（读基线、校验版本、提交前）因此自动共享同一次复核。
   */
  validateExtra?: () => void
}

export interface StandardTextExecution {
  mode: 'standard-text'
  normalizeContext(raw: unknown, binding: Connection): Record<string, string>
  prepareText(text: unknown, context: Record<string, string>, options?: TextEntryOptions): PreparedTextOperation | Promise<PreparedTextOperation>
  authorize(prepared: PreparedTextOperation, actor: 'user' | 'ai', binding: Connection, options?: TextEntryOptions): AuthorizedTextOperation | Promise<AuthorizedTextOperation>
}

/** These entry and lifecycle choices are Host-only, never request-body fields. */
export type TextEntryOptions = { sourceKind: string; [key: string]: unknown }
export type OperationAuthorization = { kind: string; tables: string[] }
type TextOperationFields = {
  readonly action: string
  readonly text: string
  readonly input: Readonly<Record<string, unknown>>
  readonly operation: string
  readonly title: string
  readonly record: 'none' | 'operation'
  summarize(result: Record<string, unknown>): string
  classifyResult?(result: Record<string, unknown>): OperationStatus
  classifyInterruption?(error: unknown, lifecycle: OperationLifecycle): OperationStatus
  readonly completedResultIsDefinitive?: boolean
  recoverPartialResult?(error: unknown): Record<string, unknown> | undefined
  projectLiveResult?(result: Record<string, unknown>): Record<string, unknown>
}
type TextSource = { readonly sourceKind: 'sql'; readonly entry?: string } | { readonly sourceKind: 'redis' | 'kafka' }
export type PreparedTextOperation = Readonly<TextOperationFields & TextSource & { stage: 'prepared' }>
export type AuthorizedTextOperation = Readonly<TextOperationFields & { stage: 'authorized'; queue: 'manual' | 'ai' } & (
  { sourceKind: 'sql'; entry?: string; authorized?: import('./sql-execution.ts').SqlWorkerAuthorization; authorization?: OperationAuthorization }
  | { sourceKind: 'redis' | 'kafka' }
)>
