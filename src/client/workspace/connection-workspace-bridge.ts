import type {Connection, WorkspaceBridge} from '../../shared/workbench.ts'
import type {ExecutionApiAction} from '../../shared/database-actions.ts'
import { assertConnectionAction, type ConnectionActionFamily } from '../../shared/connection-action-scope.ts'
import { canonicalKnowledgeAction } from '../../shared/knowledge-actions.ts'
import { isSqlDataSourceId } from '../../shared/data-sources/registry.ts'

type ConnectionExecutionAction = Extract<ExecutionApiAction,
  'execution-list' | 'execution-get' | 'execution-cancel' | 'execution-wait' |
  'execution-latest' |
  `shared-query-${string}` | `execution-document-${string}`>

export type ConnectionWorkspaceBridge = Pick<WorkspaceBridge,
  'mode' | 'tables' | 'execute' | 'executeManual' | 'executeKnowledge' | 'catalog' | 'tableStats' |
  'browse' | 'maintenance' | 'templates' | 'redis' | 'sourceRequest' | 'executeText' | 'explorer'> & {
  executions?(action: ConnectionExecutionAction, body?: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>>
}

const CONNECTION_METHODS = ['execute','executeManual','executeKnowledge','catalog','tableStats','browse','maintenance','executeText','explorer'] as const
const familyOf = (dialect: Connection['dialect'] | undefined): ConnectionActionFamily => dialect && isSqlDataSourceId(dialect) ? 'sql' : dialect || 'sql'

function scopedExecutionPage(result: Record<string, unknown>, owner: string): Record<string, unknown> {
  const items = Array.isArray(result.items) ? result.items.filter(item => item && typeof item === 'object' && (item as {connectionId?:unknown}).connectionId === owner) : []
  const events = Array.isArray(result.events) ? result.events.filter(event => event && typeof event === 'object' && (event as {connectionId?:unknown}).connectionId === owner) : []
  return {...result, items, events}
}

/** Right-hand sources receive no tree/global management surface and cannot substitute another connection. */
export function createConnectionWorkspaceBridge(bridge: WorkspaceBridge, owner: Pick<Connection,'id'|'generation'|'dialect'>): ConnectionWorkspaceBridge {
  const family = familyOf(owner.dialect)
  const scoped: Record<string, unknown> = {mode: bridge.mode, tables: () => bridge.tables(owner as Connection)}
  for (const method of CONNECTION_METHODS) {
    const run = bridge[method]
    if (!run) continue
    scoped[method] = (_item: unknown, ...args: unknown[]) => (run as (...values: unknown[]) => unknown)(owner, ...args)
  }
  if (bridge.sourceRequest) scoped.sourceRequest = async (_item: unknown, action: string, input: object, signal?: AbortSignal) => {
    assertConnectionAction(family, 'source', action)
    return await bridge.sourceRequest!(owner as Connection, action, input, signal)
  }
  if (bridge.redis) scoped.redis = async (_item: unknown, action: string, input: Record<string, unknown>, signal?: AbortSignal) => {
    assertConnectionAction(family, 'redis', action)
    return await bridge.redis!(owner as Connection, action as Parameters<NonNullable<WorkspaceBridge['redis']>>[1], input, signal)
  }
  if (bridge.templates) scoped.templates = async (action: string, body?: Record<string, unknown>, signal?: AbortSignal) => {
    const canonical = canonicalKnowledgeAction(action)
    return await bridge.templates!(canonical, {...body, connectionId:owner.id, generation:owner.generation}, signal)
  }
  if (bridge.executions) scoped.executions = async (action: ConnectionExecutionAction, body?: Record<string, unknown>, signal?: AbortSignal) => {
    assertConnectionAction(family, 'execution', action)
    const scopedBody: Record<string, unknown> = {...body, connectionId:owner.id}
    if (action === 'execution-latest' || action === 'execution-get' || action === 'execution-cancel' || action.startsWith('shared-query') || action.startsWith('execution-document')) {
      scopedBody.id = owner.id
      scopedBody.generation = owner.generation
    }
    const result = await bridge.executions!(action, scopedBody, signal)
    if ((action === 'execution-get' || action === 'execution-cancel') && result.connectionId !== owner.id) throw new Error('执行记录不属于当前连接。')
    if (action === 'execution-wait' || action === 'execution-list') return scopedExecutionPage(result, owner.id)
    return result
  }
  return scoped as ConnectionWorkspaceBridge
}
