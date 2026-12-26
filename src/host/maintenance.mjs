import { bindSourceResource } from './source-runtime.mjs'
import { MaintenanceCache } from './maintenance-cache.mjs'
import { MaintenancePlans, revisionOf } from './maintenance-plans.mjs'
import { runDdlSteps } from './maintenance-ddl.mjs'
import { createDmlPlan } from './dml-plan.mjs'
import { createDdlPlan } from './ddl-plan.mjs'
import { environmentLabel, canManualWrite, normalizeEnvironment, isConnectionReadOnly } from './shared/connection-permission.mjs'
import { getDataSource } from './data-sources/sql-registry.mjs'
import { MaintenanceError } from './data-sources/maintenance-error.mjs'
import { analyzeQueryMaintenance, finalizeMaintenanceCapability } from './maintenance-capability.mjs'
import { MAINTENANCE_BATCH_ROW_LIMIT } from '../shared/data-sources/sql-capabilities.ts'
const forbidden = new Set(['mysql', 'information_schema', 'performance_schema', 'sys', 'system', 'xdb', 'outln'])

/**
 * 维护能力检查失败时的用户可见原因：区分超时 / 权限 / 连接中断。
 * 业务拒绝（MaintenanceError）保持原文；驱动内部英文不再直接当作原因展示。
 */
export function describeMaintenanceFailure(error) {
  if (error instanceof MaintenanceError) return error.message
  const code = typeof error?.code === 'string' ? error.code : ''
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  if (code === 'PROTOCOL_SEQUENCE_TIMEOUT' || code === 'ETIMEDOUT' || /PD server timeout|tikv:9001|超时|timeout|timed out/i.test(message)) return `读取元数据超时，数据库响应过慢（TiDB PD 抖动时也会如此），请稍后重试。${message ? `（${message}）` : ''}`
  if (/denied|not allowed|权限|1142|1044|1045/i.test(message)) return `没有读取该表元数据的权限，无法确认维护能力。${message ? `（${message}）` : ''}`
  if (code === 'ECONNRESET' || code === 'ECONNREFUSED' || code === 'PROTOCOL_CONNECTION_LOST' || /连接已(关闭|中断)|Connection lost|gone away/i.test(message)) return `数据库连接已中断，请重新连接后重试。${message ? `（${message}）` : ''}`
  return message || '无法检查维护能力，请重试。'
}
export { MaintenanceError, runDdlSteps }
export function assertExpectedAffectedRows(affected, expectedRows) {
  if (!Number.isInteger(affected) || affected > MAINTENANCE_BATCH_ROW_LIMIT) throw new MaintenanceError(`影响超过 ${MAINTENANCE_BATCH_ROW_LIMIT} 行，已回滚。`)
  if (affected !== expectedRows) throw new MaintenanceError(`实际影响 ${affected} 行，与预期 ${expectedRows} 行不一致，本次已回滚；请保留草稿并刷新。`)
}

