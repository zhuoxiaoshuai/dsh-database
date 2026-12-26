import { sqlRuntimeActions } from '../sql-runtime-actions.mjs'
export const oceanbaseMysqlRuntime = Object.freeze({
  id: 'oceanbase-mysql', requiredResources:Object.freeze(['catalog']), workerEntry: 'connection-worker.mjs', requiresPassword: true,
  usesCustomCa: () => false, actions: sqlRuntimeActions, documentKind: 'sql',
})
