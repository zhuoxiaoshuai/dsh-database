import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { getDataSource as getSqlDataSource } from './helpers/runtime-providers.mjs'
import { createDdlPlan } from '../src/host/ddl-plan.mjs'
import { createDmlPlan } from '../src/host/dml-plan.mjs'

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-sqlite-maintenance-'))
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

const emptyMeta = () => ({ columns: [], indexes: { status: 'actual', values: [] }, constraints: { status: 'actual', values: [] } })

async function withMaintenance(run) {
  const fixtureData = fixture()
  const previous = process.env.DSH_SQLITE_ROOTS
  process.env.DSH_SQLITE_ROOTS = fixtureData.dir
  const provider = getSqlDataSource('sqlite')
  const connection = provider.maintenance.open({ filePath: fixtureData.file })
  try {
    await run({ ...fixtureData, provider, connection })
  } finally {
    await provider.maintenance.close(connection)
    if (previous === undefined) delete process.env.DSH_SQLITE_ROOTS
    else process.env.DSH_SQLITE_ROOTS = previous
    fixtureData.cleanup()
  }
}

test('should plan and create a table, then read it back from the dictionary', async () => {
  await withMaintenance(async ({ provider, connection }) => {
    const plan = createDdlPlan('sqlite', 'main', 'notes', [{
      kind: 'createTable',
      columns: [{ name: 'id', type: 'INTEGER', nullable: false }, { name: 'title', type: 'TEXT', nullable: true }],
      primary: ['id'],
    }], emptyMeta())
    assert.equal(plan.steps[0].sql, 'CREATE TABLE "main"."notes" ("id" INTEGER NOT NULL, "title" TEXT NULL, PRIMARY KEY ("id"))')
    await provider.maintenance.executeDdl(connection, plan.steps[0].sql)
    const metadata = provider.maintenance.inspect(connection, 'main', 'notes')
    assert.deepEqual(metadata.columns.map(column => column.name), ['id', 'title'])
    assert.deepEqual(metadata.primaryKeys, ['id'])
  })
})

test('should plan add column, indexes and rename against the real dictionary', async () => {
  await withMaintenance(async ({ provider, connection }) => {
    const before = provider.maintenance.inspect(connection, 'main', 'books')
    const addColumn = createDdlPlan('sqlite', 'main', 'books', [{ kind: 'addColumn', column: { name: 'price', type: 'REAL', nullable: true } }], before)
    assert.equal(addColumn.steps[0].sql, 'ALTER TABLE "main"."books" ADD "price" REAL NULL')
    await provider.maintenance.executeDdl(connection, addColumn.steps[0].sql)

    const withPrice = provider.maintenance.inspect(connection, 'main', 'books')
    assert.deepEqual(withPrice.columns.map(column => column.name), ['id', 'author_id', 'title', 'price'])

    const addIndex = createDdlPlan('sqlite', 'main', 'books', [{ kind: 'addIndex', name: 'books_price', columns: ['price'], unique: false }], withPrice)
    assert.equal(addIndex.steps[0].sql, 'CREATE INDEX "books_price" ON "books" ("price")')
    await provider.maintenance.executeDdl(connection, addIndex.steps[0].sql)
    const indexed = provider.maintenance.inspect(connection, 'main', 'books')
    assert.ok(indexed.indexes.values.some(item => item.name === 'books_price'))

    const dropIndex = createDdlPlan('sqlite', 'main', 'books', [{ kind: 'dropIndex', name: 'books_price' }], indexed)
    assert.equal(dropIndex.steps[0].sql, 'DROP INDEX "main"."books_price"')
    await provider.maintenance.executeDdl(connection, dropIndex.steps[0].sql)

    const renamed = createDdlPlan('sqlite', 'main', 'books', [{ kind: 'renameTable', name: 'tomes' }], provider.maintenance.inspect(connection, 'main', 'books'))
    assert.equal(renamed.steps[0].sql, 'ALTER TABLE "main"."books" RENAME TO "tomes"')
    await provider.maintenance.executeDdl(connection, renamed.steps[0].sql)
    assert.deepEqual(provider.maintenance.inspect(connection, 'main', 'tomes').primaryKeys, ['id'])
  })
})

