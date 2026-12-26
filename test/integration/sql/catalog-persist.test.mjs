import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { CatalogPersistStore, catalogPersistKey, CATALOG_PERSIST_FILE } from '../../../src/host/catalog-persist.ts'
import { ConnectionService } from '../../../src/host/connection-service.ts'
import { ConnectionCatalogGateway } from '../../../src/host/connection-catalog-gateway.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
import { connectionInput } from '../../support/connection.mjs'
import { executeDmlOp, saveDmlOperations } from '../../../src/client/execute-dml.ts'
import { canReplaySqlRun } from '../../../src/client/sql/run-snapshot.ts'
import { DatabaseSync } from 'node:sqlite'
import { Maintenance } from '../../../src/host/maintenance.mjs'
import { SqlTemplateStore } from '../../../src/host/sql-template-store.ts'

// ---- catalog-persist.test.mjs ----
{
function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), 'dsh-catalog-persist-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

const tables = (...names) => ({ items: names.map(name => ({ name, kind: 'table' })), source: 'show', collectedAt: '2026-11-13T00:00:00.000Z' })

test('should return a snapshot from disk when a new store instance starts', t => {
  const root = workspace(t)
  const first = new CatalogPersistStore({ root })
  assert.equal(first.enabled, true)
  first.set('key-1', tables('orders', 'users'), { connectionId: 'conn-1', kind: 'tables', schema: 'shop' })
  first.dispose()

  const second = new CatalogPersistStore({ root })
  assert.deepEqual(second.get('key-1'), tables('orders', 'users'))
  second.dispose()
})

test('should ignore and recycle an entry older than the ttl', t => {
  const root = workspace(t)
  let now = 1_000
  const store = new CatalogPersistStore({ root, now: () => now, ttlMs: 5_000, flushDelayMs: 0 })
  store.set('key-1', tables('orders'), { connectionId: 'conn-1', kind: 'tables', schema: 'shop' })
  assert.ok(store.get('key-1'))
  now += 5_000
  assert.equal(store.get('key-1'), undefined)
  assert.equal(store.size, 0, '过期条目应被就地回收')
  store.dispose()
})

test('should drop every snapshot of one connection without touching others', t => {
  const root = workspace(t)
  const store = new CatalogPersistStore({ root })
  store.set('a', tables('t1'), { connectionId: 'conn-1', kind: 'tables', schema: 's1' })
  store.set('b', tables('t2'), { connectionId: 'conn-1', kind: 'tables', schema: 's2' })
  store.set('c', tables('t3'), { connectionId: 'conn-2', kind: 'tables', schema: 's1' })
  assert.equal(store.drop({ connectionId: 'conn-1' }), 2)
  assert.equal(store.get('a'), undefined)
  assert.equal(store.get('b'), undefined)
  assert.ok(store.get('c'))

  store.set('d', tables('t4'), { connectionId: 'conn-2', kind: 'tables', schema: 's3' })
  assert.equal(store.drop({ connectionId: 'conn-2', schema: 's1' }), 1)
  assert.ok(store.get('c') === undefined)
  assert.ok(store.get('d'))
  store.dispose()
})

test('should evict the oldest entries when maxEntries is exceeded', t => {
  const root = workspace(t)
  let now = 1_000
  const store = new CatalogPersistStore({ root, now: () => now, maxEntries: 2 })
  store.set('a', tables('t1'), { connectionId: 'c', kind: 'tables', schema: 's' })
  now += 10
  store.set('b', tables('t2'), { connectionId: 'c', kind: 'tables', schema: 's' })
  now += 10
  store.set('c', tables('t3'), { connectionId: 'c', kind: 'tables', schema: 's' })
  assert.equal(store.size, 2)
  assert.equal(store.get('a'), undefined, '最旧的条目应被淘汰')
  assert.ok(store.get('b'))
  assert.ok(store.get('c'))
  store.dispose()
})

test('should refuse a single entry larger than maxBytes', t => {
  const root = workspace(t)
  const store = new CatalogPersistStore({ root, maxBytes: 1024 })
  const big = tables(...Array.from({ length: 200 }, (_, index) => `table_with_a_long_name_${index}`))
  assert.equal(store.set('big', big, { connectionId: 'c', kind: 'tables', schema: 's' }), false)
  assert.equal(store.size, 0)
  assert.equal(store.set('small', tables('a'), { connectionId: 'c', kind: 'tables', schema: 's' }), true)
  store.dispose()
})

