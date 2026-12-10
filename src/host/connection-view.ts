import { isSqlDataSourceId } from '../shared/data-sources/registry.ts'
import type { Connection, ConnectionWorkbench, Dialect, SharedQueryLastRun } from '../shared/workbench.ts'
import type { StoredDatabaseConnection } from './saved-connections.ts'
import { publicConnection } from './saved-connections.ts'

/** AI 路由与身份判断只需要这些字段；不要为了取 id 把 workbench/执行记录整份投影出来。 */
export type ConnectionRef = {
  id: string
  name: string
  dialect: Dialect
  family: 'sql' | 'redis' | 'kafka' | 'nacos'
  live: boolean
  generation?: string
  environment: Connection['environment']
  /** 连接级只读锁：AI 工具据此拒绝写入，不需要再读整份 settings。 */
  readOnly: boolean
  database: string
  version: string
  health?: Connection['health']
  lastActive: boolean
  hasPassword: boolean
}

export function connectionFamily(dialect: Dialect): ConnectionRef['family'] {
  if (isSqlDataSourceId(dialect)) return 'sql'
  return dialect === 'redis' || dialect === 'kafka' || dialect === 'nacos' ? dialect : 'sql'
}

/** 一层读模型：连接身份 + 运行态，不读 layout、不读执行记录。 */
export function toConnectionRef(row: StoredDatabaseConnection, live: Connection | undefined, lastActive: boolean): ConnectionRef {
  return {
    id: row.id,
    name: live?.name || row.settings.name,
    dialect: live?.dialect || row.settings.dialect,
    family: connectionFamily(live?.dialect || row.settings.dialect),
    live: !!live?.live,
    generation: live?.generation,
    environment: live?.environment || row.settings.environment,
    readOnly: row.settings.readOnly === true,
    database: live?.database || ('database' in row.settings ? row.settings.database : ''),
    version: live?.version || '',
    health: live?.health || (live?.live ? 'ready' : 'offline'),
    lastActive,
    hasPassword: !!row.protectedPassword,
  }
}

/** 二层读模型：连接 + workbench，默认 `sharedQuery` 只留执行文档的元数据，不带 SQL 正文。 */
export function toConnectionView(row: StoredDatabaseConnection, live: Connection | undefined, workbench: ConnectionWorkbench | undefined, lastRun?: SharedQueryLastRun, options?: { includeSharedQuerySql?: boolean }): Connection {
  return publicConnection(row, live, workbench, lastRun, { includeSharedQuerySql: options?.includeSharedQuerySql === true })
}
