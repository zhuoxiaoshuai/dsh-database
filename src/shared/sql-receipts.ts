import type { Result } from './workbench.ts'
import type { SqlStep } from './sql-batch.ts'
import { classifyManualSql } from './sql-text.ts'

/** 整段回退脚本可能已执行前序语句，失败后不能提供整段重试/续跑入口。 */
export function sqlStepCanRetry(step: Pick<SqlStep, 'status' | 'scope'>): boolean {
  return step.status === 'failed' && step.scope !== 'script'
}

/** Receipts own facts; bounded previews can only enrich the corresponding step. */
export function sqlReceiptSteps(result: Pick<Partial<Result>, 'steps' | 'batch'>): SqlStep[] {
  let completed = 0
  const indexed = result.batch?.some(item => item.stepIndex !== undefined)
  const byIndex = new Map(result.batch?.filter(item => item.stepIndex !== undefined).map(item => [item.stepIndex!, item]))
  return (result.steps || []).map(receipt => {
    const payload = receipt.status === 'succeeded' ? indexed ? byIndex.get(receipt.index) : result.batch?.[completed++] : undefined
    return { index: receipt.index, sql: receipt.sql, kind: classifyManualSql(receipt.sql), status: receipt.status === 'succeeded' ? 'ok' : receipt.status === 'not-run' ? 'skipped' : receipt.status,
      result: payload ? { ...payload, affectedRows: receipt.affectedRows ?? payload.affectedRows } : receipt.status === 'succeeded' && receipt.affectedRows !== undefined ? { columns: [], rows: [], truncated: false, elapsedMs: 0, affectedRows: receipt.affectedRows } : undefined,
      error: receipt.message, ...(receipt.scope ? { scope: receipt.scope } : {}) }
  })
}

/** Complete a requested batch from facts, never from the last bounded preview. */
export function sqlBatchReceiptSteps(selected: SqlStep[], receipt: Partial<Result> & { effect?: string; phase?: string; requestPhase?: string; message?: string; statementsComplete?: boolean }, failed = false): SqlStep[] {
  const facts = sqlReceiptSteps(receipt)
  const previews = receipt.batch || (Array.isArray(receipt.rows) ? [receipt as Result] : [])
  // 一次原生派发可产生多条事实。不能用请求项数量裁掉服务端回执，
  // 也不能从成功前缀推断整个脚本成功；缺失尾部仍保持未知。
  if (selected.length === 1 && (facts.length || failed && previews.length)) {
    const projected: SqlStep[] = facts.length ? facts : previews.map((result, index) => ({
      index, sql: result.sql || selected[0].sql, kind: classifyManualSql(result.sql || selected[0].sql), status: 'ok', result,
    }))
    // 服务端声明「所有语句都已有成功回执」时，失败发生在提交/清理等收尾阶段，没有剩余语句可补；
    // 再补一条 unknown 会把一条 SQL 显示成两个结果（且第二条只有报错）。
    if (failed && !receipt.statementsComplete && !projected.some(step => ['failed', 'unknown', 'cancelled'].includes(step.status))) projected.push({
      index: Math.max(-1, ...projected.map(step => step.index)) + 1,
      sql: selected[0].sql, kind: selected[0].kind, status: 'unknown',
      ...(selected[0].scope ? { scope: selected[0].scope } : {}),
      error: receipt.message || '未收到完整脚本的执行结果。',
    })
    // 语句已全部成功、失败只发生在收尾时：不另造结果，但把错误挂到最后一条回执上，
    // 让「消息」里仍能看到收尾失败，而不是静默吞掉。
    const notified = receipt.statementsComplete && receipt.message && projected.length
      ? projected.map((step, index) => index === projected.length - 1 ? { ...step, error: receipt.message } : step)
      : projected
    return notified.map(step => ({ ...step, index: selected[0].index + step.index,
      ...(['insert', 'update', 'delete'].includes(step.kind) && ['ok', 'unknown'].includes(step.status)
        ? { writeReceipt: step.status === 'ok' ? 'succeeded' as const : 'unknown' as const } : {}) }))
  }
  const normalized: SqlStep[] = selected.map((step, index) => {
    const fact = facts.find(item => item.index === index)
    if (fact) return { ...step, status: fact.status, result: fact.result, error: fact.error, ...(fact.scope ? { scope: fact.scope } : {}) }
    // Legacy successful records have no steps; each actual preview owns only itself.
    if (!failed && !receipt.steps?.length && previews[index]) return { ...step, status: 'ok', result: previews[index], error: undefined }
    const notSent = failed && receipt.effect === 'none' && (receipt.phase === 'check' || receipt.requestPhase === 'before-fetch')
    const status = notSent ? receipt.requestPhase === 'before-fetch' ? 'cancelled' : index === 0 ? 'failed' : 'skipped'
      : failed && selected.length === 1 && receipt.effect === 'none' ? 'failed'
      : failed && receipt.effect !== 'unknown' && !receipt.steps?.length && selected.every(item => ['select', 'show', 'explain'].includes(item.kind)) ? 'failed' : 'unknown'
    return { ...step, status, result: undefined, error: receipt.message || '未收到该步骤的执行结果。' }
  })
  return normalized.map(step => ['insert', 'update', 'delete'].includes(step.kind) && ['ok', 'unknown'].includes(step.status)
    ? { ...step, writeReceipt: step.status === 'ok' ? 'succeeded' : 'unknown' } : step)
}