test('should stay inert when disabled', t => {
  const root = workspace(t)
  const store = new CatalogPersistStore({ root, enabled: false })
  assert.equal(store.set('a', tables('t1'), { connectionId: 'c', kind: 'tables', schema: 's' }), false)
  assert.equal(store.get('a'), undefined)
  store.flush()
  assert.equal(existsSync(join(root, CATALOG_PERSIST_FILE)), false, '关闭时不得写盘')
  store.dispose()
})

test('should start empty and recover when the cache file is corrupt', t => {
  const root = workspace(t)
  writeFileSync(join(root, CATALOG_PERSIST_FILE), '{ not json', 'utf8')
  const store = new CatalogPersistStore({ root })
  assert.equal(store.size, 0)
  assert.equal(store.get('a'), undefined)
  store.set('a', tables('t1'), { connectionId: 'c', kind: 'tables', schema: 's' })
  store.flush()
  const parsed = JSON.parse(readFileSync(join(root, CATALOG_PERSIST_FILE), 'utf8'))
  assert.equal(parsed.version, 1)
  store.dispose()
})

test('should delete the cache file when nothing is left to persist', t => {
  const root = workspace(t)
  const store = new CatalogPersistStore({ root })
  store.set('a', tables('t1'), { connectionId: 'c', kind: 'tables', schema: 's' })
  store.flush()
  assert.equal(existsSync(join(root, CATALOG_PERSIST_FILE)), true)
  store.drop({ connectionId: 'c' })
  assert.equal(existsSync(join(root, CATALOG_PERSIST_FILE)), false)
  store.dispose()
})

test('should build one stable key across reconnects and split identities', () => {
  const input = { kind: 'tables', schema: 'shop', offset: 0 }
  const identity = ['mysql', '10.0.0.8', 3306, 'app', 'shop']
  assert.equal(catalogPersistKey(identity, input), catalogPersistKey([...identity], { ...input }))
  assert.notEqual(catalogPersistKey(identity, input), catalogPersistKey(['mysql', '10.0.0.8', 3306, 'readonly', 'shop'], input))
  assert.notEqual(catalogPersistKey(identity, input), catalogPersistKey(identity, { ...input, schema: 'crm' }))
})

function readDispatches(file) {
  return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : []
}

async function openService(directory, marker) {
  const service = new ConnectionService(() => true, directory, undefined, undefined, undefined, undefined,
    () => new Worker(new URL('../../fixtures/sql-catalog-worker.mjs', import.meta.url), { workerData: { marker } }))
  const connection = await service.open(connectionInput(), false)
  return { service, connection }
}

test('should return the persisted table list as stale and leave the refresh to the caller', async t => {
  const directory = temporaryDirectory(t, 'catalog-persist-service-')
  const firstMarker = join(directory, 'first.jsonl')
  const first = await openService(directory, firstMarker)
  const live = await first.service.catalog(first.connection.id, first.connection.generation, { kind: 'tables', schema: 'app' })
  assert.equal(live.items[0].name, 'records')
  assert.equal(live.stale, undefined, '实时读取不带过期标记')
  assert.equal(readDispatches(firstMarker).length, 1)
  await first.service.dispose()

  const secondMarker = join(directory, 'second.jsonl')
  const second = await openService(directory, secondMarker)
  t.after(() => second.service.dispose())
  const cached = await second.service.catalog(second.connection.id, second.connection.generation, { kind: 'tables', schema: 'app' })
  assert.equal(cached.items[0].name, 'records', '重连后先渲染落盘快照')
  assert.equal(cached.stale, true, '落盘快照必须标注 stale，供上层显示刷新中/重试')
  await new Promise(resolve => setTimeout(resolve, 100))
  assert.equal(readDispatches(secondMarker).length, 0, '宿主不再自动补刷，刷新由能看到状态的调用方驱动')

  const refreshed = await second.service.catalog(second.connection.id, second.connection.generation, { kind: 'tables', schema: 'app', refresh: true })
  assert.equal(refreshed.stale, undefined)
  assert.equal(readDispatches(secondMarker).length, 1, 'refresh 请求确实重新读取')
})

