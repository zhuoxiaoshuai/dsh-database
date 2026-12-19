import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { closeSqlite, openSqlite, probeSqlite, readSqliteCatalog, runSqliteSelect, sql, sqliteRoots } from '../../../src/host/data-sources/sqlite/driver.mjs'

/** 临时目录与真实 SQLite 文件：不依赖网络，也不污染仓库。 */
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-sqlite-'))
  const file = join(dir, 'seed.db')
  const db = new DatabaseSync(file)
  db.exec(`
    CREATE TABLE authors (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE books (id INTEGER PRIMARY KEY, author_id INTEGER NOT NULL, title TEXT NOT NULL, price REAL);
    CREATE UNIQUE INDEX books_title ON books (title);
    INSERT INTO authors (id, name) VALUES (1, 'Ada'), (2, 'Linus');
    INSERT INTO books (id, author_id, title, price) VALUES (1, 1, 'Notes', 9.5), (2, 2, 'Kernel', 12), (3, 1, 'Engines', 20);
  `)
  db.close()
  return { dir, file, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

/** 与 query.mjs 的 appendRow 契约一致：累计行/字节并给出截断标记。 */
function appendRow(rows, bytes, limit, values) {
  if (rows.length >= limit) return { rows, bytes, truncated: true }
  const next = [...rows, values]
  return { rows: next, bytes: bytes + 1, truncated: false }
}

test('should expose SQLite identity and SQL hooks when the dialect is consumed', () => {
  assert.equal(sql.id, 'sqlite')
  assert.equal(sql.identifierCase, 'preserve')
  assert.equal(sql.quote('a"b'), '"a""b"')
  assert.equal(sql.bindPlaceholder(), '?')
  assert.equal(sql.limitClause(10, 20), 'LIMIT 10 OFFSET 20')
  // 脚本拆分由方言提供，触发器体必须整条保留。
  assert.deepEqual(sql.splitScript('BEGIN; COMMIT;'), ['BEGIN', 'COMMIT'])
  assert.equal(sql.splitScript('CREATE TRIGGER t AFTER INSERT ON books BEGIN SELECT 1; END; SELECT 2').length, 2)
})

test('should resolve configured roots and stay empty when unset', () => {
  const roots = sqliteRoots({ DSH_SQLITE_ROOTS: ['C:\\data', 'D:\\backup'].join(delimiter) })
  assert.equal(roots.length, 2)
  assert.deepEqual(sqliteRoots({}), [], '未配置时为空数组，表示不限制目录，而不是猜默认目录')
})

test('should open any picked file when the roots are unset', () => {
  const { file, cleanup } = fixture()
  const db = openSqlite({ filePath: file, readOnly: true }, { roots: [] })
  try {
    assert.match(probeSqlite(db).version, /^\d+\.\d+\.\d+$/)
  } finally {
    closeSqlite(db)
    cleanup()
  }
})

test('should open a whitelisted file read-only when the connection is locked', () => {
  const { dir, file, cleanup } = fixture()
  const db = openSqlite({ filePath: file, readOnly: true }, { roots: [dir] })
  try {
    const probe = probeSqlite(db)
    assert.match(probe.version, /^\d+\.\d+\.\d+$/)
    assert.match(probe.database.toLowerCase(), /seed\.db$/)
    assert.throws(() => db.exec('CREATE TABLE blocked (id INTEGER)'), '只读连接必须拒绝写语句')
  } finally {
    closeSqlite(db)
    cleanup()
  }
})

test('should reject files outside a configured whitelist and unsupported extensions', () => {
  const { dir, file, cleanup } = fixture()
  try {
    const outside = join(tmpdir(), 'outside.db')
    assert.throws(() => openSqlite({ filePath: outside }, { roots: [dir] }), /不在允许目录内/)
    assert.throws(() => openSqlite({ filePath: join(dir, 'seed.txt') }, { roots: [dir] }), /扩展名不在允许范围/)
    // 未配置白名单时不限制位置，但扩展名仍要校验。
    assert.throws(() => openSqlite({ filePath: join(dir, 'seed.txt') }, { roots: [] }), /扩展名不在允许范围/)
  } finally {
    cleanup()
  }
})

test('should read tables, columns and indexes from sqlite_master when catalog is requested', () => {
  const { dir, file, cleanup } = fixture()
  const db = openSqlite({ filePath: file }, { roots: [dir] })
  try {
    const schemas = readSqliteCatalog(db, { kind: 'schemas' })
    assert.deepEqual(schemas.items.map(item => item.name), ['main'])

    const tables = readSqliteCatalog(db, { kind: 'tables' })
    assert.deepEqual(tables.items.map(item => item.name).sort(), ['authors', 'books'])
    assert.equal(tables.items.every(item => item.kind === 'TABLE'), true)

    const columns = readSqliteCatalog(db, { kind: 'columns', table: 'books' })
    assert.deepEqual(columns.columns.map(column => column.name), ['id', 'author_id', 'title', 'price'])
    assert.equal(columns.columns[0].key, 'PRI')
    assert.equal(columns.columns[2].nullable, false)

    const indexes = readSqliteCatalog(db, { kind: 'indexes', table: 'books' })
    const unique = indexes.indexes.values.find(item => item.name === 'books_title')
    assert.equal(unique?.unique, true)
    assert.deepEqual(unique?.columns, ['title'])
  } finally {
    closeSqlite(db)
    cleanup()
  }
})

test('should return formatted rows and a truncation flag when select hits the limit', () => {
  const { dir, file, cleanup } = fixture()
  const db = openSqlite({ filePath: file }, { roots: [dir] })
  try {
    const result = runSqliteSelect(db, 'SELECT id, title, price FROM books ORDER BY id', [], 2, appendRow)
    assert.deepEqual(result.columns, ['id', 'title', 'price'])
    assert.deepEqual(result.rows, [['1', 'Notes', '9.5'], ['2', 'Kernel', '12']])
    assert.equal(result.truncated, true)
    const full = runSqliteSelect(db, 'SELECT COUNT(*) AS total FROM books', [], 10, appendRow)
    assert.deepEqual(full.rows, [['3']])
    assert.equal(full.truncated, false)
  } finally {
    closeSqlite(db)
    cleanup()
  }
})

test('should surface sqlite errors instead of returning empty rows when select is invalid', () => {
  const { dir, file, cleanup } = fixture()
  const db = openSqlite({ filePath: file }, { roots: [dir] })
  try {
    assert.throws(() => runSqliteSelect(db, 'SELECT missing FROM books', [], 10, appendRow), /missing/)
  } finally {
    closeSqlite(db)
    cleanup()
  }
})

test('should keep pragma reads and large integers readable when rows are formatted', () => {
  const { dir, file, cleanup } = fixture()
  const db = openSqlite({ filePath: file }, { roots: [dir] })
  try {
    const pragma = runSqliteSelect(db, 'PRAGMA table_info("books")', [], 10, appendRow)
    assert.equal(pragma.columns[1], 'name')
    assert.ok(pragma.rows.some(row => row[1] === 'title'))
    // 超过 Number.MAX_SAFE_INTEGER 的整数必须原样保留，而不是抛错或丢精度。
    const big = runSqliteSelect(db, 'SELECT 9007199254740993 AS big', [], 10, appendRow)
    assert.deepEqual(big.rows, [['9007199254740993']])
  } finally {
    closeSqlite(db)
    cleanup()
  }
})
