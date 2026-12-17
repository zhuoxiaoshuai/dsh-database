import {trackSourceOperation} from './source-runtime.mjs'
import { authorizeSelect, authorizeStatement, splitStatements } from './query-policy.mjs'
import { canAiWrite, isConnectionReadOnly } from './shared/connection-permission.mjs'
import { QUERY_RESULT_BUDGET_BYTES } from './shared/limits.mjs'
import { classifyManualSql, sqlTextWrites } from '../shared/sql-text.ts'
import { cancelledError } from './query-pool.mjs'
import { SESSION_QUOTA, createQueryPool } from './session-manager.mjs'
import { DEFAULT_QUERY_PAGE_SIZE, DEFAULT_QUERY_ROW_LIMIT } from './shared/limits.mjs'
import { getDialect, getSqlDialect } from './dialects/registry.mjs'
import { getDataSource } from './data-sources/sql-registry.mjs'
import { oracleManualStatements } from './manual-sql.mjs'
import { stripLeadingComments } from '../shared/sql-text.ts'


export function createDatabaseQueryPool(credentials, {onUnsafe,onResource} = {}) {
  const source = getDataSource(credentials.dialect)
  const dialect = source.driver
  return createQueryPool({
    size: SESSION_QUOTA.query,
    onUnsafe, onResource, cancel:conn=>dialect.cancel(conn),
    async create() {
      return dialect.openQuery(credentials)
    },
    async prepare(db, schema, purpose) {
      // 只有 write 才准备写会话；其余（read / utility）一律只读，避免读查询落到写准备。
      if(purpose==='write')await dialect.prepareWrite(db,schema)
      else await dialect.prepareReadonly(db,schema)
    },
    async reset(db) {
      await dialect.reset(db)
    },
    async destroy(db) {
      await dialect.destroy(db)
    },
    watchConnection: dialect.watchConnection,
  })
}

async function openEphemeralSelectSession(credentials, schema) {
  const dialect = getDialect(credentials.dialect)
  const db = await dialect.openQuery(credentials, { schema })
  await dialect.prepareReadonly(db, schema)
  return db
}

// 执行计划采集：MySQL EXPLAIN [FORMAT=JSON] / Oracle EXPLAIN PLAN FOR → DBMS_XPLAN.DISPLAY
export async function executeExplain(input, credentials, signal, authorized, pool) {
  if (signal?.aborted) throw cancelledError('已取消。')
  const start = Date.now()
  const policy = authorized || await authorizeStatement(credentials.dialect, input.sql, input.schema)
  if (policy.kind !== 'explain') throw new Error('此入口仅执行 EXPLAIN。')
  const dialect = getDialect(credentials.dialect)
  let db, lease, sessionUncertain = false
  const abort = () => { try { dialect.cancel(db) } catch { /* best-effort */ } }
  if (!pool) signal?.addEventListener('abort', abort, { once: true })
  try {
    lease = pool ? await pool.acquire(input.schema,signal,'read') : undefined
    db = lease?.connection || await dialect.openQuery(credentials, { schema: input.schema, rowsAsArray: true, probe: false })
    if (signal?.aborted) throw cancelledError('执行已取消。')
    if(!lease)await dialect.prepareWrite(db, input.schema)
    const result = await dialect.executeExplain(db, policy.sql)
    return { ...result, binaryColumns: result.binaryColumns || [], truncated: false, elapsedMs: Date.now() - start, message: dialect.explainMessage }
  } catch (error) {
    sessionUncertain = error?.sessionUncertain === true
    if (signal?.aborted) throw cancelledError('已取消。')
    throw error
  } finally {
    signal?.removeEventListener('abort', abort)
    if(lease) {if(signal?.aborted || sessionUncertain)await lease.discard();else await lease.release()}else await dialect.destroy(db)
  }
}

