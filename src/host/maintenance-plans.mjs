import { createHash, randomUUID } from 'node:crypto'
import { MaintenanceError } from './data-sources/maintenance-error.mjs'

export const revisionOf = metadata => createHash('sha256').update(JSON.stringify({
  columns: metadata.columns, indexes: metadata.indexes, constraints: metadata.constraints, typeContext: metadata.typeContext,
})).digest('hex')

// The connection owns the entire set, including previews from other tabs and tables.
export class MaintenancePlans {
  #pending = new Map()

  clear() {
    this.#pending.clear()
  }

  purgeExpired() {
    for (const [id, item] of this.#pending) if (item.expiresAt < Date.now()) this.#pending.delete(id)
  }

  assertCapacity() {
    if (this.#pending.size >= 16) throw new MaintenanceError('待审批操作过多，请先处理已有请求。')
  }

  add(plan, metadata) {
    const id = randomUUID(), expiresAt = Date.now() + 300000, revision = revisionOf(metadata)
    this.#pending.set(id, { plan, revision, expiresAt })
    return { id, expiresAt, revision }
  }

  reject(id) {
    this.#pending.delete(id)
    return { rejected: true }
  }

  consume(input, structureMaintenance) {
    if (input?.kind !== 'execute' || input.confirmed !== true) throw new MaintenanceError('需要人工审阅并确认此操作。')
    const item = this.#pending.get(input.id)
    if (!item || item.expiresAt <= Date.now()) throw new MaintenanceError('审批已失效或已经消费，请重新预览。')
    if (item.plan.kind === 'ddl') {
      if (structureMaintenance === false) throw new MaintenanceError('此数据源不支持结构维护。')
      const needsTypedTarget = (item.plan.operations || []).some(operation => operation?.kind === 'dropTable' || operation?.kind === 'truncateTable')
      if (needsTypedTarget && input.targetName !== item.plan.table) throw new MaintenanceError('请输入完整目标表名确认破坏性操作。')
    }
    this.#pending.delete(input.id)
    return item
  }
}
