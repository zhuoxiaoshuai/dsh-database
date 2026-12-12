import { bindSourceResource } from './source-runtime.mjs'
import { randomUUID, createHash } from 'node:crypto'
import { createDmlPlan } from './dml-plan.mjs'
import { createDdlPlan } from './ddl-plan.mjs'
import { environmentLabel, canManualWrite, normalizeEnvironment, isConnectionReadOnly } from './shared/connection-permission.mjs'
import { getDataSource } from './data-sources/sql-registry.mjs'
import { MaintenanceError } from './data-sources/maintenance-error.mjs'
import { analyzeQueryMaintenance, finalizeMaintenanceCapability } from './maintenance-capability.mjs'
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
const revisionOf = metadata => createHash('sha256').update(JSON.stringify({ columns: metadata.columns, indexes: metadata.indexes, constraints: metadata.constraints, typeContext: metadata.typeContext })).digest('hex')
export { MaintenanceError }
export function assertExpectedAffectedRows(affected, expectedRows) {
  if (!Number.isInteger(affected) || affected > 100) throw new MaintenanceError('影响超过 100 行，已回滚。')
  if (affected !== expectedRows) throw new MaintenanceError(`实际影响 ${affected} 行，与预期 ${expectedRows} 行不一致，本次已回滚；请保留草稿并刷新。`)
}