// 执行只读 SHOW：MySQL SHOW INDEX / SHOW TABLE STATUS
export async function executeShow(input, credentials, signal, authorized, pool) {
  if (signal?.aborted) throw cancelledError('已取消。')
  const start = Date.now()
  const policy = authorized || await authorizeStatement(credentials.dialect, input.sql, input.schema)
  if (policy.kind !== 'show') throw new Error('此入口仅执行 SHOW INDEX / SHOW TABLE STATUS。')
  const dialect = getDialect(credentials.dialect)
  if (!getDataSource(credentials.dialect).capabilities.showStatement || typeof dialect.executeShow !== 'function') throw new Error('SHOW 仅支持 MySQL。')
  let db, lease, sessionUncertain = false
  const abort = () => { try { dialect.cancel(db) } catch { /* best-effort */ } }
  if (!pool) signal?.addEventListener('abort', abort, { once: true })
  try {
    lease = pool ? await pool.acquire(input.schema,signal,'read') : undefined
    db = lease?.connection || await dialect.openQuery(credentials, { schema: input.schema, rowsAsArray: true, probe: false })
    const { rows, columns, binaryColumns = [] } = await dialect.executeShow(db, policy.sql)
    const limited = rows.slice(0, DEFAULT_QUERY_ROW_LIMIT)
    return { columns, binaryColumns, rows: limited, truncated: rows.length > DEFAULT_QUERY_ROW_LIMIT, elapsedMs: Date.now() - start, message: 'SHOW 统计 · 只读会话 · 未发送 AI' }
  } catch (error) {
    sessionUncertain = error?.sessionUncertain === true
    if (signal?.aborted) throw cancelledError('已取消。')
    throw error
  } finally {
    signal?.removeEventListener('abort', abort)
    if(lease) {if(signal?.aborted || sessionUncertain)await lease.discard();else await lease.release()}else await dialect.destroy(db)
  }
}

export function blockedWriteObjectMessage(objectType) {
  const type = String(objectType || '').trim().toUpperCase()
  if (type === 'TABLE' || type === 'BASE TABLE') return
  if (type === 'SYNONYM') throw new Error('同义词不支持维护，暂不开放写入。')
  if (type.includes('VIEW')) throw new Error('视图只读，不允许通过 SQL 页写入。')
  throw new Error('无法确认写入目标为普通表。')
}

function objectTypeFromRow(row) {
  if (row == null) return ''
  if (Array.isArray(row)) return row[0]
  return row.type || row.TABLE_TYPE || row.object_type || row.OBJECT_TYPE || ''
}

export async function assertWritableTargets(dialect, targets, queryRows) {
  if (!Array.isArray(targets) || !targets.length) throw new Error('无法确认写入目标对象。')
  const seen = new Set()
  for (const target of targets) {
    const schema = target?.schema, name = target?.name
    if (typeof schema !== 'string' || !schema || typeof name !== 'string' || !name) throw new Error('无法确认写入目标对象。')
    const key = schema + '\0' + name
    if (seen.has(key)) continue
    seen.add(key)
    const statement = getDialect(dialect).sql.writableObjectStatement(schema, name)
    const rows = await queryRows(statement.sql, statement.params)
    blockedWriteObjectMessage(objectTypeFromRow(rows?.[0]))
  }
}

function appendSelectRow(rows, bytes, limit, values) {
  const size = Buffer.byteLength(JSON.stringify(values))
  if (rows.length === limit || bytes + size > QUERY_RESULT_BUDGET_BYTES - 16384) return { rows, bytes, truncated: true }
  rows.push(values)
  return { rows, bytes: bytes + size, truncated: false }
}

