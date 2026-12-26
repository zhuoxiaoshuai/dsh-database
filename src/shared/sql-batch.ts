import type { Dialect, Result } from './workbench.ts'
import { enumerateStatements, locateStatement, type StatementRange } from './sql-lex.ts'
import { classifyManualSql, stripLeadingComments } from './sql-text.ts'
import { sqlBatchReceiptSteps } from './sql-receipts.ts'

export type SqlStatementKind = 'select' | 'insert' | 'update' | 'delete' | 'explain' | 'show' | 'other'
export type SqlStepStatus = 'pending' | 'running' | 'ok' | 'failed' | 'skipped' | 'cancelled' | 'unknown'
export type SqlRunMode = 'selection-or-current' | 'all'
export type SqlStep = {
  index: number
  sql: string
  kind: SqlStatementKind
  status: SqlStepStatus
  result?: Result
  error?: string
  writeReceipt?: 'succeeded' | 'unknown'
  scope?: 'statement' | 'script'
}

function isBlankStatement(sql: string): boolean {
  return !stripLeadingComments(sql).trim()
}

function enumerateExecutableStatements(sql: string, dialect: Dialect): StatementRange[] {
  return enumerateStatements(sql, dialect).filter(item => !isBlankStatement(item.sql))
}


export function resultTabLabel(index: number, total: number): string {
  return total > 1 ? `结果${index + 1}` : '结果'
}

function expandExecutedResult(step: SqlStep, result: Result): SqlStep[] {
  const items = Array.isArray(result.batch) && result.batch.length > 1 ? result.batch : [result]
  return items.map((item, offset) => {
    const sql = typeof item.sql === 'string' && item.sql.trim() ? item.sql : step.sql
    const kind = classifyManualSql(sql)
    const { batch: _ignored, ...set } = item
    return {
      index: step.index + offset,
      sql,
      kind,
      status: 'ok' as const,
      ...(step.scope ? { scope: step.scope } : {}),
      ...(['insert', 'update', 'delete'].includes(kind) ? { writeReceipt: 'succeeded' as const } : {}),
      result: set,
    }
  })
}
function statementKindLabel(kind: SqlStatementKind): string {
  return ({ select: 'SELECT', insert: 'INSERT', update: 'UPDATE', delete: 'DELETE', explain: 'EXPLAIN', show: 'SHOW', other: '其他' })[kind]
}

export function stepStatusLabel(status: SqlStepStatus): string {
  return ({ pending: '待执行', running: '执行中', ok: '成功', failed: '失败', skipped: '未执行', cancelled: '已取消', unknown: '结果未知' })[status]
}

export function resolveRunStatements(input: {
  sql: string
  dialect: Dialect
  selection?: string
  cursor?: number
  mode: SqlRunMode
}): StatementRange[] {
  if (input.mode === 'all') return enumerateExecutableStatements(input.sql, input.dialect)
  const selected = input.selection?.trim()
  if (selected) return enumerateExecutableStatements(selected, input.dialect)
  const current = locateStatement(input.sql, input.cursor ?? 0, input.dialect)
  return isBlankStatement(current.sql) ? [] : [current]
}

export function createSqlBatch(statements: string[]): SqlStep[] {
  return statements.map((sql, index) => ({ index, sql, kind: classifyManualSql(sql), status: 'pending' }))
}

export function summarizeSqlBatch(steps: SqlStep[]) {
  const ok = steps.filter(step => step.status === 'ok').length
  const failed = steps.filter(step => step.status === 'failed').length
  const running = steps.findIndex(step => step.status === 'running')
  const affected = steps.reduce((sum, step) => sum + (step.result?.affectedRows ?? 0), 0)
  const elapsedMs = steps.reduce((sum, step) => sum + (step.result?.elapsedMs ?? 0), 0)
  const rows = steps.reduce((sum, step) => sum + (step.result?.rows.length ?? 0), 0)
  return { ok, failed, total: steps.length, running, affected, elapsedMs, rows }
}

