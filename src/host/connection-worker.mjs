import { createSourceRuntime, sourceAdapter, bindSourceResource, markSourceUnsafe, METADATA_BUDGET_MS } from './source-runtime.mjs'
import { connectionFailure } from './connection-failure.mjs'
// Profile worker: credentials stay here. SessionManager owns Catalog / Query / Maintenance sessions.
import { parentPort } from './data-sources/oracle/runtime-port.mjs'
import { oracleValues } from './data-sources/oracle/resources.mjs'
import { catalog, tableStats } from './catalog.mjs'
import { executeSqlDump } from './dump.mjs'
import { executeSql, executeSelect, createDatabaseQueryPool } from './query.mjs'
import { annotateSqlResult } from './sql-result-source.mjs'
import { hostTimeoutMessage } from './request-timeouts.mjs'
import { buildBrowse, buildFilteredBrowse } from './browse.mjs'
import { Maintenance, MaintenanceError } from './maintenance.mjs'
import { nativeErrorText } from './connect-error.mjs'
import { cancelledError, createSessionManager } from './session-manager.mjs'
import { getSqlDataSource } from './data-sources/sql-registry.mjs'

const FALLBACK_REQUEST_ERROR = '操作未完成：对象不可访问、请求超限或数据库版本不支持。请刷新后重试。'
const PUBLIC_ERROR_CODES = new Set([
  'connection_offline', 'connection_stale', 'connection_closed', 'session_invalid',
  'connection_busy', 'connection_timeout', 'request_cancelled',
])
const publicRequestError = error => {
  const message = error instanceof MaintenanceError
    ? nativeErrorText(error.message) || FALLBACK_REQUEST_ERROR
    : nativeErrorText(error, FALLBACK_REQUEST_ERROR)
  const code = PUBLIC_ERROR_CODES.has(error?.code)
    ? error.code
    : error?.cancelled ? 'request_cancelled' : undefined
  return { message, code }
}

/** 表统计走查询池：不占用 catalog 的 exclusive 通道，也便于生成级取消。 */
async function executeTableStats(input, dialect, signal, pool) {
  if (signal?.aborted) throw cancelledError()
  const lease = await pool.acquire(input.schema, signal, 'read')
  try {
    return await tableStats(lease.connection, dialect, input, signal)
  } finally {
    if (signal?.aborted) await lease.discard()
    else await lease.release()
  }
}

function trustedAuthorization(value, sql) {
  if (!value || typeof value !== 'object') return undefined
  if (!['select', 'write', 'explain', 'show'].includes(value.kind)) return undefined
  if (typeof value.sql !== 'string' || value.sql !== sql) return undefined
  if (!Array.isArray(value.tables) || value.tables.some(item => typeof item !== 'string')) return undefined
  if (value.targets !== undefined && (!Array.isArray(value.targets) || value.targets.some(target =>
    !target || typeof target !== 'object' || typeof target.schema !== 'string' || typeof target.name !== 'string'))) return undefined
  return {
    kind: value.kind,
    sql: value.sql,
    tables: value.tables,
    ...(value.targets ? { targets: value.targets } : {}),
  }
}