// Each query owns an independent, read-only session; closing it cannot commit pending maintenance.
export async function executeSelect(input, credentials, signal, extras = {}) {
  if (signal?.aborted) throw cancelledError('读取已取消。')
  const start = Date.now(), requested = Number(input.limit ?? DEFAULT_QUERY_ROW_LIMIT)
  if (!Number.isInteger(requested) || requested < 1) throw new Error('查询行数必须为正整数。')
  // 超出服务端上限时按行截断正常返回，不把可读的查询变成错误；truncated 由 appendSelectRow 标记。
  const limit = Math.min(requested, DEFAULT_QUERY_ROW_LIMIT)
  const authorizeAt = Date.now()
  const authorized = extras.authorized || await authorizeSelect(credentials.dialect, input.sql, input.schema)
  const authorizeMs = extras.authorized ? 0 : Date.now() - authorizeAt
  if (authorized.kind !== 'select') throw new Error('只允许单条 SELECT。')
  const params = input.params ?? []
  if (!Array.isArray(params) || params.length > 8 || params.some(v => typeof v === 'string' ? v.length > 4096 : !extras.typedParams || !v || typeof v!=='object' || Buffer.byteLength(JSON.stringify(v))>8192)) throw new Error('查询参数无效。')
  let db, retained = false, truncated = false
  const dialect = getDialect(credentials.dialect)
  const recovery = getDataSource(credentials.dialect).recovery
  const timings = { authorizeMs, acquireMs: 0, sessionMs: 0, executeMs: 0 }
  const abort = () => {
    try {
      dialect.cancel(db)
    } catch { /* best-effort cancel of this session only */ }
  }
  if (!extras.pool) signal?.addEventListener('abort', abort, { once: true })
  const fetchRows = async () => dialect.runSelect(db, authorized.sql, params, limit, appendSelectRow, {connectionId:input._retainValues===false?undefined:input.connectionId,signal,projectedTypes:extras.projectedTypes})
  try {
    if (!extras.pool) {
      const acquireAt = Date.now()
      db = await openEphemeralSelectSession(credentials, input.schema)
      timings.sessionMs = Date.now() - acquireAt
      const executeAt = Date.now()
      const fetched = await fetchRows()
      timings.executeMs = Date.now() - executeAt
      truncated = fetched.truncated
      if (signal?.aborted) {await fetched.releaseValues?.();throw cancelledError('读取已取消。')}
      if(fetched.retainSession){fetched.retainSession({discard:()=>dialect.destroy(db)});retained=true}
      signal?.removeEventListener('abort', abort)
      return { ...fetched, binaryColumns: fetched.binaryColumns || [], truncated, elapsedMs: Date.now() - start, message: `${truncated ? '已到结果上限 · ' : ''}人工原值 · 只读会话 · 未发送 AI`, timings }
    }
    {
      const acquireAt = Date.now()
      const leased = await extras.pool.acquire(input.schema, signal)
      db = leased.connection
      timings.acquireMs += Date.now() - acquireAt
      try {
        const executeAt = Date.now()
        const fetched = await fetchRows()
        timings.executeMs += Date.now() - executeAt
        truncated = fetched.truncated
        if (signal?.aborted) {await fetched.releaseValues?.();throw cancelledError('读取已取消。')}
        signal?.removeEventListener('abort', abort)
        if (fetched.retainSession) { leased.detachRequest?.(); fetched.retainSession(leased) }
        else if (truncated) await leased.discard()
        else await leased.release()
        return { ...fetched, binaryColumns: fetched.binaryColumns || [], truncated, elapsedMs: Date.now() - start, message: `${truncated ? '已到结果上限 · ' : ''}人工原值 · 只读会话 · 未发送 AI`, timings }
      } catch (error) {
        // 只有会话不可继续用时才丢弃：连接断开、语句超时，或本地预算提前终止导致协议状态不确定。
        // 语句超时不等于连接丢失，这里只影响这条租约，不上报连接降级。
        if (error?.sessionUncertain || recovery.isFatalQuery(error, { aborted: signal?.aborted, truncated, cancelled: error?.cancelled }) || recovery.discardOnTimeout?.(error)) await leased.discard()
        else await leased.release()
        throw error
      }
    }
  } finally {
    signal?.removeEventListener('abort', abort)
    if (!extras.pool && db && !retained) {
      await dialect.destroy(db)
    }
  }
}

