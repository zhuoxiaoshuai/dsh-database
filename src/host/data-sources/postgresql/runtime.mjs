import { sqlRuntimeActions } from '../sql-runtime-actions.mjs'
import { postgresSslMode } from './connection.mjs'

/** 只有 verify-* 需要用户提供 CA；require 只加密不校验证书，不走自定义 CA 通道。 */
export const postgresqlRuntime = Object.freeze({
  id: 'postgresql',
  requiredResources: Object.freeze(['catalog']),
  workerEntry: 'connection-worker.mjs',
  requiresPassword: true,
  usesCustomCa: input => ['verify-ca', 'verify-full'].includes(postgresSslMode(input?.sslmode)),
  actions: sqlRuntimeActions,
  documentKind: 'sql',
})
