import test from 'node:test'
import assert from 'node:assert/strict'
import { sameSqlExperience } from '../../../../src/shared/sql-experience.ts'
import { sqlKnowledgeProvider } from '../../../../src/host/data-sources/sql-knowledge.ts'

const sql = 'SELECT id FROM orders WHERE id = 1'

test('protected SQL regions and identifier case cannot be changed by annotation', () => {
  for (const [a,b,dialect] of [
    ["SELECT 'A' FROM dual", "SELECT 'a' FROM dual", 'oracle'],
    ["SELECT 'a  b' FROM dual", "SELECT 'a b' FROM dual", 'oracle'],
    ['SELECT "UserName" FROM "Accounts"', 'SELECT "USERNAME" FROM "ACCOUNTS"', 'oracle'],
    ['SELECT * FROM Foo', 'SELECT * FROM foo', 'mysql'],
    ['SELECT /*!40101 SQL_NO_CACHE */ * FROM t', 'SELECT * FROM t', 'mysql'],
    ['SELECT /*+ FULL(t) */ * FROM t', 'SELECT * FROM t', 'oracle'],
    ['SELECT a < = b FROM t', 'SELECT a <= b FROM t', 'mysql'],
    ['SELECT 1', 'SELECT 1 /*', 'mysql'],
  ]) assert.equal(sameSqlExperience(a,b,dialect), false, a)
})

test('comments, case and formatting stay the same SQL experience', () => {
  assert.equal(sameSqlExperience(sql, `-- 按主键\n${sql}`, 'mysql'), true)
  assert.equal(sameSqlExperience(sql, 'select  id  from  orders  where  id = 1', 'mysql'), true)
  assert.equal(sameSqlExperience(`select id\nfrom orders\nwhere id = 1`, sql, 'mysql'), true)
})

test('a changed condition is a different SQL experience', () => {
  assert.equal(sameSqlExperience(sql, 'SELECT id FROM orders WHERE id = 2', 'mysql'), false)
  assert.equal(sameSqlExperience(sql, 'SELECT id FROM customers WHERE id = 1', 'mysql'), false)
  assert.equal(sameSqlExperience(sql, "SELECT id FROM orders WHERE id = '1'", 'mysql'), false)
})

test('SQL provider decodes search without a raw Store dispatcher', async () => {
  let seen
  const result = await sqlKnowledgeProvider('mysql').dispatch({ searchSummaries(...args) { seen = args; return [{ id: 'one' }] } }, 'connection', { action: 'template-search', query: 'orders' })
  assert.deepEqual(result, { items: [{ id: 'one' }] })
  assert.deepEqual(seen, ['orders', 'mysql', 'connection'])
})
