import assert from 'node:assert/strict'
import { describe } from 'node:test'
import { resolve } from 'node:path'
import { fixture, jar, JdbcBridge, JdbcSession, javaExecutable, jdbcBindings, bridgedTest as test } from '../../support/oceanbase-bridge.mjs'

describe('OceanBase JDBC bridge', { concurrency: 4 }, () => {
// ---- oceanbase-bridge-core.test.mjs ----
{
test('OB Java resolver is host-only and numeric binds respect every SQL region', () => {
  assert.equal(javaExecutable({ DSH_DATABASE_JAVA: resolve('java.exe'), JAVA_HOME: 'ignored' }), resolve('java.exe'))
  assert.throws(() => javaExecutable({ DSH_DATABASE_JAVA: 'java -evil' }), /绝对路径/)
  assert.match(javaExecutable({ JAVA_HOME: resolve('jdk') }), /bin[\\/]java/)
  assert.equal(javaExecutable({}), 'java')
  assert.deepEqual(jdbcBindings(`SELECT ':1',q'[a:2]',"A:3",:2,:1,:2 -- :8\n/* :9 */ FROM DUAL`, ['x', 'y']), {
    sql: `SELECT ':1',q'[a:2]',"A:3",?,?,? -- :8\n/* :9 */ FROM DUAL`, params: ['y', 'x', 'y'] })
  assert.throws(() => jdbcBindings('SELECT :3 FROM DUAL', ['x']), /缺失/)
})

test('real JDBC driver loads without database access and bridge exits on stdin EOF', async () => {
  const b = new JdbcBridge({ jar })
  await b.ready()
  const pid = b.pid
  await b.close()
  assert.throws(() => process.kill(pid, 0))
})

test('real Java process preserves numeric/date/raw/null values and bounds cursor pages', async t => {
  const f = await fixture(t)
  const r = await f.request('execute', { sql: 'SELECT FIXTURE_TYPES FROM DUAL' })
  assert.deepEqual(r.binaryColumns, [2])
  const page = await f.request('fetch', { count: 50 })
  assert.deepEqual(page.rows[0], ['90071992547409931234567890123456789012', '2026-10-26 12:34:56.123456789', 'AAH/', '', null])
  await f.request('finish')
  await f.request('execute', { sql: 'SELECT FIXTURE_ROWS FROM DUAL' })
  let rows = []
  for (;;) { const p = await f.request('fetch', { count: 5000 }); assert.ok(p.rows.length <= 50); rows.push(...p.rows); if (p.done) break }
  assert.equal(rows.length, 130)
})

test('bound parameters, independent sessions, transaction rollback and commit receipts', async t => {
  const f = await fixture(t)
  const second = await f.bridge.request('open', { url: 'jdbc:oceanbase://localhost:2881/', user: 'APP@test', password: 'secret' })
  const req = (op, params = {}) => f.bridge.request(op, { session: second.session, ...params })
  await f.request('execute', { sql: 'SELECT FIXTURE_BINDS FROM DUAL', params: [null, "中文' ; DROP TABLE X", '9007199254740993'] })
  assert.deepEqual((await f.request('fetch')).rows[0], [null, "中文' ; DROP TABLE X", '9007199254740993'])
  await f.request('finish'); await f.request('autoCommit', { value: false })
  await f.request('execute', { sql: 'UPDATE OB_FIXTURE SET NAME=?', params: ['pending'] })
  await req('execute', { sql: 'SELECT * FROM OB_FIXTURE' }); assert.equal((await req('fetch')).rows[0][1], '中文')
  await f.request('rollback'); await f.request('execute', { sql: 'SELECT * FROM OB_FIXTURE' }); assert.equal((await f.request('fetch')).rows[0][1], '中文')
  await f.request('finish'); await f.request('execute', { sql: 'UPDATE OB_FIXTURE SET NAME=?', params: ['committed'] })
  assert.equal((await f.request('commit')).committed, true)
  await f.request('execute', { sql: 'SELECT * FROM OB_FIXTURE' }); assert.equal((await f.request('fetch')).rows[0][1], 'committed')
})

test('cancel is processed while a JDBC statement is blocked; other sessions survive', async t => {
  const f = await fixture(t)
  const open = user => f.bridge.request('open', { url: 'jdbc:oceanbase://localhost:2881/', user, password: user === 'APP@test' ? 'secret' : '' })
  // Under heavy load the cancel control frame can race ahead of the worker
  // thread that starts the statement. Retry on a fresh session with a longer
  // delay so the assertion still proves cancellation of an active statement.
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const session = (await open('APP@test')).session
    const second = await open('APP@test')
    try {
      const blocked = f.bridge.request('execute', { session, sql: 'SELECT FIXTURE_BLOCK FROM DUAL' }).catch(e => e)
      await new Promise(r => setTimeout(r, 150 * 2 ** attempt))
      await f.bridge.request('cancel', { session })
      const error = await blocked
      if (error.sqlState === '08003') continue
      assert.equal(error.sqlState, '57014')
      assert.ok((await f.bridge.request('execute', { session: second.session, sql: 'SELECT 1 FROM DUAL' })).columns)
      return
    } finally {
      await f.bridge.request('close', { session }).catch(() => {})
      await f.bridge.request('close', { session: second.session }).catch(() => {})
    }
  }
  assert.fail('cancel did not reach a blocked statement')
})

test('JDBC timeout cancels only its session and late replies do not poison another session', async t => {
  const f = await fixture(t)
  const other = await f.bridge.request('open', { url: 'jdbc:oceanbase://localhost:2881/', user: 'APP@test', password: '' })
  await assert.rejects(f.bridge.request('execute', { session: f.session, sql: 'SELECT FIXTURE_BLOCK FROM DUAL' }, 40), e => e.code === 'OB_BRIDGE_TIMEOUT')
  await new Promise(resolve => setTimeout(resolve, 150))
  assert.equal(f.bridge.closed, false)
  // The owning pool also releases its wrapper after the bridge has already contained the timeout.
  await new JdbcSession(f.bridge, f.session, 'fixture').close()
  assert.equal(f.bridge.closed, false)
  const result = await f.bridge.request('execute', { session: other.session, sql: 'SELECT 1 FROM DUAL' })
  assert.ok(result.columns)
  assert.equal(f.bridge.closed, false)
})

test('database rejection, CLOB text results and result overflow never expose vendor secrets', async t => {
  const f = await fixture(t)
  await assert.rejects(f.request('execute', { sql: 'SELECT FIXTURE_REJECT FROM DUAL' }), e => e.vendorCode === 1 && !e.message.includes('sensitive'))
  await f.request('execute', { sql: 'SELECT FIXTURE_LOB FROM DUAL' })
  assert.equal((await f.request('fetch')).rows[0][0], 'lob')
  await f.request('finish')
  await f.request('execute', { sql: 'SHOW CREATE TABLE APP.OB_FIXTURE' })
  const show = await f.request('fetch')
  assert.equal(show.rows[0][1], 'CREATE TABLE "OB_FIXTURE" ("ID" NUMBER, "NAME" VARCHAR2(200))')
  await f.request('finish')
  await f.request('execute', { sql: 'SELECT FIXTURE_LARGE FROM DUAL' })
  await assert.rejects(f.request('fetch'))
})

test('bridge death rejects every in-flight request and missing Java fails only OB startup', async t => {
  const f = await fixture(t)
  const blocked = f.request('execute', { sql: 'SELECT FIXTURE_BLOCK FROM DUAL' }).catch(e => e)
  await new Promise(r => setTimeout(r, 100))
  process.kill(f.bridge.pid)
  assert.equal((await blocked).code, 'OB_BRIDGE_CLOSED')
  const missing = new JdbcBridge({ jar, executable: resolve('artifacts/no-java.exe') })
  await assert.rejects(missing.ready(), /Java/)
})

test('opening timeout leaves healthy Java sessions usable', async t => {
  const f = await fixture(t)
  await assert.rejects(f.bridge.request('open', { url: 'jdbc:oceanbase://localhost:2881/', user: 'SLOW@test', password: '' }, 30))
  assert.equal(f.bridge.closed, false)
  assert.ok((await f.request('execute', { sql: 'SELECT 1 FROM DUAL' })).columns)
})

test('metadata failures do not exhaust Java session quota', async t => {
  const f = await fixture(t)
  for (let i = 0; i < 10; i++) await assert.rejects(f.bridge.request('open', { url: 'jdbc:oceanbase://localhost:2881/', user: 'METAFAIL@test', password: '' }))
  assert.ok((await f.bridge.request('open', { url: 'jdbc:oceanbase://localhost:2881/', user: 'APP@test', password: '' })).session)
})

test('opening cancellation reaches Java before a session id exists', async t => {
  const f = await fixture(t)
  const controller = new AbortController()
  const opening = f.bridge.request('open', { url: 'jdbc:oceanbase://localhost:2881/', user: 'SLOW@test', password: '' }, 5000, { signal: controller.signal })
  setTimeout(() => controller.abort(), 30)
  await assert.rejects(opening, e => e.cancelled)
  assert.equal(f.bridge.closed, false)
  assert.ok((await f.request('execute', { sql: 'SELECT 1 FROM DUAL' })).columns)
})
}

// ---- oceanbase-bridge-quota.test.mjs ----
{
const openFixture = (bridge, user = 'APP@test') => bridge.request('open', { url: 'jdbc:oceanbase://localhost:2881/', user, password: '' })

test('seven APP sessions reserve the eighth slot against concurrent SLOW opens', async t => {
  const f = await fixture(t)
  const opened = [f.session]
  for (let i = 0; i < 6; i += 1) opened.push((await openFixture(f.bridge)).session)
  assert.equal(opened.length, 7)

  // Both calls pass a sessions.size() check in the old implementation; only one may finish.
  const burst = await Promise.allSettled([openFixture(f.bridge, 'SLOW@test'), openFixture(f.bridge, 'SLOW@test')])
  assert.equal(burst.filter(result => result.status === 'fulfilled').length, 1, 'pending opens must reserve quota atomically')
  assert.equal(burst.filter(result => result.status === 'rejected').length, 1)
  assert.match(burst.find(result => result.status === 'rejected').reason.message, /quota/i)
  opened.push(burst.find(result => result.status === 'fulfilled').value.session)

  await assert.rejects(openFixture(f.bridge), /quota/i)
  for (const session of opened) await f.bridge.request('close', { session })
})

test('failed LOGIN opens release their pending quota reservations', async t => {
  const f = await fixture(t)
  const opened = [f.session]
  for (let i = 0; i < 6; i += 1) opened.push((await openFixture(f.bridge)).session)

  for (let i = 0; i < 10; i += 1) await assert.rejects(openFixture(f.bridge, 'LOGIN@test'), error => error.vendorCode === 900 && !error.message.includes('secret'))
  const recovered = await openFixture(f.bridge)
  opened.push(recovered.session)
  assert.ok(recovered.session, 'a full quota of failed opens must not poison later opens')
  for (const session of opened) await f.bridge.request('close', { session })
})

test('cancelling a pending SLOW open releases its quota before reopening', async t => {
  const f = await fixture(t)
  const opened = [f.session]
  for (let i = 0; i < 6; i += 1) opened.push((await openFixture(f.bridge)).session)
  const controller = new AbortController()
  const opening = f.bridge.request('open', { url: 'jdbc:oceanbase://localhost:2881/', user: 'SLOW@test', password: '' }, 5000, { signal: controller.signal })
  // Let Java register the open and enter the slow connect before cancellation.
  await new Promise(resolve => setTimeout(resolve, 60))
  controller.abort()
  await assert.rejects(opening, error => error.cancelled)

  const recovered = await openFixture(f.bridge)
  opened.push(recovered.session)
  for (const session of opened) await f.bridge.request('close', { session })
})

test('session close is idempotent and never releases another session quota', async t => {
  const f = await fixture(t)
  const opened = [f.session]
  for (let i = 0; i < 7; i += 1) opened.push((await openFixture(f.bridge)).session)
  const closed = opened[0]
  assert.deepEqual(await f.bridge.request('close', { session: closed }), { closed: true })
  assert.deepEqual(await f.bridge.request('close', { session: closed }), { closed: true })
  const replacement = await openFixture(f.bridge)
  assert.ok(replacement.session)
  await assert.rejects(openFixture(f.bridge), /quota/i, 'double close must not free an extra slot')
  await f.bridge.request('close', { session: replacement.session })
  for (const session of opened.slice(1)) await f.bridge.request('close', { session })

  const reopened = []
  for (let i = 0; i < 8; i += 1) reopened.push((await openFixture(f.bridge)).session)
  await assert.rejects(openFixture(f.bridge), /quota/i)
  for (const session of reopened) await f.bridge.request('close', { session })
})
}
})
