import type { SqlClientDescriptor } from './types.ts'
type SourceConnection = Parameters<SqlClientDescriptor['ownsSchema']>[0]

/** OceanBase 自带的系统库：可访问但不作为默认库。 */
const systemSchemas = new Set(['mysql', 'information_schema', 'performance_schema', 'sys', 'oceanbase', '__recyclebin'])
const listed = (names: string[], value?: string) => value && names.includes(value.trim()) ? value.trim() : ''

export const oceanbaseMysqlSource: SqlClientDescriptor = Object.freeze({
  // MySQL 模式走同一套 SQL 语义；结构维护在真实实例验证前不开放。
  supportsStructureMaintenance: false,
  supportsBatchInsert: true,
  batchParameterLimit: 65535,
  id: 'oceanbase-mysql', family: 'sql', showsSchemaTree: true, displayName: 'OceanBase MySQL', badge: 'OB', defaultPort: 2881,
  connection: {
    requiresUsername: true, requiresPassword: true,
    validateConnectionTarget(database: string, input: Record<string, unknown>) {
      if (typeof input.tenant !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(input.tenant)) throw new Error('请输入有效的 OceanBase 租户名称。')
      if (database.length > 128 || /[\x00-\x1f]/.test(database)) throw new Error('请输入有效的默认数据库。')
      if (input.cluster !== undefined && (typeof input.cluster !== 'string' || !/^[A-Za-z0-9_.:-]{0,256}$/.test(input.cluster))) throw new Error('集群名格式不正确。')
      if (typeof input.username !== 'string' || /[@#\x00-\x1f]/.test(input.username)) throw new Error('用户名和租户请分别填写。')
    },
    connectionExtras: (input: Record<string, unknown>) => ({ tenant: String(input.tenant), cluster: String(input.cluster || '') }),
    connectionFingerprintSuffix: (input: { tenant?: string; cluster?: string }) => [String(input.tenant || ''), String(input.cluster || '')],
  },
  namespaceLabel: '数据库', namespaceCaseInsensitive: false, identifierCase: 'preserve',
  supportsShowIndex: true, supportsColumnComment: false, inlineColumnComment: true,
  defaultColumnType: 'VARCHAR(255)', defaultPrimaryKeyType: 'BIGINT', identifierQuote: '`',
  pageClause: (limit: number, offset: number) => `LIMIT ${limit} OFFSET ${offset}`,
  formatterLanguage: 'mysql', supportsQQuote: false, supportsHashComment: true,
  doubleDashNeedsSpace: true, explainPrefix: 'EXPLAIN', paginationKeywords: ['LIMIT'],
  ownsSchema(connection: SourceConnection, name: string) {
    if (systemSchemas.has(name.toLowerCase()) || connection.database === name) return true
    return connection.databases?.includes(name) || false
  },
  pickDefaultSchema(names: string[], savedSchema?: string, database?: string) {
    return listed(names, savedSchema) || listed(names, database)
      || names.find(name => !systemSchemas.has(name.toLowerCase())) || names[0] || ''
  },
})
