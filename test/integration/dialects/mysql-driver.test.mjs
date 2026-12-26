import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { createDmlPlan } from '../../../src/host/dml-plan.mjs'
import { mysqlDialect, trackMysqlConnection } from '../../../src/host/data-sources/mysql/driver.mjs'
import { executeDmlBatch } from '../../../src/host/data-sources/mysql/maintenance.mjs'
import { mysqlConnectionConfig } from '../../../src/host/data-sources/mysql/connection.mjs'
import { formatMysqlValue, isBinaryCell } from '../../../src/host/cell-value.mjs'
import { clipResultPreview } from '../../../src/shared/execution.ts'
import { exportResult } from '../../../src/shared/workbench.ts'
import { executeExplain, executeSelect, executeShow } from '../../../src/host/query.mjs'
import { createReadonlyQueryPool } from '../../../src/host/query-pool.mjs'
import { createSessionManager } from '../../../src/host/session-manager.mjs'

const connection = () => Object.assign(new EventEmitter(), { destroy() { this.emit('end') } })
const loss = conn => { conn.emit('error', Object.assign(new Error('closed'), { code: 'PROTOCOL_CONNECTION_LOST', fatal: true })); conn.emit('end') }

test('Host grid maintenance rejects binary text writes independently of client flags', () => {
  const metadata = { columns: [{ name: 'id', type: 'INT', key: 'PRI' }, { name: 'data', type: 'BLOB' }] }
  for (const kind of ['insert', 'update']) assert.throws(() => createDmlPlan('mysql', 'app', 'records', { kind, values: { data: '中文' }, original: { id: '1' } }, metadata), /二进制/)
})

test('MySQL executeDmlBatch submits all statements once and returns per-statement affected rows', async () => {
  const calls = []
  const db = {
    query: async (sql, params) => {
      calls.push({ sql, params })
      if (sql.includes('@@SESSION.sql_mode')) return [[{ mode: 'STRICT_TRANS_TABLES' }], []]
      return [[{ affectedRows: 1 }, { affectedRows: 2 }], []]
    },
    execute: async () => { throw new Error('unexpected prepared execution') },
  }
  const statements = [
    { sql: 'UPDATE `app`.`user` SET `name`=? WHERE `id`=?', params: ['Bob', '1'] },
    { sql: 'INSERT INTO `app`.`user` (`id`, `name`) VALUES (?, ?), (?, ?)', params: ['2', 'Ada', '3', 'C'] },
  ]
  assert.deepEqual(await executeDmlBatch(db, statements), [1, 2])
  const batchCalls = calls.filter(call => !call.sql.includes('@@SESSION.sql_mode'))
  assert.equal(batchCalls.length, 1)
  assert.equal(batchCalls[0].sql, statements.map(statement => statement.sql).join(';\n'))
  assert.deepEqual(batchCalls[0].params, ['Bob', '1', '2', 'Ada', '3', 'C'])
})

test('MySQL executeDmlBatch falls back to prepared statements under NO_BACKSLASH_ESCAPES', async () => {
  const calls = []
  const db = {
    query: async sql => {
      calls.push(['query', sql])
      return [[{ mode: 'STRICT_TRANS_TABLES,NO_BACKSLASH_ESCAPES' }], []]
    },
    execute: async (sql, params) => {
      calls.push(['execute', sql, params])
      return [{ affectedRows: 1 }, []]
    },
  }
  const statements = [
    { sql: 'UPDATE `app`.`user` SET `name`=? WHERE `id`=?', params: ['Bob', '1'] },
    { sql: 'DELETE FROM `app`.`user` WHERE `id`=?', params: ['2'] },
  ]
  assert.deepEqual(await executeDmlBatch(db, statements), [1, 1])
  assert.deepEqual(calls.filter(call => call[0] === 'execute'), [
    ['execute', statements[0].sql, statements[0].params],
    ['execute', statements[1].sql, statements[1].params],
  ])
  assert.equal(calls.filter(call => call[0] === 'query').length, 1)
})

