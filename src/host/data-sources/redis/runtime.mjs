export const redisRuntime = Object.freeze({
  id: 'redis', requiredResources:Object.freeze(['transport']), workerEntry: 'redis-worker.mjs', requiresPassword: false, usesCustomCa: input => !!input.tls,
  actions: Object.freeze(['redis-command', 'redis-scan', 'redis-key-suggest', 'redis-key', 'redis-metadata']), documentKind: 'command',
})