parentPort.once('message', async ({ input, testOnly }) => {
  const started = Date.now()
  const credentials = { ...input }
  try {
    if(input.dialect === 'oracle' && input.oracleDriverMode === 'thick') {
      const oracle=(await import('oracledb')).default
      if(!process.send) throw new Error('Thick 模式必须在独立执行进程初始化。')
      if(process.arch !== 'x64') throw new Error('Thick 模式需要 64 位运行时与 Oracle Client。')
      oracle.initOracleClient({libDir:input.oracleClientPath})
    }
    const source = getSqlDataSource(input.dialect)
    source.connection.validateTarget(input.database, input.oracleMode)
    const dialect = source.driver
    if (testOnly) {
      const conn = await dialect.openCatalog(input)
      try {
        const probed = await dialect.probe(conn, input, { identity: false, temporal: false })
        input.password = ''
        parentPort.postMessage({
          ok: true,
          ready: true,
          result: { version: probed.version, database: probed.database, databases: [], elapsedMs: Date.now() - started },
        })
      } finally {
        await dialect.destroy(conn)
      }
      return
    }

    let requestRuntime
    const sessions = createSessionManager({
      dialect: credentials.dialect,
      recovery: source.recovery,
      createCatalog: () => dialect.openCatalog(credentials),
      createMaintenance: () => dialect.openMaintenance(credentials),
      destroy: conn => dialect.destroy(conn),
      cancel: conn => dialect.cancel(conn),
      probe: async conn => {
        const probed = await dialect.probe(conn, credentials)
        return probed
      },
      createQueryPool: () => createDatabaseQueryPool(credentials, {onResource:(...args)=>requestRuntime?.report(...args),onUnsafe:(_error,signal,timedOut)=>{if(!markSourceUnsafe(signal)||timedOut)parentPort.postMessage({closed:true,health:'closed',category:'network',reason:'query-resource-cleanup-failed'})}}),
      onUnsafe:()=>parentPort.postMessage({closed:true,health:'closed',category:'network',reason:'session-cleanup-failed'}),
      onResource: (id, state, error, epoch) => requestRuntime?.report(id, state, error, epoch),
      watchConnection: dialect.watchConnection,
    })

    let catalogActive = false
    const catalogWaiters = []
    const exclusive = (work, signal) => new Promise((resolve, reject) => {
      if (signal.aborted) { reject(cancelledError()); return }
      const abort = () => {
        const index = catalogWaiters.indexOf(run)
        if (index < 0) return
        catalogWaiters.splice(index, 1)
        reject(cancelledError())
      }
      const run = () => {
        signal.removeEventListener('abort', abort)
        catalogActive = true
        Promise.resolve().then(() => {
          if (signal.aborted) throw cancelledError()
          return work()
        }).then(resolve, reject).finally(() => {
          catalogActive = false
          catalogWaiters.shift()?.()
        })
      }
      if (catalogActive) {
        catalogWaiters.push(run)
        signal.addEventListener('abort', abort, {once:true})
      } else run()
    })
    const maintenance = new Maintenance(
      () => sessions.catalogConnection(),
      credentials,
      () => sessions.acquireMaintenance(),
      () => sessions.releaseMaintenance(true),
      () => sessions.version,
    )
    const execute = async (message, { controller, policy }) => {
      const inCatalog = fn => exclusive(fn, controller.signal)
      const run = async () => {
        if (!['catalog', 'table-stats', 'query', 'browse', 'maintenance', 'manual-query', 'sql-dump', 'oracle-value', 'reconnect', 'revive'].includes(message.action)) throw new Error('此操作尚未开放。')
        if (controller.signal.aborted) throw cancelledError()
        const executionCredentials={...credentials,environment:policy?.environment || credentials.environment,readOnly:policy?.readOnly === true || credentials.readOnly === true}
        let result
        if (message.action === 'oracle-value') {
          if(input.dialect!=='oracle')throw new Error('大字段接口仅支持 Oracle。')
          result=await (String(message.input.operation).startsWith('upload-')?inCatalog(()=>oracleValues.request(message.input,controller.signal)):oracleValues.request(message.input,controller.signal))
        } else if (message.action === 'reconnect') {
          await oracleValues.reset()
          result = await inCatalog(async () => {
            const probed = await sessions.reconnect()
            credentials.identity = probed.identity
            return { version: probed.version, database: probed.database, elapsedMs: Date.now() - started, health: sessions.health }
          })
        } else if (message.action === 'revive') {
          result = await inCatalog(async () => {
            const selected=message.input?.resources
            const repairs=[]
            if(!selected?.length || selected.includes('catalog'))repairs.push(sessions.recoverCatalog())
            if(!selected?.length || selected.includes('query'))repairs.push(sessions.recoverQueryPool())
            const settled=await Promise.allSettled(repairs)
            const failure=settled.find(item=>item.status==='rejected');if(failure)throw failure.reason
            credentials.identity = sessions.identity
            return { version: sessions.version, database: sessions.database, elapsedMs: Date.now() - started, health: sessions.health }
          })
        } else if (message.action === 'maintenance') {
          const work=()=>maintenance.request(message.input,progress=>parentPort.postMessage({requestId:message.requestId,progress}),controller.signal,policy)
          result=await inCatalog(()=>message.input?.kind==='execute'?work():sessions.withCatalog(conn=>{bindSourceResource(controller.signal,'catalog',sessions.stats().catalogId);return work()},controller.signal))
        } else if (message.action === 'table-stats') {
          // 统计走 SHOW TABLE STATUS 主路径；探测不可用时才按需回退字典（回退有独立预算与熔断）。
          result = await executeTableStats(message.input, input.dialect, controller.signal, sessions.queryPool())
        } else if (message.action === 'catalog') {
          if(message.input?.refresh)maintenance.invalidate()
          // 取表语句由 catalog 内的能力探测决定（SHOW 主路径，字典只做缺项回退）。
          result = await inCatalog(() => sessions.withCatalog(conn => {bindSourceResource(controller.signal,'catalog',sessions.stats().catalogId);return catalog(conn, input.dialect, message.input, controller.signal)}, controller.signal))
        } else if (message.action === 'sql-dump') {
          result = await executeSqlDump(message.input, executionCredentials, controller.signal, sessions.queryPool(), fn => sessions.withCatalog(fn, controller.signal), catalog)
        } else if (message.action === 'query' || message.action === 'manual-query') {
          const { lane: _ignored, ...rest } = message.input || {}
          const authorized = trustedAuthorization(message.authorized, rest.sql)
          result = await executeSql({ ...rest, _retainValues:message.retainValues!==false, lane: message.lane === 'manual' || message.action === 'manual-query' ? 'manual' : 'query' }, executionCredentials, controller.signal, sessions.queryPool(), authorized, sqlProgress => parentPort.postMessage({ requestId: message.requestId, sqlProgress }))
          await annotateSqlResult(result, input.dialect, rest.schema, rest.sql).catch(() => {})
        } else if (message.action === 'browse' && Object.hasOwn(message.input, 'filterSql')) {
          const plan = await buildFilteredBrowse(input.dialect, message.input)
          result = { ...await executeSelect({...plan, connectionId:message.input.connectionId, _retainValues:message.retainValues!==false}, executionCredentials, controller.signal, {pool:sessions.queryPool(), authorized:{kind:'select',sql:plan.sql}}), generatedSql:plan.sql, warning:plan.warning }
        } else {
          const metadata = await inCatalog(() => sessions.withCatalog(conn => {bindSourceResource(controller.signal,'catalog',sessions.stats().catalogId);return catalog(conn, input.dialect, { kind: 'browse', schema: message.input.schema, table: message.input.table }, controller.signal)}, controller.signal))
          const plan = {...buildBrowse(input.dialect, message.input, metadata),connectionId:message.input.connectionId,_retainValues:message.retainValues!==false}
          result = { ...await executeSelect(plan, executionCredentials, controller.signal, { pool: sessions.queryPool(),typedParams:input.dialect==='oracle',projectedTypes:plan.projectedTypes }), generatedSql: plan.sql, warning: plan.warning }
        }
        if ((message.action === 'catalog' || message.action === 'maintenance') && Buffer.byteLength(JSON.stringify(result)) > 1024 * 1024) {
          throw new Error(message.action === 'catalog'
            ? '元数据超过 1 MiB，请缩小检索范围。'
            : '维护结果超过 1 MiB，请减少本次操作。')
        }
        return result
      }
      const readDeadline = () => ({
        error: hostTimeoutMessage(message.action, message.action === 'catalog' ? METADATA_BUDGET_MS : undefined),
        code: 'connection_timeout', stage:'execution', effect:'none', phase:'check', retryable:false,
      })
      const readTimedOut = () => controller.signal.reason === 'deadline' && ['browse','catalog'].includes(message.action)
      try {
        const result = await run()
        if (readTimedOut()) return readDeadline()
        if (controller.signal.aborted && message.action !== 'maintenance' && result?.affectedRows === undefined && !result?.steps?.some(step => step.status === 'succeeded')) return { cancelled: true, error: '读取已取消。', stage: message.action, retryable: false }
        else return { result }
      } catch (error) {
        if (readTimedOut()) return readDeadline()
        const published = publicRequestError(error)
        return {
          cancelled: !!error?.cancelled || controller.signal.aborted,
          error: published.message,
          effect: error?.effect,
          phase: error?.phase,
          category: error?.category,
          connectionCategory: connectionFailure(error),
          databaseCode: error?.databaseCode,
          // 只读查询的驱动错误码必须原样回传：宿主侧靠它们判定「语句到了库里」而不是「没发出去」。
          ...(error?.errno !== undefined ? { errno: error?.errno } : {}),
          ...(typeof error?.sqlState === 'string' ? { sqlState: error?.sqlState } : {}),
          ...(error?.vendorCode !== undefined ? { vendorCode: error?.vendorCode } : {}),
          steps: error?.steps,
          batch: error?.batch,
          ...(error?.statementsComplete ? { statementsComplete: true } : {}),
          ...(published.code ? { code: published.code } : {}),
          stage: message.action,
          retryable: false,
        }
      }
    }
    requestRuntime = createSourceRuntime({ deferEvents:true, port: parentPort,
      resourceFor: message => (['catalog', 'revive', 'reconnect'].includes(message.action) || message.action === 'browse' && !Object.hasOwn(message.input, 'filterSql')) ? 'catalog' : message.action === 'maintenance' ? 'maintenance' : `query:${message.requestId}`,
      adapter: sourceAdapter(execute, { cancel:async ()=>({status:'released'}), initialize:async () => {if(credentials.dialect==='oracle')oracleValues.start();await sessions.ensureCatalog();credentials.identity=sessions.identity}, close: async () => { const closed = await Promise.allSettled([oracleValues.close(),sessions.close()]); await dialect.closeRuntime?.(); const failed=closed.find(item=>item.status==='rejected'); if(failed)throw failed.reason } }),
    })
    await requestRuntime.start()

    input.password = ''
    parentPort.postMessage({
      ok: true,
      ready: true,
      result: { version: sessions.version, database: sessions.database, databases: [], elapsedMs: Date.now() - started, runtimeProtocol:2,health: 'ready', resources:[...requestRuntime.resources.values()] },
    })
    requestRuntime.activate()

  } catch (error) {
    input.password = ''
    parentPort.postMessage({ ok: false, ready: false, category: connectionFailure(error), stage:error?.stage, operation:error?.operation, vendorCode:error?.vendorCode, sqlState:error?.sqlState, error: nativeErrorText(error, '连接失败，请检查连接配置与账号权限。') })
  }
})
