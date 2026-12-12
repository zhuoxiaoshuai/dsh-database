import { DRIVER_TIMEOUTS } from '../../request-timeouts.mjs'
import { mysqlDialect } from '../mysql/driver.mjs'
import { sql } from './sql.mjs'
import { obIdentity, validateTarget } from './connection.mjs'

/** 连接身份统一由「用户@租户[#集群]」承载，其余连接参数沿用 MySQL 实现。 */
const withIdentity = credentials => ({ ...credentials, username: obIdentity(credentials) })

/** OceanBase 的服务端语句超时单位是微秒，MySQL 侧预算按毫秒配置。 */
const QUERY_TIMEOUT_US = Math.max(1, Math.round(DRIVER_TIMEOUTS.queryServer * 1000))

/** 兼容模式读数失败视为未知（返回空串），不阻断连接。 */
async function compatibilityMode(connection) {
  try {
    const [rows] = await connection.query({ sql: "SHOW VARIABLES LIKE 'ob_compatibility_mode'", timeout: DRIVER_TIMEOUTS.connectProbe })
    return String(rows?.[0]?.Value || '').trim()
  } catch {
    return ''
  }
}

export const oceanbaseMysqlDialect = Object.freeze({
  ...mysqlDialect,
  id: 'oceanbase-mysql',
  sql,
  openCatalog(credentials, options = {}) {
    validateTarget(credentials.database)
    return mysqlDialect.openCatalog(withIdentity(credentials), options)
  },
  openMaintenance(credentials, options = {}) {
    validateTarget(credentials.database)
    return mysqlDialect.openMaintenance(withIdentity(credentials), options)
  },
  async openQuery(credentials, options = {}) {
    validateTarget(credentials.database)
    const db = await mysqlDialect.openQuery(withIdentity(credentials), options)
    if (options.manual) return db
    try {
      // 服务端上限必须严格小于驱动侧 25s，让慢查询以服务端错误明确收尾。
      try { await db.promise().query({ sql: 'SET SESSION ob_query_timeout = ' + QUERY_TIMEOUT_US }) } catch (error) { if (error?.fatal || /TIMEOUT|PROTOCOL|ECONN/.test(error?.code || '')) throw error /* 兼容服务可能不支持该变量 */ }
      return db
    } catch (error) { db.destroy(); throw error }
  },
  async probe(connection, credentials) {
    const identity = withIdentity(credentials)
    const base = await mysqlDialect.probe(connection, identity)
    const mode = await compatibilityMode(connection)
    if (mode && mode.toUpperCase() !== 'MYSQL') throw new Error('该租户是 Oracle 兼容模式，请改用 OceanBase Oracle 连接。')
    return { ...base, identity: JSON.stringify(['plugin', identity.username, String(credentials.cluster || '')]) }
  },
})
