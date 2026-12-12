import type { SqlClientDescriptor } from './types.ts'
type SourceConnection = Parameters<SqlClientDescriptor['ownsSchema']>[0]

/** SQLite 单文件库只有一个 main schema；文件路径才是连接身份。 */
const SQLITE_SCHEMA = 'main'

export const sqliteSource: SqlClientDescriptor = Object.freeze({
  // 人工结构维护开放（建表/删表/字段/索引）；改列与约束需要重建表，入口在 UI 隐藏。
  supportsStructureMaintenance: true,
  supportsBatchInsert: true,
  batchParameterLimit: 32766,
  supportsTableComment: false, supportsConstraints: false, supportsAlterColumn: false,
  id: 'sqlite', family: 'sql', showsSchemaTree: true, displayName: 'SQLite', badge: 'S', defaultPort: 0,
  connection: {
    requiresUsername: false, requiresPassword: false, kind: 'file' as const,
    validateConnectionTarget(_database: string, input: Record<string, unknown>) {
      const filePath = input.filePath
      if (typeof filePath !== 'string' || !filePath.trim() || filePath.length > 1024 || /[\0-\x1f]/.test(filePath)) throw new Error('请选择有效的 SQLite 文件。')
    },
    connectionExtras: (input: Record<string, unknown>) => ({ filePath: typeof input.filePath === 'string' ? input.filePath.trim() : '' }),
    connectionFingerprintSuffix: (input: { filePath?: string }) => (input.filePath ? [String(input.filePath)] : []),
  },
  namespaceLabel: '数据库', namespaceCaseInsensitive: false, identifierCase: 'preserve',
  supportsShowIndex: true, supportsColumnComment: false, inlineColumnComment: false,
  defaultColumnType: 'TEXT', defaultPrimaryKeyType: 'INTEGER', identifierQuote: '"',
  pageClause: (limit: number, offset: number) => `LIMIT ${limit} OFFSET ${offset}`,
  formatterLanguage: 'mysql', supportsQQuote: false, supportsHashComment: false,
  doubleDashNeedsSpace: true, explainPrefix: 'EXPLAIN QUERY PLAN', paginationKeywords: ['LIMIT'],
  ownsSchema(connection: SourceConnection, name: string) {
    return name === SQLITE_SCHEMA || connection.database === name
  },
  pickDefaultSchema(_names: string[], savedSchema?: string, database?: string) {
    return savedSchema === SQLITE_SCHEMA ? savedSchema : database === SQLITE_SCHEMA ? database : SQLITE_SCHEMA
  },
  defaultSchema() {
    return SQLITE_SCHEMA
  },
})
