import test from 'node:test'
import assert from 'node:assert/strict'
import { authorize, extractExplainSql, splitStatements } from '../src/host/data-sources/oceanbase-mysql/policy.mjs'
import { authorize as mysqlAuthorize, extractExplainSql as mysqlExtractExplainSql, splitStatements as mysqlSplitStatements } from '../src/host/data-sources/mysql/policy.mjs'

const CLUSTER_ERROR = { message: 'OceanBase MySQL 连接不支持集群级语句。' }
/** 只比较跨方言应当一致的三个字段，targets 等实现细节不在对拍范围。 */
const comparable = policy => ({ kind: policy.kind, tables: policy.tables, sql: policy.sql })

test('should reject every cluster-level statement when it heads the statement', async () => {
  const statements = [
    'ALTER SYSTEM SET rootservice_list = "1.1.1.1:2882"',
    'CREATE TENANT t1',
    'DROP TENANT t1',
    'ALTER TENANT t1 SET VARIABLES ob_read_consistency = "STRONG"',
    'CREATE RESOURCE UNIT u1 MAX_CPU 1',
    'DROP RESOURCE POOL p1',
    'BOOTSTRAP',
    'FLASHBACK TABLE orders TO BEFORE DROP',
  ]
  for (const statement of statements) {
    await assert.rejects(authorize(statement, 'app'), CLUSTER_ERROR, statement)
  }
})

test('should still reject cluster-level statements when comments lead the statement', async () => {
  await assert.rejects(authorize('/* hint */ ALTER SYSTEM BOOTSTRAP', 'app'), CLUSTER_ERROR)
  await assert.rejects(authorize('-- c\nCREATE TENANT t1', 'app'), CLUSTER_ERROR)
  await assert.rejects(authorize('# c\nbootstrap', 'app'), CLUSTER_ERROR)
})

test('should not reject ordinary statements that merely mention tenant or resource pool', async () => {
  const selected = await authorize('SELECT * FROM tenant', 'app')
  assert.equal(selected.kind, 'select')
  const pool = await authorize('SELECT resource_pool FROM t', 'app')
  assert.equal(pool.kind, 'select')

  const inserted = await authorize('INSERT INTO tenant (id) VALUES (1)', 'app')
  assert.equal(inserted.kind, 'write')
  assert.ok(inserted.tables.includes('tenant'))
})

test('should match MySQL on the same select and update when authorizing', async () => {
  for (const [statement, schema] of [
    ['SELECT o.id FROM app.orders o JOIN app.items i ON i.id = o.id', 'app'],
    ['UPDATE app.orders SET note = ? WHERE id = ?', 'app'],
  ]) {
    assert.deepEqual(comparable(await authorize(statement, schema)), comparable(await mysqlAuthorize(statement, schema)), statement)
  }
})

test('should share explain extraction and statement splitting with MySQL', () => {
  assert.equal(extractExplainSql('EXPLAIN SELECT 1'), mysqlExtractExplainSql('EXPLAIN SELECT 1'))
  assert.equal(extractExplainSql('EXPLAIN SELECT 1'), 'SELECT 1')
  assert.deepEqual(splitStatements('SELECT 1; SELECT 2'), mysqlSplitStatements('SELECT 1; SELECT 2'))
  assert.equal(splitStatements('SELECT 1; SELECT 2').length, 2)
})
