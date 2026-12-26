import { sqlRuntimeActions } from '../sql-runtime-actions.mjs'
export const oracleRuntime = Object.freeze({
  id: 'oracle', transport: input => input.oracleDriverMode === 'thick' ? 'process' : 'worker', requiredResources:Object.freeze(['catalog']), workerEntry: 'connection-worker.mjs', requiresPassword: true, usesCustomCa: () => false, actions: [...sqlRuntimeActions,'oracle-value'], documentKind: 'sql',
})