// Human SQL follows account permissions in all environments; AI writes remain SIT-only.
export async function executeDml(input, credentials, signal, authorized, pool) {
  const readOnly = credentials.readOnly === true
  if (!canAiWrite(credentials.environment, readOnly)) throw Object.assign(new Error(readOnly ? '只读连接不能提交写入。' : '只读权限连接不能提交写入。'),
    { code: 'POLICY_DENIED', effect: 'none', phase: 'check', sent: false })
  const dialect = getDialect(credentials.dialect)
  if (signal?.aborted) throw cancelledError('执行已取消。')
  const start = Date.now()
  const policy = authorized || await authorizeStatement(credentials.dialect, input.sql, input.schema)
  if (signal?.aborted) throw cancelledError('执行已取消。')
  if (policy.kind !== 'write') throw new Error('此入口仅执行 INSERT/UPDATE/DELETE。')
  let db, lease, writeStarted = false, writeConfirmed=false
  const abort = () => { try { dialect.cancel(db) } catch { /* outcome requires a receipt */ } }
  if (!pool) signal?.addEventListener('abort', abort, { once: true })
  try {
    lease = pool ? await pool.acquire(input.schema,signal,'write') : undefined
    db = lease?.connection || await dialect.openQuery(credentials, { schema: input.schema, rowsAsArray: false, probe: false })
    if (signal?.aborted) throw cancelledError('执行已取消。')
    if(!lease)await dialect.prepareWrite(db, input.schema)
    if (signal?.aborted) throw cancelledError('执行已取消。')
    if (policy.targets?.length) await dialect.verifyWritableTargets(db, policy.targets, assertWritableTargets)
    if (signal?.aborted) throw cancelledError('执行已取消。')
    writeStarted = true
    const affected = await dialect.executeWrite(db, policy.sql)
    writeConfirmed=true
    return { columns: [], binaryColumns: [], rows: [], truncated: false, affectedRows: affected, elapsedMs: Date.now() - start, message: `已提交 · 影响 ${affected} 行 · 人工直接提交 · 未发送 AI` }
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('数据库实例或账号')) throw Object.assign(error, { effect: 'none', phase: 'check' })
    if (error instanceof Error && /视图只读|同义词不支持|无法确认写入目标/.test(error.message)) throw Object.assign(error, { effect: 'none', phase: 'check' })
    const effect = writeStarted ? error?.effect || 'unknown' : 'none'
    const native = error instanceof Error ? error.message.trim() : ''
    const note = '写入结果未知，请核验数据库实际状态，不要直接重试。'
    const failure = effect === 'unknown' ? new Error(native && native !== note ? `${native} ${note}` : note) : error
    throw Object.assign(failure, { effect, phase: writeStarted ? 'execute' : 'check', category: error?.category || (writeStarted ? 'transport-or-interruption' : 'validation'), databaseCode: error?.databaseCode, cancelled: !!signal?.aborted })
  } finally {
    signal?.removeEventListener('abort', abort)
    const cleanup=lease?(signal?.aborted?lease.discard():lease.release()):dialect.destroy(db)
    if(writeConfirmed)void trackSourceOperation(signal,cleanup,lease?.resourceId,true).catch(()=>{})
    else await cleanup
  }
}

// SQL 页统一入口：按授权分类分流查询 / 写入 / 执行计划 / SHOW 统计。
export async function executeSql(input, credentials, signal, pool, trustedAuthorization, progress) {
  if (input.lane === 'manual') return executeManualSql(input, credentials, signal, progress)
  const start = Date.now()
  const parts = splitStatements(input.sql, credentials.dialect)
  if (parts.length > 1) {
    const policies = await Promise.all(parts.map(part => authorizeStatement(credentials.dialect, part, input.schema)))
    const batch = []
    const steps = parts.map((sql, index) => ({ index, sql, status: 'not-run' }))
    let affectedRows = 0
    for (const [index, part] of parts.entries()) {
      let one
      steps[index] = { index, sql: part, status: 'unknown' }
      progress?.({ steps, batch: batch.slice(0, 8).map(item => ({ ...item, rows: item.rows.slice(0, 20) })) })
      try {
        one = await executeSql({ ...input, sql: part }, credentials, signal, pool, policies[index])
      } catch (error) {
        steps[index] = { index, sql: part, status: error?.effect === 'unknown' ? 'unknown' : 'failed', message: error.message }
        throw Object.assign(error, { steps, batch })
      }
      steps[index] = { index, sql: part, status: 'succeeded', affectedRows: one.affectedRows }
      const { batch: _nested, timings: _timings, ...set } = one
      batch.push({ ...set, sql: part, stepIndex: index })
      progress?.({ steps, batch: batch.slice(0, 8).map(item => ({ ...item, rows: item.rows.slice(0, 20) })) })
      affectedRows += Number(one?.affectedRows || 0)
    }
    const last = batch.at(-1)
    return {
      ...last,
      sql: input.sql,
      affectedRows,
      elapsedMs: Date.now() - start,
      timings: { authorizeMs: 0 },
      message: `已执行 ${batch.length} 条 · ${last?.message || ''}`,
      batch,
      steps,
    }
  }
  const authorized = trustedAuthorization || await authorizeStatement(credentials.dialect, input.sql, input.schema)
  const authorizeMs = trustedAuthorization ? 0 : Date.now() - start
  let result
  // 人工执行已在函数入口分流到 executeManualSql，这里只会是 query 通道。
  if (authorized.kind === 'write') result = await executeDml({ ...input, lane: 'query' }, credentials, signal, authorized, pool)
  else if (authorized.kind === 'explain') result = await executeExplain(input, credentials, signal, authorized, pool)
  else if (authorized.kind === 'show') result = await executeShow(input, credentials, signal, authorized, pool)
  else result = await executeSelect(input, credentials, signal, { authorized, pool })
  return { ...result, elapsedMs: Date.now() - start, timings: { authorizeMs, ...(result.timings || {}) } }
}