test('should not persist a searched table list', async t => {
  const directory = temporaryDirectory(t, 'catalog-persist-search-')
  const marker = join(directory, 'search.jsonl')
  const session = await openService(directory, marker)
  await session.service.catalog(session.connection.id, session.connection.generation, { kind: 'tables', schema: 'app', search: 'rec' })
  await session.service.dispose()
  const store = new CatalogPersistStore({ root: directory })
  assert.equal(store.size, 0, '搜索结果是局部视图，不进入持久缓存')
  store.dispose()
})

test('refresh 在进入目录队列前清掉该代次旧缓存，排队超时后下一次普通请求也不会复用它', async () => {
  const cache = new Map()
  const dropped = []
  let failQueue = true
  let observed = undefined
  let queued = 0
  const entry = {
    connection: {
      id: 'conn-1', generation: 'gen-1', dialect: 'mysql', health: 'ready', live: true,
      settings: { database: 'app' }, databases: ['app'],
    },
    touched: 0,
  }
  const host = {
    closed: false,
    maintenanceReads: new Set(),
    cache,
    catalogPersist: {
      drop(scope) { dropped.push(scope); return 1 },
      get() { return undefined },
      set() { return true },
    },
    dropCache(id, generation) {
      for (const key of [...cache.keys()]) {
        const [keyId, keyGeneration] = JSON.parse(key)
        if (keyId === id && (generation === undefined || keyGeneration === generation)) cache.delete(key)
      }
    },
    entry: id => id === 'conn-1' ? entry : undefined,
    record: () => ({ closing: false }),
    isChanging: () => false,
    executions: undefined,
    getExecutionDocument: () => ({}),
    laneMetrics: { snapshot: () => [] },
    async withCatalog() {
      observed = { cacheSize: cache.size, dropped: dropped.length }
      queued += 1
      if (failQueue) throw Object.assign(new Error('目录读取排队超时，请求尚未派发。'), { code: 'connection_busy', queueMs: 5 })
      return { items: [{ name: 'report' }], more: false, source: 'live', collectedAt: 'fixture' }
    },
    async withReadonly() {},
    async withMaintenance() {},
  }
  const gateway = new ConnectionCatalogGateway(host)
  const input = { kind: 'schemas', offset: 0 }
  cache.set(gateway.catalogCacheKey('conn-1', 'gen-1', input), {
    time: Date.now(), value: { items: [{ name: 'app' }], more: false, source: 'cached', collectedAt: 'fixture' },
  })
  await assert.rejects(
    gateway.request('conn-1', 'gen-1', 'catalog', { ...input, refresh: true }),
    error => error?.code === 'connection_busy' && /排队超时/.test(String(error.message)),
  )
  assert.deepEqual(observed, { cacheSize: 0, dropped: 1 }, '旧缓存必须在取得执行名额前失效')
  assert.deepEqual(dropped[0], { connectionId: 'conn-1' })
  assert.equal(await gateway.cachedCatalog(entry, input), undefined)

  failQueue = false
  const next = await gateway.request('conn-1', 'gen-1', 'catalog', input)
  assert.deepEqual(next.items, [{ name: 'report' }], '后续普通请求不得再命中旧缓存')
  assert.equal(queued, 2)
})
}

