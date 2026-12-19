import test from 'node:test'
import assert from 'node:assert/strict'
import { parseOracleScript } from '../../../../src/host/data-sources/oracle/parse-script.mjs'
import { authorize } from '../../../../src/host/data-sources/oracle/policy.mjs'
import { collectOracleTemplateAst, normalizeOracleIdentifier } from '../../../../src/host/data-sources/oracle/template-ast.ts'

for (const sql of ['SELECT id FROM orders', 'WITH c AS (SELECT id FROM orders) SELECT id FROM c', 'SELECT "Item ID" FROM "Order Items"']) test(`shared Oracle parser preserves both consumers: ${sql}`, async () => {
  const parsed = await parseOracleScript(sql)
  assert.equal(parsed.invalid, false)
  assert.equal(parsed.units.length, 1)
  const authorized = await authorize(sql, 'HR'), features = await collectOracleTemplateAst(sql)
  assert.equal(authorized.kind, 'select')
  assert.ok(features)
  const table = sql.includes('Order Items') ? 'Order Items' : 'ORDERS'
  assert.ok(authorized.tables.includes(table.toUpperCase()), 'policy retains its existing table normalization')
  assert.ok(features.tables.includes(table))
  assert.equal(authorized.tables.includes('C'), false)
})

test('syntax diagnostics and multiple statements remain unverified for each consumer', async () => {
  for (const sql of ['SELECT FROM WHERE', 'SELECT id FROM orders; DELETE FROM orders;']) {
    const parsed = await parseOracleScript(sql)
    assert.ok(parsed.invalid || parsed.units.length !== 1)
    const authorized = await authorize(sql, 'HR')
    assert.equal(authorized.kind, 'write')
    assert.deepEqual(authorized.targets, [])
    // 模板特征提取不抛错，改为交回 { failed: true }，让上层把原因翻成人话（用户 2026-11-23）。
    assert.equal(await collectOracleTemplateAst(sql).then(result => result && 'failed' in result), true)
  }
})

test('parser exceptions propagate in policy but feature extraction keeps its optional fallback', async () => {
  await assert.rejects(parseOracleScript(null), TypeError)
  await assert.rejects(authorize(null, 'HR'), TypeError)
  assert.equal(await collectOracleTemplateAst(null).then(result => result && 'failed' in result), true)
  assert.equal((await parseOracleScript('SELECT 1 FROM DUAL')).invalid, false)
})

test('template identifier normalization retains whitespace and closed-quote semantics', () => {
  assert.equal(normalizeOracleIdentifier(' "Mixed Name" '), 'Mixed Name')
  assert.equal(normalizeOracleIdentifier(' unquoted '), 'UNQUOTED')
  assert.equal(normalizeOracleIdentifier('"unfinished'), '"UNFINISHED')
})