export function formatSqlBatchStatus(steps: SqlStep[], busy = false): string {
  const summary = summarizeSqlBatch(steps)
  if (!summary.total) return ''
  if (busy) {
    if (summary.running >= 0) return `正在执行 ${summary.running + 1}/${summary.total}`
    const next = steps.findIndex(step => step.status === 'pending')
    return `正在执行 ${Math.max(1, (next >= 0 ? next : summary.total - 1) + 1)}/${summary.total}`
  }
  return `${summary.ok}/${summary.total} 成功${summary.failed ? ` · ${summary.failed} 失败` : ''} · 影响 ${summary.affected} 行 · ${summary.elapsedMs}ms`
}

export function summarizeBatchOutcome(
  steps: SqlStep[],
  input: { only?: number; hasResult?: (step: SqlStep) => boolean } = {},
): { focus: number; pane: 'result' | 'message'; failed: boolean; message: string } {
  const hasResult = input.hasResult ?? ((step: SqlStep) => Boolean(step.result))
  const failedIndex = steps.findIndex(step => step.status === 'failed' || step.status === 'cancelled' || step.status === 'unknown')
  const firstResultIndex = steps.findIndex(step => step.status === 'ok' && hasResult(step))
  const focus = input.only ?? (failedIndex >= 0 ? failedIndex : firstResultIndex >= 0 ? firstResultIndex : Math.max(0, steps.length - 1))
  const pane = steps.some(step => step.status === 'failed' || step.status === 'unknown') ? 'message' : 'result'
  const failed = steps.some(step => step.status === 'failed' || step.status === 'unknown')
  const message = steps.map((step, index) => {
    const head = `${index + 1} · ${statementKindLabel(step.kind)} · ${stepStatusLabel(step.status)}`
    const body = step.error || step.result?.message || ''
    return `${head}${body ? `\n${body}` : ''}`
  }).join('\n\n')
  return { focus, pane, failed, message }
}

export async function runSqlBatch(input: {
  steps: SqlStep[]
  from?: number
  only?: number
  /** 用户显式重试：允许重新派发已结束的步骤。默认拒绝，防止未知写被静默重放。 */
  retry?: boolean
  execute(sql: string, signal: AbortSignal): Promise<Result>
  signal: AbortSignal
  onChange?(steps: SqlStep[]): void
}): Promise<SqlStep[]> {
  const steps = input.steps.map(step => ({ ...step }))
  const start = input.only ?? input.from ?? 0, last = input.only ?? steps.length - 1
  const selected = steps.slice(start, last + 1)
  const emit = () => input.onChange?.(steps.map(step => ({ ...step })))
  if (!selected.length) return steps
  // 已结束的步骤默认不能再派发：结果未知/已落盘的写不可重放。
  // 只有调用方显式传 retry（用户主动点重试）才放行。
  if (!input.retry) {
    const settled = selected.find(step => step.writeReceipt !== undefined || step.status !== 'pending')
    if (settled) throw new Error('该批次包含已执行或结果未知的步骤，不能重复提交。')
  }
  if (input.signal.aborted) {
    for (let i = start; i <= last; i++) steps[i] = { ...steps[i], status: 'cancelled', error: '未派发，已取消。' }
    emit(); return steps
  }
  steps[start] = { ...steps[start], status: 'running', error: undefined }; emit()
  try {
    const result = await input.execute(selected.map(step => step.sql).join(';\n'), input.signal)
    const batch = result.batch || [result]
    if (!result.steps?.length && selected.length === 1 && batch.length > 1) {
      steps.splice(start, 1, ...expandExecutedResult(selected[0], result))
    } else {
      steps.splice(start, selected.length, ...sqlBatchReceiptSteps(selected, result))
    }
  } catch (caught) {
    steps.splice(start, selected.length, ...sqlBatchReceiptSteps(selected, caught as Parameters<typeof sqlBatchReceiptSteps>[1], true))
  }
  emit(); return steps
}

export { classifyManualSql } from './sql-text.ts'