// ---- grid-maintenance-preview.test.mjs ----
{
const connection = { id: 'repair', name: 'repair', generation: 'g1' }
const operation = { kind: 'update', values: { value: 'new' }, original: { id: '1' } }

test('original SQL replay snapshot invalidates on target changes, reconnect, switch back and unmount', () => {
  const snapshot = { identity: 'connection-g1-app', schema: 'app', seq: 1, connectionId: 'connection', generation: 'g1', statements: ['UPDATE items SET value=1'] }
  const check = (identity, epoch, mounted = true, statements = snapshot.statements) => canReplaySqlRun(snapshot, identity, epoch, mounted, statements)
  assert.equal(check(snapshot.identity, 1), true)
  assert.equal(check('connection-g1-other', 2), false)
  assert.equal(check(snapshot.identity, 3), false)
  assert.equal(check('connection-g2-app', 2), false)
  assert.equal(check(snapshot.identity, 1, false), false)
  assert.equal(check(snapshot.identity, 1, true, ['UPDATE items SET value=2']), false)
})

test('target invalidated while preview waits releases ticket and never dispatches execute', async () => {
  let current = true, release
  const calls = []
  const bridge = { maintenance: async (_, input) => {
    calls.push(input.kind)
    if (input.kind === 'preview') return await new Promise(resolve => { release = resolve })
    return {}
  } }
  const save = executeDmlOp(bridge, connection, 'original', 'items', operation, () => current)
  current = false
  release({ id: 'preview-1' })
  await assert.rejects(save, error => error.effect === 'none' && error.phase === 'check')
  assert.deepEqual(calls, ['preview', 'reject'])
})

test('invalid snapshot before preview sends zero maintenance requests', async () => {
  let sent = 0
  await assert.rejects(executeDmlOp({ maintenance: async () => { sent++; return {} } }, connection, 'original', 'items', operation, () => false))
  assert.equal(sent, 0)
})

test('already dispatched write keeps trustworthy receipt after invalidation; later item not sent', async () => {
  let current = true, release
  const calls = [], committed = []
  const bridge = { maintenance: async (_, input) => {
    calls.push(input.kind)
    if (input.kind === 'preview') return { id: 'p1' }
    if (input.kind === 'execute') return await new Promise(resolve => { release = resolve })
    return {}
  } }
  const operations = [{ ...operation }, { ...operation }]
  const save = saveDmlOperations(operations, op => executeDmlOp(bridge, connection, 'original', 'items', op, () => current), op => committed.push(op))
  await new Promise(resolve => setImmediate(resolve))
  current = false; release({ status: 'success' })
  await assert.rejects(save, error => error.effect === 'none')
  assert.equal(committed.length, 1)
  assert.equal(operations.length, 1)
  assert.deepEqual(calls, ['preview', 'execute'])
})

test('explicit empty string and NULL remain distinct and omitted fields stay omitted in preview', async () => {
  let values
  await executeDmlOp({ maintenance: async (_, input) => {
    if (input.kind === 'preview') { values = input.operation.values; return { id: 'p' } }
    return { status: 'success' }
  } }, connection, 'original', 'items', { kind: 'insert', values: { empty: '', nullable: null } })
  assert.deepEqual(values, { empty: '', nullable: null })
  assert.equal(Object.hasOwn(values, 'defaulted'), false)
})
}

