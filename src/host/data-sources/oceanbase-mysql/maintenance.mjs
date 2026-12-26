import { oceanbaseMysqlDialect } from './driver.mjs'

export {
  inspect, privileges, verifyIdentity, dependencies, sqlMode, prepareDml, executeDml, executeDmlBatch,
  commit, rollback, prepareDdl, readDdl, executeDdl, peekDdl, isUncertainDdlError,
} from '../mysql/maintenance.mjs'

// MySQL 的 open/close 绑死了 mysqlDialect，会把身份丢成裸用户名；这里改走本方言，保留「用户@租户#集群」。
export const open = credentials => oceanbaseMysqlDialect.openMaintenance(credentials)
export const close = db => oceanbaseMysqlDialect.destroy(db)