test('should clear a table with DELETE and drop it without leaving metadata behind', async () => {
  await withMaintenance(async ({ provider, connection }) => {
    const before = provider.maintenance.inspect(connection, 'main', 'books')
    const truncate = createDdlPlan('sqlite', 'main', 'books', [{ kind: 'truncateTable' }], before)
    assert.equal(truncate.destructive, true)
    assert.equal(truncate.steps[0].sql, 'DELETE FROM "main"."books"')
    await provider.maintenance.executeDdl(connection, truncate.steps[0].sql)
    assert.deepEqual(await provider.maintenance.peekDdl(connection, 'main', 'books'), [])

    const drop = createDdlPlan('sqlite', 'main', 'books', [{ kind: 'dropTable' }], provider.maintenance.inspect(connection, 'main', 'books'))
    await provider.maintenance.executeDdl(connection, drop.steps[0].sql)
    assert.deepEqual(provider.maintenance.inspect(connection, 'main', 'books', true).columns, [])
  })
})

test('should refuse operations that would need a table rebuild', async () => {
  await withMaintenance(async ({ provider, connection }) => {
    const before = provider.maintenance.inspect(connection, 'main', 'books')
    assert.throws(() => createDdlPlan('sqlite', 'main', 'books', [{ kind: 'modifyColumn', column: { name: 'title', type: 'VARCHAR(500)', nullable: true } }], before), /新建表后迁移/)
    assert.throws(() => createDdlPlan('sqlite', 'main', 'books', [{ kind: 'addConstraint', name: 'books_uq', type: 'unique', columns: ['title'] }], before), /不支持通过结构维护/)
    assert.throws(() => createDdlPlan('sqlite', 'main', 'books', [{ kind: 'comment', comment: '说明' }], before), /不支持表注释/)
  })
})

test('should insert a CSV batch in one transaction and roll the whole batch back on failure', async () => {
  await withMaintenance(async ({ provider, connection }) => {
    const operations = provider.maintenance
    const before = operations.inspect(connection, 'main', 'authors')
    const plan = createDmlPlan('sqlite', 'main', 'authors', {
      kind: 'insert',
      rows: [{ id: '10', name: 'A' }, { id: '11', name: 'B' }, { id: '12', name: 'C' }],
    }, before)
    await operations.prepareDml(connection, plan)
    assert.equal(await operations.executeDml(connection, plan), 3)
    await operations.commit(connection)
    assert.equal(connection.prepare('SELECT COUNT(*) AS total FROM main.authors').get().total, 4)

    const duplicate = createDmlPlan('sqlite', 'main', 'authors', {
      kind: 'insert',
      rows: [{ id: '20', name: 'D' }, { id: '11', name: 'duplicate' }],
    }, before)
    await operations.prepareDml(connection, duplicate)
    await assert.rejects(operations.executeDml(connection, duplicate))
    await operations.rollback(connection)
    assert.equal(connection.prepare('SELECT COUNT(*) AS total FROM main.authors').get().total, 4)
  })
})

test('should update, insert and roll back a record through the maintenance session', async () => {
  await withMaintenance(async ({ provider, connection }) => {
    const operations = provider.maintenance
    const before = operations.inspect(connection, 'main', 'authors')

    const update = createDmlPlan('sqlite', 'main', 'authors', { kind: 'update', values: { name: 'Ada L' }, original: { id: '1', name: 'Ada' } }, before)
    await operations.prepareDml(connection, update)
    assert.equal(await operations.executeDml(connection, update), 1)
    await operations.commit(connection)
    assert.equal(connection.prepare("SELECT name FROM main.authors WHERE id = 1").get().name, 'Ada L')

    const insert = createDmlPlan('sqlite', 'main', 'authors', { kind: 'insert', values: { id: '3', name: 'Grace' } }, before)
    await operations.prepareDml(connection, insert)
    assert.equal(await operations.executeDml(connection, insert), 1)
    await operations.commit(connection)
    assert.equal(connection.prepare('SELECT COUNT(*) AS total FROM main.authors').get().total, 2)

    const remove = createDmlPlan('sqlite', 'main', 'authors', { kind: 'delete', original: { id: '3', name: 'Grace' } }, before)
    await operations.prepareDml(connection, remove)
    assert.equal(await operations.executeDml(connection, remove), 1)
    await operations.rollback(connection)
    assert.equal(connection.prepare('SELECT COUNT(*) AS total FROM main.authors').get().total, 2)
  })
})
