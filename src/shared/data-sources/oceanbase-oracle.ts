import { sqlClientCapabilities } from './sql-capabilities.ts'
import { oracleSource } from './oracle.ts'
import type { SqlClientDescriptor } from './types.ts'

export const oceanbaseOracleSource: SqlClientDescriptor = Object.freeze({
  ...oracleSource,
  id: 'oceanbase-oracle', displayName: 'OceanBase Oracle', badge: 'OB', defaultPort: 2881,
  ...sqlClientCapabilities('oceanbase-oracle'),
  explainPrefix: 'EXPLAIN',
  // OceanBase Oracle 模式的 database 就是默认 Schema（租户另填），与 Oracle 的 Service Name 不同。
  defaultSchema(connection: Parameters<SqlClientDescriptor['ownsSchema']>[0]) {
    return connection.database?.trim() || ''
  },
  connection: {
    requiresUsername: true, requiresPassword: true,
    validateConnectionTarget(database: string, input: Record<string, unknown>) {
      if (typeof input.tenant !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(input.tenant)) throw new Error('请输入有效的 OceanBase 租户名称。')
      if (database.length > 128 || /[\x00-\x1f]/.test(database)) throw new Error('请输入有效的默认 Schema。')
      if (input.cluster !== undefined && (typeof input.cluster !== 'string' || !/^[A-Za-z0-9_.:-]{0,256}$/.test(input.cluster))) throw new Error('集群名格式不正确。')
      if (typeof input.username !== 'string' || /[@#\x00-\x1f]/.test(input.username)) throw new Error('用户名和租户请分别填写。')
    },
    connectionExtras: (input: Record<string, unknown>) => ({ tenant: String(input.tenant), cluster: String(input.cluster || '') }),
    connectionFingerprintSuffix: (input: { tenant?: string; cluster?: string }) => [String(input.tenant || ''), String(input.cluster || '')],
  },
})
