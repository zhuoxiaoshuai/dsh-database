import test from 'node:test'
import assert from 'node:assert/strict'
import { authorize, extractExplainSql, splitStatements } from '../../../../src/host/data-sources/sqlserver/policy.mjs'
import { stripGoBatches } from '../../../../src/host/data-sources/sqlserver/sql-shared.mjs'

test('should drop GO batch separators when they occupy their own line', () => {
  assert.deepEqual(splitStatements('SELECT 1\nGO\nSELECT 2\nGO 5'), ['SELECT 1', 'SELECT 2'])
  assert.equal(stripGoBatches("SELECT 'GO'\n-- GO\n/* GO */\nSELECT [GO] FROM t"), "SELECT 'GO'\n-- GO\n/* GO */\nSELECT [GO] FROM t")
})

test('should classify SELECT and CTE as read when no write target exists', async () => {
  const plain = await authorize('SELECT * FROM [dbo].[t] WHERE [a] = 1', 'dbo')
  assert.equal(plain.kind, 'select')
  assert.deepEqual(plain.tables, ['t'])
  const cte = await authorize('WITH c AS (SELECT * FROM [dbo].[t]) SELECT * FROM c', 'dbo')
  assert.equal(cte.kind, 'select')
  assert.deepEqual(cte.tables, ['t'])
})

test('should classify DML as write and extract targets when rows are modified', async () => {
  const insert = await authorize("INSERT INTO [dbo].[t] ([a]) VALUES (1)", 'dbo')
  assert.equal(insert.kind, 'write')
  assert.deepEqual(insert.targets, [{ schema: 'dbo', name: 't' }])
  const update = await authorize('UPDATE [dbo].[t] SET [a] = 1 WHERE [id] = 2', 'dbo')
  assert.equal(update.kind, 'write')
  assert.deepEqual(update.targets, [{ schema: 'dbo', name: 't' }])
  const remove = await authorize('DELETE FROM [dbo].[t] WHERE [id] = 2', 'dbo')
  assert.equal(remove.kind, 'write')
  assert.deepEqual(remove.targets, [{ schema: 'dbo', name: 't' }])
})

test('should reject dangerous statements instead of downgrading them to writes', async () => {
  for (const sql of [
    "EXEC xp_cmdshell 'dir'",
    'USE master',
    "SELECT * FROM OPENROWSET('SQLNCLI', 'Server=x', 'SELECT 1')",
    "BACKUP DATABASE t TO DISK = N'x.bak'",
    'DBCC CHECKDB',
    'GRANT SELECT ON t TO public',
    "WAITFOR DELAY '00:00:01'",
  ]) {
    await assert.rejects(authorize(sql, 'dbo'), /不允许执行该语句/, sql)
  }
})

test('should reject temp table writes when the target lifetime cannot be proven', async () => {
  await assert.rejects(authorize('UPDATE #tmp SET a = 1', 'dbo'), /临时表/)
})

test('should extract inner SQL from the display-only EXPLAIN wrapper', () => {
  assert.equal(extractExplainSql('EXPLAIN SELECT 1'), 'SELECT 1')
  assert.equal(extractExplainSql('explain\nSELECT 1;'), 'SELECT 1')
  assert.equal(extractExplainSql('SELECT 1'), '')
})