export class Maintenance {
  #enabled
  #pending = new Map()
  #capabilities = new Map()
  #policyRevision
  #checks = new Map()
  invalidate(){this.#checks.clear()}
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
  #purgePending() {
    for (const [id, item] of this.#pending) if (item.expiresAt < Date.now()) this.#pending.delete(id)
  }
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
    const capabilities = this.#capabilities
    if (capabilities.size >= 16) capabilities.clear()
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
    const capability = finalizeMaintenanceCapability({
      source, schema, table, dialect: this.credentials.dialect, metadata, shape, privileges,
    })
    if (capability.canEnable) capabilities.set(capability.id, capability)
    return capability
  }
  async #dependencies(db, schema, table, creating = false) {
    return this.operations.dependencies(db, schema, table, creating)
  }
  async request(input, progress = () => {}, signal, policy) {
    const check = () => {if(signal?.aborted)throw Object.assign(new MaintenanceError('维护已取消，后续操作未发送。'),{cancelled:true,effect:'none',phase:'check'})}
    check()
    const revision=policy?.configRevision || 1
    if(this.#policyRevision!==revision){this.#enabled=undefined;this.#pending.clear();this.#capabilities.clear();this.#policyRevision=revision}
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
    this.#purgePending()
    const pending = this.#pending
    if (input?.kind === 'capability') {
      const key=JSON.stringify([revision,input.source,input.schema,input.table,input.sql,input.resultColumns,input.structureRevision])
      const existing=this.#checks.get(key);if(existing&&Date.now()-existing.time<60000)return existing.value
      const value=this.#capability(input);this.#checks.set(key,{time:Date.now(),value})
      if(this.#checks.size>32)this.#checks.delete(this.#checks.keys().next().value)
      try{return await value}catch(error){this.#checks.delete(key);throw error}
    }
    if (input?.kind === 'enable') {
      pending.clear()
      if (input.enabled !== true) {
        this.#enabled=undefined
        this.#capabilities.clear()
        return { enabled: false }
      }
      const capability = input.capabilityId ? this.#capabilities.get(input.capabilityId) : undefined
      if (input.capabilityId && !capability?.canEnable) throw new MaintenanceError('维护能力已失效，请重新检查。')
      this.#enabled = capability || true
      return { enabled: true }
    }
    const enabled = this.#enabled
    if (!enabled) throw new MaintenanceError('请先人工开启此连接的维护模式。')
    if (input?.kind === 'preview' || input?.kind === 'ddl-preview') {
      if (pending.size >= 16) throw new MaintenanceError('待审批操作过多，请先处理已有请求。')
      const ddl = input.kind === 'ddl-preview', creating = ddl && input.operations?.[0]?.kind === 'createTable'
      // 批量插入在读取元数据前先卡形状与行数：CSV 单批与 DML 共用 100 行上限。
      if (!ddl && input.operation?.rows !== undefined) {
        const rows = input.operation.rows
        if (!Array.isArray(rows)) throw new MaintenanceError('批量插入的 rows 必须是字段对象数组。')
        if (rows.length < 1 || rows.length > 100) throw new MaintenanceError('单次批量插入需为 1–100 行。')
      }
      if (!ddl && enabled !== true) {
        const operation = input.operation?.kind
        if (enabled.schema !== input.schema || enabled.table !== input.table) throw new MaintenanceError('维护目标已经变化，请重新开启维护。')
        if (operation === 'insert' && !enabled.canInsert) throw new MaintenanceError(enabled.insertReason || '当前结果不允许新增。')
        if (operation === 'update' && !enabled.canUpdate) throw new MaintenanceError(enabled.updateReason || '当前结果不允许修改。')
        if (operation === 'delete' && !enabled.canDelete) throw new MaintenanceError(enabled.deleteReason || '当前结果不允许删除。')
        const allowed = new Set((operation==='insert'?enabled.insertColumns:enabled.updateColumns) || enabled.columns.filter(column=>operation==='insert' || column.editable).map(column=>column.sourceColumn).filter(Boolean))
        const rows = Array.isArray(input.operation?.rows) ? input.operation.rows : []
        const written = new Set([...Object.keys(input.operation?.values || {}), ...rows.flatMap(row => Object.keys(row || {}))])
        if ([...written].some(column => !allowed.has(column))) throw new MaintenanceError('写入字段不在当前维护能力范围内。')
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
      const id = randomUUID(), expiresAt = Date.now() + 300000, revision = revisionOf(metadata)
      pending.set(id, { plan, revision, expiresAt })
      return { id, expiresAt, revision, before: ddl ? metadata : undefined, dependencies: ddl ? [] : undefined, environment: this.credentials.environment, ...plan }
    }
    if (input?.kind === 'reject') { pending.delete(input.id); return { rejected: true } }
    if (input?.kind !== 'execute' || input.confirmed !== true) throw new MaintenanceError('需要人工审阅并确认此操作。')
    const item = pending.get(input.id)
    if (!item || item.expiresAt <= Date.now()) throw new MaintenanceError('审批已失效或已经消费，请重新预览。')
    if (item.plan.kind === 'ddl' && getDataSource(this.credentials.dialect).capabilities.structureMaintenance === false) throw new MaintenanceError('此数据源不支持结构维护。')
    if (item.plan.kind === 'ddl' && item.plan.destructive && input.targetName !== item.plan.table) throw new MaintenanceError('请输入完整目标表名确认破坏性操作。')
    this.invalidate()
    pending.delete(input.id)
    const plan = item.plan, db = await this.#open()
    bindSourceResource(signal,'maintenance',revision,()=>getDataSource(this.credentials.dialect).driver.cancel(db))
    let committed = false, commitStarted = false
    try {
      check()
      await this.operations.verifyIdentity(db, this.credentials)
      if (plan.kind === 'ddl') return await this.#executeDdl(db, plan, item.revision, progress, pending, signal)
      await this.operations.prepareDml(db, plan)
      const metadata = await this.#inspect(db, plan.schema, plan.table)
      if (revisionOf(metadata) !== item.revision) throw new MaintenanceError('表结构已经变化，请重新预览。')
      check()
      const affected = await this.operations.executeDml(db, plan)
      assertExpectedAffectedRows(affected, plan.expectedRows)
      check()
      commitStarted = true; await this.operations.commit(db); committed = true
      pending.clear()
      return { status: 'success', affectedRows: affected, message: '已提交 1 行变更。' }
    } catch (error) {
      let rollbackConfirmed = false
      if (plan.kind !== 'ddl' && !committed) { try { await this.operations.rollback(db); rollbackConfirmed = true } catch { /* retain uncertainty */ } }
      if (commitStarted) return { status: 'unknown', message: '提交阶段连接中断，结果未知。请刷新核验，不要直接重试。' }
      throw Object.assign(error, { effect: rollbackConfirmed ? 'none' : 'unknown', phase: commitStarted ? 'commit' : 'execute' })
    } finally {
      if (this.#releaseSession) await this.#releaseSession()
      else await this.operations.close(db)
    }
  }
  async #executeDdl(db, plan, revision, progress, pending, signal) {
    const steps = plan.steps.map(s => ({ ...s })), creating = steps[0].kind === 'createTable'
    await this.operations.prepareDdl(db, plan)
    const before = await this.#inspect(db, plan.schema, plan.table, creating)
    if (revisionOf(before) !== revision) throw new MaintenanceError('表结构已经变化，审批失效。')
    await this.#dependencies(db, plan.schema, plan.table, creating)
    pending.clear()
    return runDdlSteps({ steps, revision, operations: plan.operations, expectedColumns: before.columns.map(column => column.name), progress, signal,
      isUncertainDdlError: error => this.operations.isUncertainDdlError(error),
      read: table => this.operations.readDdl(db, plan.schema, table, this.#serverVersion()),
      dependencies: table => this.#dependencies(db, plan.schema, table),
      execute: sql => this.operations.executeDdl(db, sql),
      peek: table => this.operations.peekDdl(db, plan.schema, table),
    })
  }
}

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
