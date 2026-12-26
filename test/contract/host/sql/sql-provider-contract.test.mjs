import test from 'node:test'
import assert from 'node:assert/strict'
import { createDataSourceRegistry, getDataSource, registeredDataSources } from '../../../support/runtime-providers.mjs'
import { getSqlRules } from '../../../../src/host/data-sources/sql-rules.mjs'

// 这些 hook 由公共 SQL 主链路直接消费；漏实现必须在注册时暴露。
const isFunction = value => typeof value === 'function'
const STRUCTURE_REQUIRED = {
  maxIdentifierBytes: value => Number.isSafeInteger(value) && value > 0,
  escapeLiteral: isFunction,
  columnTypePattern: value => !!value && typeof value.test === 'function',
  identityClause: value => typeof value === 'string',
  inlineColumnComment: value => typeof value === 'boolean',
  supportsColumnComment: value => typeof value === 'boolean',
  createTableSuffix: value => typeof value === 'string',
  renameTable: isFunction,
  commentTable: isFunction,
  columnDefinition: isFunction,
  alterColumn: isFunction,
  commentColumn: isFunction,
  indexName: isFunction,
  dropIndex: isFunction,
  dropConstraint: isFunction,
  analyzeTable: isFunction,
}
const ALWAYS_REQUIRED = ['quote', 'bindPlaceholder', 'limitClause', 'filterBind']
const DATA_MAINTENANCE_REQUIRED = ['equality', 'bindValue', 'writableObjectStatement']

/** 复制 provider，避免修改冻结的正式对象。 */
function cloneProvider(id) {
  const provider = getDataSource(id)
  return {
    ...provider,
    capabilities: { ...provider.capabilities },
    driver: { ...provider.driver, sql: { ...provider.driver.sql } },
  }
}

test('every registered SQL provider exposes the hooks its capabilities promise', () => {
  for (const id of registeredDataSources()) {
    const provider = getDataSource(id)
    const sql = provider.driver.sql
    assert.ok(sql && typeof sql === 'object', `${id} 缺少 driver.sql`)
    assert.equal(sql.id, id, `${id} 的 sql.id 不一致`)
    assert.ok(['upper', 'lower', 'preserve'].includes(sql.identifierCase), `${id}.identifierCase`)
    for (const hook of ALWAYS_REQUIRED) assert.equal(typeof sql[hook], 'function', `${id}.${hook}`)
    if (provider.capabilities.dataMaintenance !== false) {
      for (const hook of DATA_MAINTENANCE_REQUIRED) assert.equal(typeof sql[hook], 'function', `${id}.${hook}`)
    }
    if (provider.capabilities.structureMaintenance !== false) {
      for (const [hook, check] of Object.entries(STRUCTURE_REQUIRED)) {
        assert.ok(check(sql[hook]), `${id}.${hook}`)
      }
    }
  }
})

test('registry rejects a provider without driver.sql', () => {
  const provider = cloneProvider('mysql')
  delete provider.driver.sql
  assert.throws(() => createDataSourceRegistry([provider]), /SQL 驱动能力不完整/)
})

test('registry rejects a mismatched SQL id', () => {
  const provider = cloneProvider('mysql')
  provider.driver.sql.id = 'other'
  assert.throws(() => createDataSourceRegistry([provider]), /SQL 驱动标识不一致/)
})

test('registry rejects a missing or invalid identifierCase', () => {
  const missing = cloneProvider('mysql')
  delete missing.driver.sql.identifierCase
  assert.throws(() => createDataSourceRegistry([missing]), /SQL 驱动能力不完整/)
  const invalid = cloneProvider('mysql')
  invalid.driver.sql.identifierCase = 'mixed'
  assert.throws(() => createDataSourceRegistry([invalid]), /SQL 驱动能力不完整/)
})

test('registry rejects invalid binding limits and mismatched static declarations', () => {
  for (const limit of [undefined, 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, Infinity, NaN, 65534]) {
    const provider = cloneProvider('mysql')
    provider.driver.sql.batchParameterLimit = limit
    assert.throws(() => createDataSourceRegistry([provider]), /batchParameterLimit/, String(limit))
  }
  for (const [id, area, key, value] of [
    ['mysql', 'sql', 'identifierCase', 'lower'],
    ['oracle', 'sql', 'supportsBatchInsert', false],
    ['oracle', 'sql', 'batchParameterLimit', 32766],
    ['mysql', 'sql', 'inlineColumnComment', false],
    ['sqlite', 'sql', 'supportsColumnComment', true],
    ['mysql', 'capabilities', 'showIndex', false],
    ['mysql', 'capabilities', 'columnComment', true],
    ['mysql', 'capabilities', 'dataMaintenance', false],
    ['mysql', 'capabilities', 'structureMaintenance', false],
    ['oracle', 'capabilities', 'batchInsert', 'disabled'],
  ]) {
    const provider = cloneProvider(id)
    const capabilities = area === 'sql' ? provider.driver.sql : provider.capabilities
    capabilities[key] = value
    assert.throws(() => createDataSourceRegistry([provider]), new RegExp(key), id)
  }
})

test('registry rejects missing data-maintenance hooks', () => {
  const provider = cloneProvider('mysql')
  delete provider.driver.sql.equality
  assert.throws(() => createDataSourceRegistry([provider]), /SQL 驱动能力不完整/)
})

test('registry rejects missing structure hooks when structure maintenance is enabled', () => {
  const provider = cloneProvider('mysql')
  delete provider.driver.sql.renameTable
  assert.throws(() => createDataSourceRegistry([provider]), /SQL 驱动能力不完整/)
})

test('registry rejects missing column-alteration hooks', () => {
  const noAlter = cloneProvider('mysql')
  delete noAlter.driver.sql.alterColumn
  assert.throws(() => createDataSourceRegistry([noAlter]), /SQL 驱动能力不完整/)

  const noComment = cloneProvider('oracle')
  delete noComment.driver.sql.commentColumn
  assert.throws(() => createDataSourceRegistry([noComment]), /SQL 驱动能力不完整/)
})

test('structureMaintenance false does not require DDL hooks', () => {
  const provider = cloneProvider('oceanbase-oracle')
  assert.equal(provider.capabilities.structureMaintenance, false)
  assert.equal(typeof provider.driver.sql.renameTable, 'undefined')
  assert.equal(createDataSourceRegistry([provider]).get('oceanbase-oracle').id, 'oceanbase-oracle')
})

test('every registered SQL provider has pure SQL rules and matching quote behavior', () => {
  const sample = 'a"b`c'
  for (const id of registeredDataSources()) {
    const provider = getDataSource(id)
    const rules = getSqlRules(id)
    assert.equal(typeof rules.quote, 'function', `${id} 缺少纯规则 quote`)
    assert.equal(rules.quote(sample), provider.driver.sql.quote(sample), `${id} 的 quote 规则不一致`)
    assert.equal(typeof rules.policy.splitStatements, 'function', `${id} 缺少 splitStatements`)
    assert.equal(typeof rules.policy.authorize, 'function', `${id} 缺少 authorize`)
  }
})

test('catalog display statements are registered for every SQL provider', async () => {
  const { catalogStatementFor } = await import('../../../../src/host/sql-catalog-operation.ts')
  for (const id of registeredDataSources()) {
    const { sql } = catalogStatementFor(id, { kind: 'schemas' })
    assert.equal(typeof sql, 'string', `${id} 未在 sql-catalog-operation 的目录语句表里登记`)
    assert.ok(sql.trim().length > 0, `${id} 的目录展示 SQL 为空`)
  }
})