test('MySQL executeDmlBatch refuses a mismatched multi-statement result count', async () => {
  const db = {
    query: async sql => sql.includes('@@SESSION.sql_mode')
      ? [[{ mode: 'STRICT_TRANS_TABLES' }], []]
      : [[{ affectedRows: 1 }], []],
    execute: async () => { throw new Error('unexpected prepared execution') },
  }
  await assert.rejects(executeDmlBatch(db, [
    { sql: 'UPDATE `app`.`user` SET `name`=? WHERE `id`=?', params: ['Bob', '1'] },
    { sql: 'DELETE FROM `app`.`user` WHERE `id`=?', params: ['2'] },
  ]), /结果数量异常/)
})

test('real MySQL row conversion preserves readable bytes, JSON digits, BIT and geometry with binary metadata', async () => {
  assert.equal(mysqlConnectionConfig({}).jsonStrings, true)
  const fields = [{ name: 'text', columnType: 253, characterSet: 45 }, { name: 'blob', columnType: 252, characterSet: 63 },
    { name: 'invalid', columnType: 252, characterSet: 63 }, { name: 'json', columnType: 245, characterSet: 63 },
    { name: 'bit', columnType: 16, characterSet: 63 }, { name: 'geometry', columnType: 255, characterSet: 63 }]
  const values = ['[BLOB 4 bytes]', Buffer.from('中文 abcd'), Buffer.from([255, 0]), '{"id":9007199254740993}', Buffer.from([5]), { x: 1, y: 2 }]
  const query = new EventEmitter(), stream = new EventEmitter()
  const conn = { stream, query() { queueMicrotask(() => { query.emit('fields', fields); query.emit('result', values); query.emit('end') }); return query } }
  const fetched = await mysqlDialect.runSelect(conn, 'SELECT fields', [], 10, (rows, bytes, _limit, row) => ({ rows: [...rows, row], bytes, truncated: false }))
  assert.deepEqual(fetched.binaryColumns, [1, 2, 4, 5])
  assert.deepEqual(fetched.rows[0], ['[BLOB 4 bytes]', '中文 abcd', '0xff00', '{"id":9007199254740993}', '0b00000101', '{"x":1,"y":2}'])
  assert.equal(formatMysqlValue(Buffer.alloc(0), fields[1]), '')
  assert.equal(formatMysqlValue(Buffer.from('a\0b'), fields[1]), '0x610062')
  assert.equal(isBinaryCell(fetched, 0, fetched.rows[0][0]), false)
  assert.equal(isBinaryCell(fetched, 1, fetched.rows[0][1]), true)
  const result = { ...fetched, elapsedMs: 1, batch: [{ ...fetched, elapsedMs: 1 }] }
  assert.deepEqual(clipResultPreview(result).binaryColumns, fetched.binaryColumns)
  assert.deepEqual(clipResultPreview(result).batch[0].binaryColumns, fetched.binaryColumns)
  assert.deepEqual(JSON.parse(exportResult(result, 'json')).rows, fetched.rows)
  assert.ok(exportResult(result, 'csv').includes('中文 abcd'))
  assert.ok(exportResult(result, 'csv').includes('0xff00'))
  const statementConnection = { promise: () => ({ query: async () => [[values], fields] }) }
  assert.deepEqual((await mysqlDialect.executeShow(statementConnection, 'SHOW fields')).rows, fetched.rows)
  await assert.rejects(mysqlDialect.executeShow({ promise: () => ({ query: async () => [[[Buffer.alloc(600_000)]], [fields[1]]] }) }, 'SHOW large'), /1 MiB/)
  assert.equal(isBinaryCell({ columns: ['old'] }, 0, '[BLOB 4 bytes]'), true)
})

