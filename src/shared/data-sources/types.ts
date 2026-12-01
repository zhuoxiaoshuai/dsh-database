export type SqlDataSourceId = 'mysql' | 'oracle' | 'oceanbase-oracle'
export type DataSourceId = SqlDataSourceId | 'redis' | 'kafka' | 'nacos'

export interface SourceConnectionDescriptor {
  requiresUsername: boolean
  requiresPassword: boolean
  validateConnectionTarget(database: string, input: Record<string, unknown>): void
  connectionExtras(input: Record<string, unknown>): Record<string, unknown>
  connectionFingerprintSuffix(input: { tenant?: string; oracleMode?: string; oracleDriverMode?:string;oracleClientPath?:string; tls?: boolean; caPem?: string; redisMode?: 'standalone' | 'sentinel' | 'cluster'; sentinelMaster?: string; protocol?: string; contextPath?: string }): string[]
}

export interface RedisClientDescriptor {
  connection: SourceConnectionDescriptor
  id: 'redis'
  family: 'redis'
  displayName: string
  badge: string
  defaultPort: number
  capabilities: { command: true; scan: true; key: true }
  showsSchemaTree: false
}
export interface KafkaClientDescriptor {
  id: 'kafka'
  family: 'kafka'
  displayName: string
  badge: string
  capabilities: { topics: true; describe: true; peek: true }
  showsSchemaTree: false
}

export interface NacosClientDescriptor {
  connection: SourceConnectionDescriptor
  id: 'nacos'
  family: 'nacos'
  displayName: string
  badge: string
  defaultPort: number
  showsSchemaTree: false
}

export interface SqlClientDescriptor {
  connection: SourceConnectionDescriptor
  id: SqlDataSourceId
  family: 'sql'
  showsSchemaTree: true
  displayName: string
  badge: string
  defaultPort: number
  namespaceLabel: string
  namespaceCaseInsensitive: boolean
  supportsStructureMaintenance?: boolean
  supportsShowIndex: boolean
  supportsColumnComment: boolean
  inlineColumnComment: boolean
  defaultColumnType: string
  defaultPrimaryKeyType: string
  identifierQuote: '`' | '"'
  pageClause(limit: number, offset: number): string
  formatterLanguage: 'mysql' | 'plsql'
  supportsQQuote: boolean
  supportsHashComment: boolean
  doubleDashNeedsSpace: boolean
  explainPrefix: string
  paginationKeywords: string[]
  ownsSchema(connection: { database?: string; databases?: string[]; settings?: { username?: string } }, name: string): boolean
  pickDefaultSchema(names: string[], savedSchema?: string, database?: string, username?: string): string
  /** 未显式指定目标时的默认 Schema。Oracle 的 database 是 Service Name/SID，不是 Schema，缺省只能落到登录用户。 */
  defaultSchema?(connection: { database?: string; settings?: { username?: string } }): string
}
