import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveEditorTableAt, resolveEditorTableSelection } from '../../../src/client/sql/table-ref.ts'

const connection = { id: 'c1', generation: 'g1', name: 'c1', dialect: 'mysql', environment: 'sit', database: 'app', live: true }
const tables = {
  app: [
    { name: 'demo', kind: 'table' },
    { name: 'orders', kind: 'view' },
  ],
  APP: [{ name: 'EMP', kind: 'table' }],
}
const cache = { tablesSnapshot: (_connection, schema) => tables[schema] }

function lookup(sql, needle, overrides = {}) {
  const from = sql.indexOf(needle)
  assert.ok(from >= 0, `needle ${needle} must exist in ${sql}`)
  return resolveEditorTableSelection({
    sql,
    from,
    to: from + needle.length,
    dialect: 'mysql',
    connection,
    cache,
    schema: 'app',
    schemas: ['app'],
    ...overrides,
  })
}

test('resolveEditorTableSelection resolves an exact table or view selection', () => {
  const sql = 'SELECT * FROM demo WHERE id = 1'
  assert.deepEqual(lookup(sql, 'demo'), { schema: 'app', table: 'demo' })
  assert.deepEqual(lookup('SELECT * FROM orders', 'orders'), { schema: 'app', table: 'orders' })
  assert.deepEqual(lookup('SELECT * FROM `demo`', '`demo`'), { schema: 'app', table: 'demo' })
  assert.deepEqual(lookup('SELECT * FROM  demo ', ' demo '), { schema: 'app', table: 'demo' })
})

test('resolveEditorTableSelection resolves qualified and dialect-quoted selections', () => {
  const mysqlSql = 'SELECT * FROM app.demo'
  assert.deepEqual(lookup(mysqlSql, 'app.demo'), { schema: 'app', table: 'demo' })
  assert.deepEqual(lookup('SELECT * FROM `app`.`demo`', '`app`.`demo`'), { schema: 'app', table: 'demo' })
  const oracleSql = 'SELECT * FROM "APP"."EMP"'
  assert.deepEqual(lookup(oracleSql, '"APP"."EMP"', { dialect: 'oracle', schema: 'APP', schemas: ['APP'] }), { schema: 'APP', table: 'EMP' })
  assert.deepEqual(lookup('SELECT * FROM [APP].[EMP]', '[APP].[EMP]', { dialect: 'sqlserver', schema: 'APP', schemas: ['APP'] }), { schema: 'APP', table: 'EMP' })
})

test('resolveEditorTableSelection rejects statements, columns and partial chains', () => {
  assert.equal(lookup('SELECT * FROM demo WHERE id = 1', 'SELECT * FROM demo WHERE id = 1'), undefined)
  assert.equal(lookup('SELECT id FROM orders', 'id'), undefined)
  assert.equal(lookup('SELECT demo.id FROM demo', 'demo.id'), undefined)
  assert.equal(lookup('SELECT app.demo.id FROM app.demo', 'app.demo.id'), undefined)
  assert.equal(lookup('SELECT * FROM demo WHERE', 'demo WHERE'), undefined)
})

test('resolveEditorTableSelection ignores literals, comments, unknown names and other schemas', () => {
  assert.equal(lookup("SELECT 'demo' FROM demo", "'demo'"), undefined)
  assert.equal(lookup('SELECT * FROM demo -- demo\n', 'demo -- demo'), undefined)
  assert.equal(lookup('SELECT * FROM missing', 'missing'), undefined)
  assert.equal(lookup('SELECT * FROM other.demo', 'demo', { schemas: ['app'] }), undefined)
  assert.equal(lookup('SELECT * FROM other.demo', 'other.demo', { schemas: ['app'] }), undefined)
})

test('resolveEditorTableAt still resolves a table reference under the pointer', () => {
  const sql = 'SELECT * FROM demo WHERE id = 1'
  const demo = sql.indexOf('demo') + 1
  assert.deepEqual(resolveEditorTableAt({ sql, offset: demo, dialect: 'mysql', connection, cache, schema: 'app', schemas: ['app'] }), { schema: 'app', table: 'demo' })
  const id = sql.indexOf('id') + 1
  assert.equal(resolveEditorTableAt({ sql, offset: id, dialect: 'mysql', connection, cache, schema: 'app', schemas: ['app'] }), undefined)
})