export class Maintenance {
  #enabled
  #plans = new MaintenancePlans()
  #cache = new MaintenanceCache()
  #policyRevision
  invalidate() { this.#cache.invalidate() }
  #catalog
  #openSession
  #releaseSession
  #serverVersion
  constructor(connection, credentials, openSession, releaseSession, serverVersion = () => '') {
    this.#catalog = typeof connection === 'function' ? connection : () => connection
    this.credentials = credentials
    this.operations = getDataSource(credentials.dialect).maintenance
    this.#openSession = openSession
    this.#releaseSession = releaseSession
    this.#serverVersion = serverVersion
  }
  get connection() { return this.#catalog() }
  async #open() {
    return this.#openSession ? this.#openSession() : this.operations.open(this.credentials)
  }
  async #inspect(connection, schema, table, allowMissing = false) {
    if (typeof schema !== 'string' || !schema || schema.length > 128 || forbidden.has(schema.toLowerCase()) || typeof table !== 'string' || !table || table.length > 128 || schema.includes('\0') || table.includes('\0')) throw new MaintenanceError('禁止维护系统对象或无效目标。')
    // serverVersion 用于让 TiDB 直接走 SHOW（其 information_schema.TABLES 可能不可用）。
    const metadata = await this.operations.inspect(connection, schema, table, allowMissing, this.#serverVersion())
    return metadata
  }
  async #privileges(connection, schema, table) {
    return this.operations.privileges(connection, schema, table, this.credentials)
  }
  async #capability(input) {
    const source = input.source === 'query' ? 'query' : 'table'
    let shape
    if (source === 'query') {
      shape = await analyzeQueryMaintenance(this.credentials.dialect, input.sql, Array.isArray(input.resultColumns) ? input.resultColumns : [])
      if (shape.canEnable === false) return shape
    }
    const schema = String(shape?.schema || input.schema || '')
    const table = String(shape?.table || input.table || '')
    let metadata, privileges
    try {
      metadata = await this.#inspect(this.connection, schema, table)
      privileges = await this.#privileges(this.connection, schema, table)
    } catch (error) {
      // PD 超时已在驱动层重试过一次；仍失败时给出分类原因与重试入口，不泄漏驱动英文原文。
      if (error instanceof MaintenanceError || error?.cancelled) throw error
      throw new MaintenanceError(describeMaintenanceFailure(error))
    }
    return finalizeMaintenanceCapability({
      source, schema, table, dialect: this.credentials.dialect, metadata, shape, privileges,
    })
  }
  async #dependencies(db, schema, table, creating = false) {
    return this.operations.dependencies(db, schema, table, creating)
  }
  /**
   * @param {import('../shared/maintenance-contract.ts').MaintenanceRequest & { connectionId?: string }} input
   */
  async request(input, progress = () => {}, signal, policy) {
    const check = () => {if(signal?.aborted)throw Object.assign(new MaintenanceError('维护已取消，后续操作未发送。'),{cancelled:true,effect:'none',phase:'check'})}
    check()
    const revision = policy?.configRevision || 1
    if (this.#policyRevision !== revision) {
      this.#enabled = undefined
      this.#plans.clear()
      this.#cache.clear()
      this.#policyRevision = revision
    }
    if (input?.kind === 'ddl-preview' && getDataSource(this.credentials.dialect).capabilities.structureMaintenance === false) throw new MaintenanceError('此数据源不支持结构维护。')
    const environment = normalizeEnvironment(policy?.environment || this.credentials.environment)
    // 连接级只读锁优先于环境分级：维护能力检查、预览与执行一律拒绝，不读元数据也不下发；
    // 仅允许关闭维护模式的请求通过，避免开启只读后维护开关无法复位。
    const readOnly = policy?.readOnly === true || this.credentials.readOnly === true || isConnectionReadOnly(this.credentials)
    if (readOnly && !(input?.kind === 'enable' && input.enabled !== true)) throw Object.assign(new MaintenanceError('该连接已开启只读锁，维护写入已关闭；请在连接设置中关闭只读后再试。'),
      { code: 'POLICY_DENIED', effect: 'none', phase: 'check', sent: false })
    if (!canManualWrite(environment)) throw new MaintenanceError(environment === 'unset'
      ? '该连接没有设置环境，维护写入默认关闭；请在连接设置中把权限显式设为 SIT 或 UAT 后再试。'
      : `当前连接权限为 ${environmentLabel[environment]}，结构化写入只允许 SIT 或 UAT 连接；如需编辑请改用可写连接。`)
    this.#plans.purgeExpired()
    if (input?.kind === 'capability') return this.#cache.check(revision, input, () => this.#capability(input))
    if (input?.kind === 'enable') {
      this.#plans.clear()
      if (input.enabled !== true) {
        this.#enabled = undefined
        this.#cache.clear()
        return { enabled: false }
      }
      this.#enabled = this.#cache.resolve(input.capabilityId)
      return { enabled: true }
    }
    if (!this.#enabled) throw new MaintenanceError('请先人工开启此连接的维护模式。')
    if (input?.kind === 'preview' || input?.kind === 'ddl-preview') return this.#preview(input, this.#enabled)
    if (input?.kind === 'reject') return this.#plans.reject(input.id)

    const item = this.#plans.consume(input, getDataSource(this.credentials.dialect).capabilities.structureMaintenance)
    this.invalidate()
    const db = await this.#open()
    bindSourceResource(signal, 'maintenance', revision, () => getDataSource(this.credentials.dialect).driver.cancel(db))
    try {
      if (item.plan.kind === 'ddl') return await this.#executeDdl(db, item, progress, signal, check)
      return await this.#executeDml(db, item, check)
    } finally {
      if (this.#releaseSession) await this.#releaseSession()
      else await this.operations.close(db)
    }
  }

  async #preview(input, enabled) {
    this.#plans.assertCapacity()
    const ddl = input.kind === 'ddl-preview', creating = ddl && input.operations?.[0]?.kind === 'createTable'
    const batch = !ddl && input.operation?.kind === 'batch' ? input.operation.operations : undefined
    if (!ddl && input.operation?.kind === 'batch') {
      if (!Array.isArray(batch) || batch.length < 1 || batch.length > MAINTENANCE_BATCH_ROW_LIMIT) {
        throw new MaintenanceError(`单次批量保存需为 1–${MAINTENANCE_BATCH_ROW_LIMIT} 项。`)
      }
      if (batch.some(op => !op || typeof op !== 'object' || Array.isArray(op) || !['insert', 'update', 'delete'].includes(op.kind) || op.rows !== undefined)) {
        throw new MaintenanceError('批量保存包含无效或嵌套的记录操作。')
      }
    }
    // 批量插入在读取元数据前先卡形状与行数：CSV 单批与 DML 共用 100 行上限。
    if (!ddl && input.operation?.rows !== undefined) {
      const rows = input.operation.rows
      if (!Array.isArray(rows)) throw new MaintenanceError('批量插入的 rows 必须是字段对象数组。')
      if (rows.length < 1 || rows.length > MAINTENANCE_BATCH_ROW_LIMIT) throw new MaintenanceError(`单次批量插入需为 1–${MAINTENANCE_BATCH_ROW_LIMIT} 行。`)
    }
    if (!ddl && enabled !== true) {
      if (enabled.schema !== input.schema || enabled.table !== input.table) throw new MaintenanceError('维护目标已经变化，请重新开启维护。')
      const operations = batch || [input.operation]
      for (const operation of operations) {
        const kind = operation?.kind
        if (kind === 'insert' && !enabled.canInsert) throw new MaintenanceError(enabled.insertReason || '当前结果不允许新增。')
        if (kind === 'update' && !enabled.canUpdate) throw new MaintenanceError(enabled.updateReason || '当前结果不允许修改。')
        if (kind === 'delete' && !enabled.canDelete) throw new MaintenanceError(enabled.deleteReason || '当前结果不允许删除。')
        const allowed = new Set((kind === 'insert' ? enabled.insertColumns : enabled.updateColumns) || enabled.columns.filter(column => kind === 'insert' || column.editable).map(column => column.sourceColumn).filter(Boolean))
        const rows = Array.isArray(operation?.rows) ? operation.rows : []
        const written = new Set([...Object.keys(operation?.values || {}), ...rows.flatMap(row => Object.keys(row || {}))])
        if ([...written].some(column => !allowed.has(column))) throw new MaintenanceError('写入字段不在当前维护能力范围内。')
      }
    }
    const metadata = await this.#inspect(this.connection, input.schema, input.table, creating)
    let plan
    if (ddl) {
      await this.#dependencies(this.connection, input.schema, input.table, creating)
      const mode = await this.operations.sqlMode(this.connection)
      for (const op of input.operations || []) if (op.kind === 'addConstraint' && op.type === 'foreign') {
        const referenced = await this.#inspect(this.connection, input.schema, op.references?.table)
        const names = new Set(referenced.columns.map(c => c.name))
        if (!op.references.columns.every(c => names.has(c))) throw new MaintenanceError('外键引用字段不存在。')
      }
      plan = createDdlPlan(this.credentials.dialect, input.schema, input.table, input.operations, metadata, mode)
    } else plan = createDmlPlan(this.credentials.dialect, input.schema, input.table, input.operation, metadata)
    plan.connectionId = input.connectionId
    if(this.credentials.dialect==='oracle') {
      const {oracleValues}=await import('./data-sources/oracle/resources.mjs')
      for(const param of plan.params || [])if(param?.upload)await oracleValues.uploadFile(param.upload,param.sha256,input.connectionId)
    }
    const approval = this.#plans.add(plan, metadata)
    return { ...approval, before: ddl ? metadata : undefined, dependencies: ddl ? [] : undefined, environment: this.credentials.environment, ...plan }
  }

  async #executeDml(db, { plan, revision }, check) {
    let committed = false, commitStarted = false
    try {
      check()
      await this.operations.verifyIdentity(db, this.credentials)
      await this.operations.prepareDml(db, plan)
      const metadata = await this.#inspect(db, plan.schema, plan.table)
      if (revisionOf(metadata) !== revision) throw new MaintenanceError('表结构已经变化，请重新预览。')
      check()
      const statements = Array.isArray(plan.statements) && plan.statements.length ? plan.statements : [plan]
      const { statements: _statements, valueChecks: _valueChecks, ...base } = plan
      let affected = 0
      const executeBatch = this.operations.executeDmlBatch
      if (statements.length > 1 && typeof executeBatch === 'function') {
        check()
        const counts = await executeBatch(db, statements)
        if (!Array.isArray(counts) || counts.length !== statements.length) {
          throw new MaintenanceError('批量执行返回结果数量异常，本次已回滚；请保留草稿并刷新。')
        }
        for (let index = 0; index < statements.length; index += 1) {
          const rows = counts[index]
          assertExpectedAffectedRows(rows, statements[index].expectedRows ?? 1)
          affected += rows
        }
      } else {
        for (const statement of statements) {
          check()
          const subPlan = statement === plan ? plan : { ...base, ...statement }
          const rows = await this.operations.executeDml(db, subPlan)
          assertExpectedAffectedRows(rows, subPlan.expectedRows ?? 1)
          affected += rows
        }
      }
      assertExpectedAffectedRows(affected, plan.expectedRows ?? 1)
      check()
      commitStarted = true
      await this.operations.commit(db)
      committed = true
      this.#plans.clear()
      const count = plan.operationCount ?? statements.length
      return {
        status: 'success',
        affectedRows: affected,
        message: count > 1 ? `已提交 ${count} 项变更。` : '已提交 1 行变更。',
      }
    } catch (error) {
      let rollbackConfirmed = false
      if (!committed) {
        try {
          await this.operations.rollback(db)
          rollbackConfirmed = true
        } catch { /* retain uncertainty */ }
      }
      if (commitStarted) return { status: 'unknown', message: '提交阶段连接中断，结果未知。请刷新核验，不要直接重试。' }
      throw Object.assign(error, { effect: rollbackConfirmed ? 'none' : 'unknown', phase: 'execute' })
    }
  }

  async #executeDdl(db, { plan, revision }, progress, signal, check) {
    try {
      check()
      await this.operations.verifyIdentity(db, this.credentials)
      const steps = plan.steps.map(s => ({ ...s })), creating = steps[0].kind === 'createTable'
      await this.operations.prepareDdl(db, plan)
      const before = await this.#inspect(db, plan.schema, plan.table, creating)
      if (revisionOf(before) !== revision) throw new MaintenanceError('表结构已经变化，审批失效。')
      await this.#dependencies(db, plan.schema, plan.table, creating)
      this.#plans.clear()
      return await runDdlSteps({ steps, revision, operations: plan.operations, expectedColumns: before.columns.map(column => column.name), progress, signal,
        isUncertainDdlError: error => this.operations.isUncertainDdlError(error),
        read: table => this.operations.readDdl(db, plan.schema, table, this.#serverVersion()),
        dependencies: table => this.#dependencies(db, plan.schema, table),
        execute: sql => this.operations.executeDdl(db, sql),
        peek: table => this.operations.peekDdl(db, plan.schema, table),
      })
    } catch (error) {
      throw Object.assign(error, { effect: 'unknown', phase: 'execute' })
    }
  }
}
