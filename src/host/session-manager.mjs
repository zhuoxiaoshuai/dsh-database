import { cancelledError, createReadonlyQueryPool } from './query-pool.mjs'
import { trackSourceOperation } from './source-runtime.mjs'
import { getDataSource } from './data-sources/sql-registry.mjs'

export const SESSION_QUOTA = Object.freeze({
  catalog: 1,
  query: 3,
  maintenance: 1,
  profile: 5,
})

export { cancelledError }

export function createQueryPool(options = {}) {
  return createReadonlyQueryPool({ size: SESSION_QUOTA.query, ...options })
}

export function createSessionManager({
  dialect,
  recovery,
  createCatalog,
  createMaintenance,
  destroy,
  cancel,
  probe,
  createQueryPool: createPool,
  onHealth,
  onResource,
  onUnsafe,
  watchConnection,
} = {}) {
  const source = getDataSource(dialect)
  const recoveryPolicy = recovery || source.recovery
  const fatal = error => recoveryPolicy.isFatalCatalog(error)
  const healthy = conn => { try { return source.driver.isHealthy?.(conn) !== false } catch { return false } }
  let catalog
  let opening, retiringCatalog, cleanupFailure
  let catalogId = 0
  let health = 'connecting'
  const setHealth = (next, error) => { if (health !== next || error) { health = next; onHealth?.(next, error); onResource?.('catalog', next, error, catalogId) } }
  let detachCatalog
  let closed = false
  let version = ''
  let database = ''
  let identity
  let queryEpoch = 0
  let queryPool = typeof createPool === 'function' ? createPool() : undefined
  let maintenance
  let maintenanceLive = 0
  const created = { catalog: 0, query: 0, maintenance: 0 }

  function assertOpen() {
    if (closed) throw new Error('连接已关闭。')
  }

  async function destroyOne(conn) {
    if (!conn) return
    try { await destroy(conn) } catch (error) {cleanupFailure=error;onUnsafe?.(error);throw error}
  }

  async function destroyCatalog() {
    const conn = catalog
    catalog = undefined
    detachCatalog?.(); detachCatalog = undefined
    if(!conn)return
    retiringCatalog=destroyOne(conn)
    try{await retiringCatalog;retiringCatalog=undefined}catch(error){throw error}
  }

  function assertIdentity(probed) {
    if (identity && probed?.identity && JSON.stringify(identity) !== JSON.stringify(probed.identity)) throw Object.assign(new Error('数据库实例或账号身份发生变化，请重新连接。'), { category: 'configuration' })
  }

  function adoptCatalog(conn, probed) {
    assertOpen()
    assertIdentity(probed)
    catalog = conn
    detachCatalog = watchConnection?.(conn, () => {
      if (catalog !== conn || closed) return
      catalog = undefined
      detachCatalog?.(); detachCatalog = undefined
      setHealth('degraded', {category:'network'})
      retiringCatalog=destroyOne(conn);void retiringCatalog.then(()=>{retiringCatalog=undefined},()=>{})
    })
    version = String(probed?.version || version || '').slice(0, 120)
    database = String(probed?.database || database || '').slice(0, 128)
    identity = probed?.identity
    if (health === 'ready') onResource?.('catalog', 'ready', undefined, catalogId)
    else setHealth('ready')
    return catalog
  }

  async function ensureCatalog() {
    assertOpen()
    if(cleanupFailure)throw cleanupFailure
    if (catalog && !healthy(catalog)) { setHealth('degraded', {category:'network'}); await destroyCatalog() }
    if(retiringCatalog)await retiringCatalog
    if (catalog) return catalog
    if (opening) return opening
    catalogId += 1
    opening = (async () => {
      const conn = await createCatalog()
      created.catalog += 1
      try { return adoptCatalog(conn, await probe(conn)) }
      catch (error) { await destroyOne(conn); throw error }
    })()
    try { return await opening } finally { opening = undefined }
  }

  async function recoverCatalog() {
    assertOpen()
    try { return await ensureCatalog() }
    catch (error) { if (health !== 'offline') setHealth('degraded', error); throw error }
  }

  function attachAbort(signal, conn) {
    if (!signal) return async () => {}
    let interruption
    const onAbort = () => {
      if (recoveryPolicy.discardOnCancel && catalog === conn) {
        detachCatalog?.()
        detachCatalog = undefined
      }
      try {
        const interrupted = typeof cancel === 'function' ? cancel(conn) : source.driver.cancel(conn)
        interruption = trackSourceOperation(signal, interrupted).then(() => false, () => true)
      } catch { interruption = Promise.resolve(true) }
    }
    if (signal.aborted) onAbort()
    else signal.addEventListener('abort', onAbort, { once: true })
    return async () => {
      signal.removeEventListener('abort', onAbort)
      return await interruption
    }
  }

  return {
    get health() { return health },
    get version() { return version },
    get database() { return database },
    get identity() { return identity },
    catalogConnection() { return catalog },
    stats() {
      const query = queryPool?.stats?.() || { live: 0 }
      return {
        catalog: catalog || opening || retiringCatalog ? 1 : 0,
        query: (query.live || 0) + (query.creating || 0),
        maintenance: maintenanceLive,
        total: (catalog || opening || retiringCatalog ? 1 : 0) + (query.live || 0) + (query.creating || 0) + maintenanceLive,
        created: { ...created },
        health,
        catalogId,
        quota: SESSION_QUOTA,
      }
    },
    queryPool() { return queryPool },
    async ensureCatalog() {
      return ensureCatalog()
    },
    async recoverCatalog() {
      return recoverCatalog()
    },
    async withCatalog(work, signal) {
      assertOpen()
      if (signal?.aborted) throw cancelledError()
      let conn
      try { conn = await ensureCatalog() }
      catch (error) { setHealth('degraded', error); throw error }
      const detach = attachAbort(signal, conn)
      try {
        if (signal?.aborted) throw cancelledError()
        const result = await work(conn)
        if (signal?.aborted) throw cancelledError()
        return result
      } catch (error) {
        const aborted = !!(signal?.aborted || error?.cancelled)
        const interruptFailed = await detach()
        const lost = fatal(error)
        // 超时只退役当前会话（协议状态不确定），不把连接判成丢失或降级。
        const timedOut = !lost && recoveryPolicy.discardOnTimeout(error)
        if ((aborted && (recoveryPolicy.discardOnCancel || interruptFailed)) || timedOut || lost) {
          await destroyCatalog()
          if (signal?.aborted || (aborted && !lost) || timedOut) onResource?.('catalog', 'retired', undefined, catalogId)
          else setHealth('degraded', error)
        }
        throw aborted ? cancelledError() : error
      } finally { await detach() }
    },
    async acquireMaintenance() {
      assertOpen()
      if(cleanupFailure)throw cleanupFailure
      if (maintenanceLive >= SESSION_QUOTA.maintenance) throw new Error('维护会话忙，请稍后再试。')
      maintenanceLive = 1
      try {
        const conn = await createMaintenance()
        if (closed) { await destroyOne(conn); throw new Error('连接已关闭。') }
        created.maintenance += 1
        maintenance = conn
        return conn
      } catch (error) { if(!cleanupFailure)maintenanceLive = 0; throw error }
    },
    async releaseMaintenance(destroySession = true) {
      const conn = maintenance
      if (destroySession) await destroyOne(conn)
      maintenance = undefined
      maintenanceLive = 0
    },
    async recoverQueryPool() {
      if (!queryPool?.stats?.().closed) return
      const state = queryPool.stats()
      if (state.live || state.creating) throw Object.assign(new Error('查询资源正在清理。'), { category: 'network' })
      queryPool = typeof createPool === 'function' ? createPool() : undefined
      onResource?.('query', 'ready', undefined, ++queryEpoch)
    },
    async reconnect() {
      assertOpen()
      setHealth('connecting')
      await destroyCatalog()
      if (queryPool) await queryPool.close()
      await this.releaseMaintenance(true)
      queryPool = typeof createPool === 'function' ? createPool() : undefined
      try {
        await ensureCatalog()
        setHealth('ready')
        return { version, database, identity }
      } catch (error) {
        setHealth('offline')
        throw error
      }
    },
    async close() {
      closed = true
      setHealth('offline')
      const settled=await Promise.allSettled([destroyCatalog(),queryPool?.close(),this.releaseMaintenance(true)])
      const failure=settled.find(result=>result.status==='rejected');if(failure)throw failure.reason
    },
  }
}