/**
 * 窄口径自动分页：只认「单表、无任何附加子句的 select *」——它等价于对象页浏览。
 * 其余人工 SQL 一律逐字执行，靠流式字节预算截断兜底。
 */
const MANUAL_PAGE_SHAPE = /^\s*select\s+\*\s+from\s+(?:`[^`]+`|[A-Za-z_$][\w$]*)(?:\s*\.\s*(?:`[^`]+`|[A-Za-z_$][\w$]*))?\s*$/i
export function manualPageStatement(sql, page, dialect) {
  const trimmed = String(sql ?? '').trim().replace(/;\s*$/, '')
  if (!MANUAL_PAGE_SHAPE.test(trimmed)) return undefined
  const source = getSqlDialect(dialect)
  const limitClause = source?.limitClause
  if (typeof limitClause !== 'function') return undefined
  // 该形状不含任何子句，因此没有排序；SQL Server 等 OFFSET/FETCH 方言必须自带 ORDER BY。
  const orderTail = source.pageClauseNeedsOrder === true ? ' ORDER BY (SELECT NULL)' : ''
  // 多取一行用于判断「还有下一页」，返回前再裁掉。
  return `${trimmed}${orderTail} ${limitClause(DEFAULT_QUERY_PAGE_SIZE + 1, page * DEFAULT_QUERY_PAGE_SIZE)}`
}

// Human SQL is sent to the driver verbatim. The database owns syntax and permissions.
/** 人工脚本里只要有一条非只读语句，收尾就必须提交；纯只读批次的收尾失败不能改写执行结果。 */
export function batchNeedsCommit(statements) {
  return statements.some(sql => !['select', 'show', 'explain'].includes(classifyManualSql(sql)))
}

