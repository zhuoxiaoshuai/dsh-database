import { isValidSourceRuntime } from './runtime-contract.mjs'
import { hasStaticSqlCapabilities, sqlDriverCapabilities, sqlProviderCapabilities } from '../../shared/data-sources/sql-capabilities.ts'

const requiredDriverMethods = [
  'openCatalog', 'openQuery', 'openMaintenance', 'destroy', 'cancel', 'probe',
  'prepareReadonly', 'reset', 'runSelect', 'prepareWrite', 'executeWrite',
]

// 公共 SQL 主链路直接消费的 hook；缺项必须在注册时暴露，不能等到第一次改单元格/排序/翻页。
const SQL_RUNTIME_HOOKS = ['quote', 'bindPlaceholder', 'limitClause', 'filterBind']
const SQL_DATA_HOOKS = ['equality', 'bindValue', 'writableObjectStatement']
const SQL_STRUCTURE_HOOKS = {
  maxIdentifierBytes: value => Number.isSafeInteger(value) && value > 0,
  escapeLiteral: value => typeof value === 'function',
  columnTypePattern: value => !!value && typeof value.test === 'function',
  identityClause: value => typeof value === 'string',
  inlineColumnComment: value => typeof value === 'boolean',
  supportsColumnComment: value => typeof value === 'boolean',
  createTableSuffix: value => typeof value === 'string',
  renameTable: value => typeof value === 'function',
  commentTable: value => typeof value === 'function',
  columnDefinition: value => typeof value === 'function',
  alterColumn: value => typeof value === 'function',
  commentColumn: value => typeof value === 'function',
  indexName: value => typeof value === 'function',
  dropIndex: value => typeof value === 'function',
  dropConstraint: value => typeof value === 'function',
  analyzeTable: value => typeof value === 'function',
}
const SQL_OPTIONAL_FUNCTIONS = ['columnCapabilities', 'projectColumn', 'validateColumnType', 'batchInsert', 'renameColumn']
const SQL_IDENTIFIER_CASES = new Set(['upper', 'lower', 'preserve'])

function mismatchedCapabilities(actual, expected, keys) {
  return keys.filter(key => Object.hasOwn(actual, key) !== Object.hasOwn(expected, key) || actual[key] !== expected[key])
}

function assertSqlDriverContract(provider) {
  const sql = provider.driver?.sql
  if (!sql || typeof sql !== 'object') throw new Error(`SQL 驱动能力不完整：${provider.id}`)
  if (sql.id !== provider.id) throw new Error(`SQL 驱动标识不一致：${provider.id}`)
  const invalid = SQL_RUNTIME_HOOKS.filter(hook => typeof sql[hook] !== 'function')
  if (!SQL_IDENTIFIER_CASES.has(sql.identifierCase)) invalid.push('identifierCase')
  if (provider.capabilities.dataMaintenance !== false) {
    invalid.push(...SQL_DATA_HOOKS.filter(hook => typeof sql[hook] !== 'function'))
  }
  if (provider.capabilities.structureMaintenance !== false) {
    invalid.push(...Object.entries(SQL_STRUCTURE_HOOKS).filter(([hook, check]) => !check(sql[hook])).map(([hook]) => hook))
  }
  invalid.push(...SQL_OPTIONAL_FUNCTIONS.filter(hook => sql[hook] !== undefined && typeof sql[hook] !== 'function'))
  if (sql.supportsLobWrite !== undefined && typeof sql.supportsLobWrite !== 'boolean') invalid.push('supportsLobWrite')
  if (sql.batchInsertFallback !== undefined && typeof sql.batchInsertFallback !== 'boolean') invalid.push('batchInsertFallback')
  if (sql.supportsBatchInsert !== undefined && typeof sql.supportsBatchInsert !== 'boolean') invalid.push('supportsBatchInsert')
  if (sql.batchParameterLimit !== undefined && (!Number.isSafeInteger(sql.batchParameterLimit) || sql.batchParameterLimit <= 0)) invalid.push('batchParameterLimit')
  if (hasStaticSqlCapabilities(provider.id)) {
    const expected = sqlDriverCapabilities(provider.id)
    const fields = ['identifierCase', 'supportsBatchInsert', 'batchParameterLimit', 'supportsColumnComment', 'inlineColumnComment']
    invalid.push(...mismatchedCapabilities(sql, expected, fields).filter(key => !invalid.includes(key)))
  }
  if (invalid.length) throw new Error(`SQL 驱动能力不完整：${provider.id}（${invalid.join('、')}）`)
}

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
    assertSqlDriverContract(provider)
    if (hasStaticSqlCapabilities(provider.id)) {
      const expected = sqlProviderCapabilities(provider.id)
      const fields = ['showIndex', 'columnComment', 'dataMaintenance', 'structureMaintenance', 'batchInsert']
      const invalid = mismatchedCapabilities(provider.capabilities, expected, fields)
      if (invalid.length) throw new Error(`数据源能力声明不一致：${provider.id}（${invalid.join('、')}）`)
    }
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

