import type { CatalogResult, Connection, Result } from '../shared/workbench.ts'
import type { ExecutionType } from '../shared/execution.ts'
import { executionStop, projectResultForAi } from '../shared/execution.ts'
import type { OperationBinding, OperationLifecycle, OperationMetadata, OperationStatus } from './operation-runtime.ts'

export function preserveSqlWorkerProgress(action: string, error: Error, progress?: Record<string, unknown>): void {
  if (!progress || (action !== 'query' && action !== 'manual-query')) return
  const receipt = error as Error & { effect?: string; phase?: string; steps?: unknown; batch?: unknown }
  Object.assign(receipt, {
    effect: receipt.effect || 'unknown',
    phase: receipt.phase || 'receipt',
    steps: receipt.steps || progress.steps,
    batch: receipt.batch || progress.batch,
  })
}

export function interruptedMaintenanceProgress(progress: Record<string, unknown>, message: string): CatalogResult {
  return { ...progress, status: 'unknown', message, collectedAt: new Date().toISOString(), source: '插件已接收的 DDL 逐步执行回执' }
}

export function sqlOperationBinding(owner: string | undefined, connection: Connection): OperationBinding {
  return { owner, connectionId: connection.id, generation: connection.generation!, connectionName: connection.name,
    sourceId: connection.dialect, environment: connection.environment }
}

export function sqlOperationMetadata(input: {
  schema: string; sql: string; revision: number; initiator: 'ai' | 'user'; type: ExecutionType
  taskId?: string; callId?: string; rootCallId?: string; explain?: boolean; documentText?: string
}): OperationMetadata {
  const { schema, sql, revision, initiator, type, taskId, callId, rootCallId, explain } = input
  return { schema, sql, executedSql: sql, documentText: input.documentText ?? sql, queryRevision: revision, initiator, type, taskId, callId, rootCallId, historyVisible: false,
    operation: explain ? 'database_explain_plan' : initiator === 'ai' ? 'database_execute_sql' : 'workbench_shared_query',
    ...(!explain ? { draft: { kind: 'query', sql, schema } } : {}),
    title: explain ? '查看执行计划，诊断索引与扫描' : initiator === 'ai'
      ? (type === 'verify' ? '验证查询' : `在 ${schema} 中执行查询，取得当前数据`) : '执行当前 SQL',
    reason: explain ? '为诊断索引与扫描方式。' : initiator === 'ai'
      ? '为在可见 AI Query 中取得当前数据。' : '用户在 AI Query 中执行当前 SQL。' }
}

/** 多语句批量：batch 超过一条才按多条展示，否则就是当前单条结果。 */
function batchSets(result: Result): Result[] {
  return Array.isArray(result.batch) && result.batch.length > 1 ? result.batch : [result]
}

/** 批量执行的统一文案：多条给条数，单条沿用驱动消息。 */
function batchMessage(result: Result, sets: Result[]): string | undefined {
  return sets.length > 1 ? `已执行 ${sets.length} 条` : result.message
}

export function sqlCompletion(result: Result, kind: string, explain = false) {
  const sets = batchSets(result)
  const message = batchMessage(result, sets)
  const conclusion = explain ? (result.message || '已采集执行计划。') : sets.length > 1 ? `已执行 ${sets.length} 条。`
    : kind === 'write' ? (result.message || `已提交 · 影响 ${result.affectedRows ?? 0} 行。`)
    : `返回 ${result.rows.length} 行${result.truncated ? '（已截断）' : ''}。`
  return { message, result, conclusion }
}

export function classifySqlInterruption(error: unknown, lifecycle: OperationLifecycle & { write?: boolean }): OperationStatus {
  const effect = (error as { effect?: string } | undefined)?.effect
  if (effect === 'unknown') return 'unknown'
  if (effect === 'none') return lifecycle.aborted && !lifecycle.dispatched ? 'cancelled' : 'failed'
  if (lifecycle.dispatched && lifecycle.write) return 'unknown'
  return executionStop({ ...lifecycle, message: error instanceof Error ? error.message : '执行失败' }).status
}

export function sqlFailureMessage(error: unknown, lifecycle: OperationLifecycle, status?: OperationStatus): string {
  if (status === 'unknown') return `执行结果未知，请核验，勿重复提交。${error instanceof Error ? error.message : ''}`
  return executionStop({ ...lifecycle, message: error instanceof Error ? error.message : '执行失败' }).message
}

export function sqlModel(result: Result, executionId: string, controlLost: boolean) {
  // AI 唯一输出投影：去掉 statements[].rows 与 steps[].result，并执行总字节预算。
  return projectResultForAi(result, executionId, controlLost)
}
