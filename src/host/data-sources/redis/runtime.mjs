export const redisRuntime = Object.freeze({
  id: 'redis', requiredResources:Object.freeze(['transport']), workerEntry: 'redis-worker.mjs',
  sharedWorker: true, requiresPassword: false, usesCustomCa: input => !!input.tls,
  actions: Object.freeze(['redis-command', 'redis-scan', 'redis-key-suggest', 'redis-key', 'redis-metadata']), documentKind: 'command',
  readOnly: (action, input) => ['redis-scan', 'redis-key-suggest', 'redis-metadata'].includes(action)
    || (action === 'redis-key' && (!input || typeof input !== 'object' || input.operation === undefined || input.operation === 'read')),
})
