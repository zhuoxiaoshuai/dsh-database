import test from 'node:test'
import assert from 'node:assert/strict'
import { authorize, extractExplainSql, splitStatements } from '../../../../src/host/data-sources/postgresql/policy.mjs'

test('should keep a dollar-quoted function body inside one statement when splitting', () => {
  const sql = 'CREATE FUNCTION f() RETURNS int AS $$ BEGIN; RETURN 1; END $$ LANGUAGE plpgsql;'
  const parts = splitStatements(sql, 'postgresql')
  assert.equal(parts.length, 1)
  assert.match(parts[0], /RETURN 1/)
  assert.equal(splitStatements('SELECT $$a;b$$; SELECT 2', 'postgresql').length, 2)
})

test('should collect base tables and skip CTE names when authorizing a select', async () => {
  const policy = await authorize('WITH recent AS (SELECT 1 AS id) SELECT o.id FROM app.orders o JOIN public.items i ON i.id = o.id', 'app')
  assert.equal(policy.kind, 'select')
  assert.ok(policy.tables.includes('orders'))
  assert.ok(policy.tables.includes('items'))
  assert.ok(!policy.tables.includes('recent'))
})

test('should carry write targets for update statements', async () => {
  const policy = await authorize('UPDATE app.orders SET note = $1 WHERE id = $2', 'app')
  assert.equal(policy.kind, 'write')
  assert.deepEqual(policy.targets, [{ schema: 'app', name: 'orders' }])
})

test('should not prove forbidden statements safe', async () => {
  const forbidden = [
    "COPY app.orders TO '/tmp/x'",
    "SELECT pg_read_file('/etc/passwd')",
    'CREATE EXTENSION hstore',
    'SET ROLE postgres',
    'DISCARD ALL',
  ]
  for (const sql of forbidden) {
    const policy = await authorize(sql, 'app')
    assert.equal(policy.kind, 'write', sql)
    assert.deepEqual(policy.tables, [], sql)
  }
})

test('should treat select into a table as a write', async () => {
  for (const sql of ['SELECT * INTO t2 FROM app.orders', 'SELECT id INTO TEMP t2 FROM app.orders']) {
    const policy = await authorize(sql, 'app')
    assert.equal(policy.kind, 'write', sql)
    assert.deepEqual(policy.tables, [], sql)
  }
})

test('should reject data-modifying CTEs instead of proving them read-only', async () => {
  const statements = [
    'WITH x AS (INSERT INTO app.orders (id) VALUES (1) RETURNING id) SELECT * FROM x',
    'WITH x AS (UPDATE app.orders SET note = $1 RETURNING id) SELECT * FROM x',
    'WITH x AS (DELETE FROM app.orders RETURNING id) SELECT * FROM x',
  ]
  for (const sql of statements) {
    const policy = await authorize(sql, 'app')
    assert.equal(policy.kind, 'write', sql)
    assert.deepEqual(policy.tables, [], sql)
  }
})

test('should collect base tables inside a read-only CTE body', async () => {
  const policy = await authorize('WITH recent AS (SELECT id FROM app.orders) SELECT id FROM recent', 'app')
  assert.equal(policy.kind, 'select')
  assert.ok(policy.tables.includes('orders'), JSON.stringify(policy.tables))
  assert.ok(!policy.tables.includes('recent'))
})

test('should collect base tables inside a FROM subquery', async () => {
  const policy = await authorize('SELECT x.id FROM (SELECT id FROM app.orders) x', 'app')
  assert.equal(policy.kind, 'select')
  assert.ok(policy.tables.includes('orders'), JSON.stringify(policy.tables))
})

test('should keep select into inside literals read-only', async () => {
  const policy = await authorize("SELECT note FROM app.orders WHERE note = 'into t2'", 'app')
  assert.equal(policy.kind, 'select')
  assert.ok(policy.tables.includes('orders'))
})

test('should ignore the forbidden keywords when they only appear in literals or comments', async () => {
  const policy = await authorize("SELECT note FROM app.orders WHERE note = 'COPY pg_read_file' -- DISCARD ALL", 'app')
  assert.equal(policy.kind, 'select')
  assert.ok(policy.tables.includes('orders'))
})

test('should extract the inner statement from EXPLAIN forms', () => {
  assert.equal(extractExplainSql('EXPLAIN ANALYZE SELECT 1'), 'SELECT 1')
  assert.equal(extractExplainSql('EXPLAIN (FORMAT JSON, ANALYZE) SELECT 1'), 'SELECT 1')
  assert.equal(extractExplainSql('EXPLAIN VERBOSE SELECT 1'), 'SELECT 1')
  assert.equal(extractExplainSql('SELECT 1'), '')
})
