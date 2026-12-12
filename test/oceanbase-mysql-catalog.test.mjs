import test from 'node:test'
import assert from 'node:assert/strict'
import { getDataSource } from './helpers/runtime-providers.mjs'
import { catalogStatementFor } from '../src/host/sql-catalog-operation.ts'
import { statement as mysqlStatement } from '../src/host/data-sources/mysql/catalog-statement.mjs'

/** MySQL 侧真实支持的目录入参；tables 额外覆盖 SHOW 不可用的回退分支。 */
const requests = [
  { kind: 'schemas' },
  { kind: 'tables', schema: 'app' },
  { kind: 'tables', schema: 'app', showTables: false },
  { kind: 'schema', schema: 'app' },
  { kind: 'columns', schema: 'app', table: 'orders' },
  { kind: 'indexes', schema: 'app', table: 'orders' },
  { kind: 'table', schema: 'app', table: 'orders' },
  { kind: 'browse', schema: 'app', table: 'orders' },
]

test('should reuse the MySQL catalog module when the provider is assembled', () => {
  assert.equal(getDataSource('oceanbase-mysql').catalog, getDataSource('mysql').catalog)
})

test('should expose catalog statement, read and table stats hooks on the provider', () => {
  const catalog = getDataSource('oceanbase-mysql').catalog
  for (const hook of ['statement', 'read', 'tableStats']) assert.equal(typeof catalog[hook], 'function', hook)
})

test('should point catalog display statements at the MySQL dialect for every supported request', () => {
  for (const request of requests) {
    assert.deepEqual(catalogStatementFor('oceanbase-mysql', request), mysqlStatement(request), `${request.kind} 目录展示语句应与 MySQL 一致`)
  }
})

test('should delegate table stats to the MySQL implementation', () => {
  const catalog = getDataSource('oceanbase-mysql').catalog
  assert.equal(catalog.tableStats, getDataSource('mysql').catalog.tableStats)
})

test('should reject the same unsupported inputs as MySQL', () => {
  for (const request of [{ kind: 'nope', schema: 'app' }, { kind: 'tables', schema: '' }]) {
    const message = fn => { try { fn() } catch (error) { return error.message } return '' }
    assert.equal(message(() => catalogStatementFor('oceanbase-mysql', request)), message(() => mysqlStatement(request)), request.kind)
  }
})
