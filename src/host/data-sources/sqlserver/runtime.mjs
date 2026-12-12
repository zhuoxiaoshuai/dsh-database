import { sqlRuntimeActions } from '../sql-runtime-actions.mjs'

export const sqlserverRuntime = Object.freeze({
  id: 'sqlserver',
  requiredResources: Object.freeze(['catalog']),
  workerEntry: 'connection-worker.mjs',
  requiresPassword: true,
  usesCustomCa: () => false,
  actions: sqlRuntimeActions,
  documentKind: 'sql',
})