// ---- maintenance-capability-cache.test.mjs ----
{
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-maintenance-cache-'))
  const filePath = join(dir, 'fixture.sqlite')
  const db = new DatabaseSync(filePath)
  t.after(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  for (let i = 1; i <= 17; i += 1) db.exec(`CREATE TABLE items_${i} (id INTEGER PRIMARY KEY, label TEXT)`)
  const instance = new Maintenance(db, { dialect: 'sqlite', filePath, environment: 'sit' })
  const check = (i, revision) => instance.request(
    { kind: 'capability', source: 'table', schema: 'main', table: `items_${i}` },
    undefined, undefined, { configRevision: revision },
  )
  const enable = (capability, revision) => instance.request(
    { kind: 'enable', enabled: true, capabilityId: capability.id },
    undefined, undefined, { configRevision: revision },
  )
  const disable = () => instance.request({ kind: 'enable', enabled: false })
  return { instance, check, enable, disable }
}

test('the seventeenth SQLite table only evicts the oldest enableable capability', async t => {
  const { check, enable } = fixture(t)
  const capabilities = []
  for (let i = 1; i <= 16; i += 1) capabilities.push(await check(i))
  const [oldest, retained] = capabilities
  assert.deepEqual(await enable(oldest), { enabled: true })

  const latest = await check(17)
  assert.deepEqual(await enable(latest), { enabled: true })
  assert.equal((await check(2)).id, retained.id)
  assert.deepEqual(await enable(retained), { enabled: true })
  await assert.rejects(enable(oldest), /维护能力已失效/)
  const renewed = await check(1)
  assert.notEqual(renewed.id, oldest.id)
  assert.deepEqual(await enable(renewed), { enabled: true })
})

test('disabling and changing policy revision invalidate earlier IDs and checks', async t => {
  const { check, enable, disable } = fixture(t)
  const first = await check(1, 1)
  const second = await check(2, 1)
  assert.deepEqual(await enable(first, 1), { enabled: true })
  assert.deepEqual(await disable(), { enabled: false })
  await assert.rejects(enable(first, 1), /维护能力已失效/)
  await assert.rejects(enable(second, 1), /维护能力已失效/)
  const current = await check(1, 1)
  assert.notEqual(current.id, first.id)
  assert.deepEqual(await enable(current, 1), { enabled: true })

  const revised = await check(1, 2)
  assert.notEqual(revised.id, current.id)
  await assert.rejects(enable(current, 2), /维护能力已失效/)
  assert.deepEqual(await enable(revised, 2), { enabled: true })
})

test('refreshing checks is connection-wide and retains existing client IDs for rebind', async t => {
  const { instance, check, enable } = fixture(t)
  const first = await check(1), second = await check(2)
  instance.invalidate()
  assert.notEqual((await check(1)).id, first.id)
  assert.notEqual((await check(2)).id, second.id)
  assert.deepEqual(await enable(first), { enabled: true })
  assert.deepEqual(await enable(second), { enabled: true })
})

test('a check started before disable cannot publish an ID or remove the newer check', async t => {
  const { instance, check, enable, disable } = fixture(t)
  const inspect = instance.operations.inspect
  let finish
  instance.operations = {
    ...instance.operations,
    inspect(...args) {
      instance.operations.inspect = inspect
      return new Promise(resolve => { finish = () => resolve(inspect(...args)) })
    },
  }
  const old = check(1)
  const rejected = assert.rejects(old, /维护能力已失效/)
  await disable()
  const replacement = check(1)
  finish()
  const current = await replacement
  await rejected
  assert.equal((await check(1)).id, current.id)
  assert.deepEqual(await enable(current), { enabled: true })
})
}

// ---- maintenance-lifecycle.test.mjs ----
{
async function fixture(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  for (const table of ['a', 'b']) db.exec(`CREATE TABLE ${table} (id INTEGER PRIMARY KEY, label TEXT)`)
  const calls = []
  const maintenance = new Maintenance(db, { dialect: 'sqlite', environment: 'sit' },
    () => { calls.push('open'); return db }, () => calls.push('release'))
  const native = maintenance.operations
  const operations = maintenance.operations = { ...native }
  for (const name of ['verifyIdentity', 'prepareDml', 'executeDml', 'commit', 'rollback', 'executeDdl']) {
    operations[name] = (...args) => { calls.push(name); return native[name](...args) }
  }
  const enable = capabilityId => maintenance.request({ kind: 'enable', enabled: true, capabilityId })
  const preview = (table = 'a', label = 'Ada') => maintenance.request({
    kind: 'preview', schema: 'main', table, operation: { kind: 'insert', values: { label } },
  })
  const execute = (ticket, signal, targetName) => maintenance.request({
    kind: 'execute', confirmed: true, id: ticket.id, targetName,
  }, undefined, signal)
  const rows = () => db.prepare('SELECT label FROM a').all().map(row => row.label)
  await enable()
  return { maintenance, enable, preview, execute, operations, native, calls, db, rows }
}

test('checks share an in-flight read and expire at 60 s without revoking the original ID', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 })
  const { maintenance, enable, preview, operations, native } = await fixture(t)
  let reads = 0
  operations.inspect = (...args) => { reads++; return native.inspect(...args) }
  const check = () => maintenance.request({ kind: 'capability', source: 'table', schema: 'main', table: 'a' })
  const [first, second] = await Promise.all([check(), check()])
  assert.equal(reads, 1)
  assert.equal(first.id, second.id)
  t.mock.timers.tick(59999)
  assert.equal((await check()).id, first.id)
  t.mock.timers.tick(1)
  assert.notEqual((await check()).id, first.id)
  assert.equal(reads, 2)
  await enable(first.id)
  await assert.rejects(preview('b'), /目标已经变化/)
  assert.equal(reads, 2)
})

