import test from 'node:test'
import assert from 'node:assert/strict'
import { statement, tableStatsStatement } from '../src/host/data-sources/sqlserver/catalog-statement.mjs'

test('should list user schemas when reading the schema root', () => {
  const request = statement({ kind: 'schemas' })
  assert.match(request.sql, /sys\.schemas/)
  assert.match(request.sql, /NOT IN \('sys','INFORMATION_SCHEMA','guest'\)/)
  assert.deepEqual(request.params, [])
})

test('should read tables from sys.objects when a schema is selected', () => {
  const request = statement({ kind: 'tables', schema: 'sales' })
  assert.match(request.sql, /sys\.objects/)
  assert.match(request.sql, /o\.type IN \('U','V'\)/)
  assert.match(request.sql, /MS_Description/)
  assert.deepEqual(request.params, ['sales'])
})

test('should read columns and object metadata through OBJECT_ID parameters', () => {
  for (const kind of ['columns', 'table', 'browse']) {
    const request = statement({ kind, schema: 'sales', table: 'orders' })
    assert.match(request.sql, /sys\.columns/)
    assert.match(request.sql, /OBJECT_ID\(@p1 \+ '\.' \+ @p2\)/)
    assert.deepEqual(request.params, ['sales', 'orders'])
    // IDENTITY 是 T-SQL 保留字：裸别名会让整条语句报 Incorrect syntax near the keyword 'identity'。
    assert.doesNotMatch(request.sql, /AS identity\b/i, 'IDENTITY 别名必须加方括号')
    assert.match(request.sql, /AS \[identity\]/)
  }
})

test('should read indexes and constraints with the documented alias shape', () => {
  const indexes = statement({ kind: 'indexes', schema: 'sales', table: 'orders' })
  assert.match(indexes.sql, /sys\.indexes/)
  assert.match(indexes.sql, /INDEX_NAME/)
  assert.match(indexes.sql, /Non_unique/)
  const constraints = statement({ kind: 'constraints', schema: 'sales', table: 'orders' })
  assert.match(constraints.sql, /sys\.key_constraints/)
  assert.match(constraints.sql, /sys\.foreign_keys/)
  assert.match(constraints.sql, /sys\.check_constraints/)
})

test('should build statistics placeholders from the requested table list', () => {
  const request = tableStatsStatement({ schema: 'sales', tables: ['orders', 'items'] })
  assert.match(request.sql, /o\.name IN \(@p2,@p3\)/)
  assert.deepEqual(request.params, ['sales', 'orders', 'items'])
  assert.throws(() => tableStatsStatement({ schema: 'sales', tables: [] }), /缺少统计表名/)
})
