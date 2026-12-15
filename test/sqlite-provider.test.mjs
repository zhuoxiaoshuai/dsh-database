import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { getDataSource as getSqlDataSource } from './helpers/runtime-providers.mjs'
import { getSqlRules } from '../src/host/data-sources/sql-rules.mjs'
import { authorizeStatement } from '../src/host/query-policy.mjs'
import { validateConnection, connectionFingerprint } from '../src/shared/connection-input.ts'
import { sqliteSource } from '../src/shared/data-sources/sqlite.ts'

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-sqlite-provider-'))
  const file = join(dir, 'library.db')
  const db = new DatabaseSync(file)
  db.exec(`
    CREATE TABLE authors (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE books (id INTEGER PRIMARY KEY, author_id INTEGER NOT NULL, title TEXT NOT NULL);
    CREATE UNIQUE INDEX books_title ON books (title);
    INSERT INTO authors (id, name) VALUES (1, 'Ada');
    INSERT INTO books (id, author_id, title) VALUES (1, 1, 'Notes');
  `)
  db.close()
  return { dir, file, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

const appendRow = (rows, bytes, limit, values) => rows.length >= limit
  ? { rows, bytes, truncated: true }
  : { rows: [...rows, values], bytes: bytes + 1, truncated: false }

test('should register SQLite as a SQL provider with manual maintenance enabled when the registry is built', () => {
  const provider = getSqlDataSource('sqlite')
  assert.equal(provider.id, 'sqlite')
  assert.equal(provider.family, 'sql')
  assert.equal(provider.capabilities.dataMaintenance, true)
  assert.equal(provider.capabilities.structureMaintenance, true)
  assert.equal(provider.runtime.transport({}), 'process')
  assert.equal(provider.runtime.terminateOnCancel, true)
  assert.equal(provider.runtime.requiresPassword, false)
  assert.equal(provider.driver.sql.id, 'sqlite')
  assert.equal(provider.driver.sql.identifierCase, 'preserve')
  assert.equal(provider.driver.sql.quote('a"b'), '"a""b"')
})

test('should authorise reads and classify writes when SQLite policy receives SQL', async () => {
  assert.equal((await authorizeStatement('sqlite', 'SELECT id FROM books', 'main')).kind, 'select')
  assert.equal((await authorizeStatement('sqlite', 'EXPLAIN QUERY PLAN SELECT * FROM books', 'main')).kind, 'explain')
  const deletion = await authorizeStatement('sqlite', 'DELETE FROM books', 'main')
  assert.equal(deletion.kind, 'write')
  assert.deepEqual(deletion.targets, [{ schema: 'main', name: 'books' }])
  assert.equal((await authorizeStatement('sqlite', 'CREATE TABLE t (id INTEGER)', 'main')).kind, 'write')
  assert.equal(getSqlRules('sqlite').quote('a"b'), getSqlDataSource('sqlite').driver.sql.quote('a"b'))
})

test('should open the file, read catalog and write rows when the provider driver is used', async () => {
  const { dir, file, cleanup } = fixture()
  const previous = process.env.DSH_SQLITE_ROOTS
  process.env.DSH_SQLITE_ROOTS = dir
  const driver = getSqlDataSource('sqlite').driver
  let connection, readOnly
  try {
    connection = driver.openCatalog({ filePath: file })
    const probe = await driver.probe(connection)
    assert.match(probe.version, /^\d+\.\d+\.\d+$/)
    assert.match(String(probe.database).toLowerCase(), /library\.db$/)
    const catalog = getSqlDataSource('sqlite').catalog
    const tables = await catalog.read(connection, { kind: 'tables' }, undefined)
    assert.deepEqual(tables.items.map(item => item.name), ['authors', 'books'])
    const columns = await catalog.read(connection, { kind: 'columns', table: 'books' }, undefined)
    assert.deepEqual(columns.primaryKeys, ['id'])
    const indexes = await catalog.read(connection, { kind: 'indexes', table: 'books' }, undefined)
    assert.ok(indexes.indexes.values.some(item => item.name === 'books_title' && item.unique))
    const result = await driver.runSelect(connection, 'SELECT id, title FROM books ORDER BY id', [], 10, appendRow)
    assert.deepEqual(result.columns, ['id', 'title'])
    assert.deepEqual(result.rows, [['1', 'Notes']])
    await driver.prepareWrite(connection, 'main')
    assert.equal(await driver.executeWrite(connection, "INSERT INTO authors (id, name) VALUES (2, 'Linus')"), 1)
    const written = await driver.runSelect(connection, 'SELECT COUNT(*) AS total FROM authors', [], 10, appendRow)
    assert.deepEqual(written.rows, [['2']])

    // 同一文件以只读方式打开时必须拒绝写入。
    readOnly = driver.openQuery({ filePath: file, readOnly: true })
    await assert.rejects(driver.executeWrite(readOnly, 'DELETE FROM authors'), /readonly/i)
  } finally {
    if (connection) await driver.destroy(connection)
    if (readOnly) await driver.destroy(readOnly)
    if (previous === undefined) delete process.env.DSH_SQLITE_ROOTS
    else process.env.DSH_SQLITE_ROOTS = previous
    cleanup()
  }
})

test('should expose manual maintenance metadata when SQLite provider is used', async () => {
  const { dir, file, cleanup } = fixture()
  const previous = process.env.DSH_SQLITE_ROOTS
  process.env.DSH_SQLITE_ROOTS = dir
  const provider = getSqlDataSource('sqlite')
  const connection = provider.maintenance.open({ filePath: file })
  try {
    const metadata = provider.maintenance.inspect(connection, 'main', 'books')
    assert.deepEqual(metadata.primaryKeys, ['id'])
    assert.ok(metadata.indexes.values.some(item => item.name === 'books_title'))
    assert.deepEqual(provider.maintenance.privileges(connection, 'main', 'books', {}), { insert: true, update: true, delete: true })
    assert.throws(() => provider.maintenance.inspect(connection, 'main', 'missing'), /不存在/)
  } finally {
    await provider.maintenance.close(connection)
    if (previous === undefined) delete process.env.DSH_SQLITE_ROOTS
    else process.env.DSH_SQLITE_ROOTS = previous
    cleanup()
  }
})

test('should normalise file connections without host or port when validating input', () => {
  const input = validateConnection({ name: '', dialect: 'sqlite', filePath: 'C:\\data\\app.db', environment: 'sit', readOnly: true })
  assert.equal(input.dialect, 'sqlite')
  assert.equal(input.filePath, 'C:\\data\\app.db')
  assert.equal(input.host, '')
  assert.equal(input.port, 0)
  assert.equal(input.database, 'main')
  assert.equal(input.name, 'SQLite · app.db')
  assert.throws(() => validateConnection({ name: '', dialect: 'sqlite', filePath: '', environment: 'sit' }), /有效的 SQLite 文件/)
  assert.equal(connectionFingerprint({ ...input, username: '' }).includes('C:\\data\\app.db'), true)
  assert.equal(sqliteSource.connection.requiresPassword, false)
})
