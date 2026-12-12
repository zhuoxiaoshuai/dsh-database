import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { openSqlite, sqliteDialect } from '../src/host/data-sources/sqlite/driver.mjs'
import { assertWritableTargets } from '../src/host/query.mjs'

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-sqlite-write-'))
  const file = join(dir, 'library.db')
  const db = new DatabaseSync(file)
  db.exec(`
    CREATE TABLE authors (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE books (id INTEGER PRIMARY KEY, author_id INTEGER NOT NULL, title TEXT NOT NULL);
    CREATE VIEW book_titles AS SELECT title FROM books;
    INSERT INTO authors (id, name) VALUES (1, 'Ada');
    INSERT INTO books (id, author_id, title) VALUES (1, 1, 'Notes');
  `)
  db.close()
  return { dir, file, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

/** 与 query.mjs 的 appendRow 契约一致。 */
function appendRow(rows, bytes, limit, values) {
  if (rows.length >= limit) return { rows, bytes, truncated: true }
  return { rows: [...rows, values], bytes: bytes + 1, truncated: false }
}

const withRoots = async run => {
  const previous = process.env.DSH_SQLITE_ROOTS
  const fixtureData = fixture()
  process.env.DSH_SQLITE_ROOTS = fixtureData.dir
  try {
    await run(fixtureData)
  } finally {
    if (previous === undefined) delete process.env.DSH_SQLITE_ROOTS
    else process.env.DSH_SQLITE_ROOTS = previous
    fixtureData.cleanup()
  }
}

test('should write rows and report the affected count when the file is opened writable', async () => {
  await withRoots(async ({ dir, file }) => {
    const connection = openSqlite({ filePath: file }, { roots: [dir] })
    try {
      assert.equal(await sqliteDialect.executeWrite(connection, "INSERT INTO books (id, author_id, title) VALUES (2, 1, 'Engines')"), 1)
      assert.equal(await sqliteDialect.executeWrite(connection, "UPDATE books SET title = 'Kernel' WHERE id = 2"), 1)
      assert.equal(await sqliteDialect.executeWrite(connection, 'DELETE FROM books WHERE id = 2'), 1)
      const rows = await sqliteDialect.runSelect(connection, 'SELECT COUNT(*) AS total FROM books', [], 10, appendRow)
      assert.deepEqual(rows.rows, [['1']])
    } finally {
      await sqliteDialect.destroy(connection)
    }
  })
})

test('should refuse writes when the same file is opened read-only', async () => {
  await withRoots(async ({ dir, file }) => {
    const connection = openSqlite({ filePath: file, readOnly: true }, { roots: [dir] })
    try {
      await assert.rejects(sqliteDialect.executeWrite(connection, "DELETE FROM books WHERE id = 1"), /readonly/i)
      await assert.rejects(sqliteDialect.executeManual(connection, 'CREATE TABLE blocked (id INTEGER)'), /readonly/i)
    } finally {
      await sqliteDialect.destroy(connection)
    }
  })
})

test('should run manual writes and DDL while keeping result sets readable', async () => {
  await withRoots(async ({ dir, file }) => {
    const connection = openSqlite({ filePath: file }, { roots: [dir] })
    try {
      await sqliteDialect.prepareManual(connection, 'main')
      const inserted = await sqliteDialect.executeManual(connection, "INSERT INTO books (id, author_id, title) VALUES (2, 1, 'Engines')")
      assert.deepEqual(inserted.columns, [])
      assert.equal(inserted.affectedRows, 1)

      const created = await sqliteDialect.executeManual(connection, 'CREATE TABLE tags (id INTEGER PRIMARY KEY, name TEXT)')
      assert.equal(created.affectedRows, 0)

      // RETURNING 是结果集，必须按读通道返回列与行。
      const returning = await sqliteDialect.executeManual(connection, "INSERT INTO tags (id, name) VALUES (1, 'db') RETURNING id, name")
      assert.deepEqual(returning.columns, ['id', 'name'])
      assert.deepEqual(returning.rows, [['1', 'db']])
    } finally {
      await sqliteDialect.destroy(connection)
    }
  })
})

test('should commit or roll back explicit transactions through the session hooks', async () => {
  await withRoots(async ({ file }) => {
    const connection = await sqliteDialect.openQuery({ filePath: file })
    try {
      await sqliteDialect.executeManual(connection, 'BEGIN')
      await sqliteDialect.executeManual(connection, "INSERT INTO books (id, author_id, title) VALUES (2, 1, 'Engines')")
      await connection.commit()
      const kept = await sqliteDialect.runSelect(connection, 'SELECT COUNT(*) AS total FROM books', [], 10, appendRow)
      assert.deepEqual(kept.rows, [['2']])

      await sqliteDialect.executeManual(connection, 'BEGIN')
      await sqliteDialect.executeManual(connection, 'DELETE FROM books')
      await connection.rollback()
      const keptAfterRollback = await sqliteDialect.runSelect(connection, 'SELECT COUNT(*) AS total FROM books', [], 10, appendRow)
      assert.deepEqual(keptAfterRollback.rows, [['2']])
      // 没有活动事务时 commit/rollback 不应把成功路径变成失败。
      await connection.commit()
      await connection.rollback()
    } finally {
      await sqliteDialect.destroy(connection)
    }
  })
})

test('should accept plain tables and reject views when write targets are verified', async () => {
  await withRoots(async ({ dir, file }) => {
    const connection = openSqlite({ filePath: file }, { roots: [dir] })
    try {
      await sqliteDialect.verifyWritableTargets(connection, [{ schema: 'main', name: 'books' }], assertWritableTargets)
      await assert.rejects(
        sqliteDialect.verifyWritableTargets(connection, [{ schema: 'main', name: 'book_titles' }], assertWritableTargets),
        /视图只读/,
      )
      await assert.rejects(
        sqliteDialect.verifyWritableTargets(connection, [{ schema: 'main', name: 'missing' }], assertWritableTargets),
        /无法确认写入目标/,
      )
    } finally {
      await sqliteDialect.destroy(connection)
    }
  })
})

test('should surface sqlite errors without pretending a write succeeded', async () => {
  await withRoots(async ({ dir, file }) => {
    const connection = openSqlite({ filePath: file }, { roots: [dir] })
    try {
      await assert.rejects(sqliteDialect.executeWrite(connection, 'INSERT INTO books (id) VALUES (1)'), /NOT NULL/)
      const failedManual = await sqliteDialect.executeManual(connection, 'INSERT INTO books (id) VALUES (1)').then(() => null, error => error)
      assert.ok(failedManual, '手动写入失败必须抛错')
      assert.equal(failedManual.effect, 'none')
      assert.equal(failedManual.sent, true)
    } finally {
      await sqliteDialect.destroy(connection)
    }
  })
})
