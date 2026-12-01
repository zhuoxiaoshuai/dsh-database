import type { DataSourceId } from '../../shared/data-sources/types.ts'
import type { Connection, SourceConnectionInput, SourceConnectionSettings } from '../../shared/workbench.ts'
import type { ExplorerProvider } from '../explorer-provider.ts'
import type { KnowledgeProvider } from '../knowledge-provider.ts'
import type { OperationLifecycle, OperationStatus } from '../operation-runtime.ts'


export interface HostSourceModule {
  id: DataSourceId
  family: 'sql' | 'redis' | 'kafka' | 'nacos'
  runtime: {
    id: DataSourceId
    workerEntry: string
    requiredResources?: readonly string[]
    transport?(input: SourceConnectionInput): 'worker' | 'process'
    requiresPassword: boolean
    usesCustomCa(input: unknown): boolean
    actions: readonly string[]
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