test('MySQL local streaming budget failures stop listening and mark the session uncertain', async () => {
  for (const kind of ['wire', 'fields']) {
    const query = new EventEmitter(), stream = new EventEmitter()
    const conn = { stream, query() { return query } }
    const pending = mysqlDialect.runSelect(conn, 'SELECT x', [], 10, (rows, bytes, _limit, row) => ({ rows: [...rows, row], bytes, truncated: false }), { wireLimit: 4 })
    if (kind === 'wire') stream.emit('data', Buffer.alloc(5))
    else query.emit('fields', Array.from({ length: 501 }, (_, index) => ({ name: `c${index}` })))
    await assert.rejects(pending, error => error.sessionUncertain === true)
    assert.equal(stream.listenerCount('data'), 0, `${kind} must detach the wire listener`)
    query.emit('result', ['late'])
    query.emit('end')
  }
})

test('MySQL normal result truncation remains a non-error completion', async () => {
  const query = new EventEmitter(), stream = new EventEmitter()
  const conn = { stream, query() {
    queueMicrotask(() => { query.emit('fields', [{ name: 'x' }]); query.emit('result', ['one']); query.emit('result', ['two']); query.emit('end') })
    return query
  } }
  const result = await mysqlDialect.runSelect(conn, 'SELECT x', [], 1, (rows, bytes, _limit, row) => rows.length === _limit ? { rows, bytes, truncated: true } : { rows: [...rows, row], bytes, truncated: false })
  assert.equal(result.truncated, true)
  assert.deepEqual(result.rows, [['one']])
  assert.equal(stream.listenerCount('data'), 0)
})

test('MySQL EXPLAIN and SHOW mark only local result-budget failures uncertain', async () => {
  const fields = [{ name: 'x' }]
  for (const method of ['executeExplain', 'executeShow']) {
    await assert.rejects(mysqlDialect[method]({ promise: () => ({ query: async () => [[[Buffer.alloc(600_000)]], fields] }) }, 'SELECT x'), error => error.sessionUncertain === true)
    const native = Object.assign(new Error('syntax'), { code: 'ER_PARSE_ERROR', errno: 1064 })
    await assert.rejects(mysqlDialect[method]({ promise: () => ({ query: async () => { throw native } }) }, 'bad'), error => error.code === 'ER_PARSE_ERROR' && error.sessionUncertain === undefined)
  }
})

test('executeSelect discards locally terminated MySQL streams but releases completed native errors', async () => {
  for (const kind of ['wire', 'native', 'truncated']) {
    let releases = 0, discards = 0
    const query = new EventEmitter(), stream = new EventEmitter()
    const conn = { stream, query() {
      if (kind === 'native') queueMicrotask(() => query.emit('error', Object.assign(new Error('syntax'), { code: 'ER_PARSE_ERROR' })))
      else queueMicrotask(() => {
        query.emit('fields', [{ name: 'x' }]); query.emit('result', ['one'])
        if (kind === 'truncated') query.emit('result', ['two'])
        if (kind === 'wire') stream.emit('data', Buffer.alloc(3 * 1024 * 1024))
        else query.emit('end')
      })
      return query
    } }
    const pool = { acquire: async () => ({ connection: conn, release: async () => { releases++ }, discard: async () => { discards++ } }) }
    const input = { sql: 'SELECT x FROM t', schema: 'biz', limit: kind === 'truncated' ? 1 : 10 }
    const pending = executeSelect(input, { dialect: 'mysql' }, undefined, { authorized: { kind: 'select', sql: input.sql }, pool })
    if (kind === 'native') await assert.rejects(pending, /syntax/)
    else if (kind === 'wire') await assert.rejects(pending, error => error.sessionUncertain === true)
    else {
      const result = await pending
      assert.equal(result.truncated, true)
    }
    assert.equal(discards, kind === 'truncated' || kind === 'wire' ? 1 : 0, kind)
    assert.equal(releases, kind === 'native' ? 1 : 0, kind)
  }
})