test('the 33rd distinct non-enableable check evicts only the first cached check', async t => {
  const { maintenance, operations } = await fixture(t)
  let reads = 0
  operations.privileges = () => { reads++; return { insert: false, update: false, delete: false } }
  const check = i => maintenance.request({ kind: 'capability', schema: 'main', table: 'a', structureRevision: String(i) })
  for (let i = 0; i < 33; i++) assert.equal((await check(i)).canEnable, false)
  await check(1)
  assert.equal(reads, 33)
  await check(0)
  assert.equal(reads, 34)
})

test('approval capacity, rejection, five-minute expiry and policy changes are connection scoped', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 })
  const { maintenance, preview, execute, calls } = await fixture(t)
  const tickets = []
  for (let i = 0; i < 16; i++) tickets.push(await preview())
  await assert.rejects(preview(), /待审批操作过多/)
  await maintenance.request({ kind: 'reject', id: tickets[0].id })
  await assert.rejects(execute(tickets[0]), /审批已失效/)
  const ticket = await preview()
  assert.equal(ticket.expiresAt, 301000)
  t.mock.timers.tick(300000)
  await assert.rejects(execute(ticket), /审批已失效/)
  t.mock.timers.tick(1)
  const latest = await preview()
  await maintenance.request({ kind: 'enable', enabled: true }, undefined, undefined, { configRevision: 2 })
  await assert.rejects(maintenance.request({ kind: 'execute', confirmed: true, id: latest.id }, undefined, undefined, { configRevision: 2 }), /审批已失效/)
  assert.deepEqual(calls, [])
})

test('a ticket is consumed before session acquisition, even on open failure', async () => {
  const db = new DatabaseSync(':memory:')
  try {
    db.exec('CREATE TABLE a (id INTEGER PRIMARY KEY, label TEXT)')
    let fail
    const maintenance = new Maintenance(db, { dialect: 'sqlite', environment: 'sit' },
      () => new Promise((_, reject) => { fail = reject }))
    await maintenance.request({ kind: 'enable', enabled: true })
    const ticket = await maintenance.request({ kind: 'preview', schema: 'main', table: 'a', operation: { kind: 'insert', values: { label: 'x' } } })
    const execute = () => maintenance.request({ kind: 'execute', confirmed: true, id: ticket.id })
    const opening = assert.rejects(execute(), /open failure/)
    await assert.rejects(execute(), /审批已失效/)
    fail(new Error('open failure'))
    await opening
    await assert.rejects(execute(), /审批已失效/)
  } finally { db.close() }
})

test('a real DML commit invalidates sibling tickets only on its connection', async t => {
  const one = await fixture(t), two = await fixture(t)
  const ticket = await one.preview(), sibling = await one.preview('b'), other = await two.preview()
  await assert.rejects(two.execute(ticket), /审批已失效/)
  const result = await one.execute(ticket)
  assert.equal(result.affectedRows, 1)
  assert.deepEqual(one.rows(), ['Ada'])
  assert.deepEqual(one.calls, ['open', 'verifyIdentity', 'prepareDml', 'executeDml', 'commit', 'release'])
  await assert.rejects(one.execute(sibling), /审批已失效/)
  assert.equal((await two.execute(other)).status, 'success')
})

test('a changed metadata snapshot blocks DML after begin, rolls back and consumes only this ticket', async t => {
  const { preview, execute, db, calls } = await fixture(t)
  const ticket = await preview(), sibling = await preview('b')
  db.exec('ALTER TABLE a ADD extra TEXT')
  await assert.rejects(execute(ticket), error => error.effect === 'none' && /表结构已经变化/.test(error.message))
  assert.deepEqual(calls, ['open', 'verifyIdentity', 'prepareDml', 'rollback', 'release'])
  await assert.rejects(execute(ticket), /审批已失效/)
  assert.equal((await execute(sibling)).status, 'success')
})

