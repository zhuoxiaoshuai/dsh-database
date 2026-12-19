import { MaintenanceError } from './data-sources/maintenance-error.mjs'
import { revisionOf } from './maintenance-plans.mjs'

// Driver-independent sequencing keeps uncertain outcomes distinct from database rejection.
export async function runDdlSteps({ steps: inputSteps, revision, operations, expectedColumns, progress = () => {}, signal, read, dependencies, execute, peek, isUncertainDdlError = error => /TIMEOUT|CONNECTION|PROTOCOL|ECONN|EPIPE/i.test(String(error?.code || '')) }) {
  const steps = inputSteps.map(step => ({ ...step }))
  const plannedColumns = Array.isArray(expectedColumns) ? new Set(expectedColumns) : undefined
  let expectedRevision = revision
  for (let i = 0; i < steps.length; i++) {
    if(signal?.aborted)break
    const step = steps[i]; const operation = operations?.[i]; step.state = 'unknown'; progress({ steps })
    let commandSucceeded = false
    try {
      if (operation && operation.kind !== step.kind) throw new MaintenanceError('审批步骤与结构操作不一致。')
      if (i > 0) {
        const current = await read(step.table)
        if (revisionOf(current) !== expectedRevision) throw new MaintenanceError('结构在步骤之间发生变化，已停止后续操作。')
        await dependencies(step.table)
      }
      if(signal?.aborted){step.state='pending';break}
      await execute(step.sql)
      commandSucceeded = true
      if (plannedColumns && operation) {
        if (operation.kind === 'createTable') {
          plannedColumns.clear()
          for (const column of operation.columns || []) plannedColumns.add(column.name)
        } else if (operation.kind === 'addColumn') plannedColumns.add(operation.column.name)
        else if (operation.kind === 'dropColumn') plannedColumns.delete(operation.name)
        else if (operation.kind === 'dropTable') plannedColumns.clear()
      }
      step.state = 'success'
      if(signal?.aborted)break
      // A completed command is followed by an actual dictionary read; no automatic retry.
      const after = await read(step.afterTable)
      if (plannedColumns && operation) {
        const observed = Array.isArray(after.columns) ? after.columns.map(column => column.name) : []
        const actual = new Set(observed)
        if (observed.length !== actual.size || actual.size !== plannedColumns.size || [...plannedColumns].some(name => !actual.has(name))) {
          throw new MaintenanceError('实际表结构与审批计划不一致，已停止后续操作。')
        }
      }
      expectedRevision = revisionOf(after)
      if (step.kind === 'dropTable' ? after.columns.length !== 0 : after.columns.length === 0) step.state = 'unknown'
      if (step.kind === 'truncateTable') {
        const rows = await peek(step.afterTable)
        if (rows.length) step.state = 'unknown'
      }
      if (step.state === 'unknown') break
    } catch (error) {
      const uncertain = commandSucceeded || isUncertainDdlError(error)
      step.state = uncertain ? 'unknown' : 'failed'
      step.error = uncertain ? '连接或期限异常，结果未知，请核验实际结构。' : '数据库拒绝此步骤；前面已成功的步骤不会回滚。'
      // Attempt a read for evidence only. A failed statement is never re-executed.
      try { const observed = await read(step.afterTable); step.observedColumns = observed.columns.map(c => c.name) } catch { step.state = 'unknown' }
      break
    } finally { progress({ steps }) }
  }
  return { status: steps.some(s => s.state === 'unknown') ? 'unknown' : steps.some(s => s.state === 'failed') || signal?.aborted ? 'partial' : 'success', steps, message: 'DDL 逐步执行，不保证整体回滚；请核对每步结果。' }
}
