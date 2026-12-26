import type { Connection, WorkspaceBridge } from '../shared/workbench.ts'
import { MAINTENANCE_BATCH_ROW_LIMIT } from '../shared/data-sources/sql-capabilities.ts'

export type UnknownGridWrite = { connectionId: string; connectionName: string; generation?: string; schema: string; table: string; sql: string; params: (string | null)[]; createdAt: string; previewId: string; executionId?: string }
export type DmlOp = { kind: 'insert' | 'update' | 'delete'; values: Record<string, string | null>; original?: Record<string, string | null>; draftId?: string; rowKey?: string; unknown?: boolean }
type CsvInsert = { kind: 'insert'; rows: Record<string, string | null>[] }

/** Lock the submitting view synchronously, including any wait for maintenance enablement. */
export async function runDmlSubmission(inFlight: { current: boolean }, submit: () => Promise<void>) {
  if (inFlight.current) return
  inFlight.current = true
  try { await submit() } finally { inFlight.current = false }
}

/** Consumes trusted successes immediately; an uncertain step can never be replayed. */
const savingOperations = new WeakSet<DmlOp[]>()
export async function saveDmlOperations(operations: DmlOp[], execute: (operation: DmlOp) => Promise<void>, committed: (operation: DmlOp) => void): Promise<void> {
  if (savingOperations.has(operations)) throw new Error('本次保存正在执行，请等待回执。')
  savingOperations.add(operations)
  try {
  while (operations.length) {
    const operation = operations[0]
    if (operation.unknown) throw Object.assign(new Error('上次写入结果未知，请核验并丢弃旧草稿后刷新；不能再次提交。'), { effect: 'unknown' })
    try { await execute(operation) }
    catch (error) { if ((error as { effect?: string })?.effect === 'unknown') operation.unknown = true; throw error }
    operations.shift(); committed(operation)
  }
  } finally { savingOperations.delete(operations) }
}

/** 批量保存单次最多携带 100 项或约 200 KiB 参数；超过时拆成连续批次，每批仍在一个事务内提交。 */
const DML_BATCH_BYTES = 200 * 1024
export function takeDmlBatch(operations: readonly DmlOp[]): DmlOp[] {
  const encoder = new TextEncoder()
  const selected: DmlOp[] = []
  let bytes = 0
  for (const operation of operations) {
    if (selected.length >= MAINTENANCE_BATCH_ROW_LIMIT) break
    let size = 64
    try { size += encoder.encode(JSON.stringify(operation)).length } catch { size += 16384 }
    if (selected.length && bytes + size > DML_BATCH_BYTES) break
    selected.push(operation)
    bytes += size
  }
  return selected
}

/** 按整批消费：成功整批标记，任一项失败则整批回滚、不移动后续操作。 */
const savingBatches = new WeakSet<DmlOp[]>()
export async function saveDmlOperationsBatch(
  operations: DmlOp[],
  executeBatch: (operations: DmlOp[]) => Promise<void>,
  committed: (operation: DmlOp) => void,
): Promise<void> {
  if (savingBatches.has(operations)) throw new Error('本次保存正在执行，请等待回执。')
  savingBatches.add(operations)
  try {
    while (operations.length) {
      if (operations[0].unknown) throw Object.assign(new Error('上次写入结果未知，请核验并丢弃旧草稿后刷新；不能再次提交。'), { effect: 'unknown' })
      const batch = takeDmlBatch(operations)
      if (!batch.length) throw new Error('无法组装待保存操作。')
      try { await executeBatch(batch) }
      catch (error) {
        if ((error as { effect?: string })?.effect === 'unknown') for (const operation of batch) operation.unknown = true
        throw error
      }
      for (const operation of batch) {
        operations.shift()
        committed(operation)
      }
    }
  } finally { savingBatches.delete(operations) }
}