for (const fault of ['affected', 'cancel', 'rollback', 'commit']) {
  test(`SQLite DML ${fault} fault never replays or acknowledges an uncertain commit`, async t => {
    const { preview, execute, operations, native, calls, rows } = await fixture(t)
    const controller = new AbortController()
    const ticket = await preview()
    operations.executeDml = async (...args) => {
      calls.push('executeDml')
      const affected = await native.executeDml(...args)
      if (fault === 'cancel') controller.abort()
      return fault === 'affected' || fault === 'rollback' ? 0 : affected
    }
    if (fault === 'rollback' || fault === 'commit') operations[fault] = async db => {
      calls.push(fault)
      await native[fault](db)
      throw new Error('lost receipt')
    }
    if (fault === 'commit') {
      assert.equal((await execute(ticket)).status, 'unknown')
      assert.deepEqual(rows(), ['Ada'])
    } else {
      await assert.rejects(execute(ticket, controller.signal), error => {
        assert.equal(error.effect, fault === 'rollback' ? 'unknown' : 'none')
        assert.equal(error.phase, 'execute')
        if (fault === 'cancel') assert.equal(error.cancelled, true)
        else assert.match(error.message, /实际影响 0 行/)
        return true
      })
      assert.deepEqual(rows(), [])
    }
    await assert.rejects(execute(ticket), /审批已失效/)
    assert.deepEqual(calls, ['open', 'verifyIdentity', 'prepareDml', 'executeDml', ...(fault === 'commit' ? ['commit'] : []), 'rollback', 'release'])
  })
}

test('batch DML preview and execute share one session, one inspect and one commit', async t => {
  const { maintenance, execute, operations, calls, db, rows } = await fixture(t)
  db.exec("INSERT INTO a(id, label) VALUES (1, 'Ada'), (2, 'Bob')")
  const inspect = operations.inspect
  let inspectCalls = 0
  operations.inspect = (...args) => { inspectCalls++; return inspect(...args) }
  const ticket = await maintenance.request({
    kind: 'preview', schema: 'main', table: 'a',
    operation: {
      kind: 'batch',
      operations: [
        { kind: 'update', original: { id: '1', label: 'Ada' }, values: { label: 'Ada2' } },
        { kind: 'delete', original: { id: '2', label: 'Bob' }, values: {} },
        { kind: 'insert', values: { label: 'C' } },
      ],
    },
  })
  assert.equal(ticket.statements?.length, 3)
  assert.equal(ticket.expectedRows, 3)
  const result = await execute(ticket)
  assert.equal(result.status, 'success')
  assert.equal(result.affectedRows, 3)
  assert.deepEqual(rows(), ['Ada2', 'C'])
  assert.equal(inspectCalls, 2)
  assert.deepEqual(calls, ['open', 'verifyIdentity', 'prepareDml', 'executeDml', 'executeDml', 'executeDml', 'commit', 'release'])
})

test('batch DML failure rolls back the whole batch and keeps retry available', async t => {
  const { maintenance, execute, calls, db, rows } = await fixture(t)
  db.exec("INSERT INTO a(id, label) VALUES (1, 'Ada')")
  const ticket = await maintenance.request({
    kind: 'preview', schema: 'main', table: 'a',
    operation: {
      kind: 'batch',
      operations: [
        { kind: 'insert', values: { label: 'Temporary' } },
        { kind: 'insert', values: { id: '1', label: 'Duplicate' } },
      ],
    },
  })
  await assert.rejects(execute(ticket), error => error.effect === 'none' && /UNIQUE|PRIMARY/i.test(error.message))
  assert.deepEqual(rows(), ['Ada'])
  assert.deepEqual(calls, ['open', 'verifyIdentity', 'prepareDml', 'executeDml', 'executeDml', 'rollback', 'release'])
  await assert.rejects(execute(ticket), /审批已失效/)
  const retry = await maintenance.request({
    kind: 'preview', schema: 'main', table: 'a',
    operation: { kind: 'batch', operations: [{ kind: 'insert', values: { label: 'Retry' } }] },
  })
  assert.equal((await execute(retry)).affectedRows, 1)
  assert.deepEqual(rows(), ['Ada', 'Retry'])
})

