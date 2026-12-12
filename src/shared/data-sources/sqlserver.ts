import type { SqlClientDescriptor } from './types.ts'
type SourceConnection = Parameters<SqlClientDescriptor['ownsSchema']>[0]

/** 系统 schema 不出现在对象树，也不作为默认目标。 */
const systemSchemas = new Set(['sys', 'information_schema', 'guest'])

const listed = (names: string[], value?: string) => value && names.includes(value.trim()) ? value.trim() : ''

export const sqlserverSource: SqlClientDescriptor = Object.freeze({
  supportsStructureMaintenance: true,
  supportsBatchInsert: true,
  batchParameterLimit: 2000,
  id: 'sqlserver', family: 'sql', showsSchemaTree: true, displayName: 'SQL Server', badge: 'MS', defaultPort: 1433,
  connection: {
    requiresUsername: true, requiresPassword: true,
    validateConnectionTarget(database: string, input: Record<string, unknown>) {
      const name = String(database || '').trim()
      if (!name) throw new Error('SQL Server 连接必须指定数据库。')
      if (name.length > 128 || /[\0-\x1f]/.test(name)) throw new Error('数据库名称无效。')
      if (input.authentication !== undefined && !['sql', 'ntlm'].includes(String(input.authentication))) throw new Error('SQL Server 认证方式无效。')
      if (input.authentication === 'ntlm' && !(typeof input.domain === 'string' && input.domain.trim())) throw new Error('NTLM 认证必须填写 domain。')
      const instance = typeof input.instanceName === 'string' ? input.instanceName.trim() : ''
      if (instance && (instance.length > 128 || /[\0-\x1f]/.test(instance))) throw new Error('实例名称无效。')
      if (input.encrypt !== undefined && typeof input.encrypt !== 'boolean') throw new Error('加密连接选项不正确。')
      if (input.trustServerCertificate !== undefined && typeof input.trustServerCertificate !== 'boolean') throw new Error('信任服务器证书选项不正确。')
    },
    connectionExtras: (input: Record<string, unknown>) => ({
      authentication: input.authentication === 'ntlm' ? 'ntlm' : 'sql',
      ...(typeof input.instanceName === 'string' && input.instanceName.trim() ? { instanceName: input.instanceName.trim() } : {}),
      ...(typeof input.domain === 'string' && input.domain.trim() ? { domain: input.domain.trim() } : {}),
      encrypt: input.encrypt !== false,
      trustServerCertificate: input.trustServerCertificate !== false,
    }),
    connectionFingerprintSuffix: (input: {
      instanceName?: string; authentication?: 'sql' | 'ntlm'; domain?: string; encrypt?: boolean; trustServerCertificate?: boolean
    }) => [
      input.instanceName || '',
      input.authentication || 'sql',
      input.domain || '',
      String(input.encrypt !== false),
      String(input.trustServerCertificate !== false),
    ],
  },
  namespaceLabel: 'Schema', namespaceCaseInsensitive: true, identifierCase: 'preserve',
  supportsShowIndex: true, supportsColumnComment: true, inlineColumnComment: false,
  defaultColumnType: 'nvarchar(255)', defaultPrimaryKeyType: 'bigint', identifierQuote: '[]',
  pageClause: (limit: number, offset: number) => `OFFSET ${offset} ROWS FETCH NEXT ${limit} ROWS ONLY`,
  pageClauseNeedsOrder: true, ownerFromSchema: true,
  formatterLanguage: 'transactsql', supportsQQuote: false, supportsHashComment: false,
  doubleDashNeedsSpace: false, explainPrefix: 'EXPLAIN', paginationKeywords: ['OFFSET', 'FETCH', 'TOP'],
  ownsSchema(_connection: SourceConnection, name: string) {
    return !!name && !systemSchemas.has(name.toLowerCase())
  },
  pickDefaultSchema(names: string[], savedSchema?: string) {
    return listed(names, savedSchema) || listed(names, 'dbo')
      || names.find(name => !systemSchemas.has(name.toLowerCase())) || names[0] || ''
  },
  defaultSchema() {
    return 'dbo'
  },
})