test('EXPLAIN and SHOW lease cleanup discards local budget failures and releases native rejections', async () => {
  for (const method of ['executeExplain', 'executeShow']) for (const kind of ['local', 'native']) {
    let releases = 0, discards = 0
    const conn = { promise: () => ({ query: async () => {
      if (kind === 'native') throw Object.assign(new Error('syntax'), { code: 'ER_PARSE_ERROR' })
      return [[[Buffer.alloc(600_000)]], [{ name: 'x' }]]
    } }) }
    const pool = { acquire: async () => ({ connection: conn, release: async () => { releases++ }, discard: async () => { discards++ } }) }
    const input = { sql: method === 'executeExplain' ? 'EXPLAIN SELECT 1' : 'SHOW TABLE STATUS', schema: 'biz' }
    const authorized = { kind: method === 'executeExplain' ? 'explain' : 'show', sql: input.sql }
    const execute = method === 'executeExplain' ? executeExplain : executeShow
    await assert.rejects(execute(input, { dialect: 'mysql' }, undefined, authorized, pool), kind === 'local' ? error => error.sessionUncertain === true : /syntax/)
    assert.equal(discards, kind === 'local' ? 1 : 0, `${method} ${kind}`)
    assert.equal(releases, kind === 'native' ? 1 : 0, `${method} ${kind}`)
  }
})

test('MySQL connection-level idle errors notify once, and intentional destroy does not report loss', async () => {
  const conn = trackMysqlConnection(connection()); let notices = 0
  mysqlDialect.watchConnection(conn, () => ++notices)
  loss(conn); loss(conn)
  assert.equal(notices, 1)
  const intentional = trackMysqlConnection(connection())
  mysqlDialect.watchConnection(intentional, () => ++notices)
  await mysqlDialect.destroy(intentional)
  loss(intentional)
  assert.equal(notices, 1)
})

test('idle pool loss frees capacity; active loss drains once and wakes the waiting request', async t => {
  let created = 0, destroyed = 0
  const pool = createReadonlyQueryPool({ size: 1, create: async () => { ++created; return trackMysqlConnection(connection()) },
    prepare: async () => {}, reset: async () => {}, destroy: async conn => { ++destroyed; await mysqlDialect.destroy(conn) }, watchConnection: mysqlDialect.watchConnection })
  t.after(() => pool.close())
  const first = await pool.acquire('app'); await first.release(); loss(first.connection)
  await delay(0)
  assert.equal(pool.stats().live, 0); assert.equal(pool.stats().idle, 0)
  const second = await pool.acquire('app'), waiting = pool.acquire('app')
  loss(second.connection)
  assert.equal(pool.stats().live, 1, 'checked-out loss belongs to its existing request')
  await second.release()
  const third = await waiting
  await second.discard()
  assert.equal(created, 3); assert.equal(destroyed, 2); assert.equal(pool.stats().live, 1)
  await third.release()
})

test('Catalog idle loss publishes degraded and recovers without replacing the query pool', async t => {
  const health = [], pool = { close: async () => {}, stats: () => ({ live: 0 }) }; let created = 0
  const sessions = createSessionManager({ dialect: 'mysql', createCatalog: async () => { ++created; return trackMysqlConnection(connection()) },
    probe: async () => ({ version: '8', database: 'app', identity: 'same' }), destroy: mysqlDialect.destroy,
    watchConnection: mysqlDialect.watchConnection, createQueryPool: () => pool, onHealth: value => health.push(value) })
  t.after(() => sessions.close())
  const first = await sessions.ensureCatalog(); loss(first)
  assert.equal(sessions.health, 'degraded'); assert.equal(sessions.catalogConnection(), undefined)
  assert.equal(await sessions.withCatalog(conn => conn), sessions.catalogConnection())
  assert.equal(sessions.health, 'ready'); assert.equal(created, 2); assert.equal(sessions.queryPool(), pool)
  assert.deepEqual(health, ['ready', 'degraded', 'ready'])
})
