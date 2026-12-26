import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { read } from '../../../src/host/data-sources/oracle/catalog.mjs'
import { oracleDialect } from '../../../src/host/data-sources/oracle/driver.mjs'
import { createSessionManager } from '../../../src/host/session-manager.mjs'
import { SchemaCache } from '../../../src/client/schema/schema-cache.ts'
import { ConnectionService } from '../../../src/host/connection-service.ts'
import { memoryPasswordProtector } from '../../support/memory-password-protector.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
import { connectionInput } from '../../support/connection.mjs'
import { mkdtempSync, rmSync, existsSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { closeSqlite, openSqlite, probeSqlite, readSqliteCatalog, runSqliteSelect, sql, sqliteRoots, sqliteDialect } from '../../../src/host/data-sources/sqlite/driver.mjs'
import { read as readSqliteCatalogRead } from '../../../src/host/data-sources/sqlite/catalog.mjs'
import { getDataSource as getSqlDataSource } from '../../support/runtime-providers.mjs'
import { withEnv } from '../../support/with-env.mjs'
import { createDdlPlan } from '../../../src/host/ddl-plan.mjs'
import { createDmlPlan } from '../../../src/host/dml-plan.mjs'
import { initialPickDirectory, pickSqliteFile, WINDOWS_PICKER_SCRIPT } from '../../../src/host/sqlite-picker.ts'
import { getSqlRules } from '../../../src/host/data-sources/sql-rules.mjs'
import { authorizeStatement } from '../../../src/host/query-policy.mjs'
import { validateConnection, connectionFingerprint } from '../../../src/shared/connection-input.ts'
import { sqliteSource } from '../../../src/shared/data-sources/sqlite.ts'
import { assertWritableTargets } from '../../../src/host/query.mjs'

// ---- oracle-connection-isolation.test.mjs ----
{
const tick=()=>new Promise(resolve=>setImmediate(resolve))

test('Oracle session initialization runs once and idle time or healthy recovery adds no SQL', async t=>{
  const statements=[]
  const db={isHealthy:()=>true,execute:async sql=>{statements.push(sql);return {rows:[['SERVICE']]}}}
  const sessions=createSessionManager({dialect:'oracle',createCatalog:async()=>db,destroy:async()=>{},probe:conn=>oracleDialect.probe(conn)})
  t.after(()=>sessions.close())
  await sessions.ensureCatalog()
  assert.equal(statements.length,2)
  assert.equal(statements.filter(sql=>sql.startsWith('ALTER SESSION')).length,1)
  t.mock.timers.enable({apis:['setTimeout','setInterval','Date'],now:1000})
  t.mock.timers.tick(600000)
  await sessions.recoverCatalog()
  assert.equal(statements.length,2)
})

test('editor requests only explicitly referenced table columns, without whole schema prewarming',async()=>{
  let statements=0
  const db={callTimeout:5000,execute:async()=>{statements++;return {rows:[]}}}
  const connection={id:'oracle',generation:'g',dialect:'oracle',live:true}
  const cache=new SchemaCache(async (_connection,input)=>input.kind==='tables'
    ? {items:['A','B','C'].map(name=>({name,kind:'TABLE'})),collectedAt:'',source:'fixture'}
    : read(db,input),{emitCoalesceMs:0})
  try {
    cache.warmSchema(connection,'APP')
    await tick();assert.equal(statements,0)
    cache.prefetchColumns(connection,'APP',['A','B','C'])
    for(let i=0;i<100 && cache.readiness(connection,'APP').columnsReady<3;i++)await tick()
    assert.equal(cache.readiness(connection,'APP').columnsReady,3)
    assert.equal(statements,3)
    assert.ok(cache.columnsSnapshot(connection,'APP','A'))
    assert.equal(cache.detailSnapshot(connection,'APP','A'),undefined)
    await cache.loadTable(connection,'APP','A')
    assert.ok(cache.detailSnapshot(connection,'APP','A').indexes)
    assert.ok(statements>3,'opening details must perform its own complete read')
  }finally{cache.cancelPending()}
})

test('healthy slow Oracle metadata respects the aggregate budget and does not replace the Worker',async t=>{
  const workers=[]
  class Transport extends EventEmitter {
    terminated=false;statements=[]
    postMessage(message){
      if(message.cancel)return
      if(!message.requestId){queueMicrotask(()=>this.emit('message',{ready:true,result:{version:'19c-fixture',database:'APP',databases:[],elapsedMs:1}}));return}
      const db={callTimeout:5000,execute:async sql=>{this.statements.push(sql);await new Promise(resolve=>setTimeout(resolve,1800));return {rows:[]}}}
      void read(db,message.input).then(result=>this.emit('message',{requestId:message.requestId,result}),error=>this.emit('message',{requestId:message.requestId,error:error.message}))
    }
    async terminate(){this.terminated=true;this.emit('exit',0);return 0}
  }
  const service=new ConnectionService(()=>true,temporaryDirectory(t,'oracle-budget-'),undefined,memoryPasswordProtector,undefined,undefined,()=>{const worker=new Transport();workers.push(worker);return worker})
  t.after(()=>service.dispose())
  const connection=await service.open(connectionInput({dialect:'oracle',database:'APP',port:1521}),false)
  t.mock.timers.enable({apis:['setTimeout','Date'],now:1000})
  let finished=false
  const pending=service.request(connection.id,connection.generation,'catalog',{kind:'table',schema:'APP',table:'SLOW',detailScope:'full'}).finally(()=>{finished=true})
  await tick()
  for(let i=0;i<9 && !finished;i++){t.mock.timers.tick(1800);await tick()}
  const result=await pending
  assert.equal(workers[0].terminated,false)
  assert.ok(workers[0].statements.length<9)
  assert.equal(result.typeContext.typeRevisions.status,'unavailable')
  assert.equal(service.list()[0].generation,connection.generation)
  assert.equal(service.list()[0].live,true)
})
}

// ---- sqlite-driver.test.mjs ----
{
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

test('should honor SQLite table detailScope for definition, storage, indexes and keys', async () => {
  const { dir, file, cleanup } = fixture()
  const db = openSqlite({ filePath: file }, { roots: [dir] })
  try {
    const definition = await readSqliteCatalogRead(db, { kind: 'table', schema: 'main', table: 'books', detailScope: 'definition' })
    assert.equal(definition.definition.status, 'actual')
    assert.match(definition.definition.values[0].ddl, /CREATE TABLE books/i)

    const missing = await readSqliteCatalogRead(db, { kind: 'table', schema: 'main', table: 'missing', detailScope: 'definition' })
    assert.equal(missing.definition.status, 'unavailable')

    const storage = await readSqliteCatalogRead(db, { kind: 'table', schema: 'main', table: 'books', detailScope: 'storage' })
    assert.equal(storage.storage.status, 'unavailable')
    assert.match(storage.storage.reason, /不提供/)

    const indexes = await readSqliteCatalogRead(db, { kind: 'table', schema: 'main', table: 'books', detailScope: 'indexes' })
    assert.equal(indexes.indexes.status, 'actual')
    assert.ok(indexes.indexes.values.some(item => item.name === 'books_title'))

    const keys = await readSqliteCatalogRead(db, { kind: 'table', schema: 'main', table: 'books', detailScope: 'keys' })
    assert.deepEqual(keys.columns.map(column => column.name), ['id', 'author_id', 'title', 'price'])
    assert.equal(keys.indexes.status, 'actual')
    assert.deepEqual(keys.primaryKeys, ['id'])
  } finally {
    closeSqlite(db)
    cleanup()
  }
})

test('should honor cancellation before SQLite catalog reads', async () => {
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(
    () => readSqliteCatalogRead({ prepare() { throw new Error('取消后不应访问驱动') } }, { kind: 'tables' }, controller.signal),
    error => error.cancelled === true && /读取已取消/.test(error.message),
  )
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
}

// ---- sqlite-maintenance.test.mjs ----
{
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

async function withMaintenance(t, run) {
  const fixtureData = fixture()
  withEnv(t, { DSH_SQLITE_ROOTS: fixtureData.dir })
  const provider = getSqlDataSource('sqlite')
  const connection = provider.maintenance.open({ filePath: fixtureData.file })
  try {
    await run({ ...fixtureData, provider, connection })
  } finally {
    await provider.maintenance.close(connection)
    fixtureData.cleanup()
  }
}

test('should plan and create a table, then read it back from the dictionary', async (t) => {
  await withMaintenance(t, async ({ provider, connection }) => {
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

test('should plan add column, indexes and rename against the real dictionary', async (t) => {
  await withMaintenance(t, async ({ provider, connection }) => {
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

test('should clear a table with DELETE and drop it without leaving metadata behind', async (t) => {
  await withMaintenance(t, async ({ provider, connection }) => {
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

test('should refuse operations that would need a table rebuild', async (t) => {
  await withMaintenance(t, async ({ provider, connection }) => {
    const before = provider.maintenance.inspect(connection, 'main', 'books')
    assert.throws(() => createDdlPlan('sqlite', 'main', 'books', [{ kind: 'modifyColumn', column: { name: 'title', type: 'VARCHAR(500)', nullable: true } }], before), /新建表后迁移/)
    assert.throws(() => createDdlPlan('sqlite', 'main', 'books', [{ kind: 'addConstraint', name: 'books_uq', type: 'unique', columns: ['title'] }], before), /不支持通过结构维护/)
    assert.throws(() => createDdlPlan('sqlite', 'main', 'books', [{ kind: 'comment', comment: '说明' }], before), /不支持表注释/)
  })
})

test('should insert a CSV batch in one transaction and roll the whole batch back on failure', async (t) => {
  await withMaintenance(t, async ({ provider, connection }) => {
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

test('should update, insert and roll back a record through the maintenance session', async (t) => {
  await withMaintenance(t, async ({ provider, connection }) => {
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
}

// ---- sqlite-picker.test.mjs ----
{
test('Windows picker script offers open and save dialogs with SQLite filters', () => {
  assert.match(WINDOWS_PICKER_SCRIPT, /System\.Windows\.Forms/)
  assert.match(WINDOWS_PICKER_SCRIPT, /OpenFileDialog/)
  assert.match(WINDOWS_PICKER_SCRIPT, /SaveFileDialog/)
  assert.match(WINDOWS_PICKER_SCRIPT, /\*\.db;\*\.sqlite;\*\.sqlite3/)
  // 选择参数走 stdin，脚本里不许出现命令行拼接的请求变量。
  assert.match(WINDOWS_PICKER_SCRIPT, /\[Console\]::In\.ReadToEnd\(\)/)
  assert.doesNotMatch(WINDOWS_PICKER_SCRIPT, /\$env:DSH_PICK_REQUEST/)
})

test('initial directory falls back to the first existing root', () => {
  const { directory, cleanup } = temporaryDirectory('sqlite-pick-init-')
  try {
    assert.equal(initialPickDirectory(undefined, [directory]), directory)
    assert.equal(initialPickDirectory(join(directory, 'nested', 'app.db'), [directory]), directory)
    assert.equal(initialPickDirectory(undefined, [join(directory, 'missing')]), '')
  } finally { cleanup() }
})

test('pick opens the dialog without any preconfigured roots', async () => {
  const { directory, cleanup } = temporaryDirectory('sqlite-pick-no-roots-')
  try {
    const target = join(directory, 'app.db')
    writeFileSync(target, '')
    const result = await pickSqliteFile({ mode: 'open', roots: [], platform: 'win32', run: async () => target })
    assert.deepEqual(result, { path: target })
  } finally { cleanup() }
})

test('pick treats empty stdout as cancel', async () => {
  const { directory, cleanup } = temporaryDirectory('sqlite-pick-cancel-')
  try {
    const result = await pickSqliteFile({ mode: 'open', roots: [directory], platform: 'win32', run: async () => '' })
    assert.deepEqual(result, { cancelled: true })
  } finally { cleanup() }
})

test('pick enforces extension and allow-list on the selected path', async () => {
  const { directory, cleanup } = temporaryDirectory('sqlite-pick-guard-')
  const outside = temporaryDirectory('sqlite-pick-outside-')
  try {
    const txt = join(directory, 'notes.txt')
    writeFileSync(txt, 'x')
    await assert.rejects(pickSqliteFile({ mode: 'open', roots: [directory], platform: 'win32', run: async () => txt }), /只支持 \.db/)
    const outsideFile = join(outside.directory, 'app.db')
    writeFileSync(outsideFile, 'x')
    await assert.rejects(pickSqliteFile({ mode: 'open', roots: [directory], platform: 'win32', run: async () => outsideFile }), /不在允许目录内/)
  } finally { cleanup(); outside.cleanup() }
})

test('pick creates an empty database file for new mode and refuses to overwrite data', async () => {
  const { directory, cleanup } = temporaryDirectory('sqlite-pick-new-')
  try {
    const created = join(directory, 'created.db')
    const result = await pickSqliteFile({ mode: 'new', roots: [directory], platform: 'win32', run: async () => created })
    assert.deepEqual(result, { path: created })
    assert.equal(existsSync(created), true)
    assert.equal(statSync(created).size, 0)

    // 0 字节文件是刚建的空库，允许继续选中。
    const again = await pickSqliteFile({ mode: 'new', roots: [directory], platform: 'win32', run: async () => created })
    assert.deepEqual(again, { path: created })

    const filled = join(directory, 'filled.db')
    writeFileSync(filled, 'data')
    await assert.rejects(pickSqliteFile({ mode: 'new', roots: [directory], platform: 'win32', run: async () => filled }), /文件已存在/)
  } finally { cleanup() }
})

test('picked path is returned as typed, not lower-cased by the allow-list check', async () => {
  const { directory, cleanup } = temporaryDirectory('sqlite-pick-case-')
  try {
    const target = resolve(directory, 'MyData.db')
    writeFileSync(target, '')
    const result = await pickSqliteFile({ mode: 'open', roots: [directory], platform: 'win32', run: async () => target })
    assert.deepEqual(result, { path: target })
  } finally { cleanup() }
})
}

// ---- sqlite-provider.test.mjs ----
{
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

test('should open the file, read catalog and write rows when the provider driver is used', async (t) => {
  const { dir, file, cleanup } = fixture()
  withEnv(t, { DSH_SQLITE_ROOTS: dir })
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
    cleanup()
  }
})

test('should expose manual maintenance metadata when SQLite provider is used', async (t) => {
  const { dir, file, cleanup } = fixture()
  withEnv(t, { DSH_SQLITE_ROOTS: dir })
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
}

// ---- sqlite-write.test.mjs ----
{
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

const withRoots = async (t, run) => {
  const fixtureData = fixture()
  withEnv(t, { DSH_SQLITE_ROOTS: fixtureData.dir })
  try {
    await run(fixtureData)
  } finally {
    fixtureData.cleanup()
  }
}

test('should write rows and report the affected count when the file is opened writable', async (t) => {
  await withRoots(t, async ({ dir, file }) => {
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

test('should refuse writes when the same file is opened read-only', async (t) => {
  await withRoots(t, async ({ dir, file }) => {
    const connection = openSqlite({ filePath: file, readOnly: true }, { roots: [dir] })
    try {
      await assert.rejects(sqliteDialect.executeWrite(connection, "DELETE FROM books WHERE id = 1"), /readonly/i)
      await assert.rejects(sqliteDialect.executeManual(connection, 'CREATE TABLE blocked (id INTEGER)'), /readonly/i)
    } finally {
      await sqliteDialect.destroy(connection)
    }
  })
})

test('should run manual writes and DDL while keeping result sets readable', async (t) => {
  await withRoots(t, async ({ dir, file }) => {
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

test('should commit or roll back explicit transactions through the session hooks', async (t) => {
  await withRoots(t, async ({ file }) => {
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

test('should accept plain tables and reject views when write targets are verified', async (t) => {
  await withRoots(t, async ({ dir, file }) => {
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

test('should surface sqlite errors without pretending a write succeeded', async (t) => {
  await withRoots(t, async ({ dir, file }) => {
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
}
