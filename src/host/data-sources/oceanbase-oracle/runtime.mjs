import { sqlRuntimeActions } from '../sql-runtime-actions.mjs'
export const oceanbaseOracleRuntime = Object.freeze({
  id: 'oceanbase-oracle', requiredResources:Object.freeze(['catalog']), workerEntry: 'connection-worker.mjs', requiresPassword: true,
  usesCustomCa: () => false, actions: sqlRuntimeActions, documentKind: 'sql',
})
