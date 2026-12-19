import test from 'node:test'
import assert from 'node:assert/strict'
import { appendManualRow, MANUAL_READ_MAX_BYTES } from '../../../../src/host/data-sources/result-budget.mjs'
import { archiveResultSet } from '../../../../src/client/sql/result-sets.ts'
import { annotateSqlResult, singleTableFromOrigins } from '../../../../src/host/sql-result-source.mjs'
import { isExplainSql, unwrapExplainSql, wrapExplainSql } from '../../../../src/shared/sql-text.ts'

const step = sql => ({ sql, kind: 'select', status: 'ok' })
const origin = (table, column, schema = 'app') => ({ schema, table, column })

test('manual result budget stops before retaining an oversized row', () => {
  const rows = []
  const next = appendManualRow(rows, 0, Infinity, ['x'.repeat(MANUAL_READ_MAX_BYTES)])
  assert.equal(next.truncated, true)
  assert.deepEqual(rows, [])
})

test('archiving keeps earlier result sets in run order', () => {
  let sets = archiveResultSet([], [step('select 1')], '结果 1', 'a')
  sets = archiveResultSet(sets, [step('select 2')], '结果 2', 'b')
  assert.deepEqual(sets.map(set => set.label), ['结果 1', '结果 2'])
  assert.equal(sets[0].steps[0].sql, 'select 1')
})

test('archiving skips an empty run and caps the kept sets', () => {
  assert.deepEqual(archiveResultSet([], [], '结果 1', 'a'), [])
  let sets = []
  for (let index = 1; index <= 12; index++) sets = archiveResultSet(sets, [step(`select ${index}`)], `结果 ${index}`, String(index), 10)
  assert.equal(sets.length, 10)
  assert.equal(sets[0].label, '结果 3')
  assert.equal(sets.at(-1).label, '结果 12')
})

test('metadata origins decide single-table without parsing the SQL', () => {
  assert.deepEqual(singleTableFromOrigins(2, [origin('t', 'id'), origin('t', 'name')]), { schema: 'app', table: 't' })
  // 计算列的原表为空（mysql2 的 orgTable 缺失）→ 不是单表原始字段。
  assert.equal(singleTableFromOrigins(2, [origin('t', 'id'), null]), undefined)
  // 多表投影 → 拒绝。
  assert.equal(singleTableFromOrigins(2, [origin('t', 'id'), origin('u', 'name')]), undefined)
  // 跨 schema 同名表 → 拒绝。
  assert.equal(singleTableFromOrigins(2, [origin('t', 'id'), origin('t', 'name', 'other')]), undefined)
  // 列数与来源数不一致（预览截断等）→ 拒绝。
  assert.equal(singleTableFromOrigins(3, [origin('t', 'id'), origin('t', 'name')]), undefined)
  assert.equal(singleTableFromOrigins(0, []), undefined)
  assert.equal(singleTableFromOrigins(1, [{ schema: '', table: '', column: 'x' }]), undefined)
})

test('mysql annotation trusts field metadata, so subqueries and comments no longer break it', async () => {
  const sql = 'SELECT `id`, `note` FROM `app`.`t` WHERE `id` IN (SELECT `ref` FROM `other`) /*!40101 LIMIT 10 */'
  const result = { columns: ['id', 'note'], rows: [['1', 'a']], sqlSource: { dialect: 'mysql', columns: [origin('t', 'id'), origin('t', 'note')] } }
  await annotateSqlResult(result, 'mysql', 'app', sql)
  assert.deepEqual(result.sqlSource.singleTable, { schema: 'app', table: 't' })

  const joined = { columns: ['id', 'note'], rows: [['1', 'a']], sqlSource: { dialect: 'mysql', columns: [origin('t', 'id'), origin('u', 'note')] } }
  await annotateSqlResult(joined, 'mysql', 'app', 'SELECT t.id, u.note FROM t JOIN u ON u.id = t.id')
  assert.equal(joined.sqlSource.singleTable, undefined)

  const computed = { columns: ['cnt'], rows: [['3']], sqlSource: { dialect: 'mysql', columns: [null] } }
  await annotateSqlResult(computed, 'mysql', 'app', 'SELECT COUNT(*) AS `cnt` FROM `t`')
  assert.equal(computed.sqlSource.singleTable, undefined)
})

test('annotation never invents a source when the driver reported none', async () => {
  const result = { columns: ['id'], rows: [['1']] }
  await annotateSqlResult(result, 'mysql', 'app', 'SELECT `id` FROM `app`.`t`')
  assert.equal(result.sqlSource, undefined)
})

test('wrapExplainSql adds dialect prefix and skips duplicate explain', () => {
  assert.equal(wrapExplainSql('mysql', 'SELECT 1'), 'EXPLAIN SELECT 1')
  assert.equal(wrapExplainSql('mysql', 'EXPLAIN SELECT 1'), 'EXPLAIN SELECT 1')
  assert.equal(wrapExplainSql('oracle', 'SELECT 1 FROM dual'), 'EXPLAIN PLAN FOR SELECT 1 FROM dual')
  assert.equal(wrapExplainSql('oracle', 'EXPLAIN PLAN FOR SELECT 1 FROM dual'), 'EXPLAIN PLAN FOR SELECT 1 FROM dual')
})

test('unwrapExplainSql strips outer explain for select checks', () => {
  assert.equal(unwrapExplainSql('EXPLAIN SELECT id FROM t'), 'SELECT id FROM t')
  assert.equal(unwrapExplainSql('EXPLAIN PLAN FOR SELECT id FROM t'), 'SELECT id FROM t')
  assert.equal(isExplainSql('  -- c\nEXPLAIN SELECT 1'), true)
})