test('batch DML delegates to executeDmlBatch and keeps per-statement affected checks', async t => {
  const { maintenance, execute, operations, native, calls, db, rows } = await fixture(t)
  db.exec("INSERT INTO a(id, label) VALUES (1, 'Ada')")
  const seen = []
  operations.executeDmlBatch = async (connection, statements) => {
    calls.push('executeDmlBatch')
    seen.push(statements.map(statement => statement.expectedRows))
    const counts = []
    for (const statement of statements) counts.push(await native.executeDml(connection, statement))
    return counts
  }
  const ticket = await maintenance.request({
    kind: 'preview', schema: 'main', table: 'a',
    operation: {
      kind: 'batch',
      operations: [
        { kind: 'update', original: { id: '1', label: 'Ada' }, values: { label: 'Ada2' } },
        { kind: 'insert', values: { label: 'C' } },
      ],
    },
  })
  const result = await execute(ticket)
  assert.equal(result.status, 'success')
  assert.equal(result.affectedRows, 2)
  assert.equal(result.message, '已提交 2 项变更。')
  assert.deepEqual(rows(), ['Ada2', 'C'])
  assert.deepEqual(seen, [[1, 1]])
  assert.deepEqual(calls, ['open', 'verifyIdentity', 'prepareDml', 'executeDmlBatch', 'commit', 'release'])
})

test('batch DML rejects oversized or nested operations before opening a session', async t => {
  const { maintenance, calls, preview } = await fixture(t)
  await assert.rejects(maintenance.request({
    kind: 'preview', schema: 'main', table: 'a',
    operation: { kind: 'batch', operations: Array.from({ length: 101 }, () => ({ kind: 'insert', values: { label: 'x' } })) },
  }), /1–100/)
  await assert.rejects(maintenance.request({
    kind: 'preview', schema: 'main', table: 'a',
    operation: { kind: 'batch', operations: [{ kind: 'batch', operations: [] }] },
  }), /无效或嵌套/)
  await assert.rejects(maintenance.request({
    kind: 'preview', schema: 'main', table: 'a',
    operation: { kind: 'batch', operations: [{ kind: 'insert', values: { label: 'x' }, rows: [] }] },
  }), /无效或嵌套/)
  assert.deepEqual(calls, [])
  assert.equal((await preview()).status, undefined)
})

test('DDL confirmation preserves the approval until matched, partial DDL clears every local table ticket', async t => {
  const one = await fixture(t), two = await fixture(t)
  const sibling = await one.preview('b'), other = await two.preview('b')
  const ticket = await one.maintenance.request({
    kind: 'ddl-preview', schema: 'main', table: 'a',
    operations: [{ kind: 'truncateTable' }, { kind: 'dropTable' }],
  })
  await assert.rejects(one.execute(ticket, undefined, 'b'), /完整目标表名/)
  assert.deepEqual(one.calls, [])
  one.db.exec("INSERT INTO a(label) VALUES ('old')")
  const run = one.operations.executeDdl
  one.operations.executeDdl = (db, sql) => {
    if (sql.includes('DROP')) throw new Error('rejected')
    return run(db, sql)
  }
  const result = await one.execute(ticket, undefined, 'a')
  assert.equal(result.status, 'partial')
  assert.deepEqual(result.steps.map(step => step.state), ['success', 'failed'])
  assert.deepEqual(one.rows(), [])
  assert.deepEqual(one.calls, ['open', 'verifyIdentity', 'executeDdl', 'release'])
  await assert.rejects(one.execute(sibling), /审批已失效/)
  assert.equal((await two.execute(other)).status, 'success')
})
}

// ---- sql-experience-integrity.test.mjs ----
{
test('annotation rejects literal changes and tidy exposes executable changes', async t => {
  const store = new SqlTemplateStore(temporaryDirectory(t, 'experience-integrity-'))
  const connectionId = '11111111-1111-4111-8111-111111111111'
  const sql = "SELECT 'A' AS code"
  const saved = await store.publish({sql, dialect:'mysql', connectionId, title:'original', action:'create'})
  await assert.rejects(store.annotateSql({id:saved.id,connectionId,sql:"SELECT 'a' AS code",title:'changed',expectedVersion:saved.version}), /整理只能/)
  assert.equal(store.get(saved.id).originalSql,sql)
  const proposal=store.proposeTidy({connectionId,sourceId:'mysql',changes:[{id:saved.id,kind:'update',title:'changed',sql:"SELECT 'a' AS code"}]})
  assert.equal(proposal.changes[0].risk,'executable-changed')
  assert.equal(store.get(saved.id).originalSql,sql)
})
}
