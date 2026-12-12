import type { SqlClientDescriptor } from './types.ts'
type SourceConnection = Parameters<SqlClientDescriptor['ownsSchema']>[0]

/** pg_catalog 与 information_schema 只在显式选择时出现，默认 Schema 永不落在它们上。 */
const systemSchemas = new Set(['pg_catalog', 'information_schema', 'pg_toast'])
const SSL_MODES = ['disable', 'require', 'verify-ca', 'verify-full'] as const

export type PostgresSslMode = (typeof SSL_MODES)[number]

/** 未填或非法值按 disable；非法值由 Host 校验再拒一次，这里只保证类型收敛。 */
export function postgresSslMode(value: unknown): PostgresSslMode {
  const text = typeof value === 'string' ? value.trim().toLowerCase() : ''
  return (SSL_MODES as readonly string[]).includes(text) ? text as PostgresSslMode : 'disable'
}

const listed = (names: string[], value?: string) => value && names.includes(value.trim()) ? value.trim() : ''

export const postgresqlSource: SqlClientDescriptor = Object.freeze({
  supportsStructureMaintenance: true,
  supportsBatchInsert: true,
  batchParameterLimit: 65535,
  id: 'postgresql', family: 'sql', showsSchemaTree: true, displayName: 'PostgreSQL', badge: 'PG', defaultPort: 5432,
  connection: {
    requiresUsername: true, requiresPassword: true,
    validateConnectionTarget(database: string, input: Record<string, unknown>) {
      // PostgreSQL 没有「先连服务器再选库」的等价路径，连接即绑定数据库。
      if (!database) throw new Error('PostgreSQL 连接必须指定数据库。')
      if (database.length > 128 || database.includes('\0')) throw new Error('数据库名无效。')
      if (input.sslmode !== undefined && !(SSL_MODES as readonly string[]).includes(String(input.sslmode))) throw new Error('SSL 模式无效。')
    },
    connectionExtras: (input: Record<string, unknown>) => ({ sslmode: postgresSslMode(input.sslmode) }),
    connectionFingerprintSuffix: (input: { sslmode?: string }) => [postgresSslMode(input.sslmode)],
  },
  namespaceLabel: 'Schema', namespaceCaseInsensitive: false, identifierCase: 'lower',
  supportsShowIndex: false, supportsColumnComment: true, inlineColumnComment: false,
  defaultColumnType: 'text', defaultPrimaryKeyType: 'bigint', identifierQuote: '"',
  pageClause: (limit: number, offset: number) => `LIMIT ${limit} OFFSET ${offset}`,
  // PostgreSQL 的 database 由连接固定，schema 才是对象的 owner。
  ownerFromSchema: true,
  formatterLanguage: 'postgresql', supportsQQuote: false, supportsHashComment: false, supportsDollarQuote: true,
  doubleDashNeedsSpace: false, explainPrefix: 'EXPLAIN', paginationKeywords: ['LIMIT'],
  ownsSchema(_connection: SourceConnection, name: string) {
    // 连接已绑定单个数据库，库内所有 Schema 都属于这条连接；系统 Schema 仍可显式浏览。
    return !!name
  },
  pickDefaultSchema(names: string[], savedSchema?: string) {
    return listed(names, savedSchema) || listed(names, 'public')
      || names.find(name => !systemSchemas.has(name.toLowerCase())) || names[0] || ''
  },
})
