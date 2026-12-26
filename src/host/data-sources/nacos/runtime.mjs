export const nacosRuntime = Object.freeze({
  id: 'nacos', requiredResources:Object.freeze(['transport']), workerEntry: 'nacos-worker.mjs', requiresPassword: false, usesCustomCa: () => false,
  actions: Object.freeze(['nacos-health', 'nacos-namespaces', 'nacos-configs', 'nacos-config', 'nacos-history', 'nacos-listeners', 'nacos-services', 'nacos-service', 'nacos-instances', 'nacos-datasource-discovery', 'nacos-config-preview', 'nacos-write', 'nacos-instance-write']),
  readOnly: action => action.startsWith('nacos-') && action !== 'nacos-write' && action !== 'nacos-instance-write',
})
