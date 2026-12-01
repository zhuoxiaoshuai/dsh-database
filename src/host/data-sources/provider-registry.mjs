import { isValidSourceRuntime } from './runtime-contract.mjs'

const requiredDriverMethods = [
  'openCatalog', 'openQuery', 'openMaintenance', 'destroy', 'cancel', 'probe',
  'prepareReadonly', 'reset', 'runSelect', 'prepareWrite', 'executeWrite',
]

export function createDataSourceRegistry(providers) {
  const registered = new Map()
  for (const provider of providers) {
    if (!provider || typeof provider.id !== 'string' || !provider.id || !['sql', 'redis'].includes(provider.family) || registered.has(provider.id)) throw new Error('数据源注册信息无效或重复。')
    if (!provider.runtime || provider.runtime.id !== provider.id || !isValidSourceRuntime(provider.runtime, { requireDocumentKind: true })) throw new Error(`数据源运行能力不完整：${provider.id}`)
    if (provider.family === 'redis') {
      if (!provider.connection || ['validateTarget'].some(method => typeof provider.connection[method] !== 'function')) throw new Error(`数据源连接能力不完整：${provider.id}`)
      if (!provider.driver || ['open', 'probe', 'databases', 'close', 'execute', 'scan', 'suggestKeys', 'key', 'revive'].some(method => typeof provider.driver[method] !== 'function')) throw new Error(`Redis 驱动能力不完整：${provider.id}`)
      if (!provider.capabilities || provider.capabilities.command !== true || provider.capabilities.scan !== true || provider.capabilities.key !== true) throw new Error(`Redis 能力声明不完整：${provider.id}`)
      if (!provider.recovery || provider.recovery.replayCommands !== false || provider.recovery.uncertainOnInterruption !== true) throw new Error(`Redis 恢复规则不完整：${provider.id}`)
      registered.set(provider.id, provider)
      continue
    }
    if (!provider.connection || typeof provider.connection.validateTarget !== 'function') throw new Error(`数据源连接能力不完整：${provider.id}`)
    if (!provider.driver || provider.driver.id !== provider.id || requiredDriverMethods.some(method => typeof provider.driver[method] !== 'function')) throw new Error(`数据源驱动能力不完整：${provider.id}`)
    if (!provider.capabilities || typeof provider.capabilities.showStatement !== 'boolean' || typeof provider.capabilities.showIndex !== 'boolean' || (provider.capabilities.showStatement && typeof provider.driver.executeShow !== 'function')) throw new Error(`数据源能力声明不完整：${provider.id}`)
    if (['dataMaintenance','structureMaintenance'].some(key => provider.capabilities[key] !== undefined && typeof provider.capabilities[key] !== 'boolean')) throw new Error(`数据源维护能力无效：${provider.id}`)
    if (!provider.catalog || typeof provider.catalog.statement !== 'function' || typeof provider.catalog.read !== 'function') throw new Error(`数据源目录能力不完整：${provider.id}`)
    if (!provider.policy || typeof provider.policy.authorize !== 'function' || typeof provider.policy.extractExplainSql !== 'function' || typeof provider.policy.splitStatements !== 'function') throw new Error(`数据源 SQL 策略能力不完整：${provider.id}`)
    const maintenanceMethods = ['inspect', 'privileges', 'verifyIdentity', 'open', 'close']
    if (provider.capabilities.dataMaintenance !== false) maintenanceMethods.push('prepareDml', 'executeDml', 'commit', 'rollback')
    if (provider.capabilities.structureMaintenance !== false) maintenanceMethods.push('dependencies', 'sqlMode', 'prepareDdl', 'readDdl', 'executeDdl', 'peekDdl', 'isUncertainDdlError')
    if (!provider.maintenance || maintenanceMethods.some(method => typeof provider.maintenance[method] !== 'function')) throw new Error(`数据源维护能力不完整：${provider.id}`)
    if (!provider.recovery || ['discardOnTimeout', 'isFatalCatalog', 'isFatalQuery'].some(method => typeof provider.recovery[method] !== 'function')) throw new Error(`数据源恢复能力不完整：${provider.id}`)
    registered.set(provider.id, provider)
  }
  return Object.freeze({
    ids: () => [...registered.keys()],
    get(id) {
      const provider = registered.get(id)
      if (!provider) throw new Error(`不支持此数据库方言：${String(id || '')}`)
      return provider
    },
  })
}