/** 一次预览 + 一次执行提交整批操作：同一会话、同一事务，共享一次结构校验与提交。 */
export async function executeDmlBatch(
  bridge: WorkspaceBridge,
  connection: Connection,
  schema: string,
  table: string,
  operations: DmlOp[],
  isCurrent: () => boolean = () => true,
): Promise<void> {
  const expired = () => Object.assign(new Error('执行目标或原结果已变化，修改未提交。'), { effect: 'none', phase: 'check' })
  if (!operations.length) return
  if (!isCurrent()) throw expired()
  const preview = await bridge.maintenance!(connection, {
    kind: 'preview', schema, table, operation: { kind: 'batch', operations },
  })
  if (!preview.id) throw new Error('无法预览本批变更')
  const reject = () => bridge.maintenance!(connection, { kind: 'reject', id: preview.id }).catch(() => {})
  if (!isCurrent()) {
    await reject()
    throw expired()
  }
  const createdAt = new Date().toISOString()
  try {
    const result = await bridge.maintenance!(connection, { kind: 'execute', id: preview.id, confirmed: true })
    if (result.status !== 'success') {
      const fallback = operations.length > 1 ? '本批结果未知，请刷新核对。' : '结果未知，请核验数据库实际状态。'
      const uncertain = result.status === 'unknown' || result.status === 'partial'
      throw Object.assign(new Error(result.status === 'partial' ? fallback : result.message || fallback), { effect: uncertain ? 'unknown' : 'none' })
    }
  } catch (error) {
    await reject()
    if ((error as { effect?: string })?.effect === 'none') throw error
    throw Object.assign(error instanceof Error ? error : new Error('保存回执缺失。'), {
      effect: 'unknown',
      unknownWrite: {
        connectionId: connection.id, connectionName: connection.name, generation: connection.generation,
        schema, table, sql: preview.sql || '', params: preview.params || [], createdAt,
        previewId: preview.id, executionId: preview.executionId,
      } satisfies UnknownGridWrite,
    })
  }
}

export async function executeDmlOp(
  bridge: WorkspaceBridge,
  connection: Connection,
  schema: string,
  table: string,
  operation: DmlOp | CsvInsert,
  isCurrent: () => boolean = () => true,
): Promise<void> {
  const expired = () => Object.assign(new Error('执行目标或原结果已变化，修改未提交。'), { effect: 'none', phase: 'check' })
  if (!isCurrent()) throw expired()
  const batch = 'rows' in operation
  const preview = await bridge.maintenance!(connection, { kind: 'preview', schema, table, operation })
  if (!preview.id) throw new Error(batch ? '无法预览本批次。' : '无法预览变更')
  const reject = () => bridge.maintenance!(connection, { kind: 'reject', id: preview.id }).catch(() => {})
  if (!isCurrent()) {
    await reject()
    throw expired()
  }
  const createdAt = new Date().toISOString()
  try {
    const result = await bridge.maintenance!(connection, { kind: 'execute', id: preview.id, confirmed: true })
    if (result.status !== 'success') {
      const fallback = batch ? '本批结果未知，请刷新核对。' : '结果未知，请核验数据库实际状态。'
      const uncertain = result.status === 'unknown' || result.status === 'partial'
      throw Object.assign(new Error(result.status === 'partial' ? fallback : result.message || fallback), { effect: uncertain ? 'unknown' : 'none' })
    }
  } catch (error) {
    // CSV stops the import. Only a retained grid draft needs cleanup and a verification record.
    if (!batch) await reject()
    if ((error as { effect?: string })?.effect === 'none') throw error
    if (batch) throw Object.assign(new Error(error instanceof Error ? error.message : '导入失败。'), { effect: 'unknown' })
    throw Object.assign(error instanceof Error ? error : new Error('保存回执缺失。'), { effect: 'unknown', unknownWrite: { connectionId: connection.id, connectionName: connection.name, generation: connection.generation, schema, table,
      sql: preview.sql || '', params: preview.params || [], createdAt, previewId: preview.id, executionId: preview.executionId } satisfies UnknownGridWrite })
  }
}
