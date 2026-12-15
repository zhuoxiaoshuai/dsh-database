import test from 'node:test'
import assert from 'node:assert/strict'
import { annotateSqlResult, singleTableFromOrigins } from '../src/host/sql-result-source.mjs'

const origin = (table, column, schema = 'app') => ({ schema, table, column })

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
