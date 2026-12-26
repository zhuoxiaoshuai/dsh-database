import test from 'node:test'
import assert from 'node:assert/strict'
import { dumpFileName, runSqlDump } from '../../../src/client/sql-dump-runner.ts'

const connection = { id: 'c1', generation: 1, dialect: 'mysql', live: true }

test('dump file name uses schema and timestamp', () => {
  const now = new Date(2026, 11, 21, 9, 8, 7)
  assert.equal(dumpFileName('order_center', now), 'order_center-dump-20261221-090807.sql')
  assert.equal(dumpFileName('a/b c', now), 'a_b_c-dump-20261221-090807.sql')
  assert.equal(dumpFileName('', now), 'database-dump-20261221-090807.sql')
})

test('runner pages chunks, prefixes tables and returns a single UTF-8 blob', async () => {
  const calls = []
  const bridge = {
    async sourceRequest(_connection, action, input) {
      calls.push({ action, input })
      if (input.table === 'orders' && input.offset === 0) return { sql: 'CREATE TABLE `orders` (id int);\nINSERT INTO `orders` VALUES (1);\n', rowsRead: 1, rowsWritten: 1, skippedLarge: 0, nextOffset: 1, done: false }
      if (input.table === 'orders') return { sql: 'INSERT INTO `orders` VALUES (2);\n', rowsRead: 1, rowsWritten: 1, skippedLarge: 0, nextOffset: 2, done: true }
      return { sql: 'INSERT INTO `users` VALUES (9);\n', rowsRead: 1, rowsWritten: 1, skippedLarge: 0, nextOffset: 1, done: true }
    },
  }
  const options = { structure: true, data: true, multiRow: true, dropTable: true, skipLarge: true }
  const result = await runSqlDump({ bridge, connection, schema: 'shop', tables: [{ name: 'orders' }, { name: 'users' }], options, signal: new AbortController().signal })
  const text = await result.blob.text()
  assert.equal(calls[0].action, 'sql-dump')
  assert.equal(calls[0].input.includeStructure, true)
  assert.equal(calls[1].input.includeStructure, false)
  assert.equal(calls[1].input.offset, 1)
  assert.equal(calls[2].input.table, 'users')
  assert.match(text, /^-- dsh-db-suite SQL dump\n-- schema: shop\n/)
  assert.match(text, /-- table: shop\.orders\nCREATE TABLE `orders`/)
  assert.match(text, /-- table: shop\.users\nINSERT INTO `users`/)
  assert.equal(result.tables, 2)
  assert.equal(result.rows, 3)
  assert.equal(result.truncated, undefined)
  assert.match(result.file, /^shop-dump-\d{8}-\d{6}\.sql$/)
})

test('runner stops at the row limit and marks the file header', async () => {
  const bridge = {
    async sourceRequest() {
      return { sql: 'INSERT INTO `big` VALUES (1);\n', rowsRead: 50000, rowsWritten: 50000, skippedLarge: 0, nextOffset: 50000, done: false }
    },
  }
  const result = await runSqlDump({
    bridge, connection, schema: 'shop', tables: [{ name: 'big' }, { name: 'other' }],
    options: { structure: true, data: true, multiRow: true, dropTable: true, skipLarge: true }, signal: new AbortController().signal,
  })
  assert.equal(result.truncated, 'rows')
  assert.match(await result.blob.text(), /-- truncated: reached 50000 rows limit/)
})