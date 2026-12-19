import {createDataSourceRegistry} from './provider-registry.mjs'
import { mysqlProvider } from './mysql/index.mjs'
import { oceanbaseMysqlProvider } from './oceanbase-mysql/index.mjs'
import { oceanbaseOracleProvider } from './oceanbase-oracle/index.mjs'
import { oracleProvider } from './oracle/index.mjs'
import { sqliteProvider } from './sqlite/index.mjs'
import { sqlserverProvider } from './sqlserver/index.mjs'
import { postgresqlProvider } from './postgresql/index.mjs'

const providers = createDataSourceRegistry([mysqlProvider, oceanbaseMysqlProvider, oracleProvider, oceanbaseOracleProvider, sqliteProvider, sqlserverProvider, postgresqlProvider])
export function getSqlDataSource(id) {
  if (id === 'redis' || id === 'kafka' || id === 'nacos') throw new Error(`不是 SQL 数据源：${id}`)
  // providers.get 对未知 id 已抛出「不支持此数据库方言」，此处不再做不可达兜底。
  return providers.get(id)
}
export const getDataSource = getSqlDataSource
export const registeredDataSources = () => [...providers.ids()]
