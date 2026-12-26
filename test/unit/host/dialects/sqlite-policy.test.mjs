import test from 'node:test'
import assert from 'node:assert/strict'
import { authorize, extractExplainSql, splitStatements } from '../../../../src/host/data-sources/sqlite/policy.mjs'

const MULTI_STATEMENT = /不支持一次执行多条语句/

test('should classify plain reads as select when statement only reads', async () => {
  for (const sql of [
    'SELECT id, title FROM books',
    '  with recent as (select * from books) select * from recent',
    'VALUES (1), (2)',
    'TABLE books',
    'SELECT "insert" AS word FROM books',
    "SELECT 'delete from books' AS note",
    '/* delete */ SELECT 1',
  ]) {
    const result = await authorize(sql, 'main')
    assert.equal(result.kind, 'select', sql)
  }
})

test('should classify DML as write and extract write targets when rows are modified', async () => {
  const insert = await authorize("INSERT INTO books (id, title) VALUES (9, 'x')", 'main')
  assert.equal(insert.kind, 'write')
  assert.deepEqual(insert.targets, [{ schema: 'main', name: 'books' }])

  const replace = await authorize("REPLACE INTO books (id, title) VALUES (1, 'x')", 'main')
  assert.equal(replace.kind, 'write')
  assert.deepEqual(replace.targets, [{ schema: 'main', name: 'books' }])

  const update = await authorize("UPDATE books SET title = 'x' WHERE id = 1", 'main')
  assert.equal(update.kind, 'write')
  assert.deepEqual(update.targets, [{ schema: 'main', name: 'books' }])

  const qualified = await authorize("UPDATE main.books SET title = 'x'", 'main')
  assert.deepEqual(qualified.targets, [{ schema: 'main', name: 'books' }])

  const quoted = await authorize('DELETE FROM "books" WHERE id = 1', 'main')
  assert.equal(quoted.kind, 'write')
  assert.deepEqual(quoted.targets, [{ schema: 'main', name: 'books' }])

  // CTE 引导的写入同样按写处理，并识别出目标表。
  const cte = await authorize('WITH gone AS (SELECT id FROM books) DELETE FROM books', 'main')
  assert.equal(cte.kind, 'write')
  assert.deepEqual(cte.targets, [{ schema: 'main', name: 'books' }])
})

test('should list referenced tables so table locks can match reads and writes', async () => {
  const read = await authorize('SELECT b.id FROM "books" b JOIN authors a ON a.id = b.author_id', 'main')
  assert.deepEqual(read.tables, ['books', 'authors'])

  // CTE 名不是目标表，不能进表锁名单。
  const cte = await authorize('with recent as (select * from books) select * from recent', 'main')
  assert.deepEqual(cte.tables, ['books'])

  // 写入要同时带上目标表和来源表，否则只锁到一半。
  const insert = await authorize('INSERT INTO books (id, title) SELECT id, name FROM authors', 'main')
  assert.deepEqual(insert.tables, ['books', 'authors'])
  assert.deepEqual(insert.targets, [{ schema: 'main', name: 'books' }])
})

test('should classify DDL and unknown statements as write without targets', async () => {
  for (const sql of [
    'CREATE TABLE t (id INTEGER)',
    'DROP TABLE books',
    'ALTER TABLE books ADD COLUMN note TEXT',
    'ATTACH DATABASE "other.db" AS other',
    'DETACH DATABASE other',
    'VACUUM',
    'REINDEX books_title',
    'ANALYZE',
  ]) {
    const result = await authorize(sql, 'main')
    assert.equal(result.kind, 'write', sql)
    assert.deepEqual(result.targets, [], sql)
  }
})

test('should treat read pragmas as select and mutating pragmas as write', async () => {
  // PRAGMA 读返回结果集，按 select 授权才能走查询通道（不是 MySQL 的 SHOW 通道）。
  assert.equal((await authorize('PRAGMA table_info("books")', 'main')).kind, 'select')
  for (const sql of ['PRAGMA user_version = 7', 'PRAGMA journal_mode = WAL']) {
    assert.equal((await authorize(sql, 'main')).kind, 'write', sql)
  }
})

test('should extract the inner select of explain query plan when explaining', async () => {
  assert.equal(extractExplainSql('EXPLAIN QUERY PLAN SELECT * FROM books'), 'SELECT * FROM books')
  assert.equal(extractExplainSql('EXPLAIN SELECT 1'), 'SELECT 1')
  assert.equal(extractExplainSql('SELECT 1'), '')
  const explained = await authorize('EXPLAIN QUERY PLAN SELECT * FROM books', 'main')
  assert.equal(explained.kind, 'explain')
  await assert.rejects(authorize('EXPLAIN QUERY PLAN DELETE FROM books', 'main'), /EXPLAIN/)
})

test('should reject multi statement payloads', async () => {
  await assert.rejects(authorize('SELECT 1; DELETE FROM books', 'main'), MULTI_STATEMENT)
  await assert.rejects(authorize('DELETE FROM books; SELECT 1', 'main'), MULTI_STATEMENT)
})

test('should authorise a trigger DDL as one write statement', async () => {
  // 触发器体内的分号不能把整条 DDL 误判成多语句。
  const trigger = "CREATE TRIGGER touch AFTER INSERT ON books BEGIN UPDATE books SET title = 'x'; END"
  const result = await authorize(trigger, 'main')
  assert.equal(result.kind, 'write')
  assert.deepEqual(result.targets, [])
})

test('should split scripts at semicolons while keeping trigger bodies intact', () => {
  assert.deepEqual(
    splitStatements('BEGIN; INSERT INTO books (id) VALUES (1); COMMIT;'),
    ['BEGIN', 'INSERT INTO books (id) VALUES (1)', 'COMMIT'],
  )
  // 触发器体内的分号不是语句边界；字符串里的分号也不是。
  const script = `CREATE TRIGGER touch AFTER INSERT ON books BEGIN
    UPDATE books SET title = 'a;b';
    INSERT INTO authors (id, name) VALUES (2, 'y');
  END;
  INSERT INTO authors (id, name) VALUES (3, 'z');`
  const parts = splitStatements(script)
  assert.equal(parts.length, 2)
  assert.match(parts[0], /^CREATE TRIGGER touch/)
  assert.match(parts[0], /END$/)
  assert.equal(parts[1], "INSERT INTO authors (id, name) VALUES (3, 'z')")
})