export async function executeManualSql(input, credentials, signal, progress) {
  if (typeof input.sql !== 'string' || !input.sql.trim()) throw new Error('请输入 SQL。')
  if (signal?.aborted) throw cancelledError('执行已取消。')
  // 只读锁：只有明确只读形态才放行，其余一律在打开连接前拒绝，避免任何语句被下发。
  if (isConnectionReadOnly(credentials) && sqlTextWrites(input.sql, credentials.dialect)) throw Object.assign(new Error('该连接已开启只读锁，不能提交写入。'),
    { code: 'POLICY_DENIED', effect: 'none', phase: 'check', sent: false })
  const start = Date.now(), driver = getDialect(credentials.dialect)
  let db, dispatched = false, retained = false, currentIndex = -1, steps
  const completed = []
  const publishProgress = () => progress?.({ steps, batch: completed.slice(0, 8).map(item => ({ ...item, rows: (item.rows || []).slice(0, 20) })) })
  const abort = () => { try { void (driver.cancelManual || driver.cancel)(db)?.catch?.(() => {}) } catch {} }
  signal?.addEventListener('abort', abort, { once: true })
  try {
    db = await driver.openQuery(credentials, { schema: input.schema, manual: true })
    if (signal?.aborted) throw cancelledError('执行已取消。')
    await driver.prepareManual(db, input.schema)
    if (signal?.aborted) throw cancelledError('执行已取消。')
    // 方言可声明自己的脚本拆分：SQLite 的触发器体不能被体内的 `;` 切开。
    const statements = typeof driver.sql?.splitScript === 'function'
      ? await driver.sql.splitScript(input.sql)
      : credentials.dialect === 'mysql' ? [input.sql] : await oracleManualStatements(input.sql)
    steps = statements.map((sql, index) => ({ index, sql, status: 'not-run' }))
    const page = Number.isInteger(input.page) && input.page >= 0 && input.page <= 10_000 ? input.page : 0
    if (credentials.dialect === 'oracle' && statements.length === 1 && /^EXPLAIN\s+PLAN\s+FOR\b/i.test(stripLeadingComments(statements[0]))) {
      dispatched = true
      const result = await driver.executeExplain(db, statements[0])
      return { ...result, truncated: false, elapsedMs: Date.now() - start, message: driver.explainMessage }
    }
    for (const [index, sql] of statements.entries()) {
      if (signal?.aborted) throw cancelledError('执行已取消。')
      currentIndex = index
      dispatched = true
      steps[index] = { index, sql, status: 'unknown' }
      publishProgress()
      if (signal?.aborted) throw cancelledError('执行已取消。')
      // 只有单条语句才分页；多语句仍按原顺序逐条执行。
      const paged = statements.length === 1 ? manualPageStatement(sql, page, credentials.dialect) : undefined
      const result = await driver.executeManual(db, paged ?? sql, input.params ?? [], {
        connectionId: input._retainValues === false ? undefined : input.connectionId, signal,
      })
      completed.push(Object.assign(result, { sql, elapsedMs: Date.now() - start, ...(paged ? { paged: true, page } : {}) }))
      steps[index] = { index, sql, status: 'succeeded', affectedRows: result.affectedRows }
      publishProgress()
    }
    if (signal?.aborted) throw cancelledError('执行已取消。')
    // Keep the normal save-on-success behavior while allowing SQL transaction control within the script.
    // 提交方式交给方言：pg 的 Client 没有 commit()，回调式 mysql2 的 commit() 返回 Query 而非 Promise。
    // 只读批次的收尾失败不影响已返回的数据，不能把它改写成「结果未知」（否则一条 SQL 会变成两个结果）。
    if (completed.length && credentials.dialect !== 'mysql') {
      try {
        if (driver.commit) await driver.commit(db)
        else if (typeof db.commit === 'function') await db.commit()
      } catch (error) {
        if (batchNeedsCommit(statements)) throw error
      }
    }
    const resources = completed.filter(result => result.retainSession)
    let remaining = resources.length
    for (const resource of resources) resource.retainSession({ discard: async () => { if (--remaining === 0) await driver.destroy(db) } })
    retained = resources.length > 0
    const result = completed.at(-1) || { columns: [], rows: [] }
    // 自动分页时多取了一行用于判断是否还有下一页，返回前裁掉并把「仍有更多」标记为 truncated。
    const paged = result.paged === true
    let rows = result.rows
    let truncated = result.truncated === true
    if (paged && rows.length > DEFAULT_QUERY_PAGE_SIZE) { rows = rows.slice(0, DEFAULT_QUERY_PAGE_SIZE); truncated = true }
    return { ...result, rows, binaryColumns: result.binaryColumns || [], truncated, elapsedMs: Date.now() - start,
      ...(completed.length > 1 ? { batch: completed, steps } : {}),
      message: paged
        ? `第 ${(result.page || 0) + 1} 页 · 每页 ${DEFAULT_QUERY_PAGE_SIZE} 行 · 顺序由数据库决定，建议加 ORDER BY`
        : result.affectedRows === undefined
          ? `${truncated ? '已到结果上限 · ' : ''}执行完成 · ${rows.length} 行`
          : `执行完成 · 影响 ${result.affectedRows} 行` }
  } catch (error) {
    await Promise.allSettled(completed.map(result => result.releaseValues?.()))
    if (steps && currentIndex >= 0 && steps[currentIndex].status === 'unknown') {
      steps[currentIndex] = { ...steps[currentIndex], status: error?.effect === 'none' ? 'failed' : 'unknown', message: error?.message }
      publishProgress()
    }
    // A later rejection says nothing about earlier statements, which may already have committed.
    // statementsComplete：请求里的语句全部成功且都是只读（无 affectedRows），失败只发生在收尾阶段，
    // 客户端不应再补「剩余结果」；写语句的提交失败仍要保留未知语义。
    const readOnlyBatch = completed.every(result => result.affectedRows === undefined)
    throw Object.assign(error, { effect: completed.length ? 'unknown' : error.effect || (dispatched ? 'unknown' : 'none'), phase: dispatched ? 'execute' : 'check', cancelled: !!signal?.aborted,
      ...(steps ? { steps } : {}), ...(steps && readOnlyBatch && steps.every(step => step.status === 'succeeded') ? { statementsComplete: true } : {}),
      ...(completed.length ? { batch: completed } : {}) })
  } finally {
    signal?.removeEventListener('abort', abort)
    if (!retained) await driver.destroy(db)
  }
}
