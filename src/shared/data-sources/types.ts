export type SqlDataSourceId = 'mysql' | 'oceanbase-mysql' | 'oracle' | 'oceanbase-oracle' | 'sqlite' | 'sqlserver' | 'postgresql'
export type DataSourceId = SqlDataSourceId | 'redis' | 'kafka' | 'nacos'

export interface SourceConnectionDescriptor {
  requiresUsername: boolean
  requiresPassword: boolean
  /** 连接端点形态：network 走主机/端口，file 只认本地文件路径（SQLite）。 */
  kind?: 'network' | 'file' | 'uri'
  validateConnectionTarget(database: string, input: Record<string, unknown>): void
  connectionExtras(input: Record<string, unknown>): Record<string, unknown>
  connectionFingerprintSuffix(input: { filePath?: string; tenant?: string; oracleMode?: string; oracleDriverMode?:string;oracleClientPath?:string; tls?: boolean; caPem?: string; redisMode?: 'standalone' | 'sentinel' | 'cluster'; sentinelMaster?: string; protocol?: string; contextPath?: string; instanceName?: string; authentication?: 'sql' | 'ntlm'; domain?: string; encrypt?: boolean; trustServerCertificate?: boolean; sslmode?: string }): string[]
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
  /** 未引号标识符的大小写折叠策略；引号包裹的标识符始终保留原样。 */
  identifierCase: 'upper' | 'lower' | 'preserve'
  supportsStructureMaintenance?: boolean
  /** 为 true 时数据页开放 CSV 批量导入（单批多行 INSERT）。Oracle 19c 不支持，保持关闭。 */
  supportsBatchInsert?: boolean
  /** 单条 INSERT 的绑定参数上限。 */
  batchParameterLimit?: number
  /** 为 false 时隐藏「修改表注释」；未声明的方言按支持处理。 */
  supportsTableComment?: boolean
  /** 为 false 时隐藏增删约束；SQLite 没有 ALTER TABLE ADD CONSTRAINT。 */
  supportsConstraints?: boolean
  /** 为 false 时隐藏「修改字段」；SQLite 改列需要重建表。 */
  supportsAlterColumn?: boolean
  /** 为 true 时已有字段的默认值可以行内修改/清空。 */
  supportsColumnDefaultEdit?: boolean
  /** 为 true 时已有字段的 Extra（auto_increment / on update）可用下拉修改。 */
  supportsColumnExtra?: boolean
  supportsColumnRename?: boolean
  supportsShowIndex: boolean
  supportsColumnComment: boolean
  inlineColumnComment: boolean
  defaultColumnType: string
  defaultPrimaryKeyType: string
  /** `[]` 是 SQL Server 的方括号标识符，转义规则与引号不同（见 quoteIdentifier）。 */
  identifierQuote: '`' | '"' | '[]'
  pageClause(limit: number, offset: number): string
  /** SQL Server 的 OFFSET/FETCH 必须带 ORDER BY，为真时公共层在无排序时补稳定占位。 */
  pageClauseNeedsOrder?: boolean
  /** 为真时对象选择语句用 schema 作 owner（PostgreSQL/Snowflake/SQL Server），其余方言沿用 connection.database。 */
  ownerFromSchema?: boolean
  formatterLanguage: 'mysql' | 'plsql' | 'postgresql' | 'transactsql' | 'mariadb' | 'snowflake'
  supportsQQuote: boolean
  supportsHashComment: boolean
  /** PostgreSQL 的 $$ / $tag$ 函数体定界；未声明时不识别。 */
  supportsDollarQuote?: boolean
  doubleDashNeedsSpace: boolean
  explainPrefix: string
  paginationKeywords: string[]
  ownsSchema(connection: { database?: string; databases?: string[]; settings?: { username?: string } }, name: string): boolean
  pickDefaultSchema(names: string[], savedSchema?: string, database?: string, username?: string): string
  /** 未显式指定目标时的默认 Schema。Oracle 的 database 是 Service Name/SID，不是 Schema，缺省只能落到登录用户。 */
  defaultSchema?(connection: { database?: string; settings?: { username?: string } }): string
}
