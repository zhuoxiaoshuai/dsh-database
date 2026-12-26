import test from 'node:test'
import assert from 'node:assert/strict'
import { catalogErrorKind, createConnectionMemo, createMetadataBudget } from '../../../../src/host/data-sources/catalog-runtime.mjs'
import { DRIVER_TIMEOUTS } from '../../../../src/host/request-timeouts.mjs'
import { read as pgRead, tableStats as pgTableStats } from '../../../../src/host/data-sources/postgresql/catalog.mjs'
import { read as sqlserverRead } from '../../../../src/host/data-sources/sqlserver/catalog.mjs'

test('metadata budget honors injected deadlines and reports METADATA_BUDGET', () => {
  let now = 1000
  const budget = createMetadataBudget({ now: () => now, deadline: undefined, context: { deadline: 5000, optionalDeadline: 3000 }, message: '主预算用完', optionalMessage: '可选预算用完' })
  assert.equal(budget.remaining(), 4000)
  assert.equal(budget.remaining(true), 2000)
  now = 3500
  assert.throws(() => budget.check(true), error => error.code === 'METADATA_BUDGET' && /可选预算用完/.test(error.message))
  assert.equal(budget.remaining(), 1500)
  now = 5000
  assert.throws(() => budget.timeout(DRIVER_TIMEOUTS.metadata), error => error.code === 'METADATA_BUDGET' && /主预算用完/.test(error.message))
})

test('metadata budget falls back to public constants without request context', () => {
  const budget = createMetadataBudget({ context: undefined, now: () => 0 })
  assert.equal(budget.deadline, 20_000)
  assert.equal(budget.optionalDeadline, 10_000)
  assert.equal(budget.timeout(DRIVER_TIMEOUTS.metadata), DRIVER_TIMEOUTS.metadata)
})

test('catalog error classification separates fatal, permission and unavailable failures', () => {
  const cases = [
    ['cancelled', Object.assign(new Error('cancel'), { cancelled: true }), 'fatal'],
    ['network', Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }), 'fatal'],
    ['authentication', Object.assign(new Error('ER_ACCESS_DENIED_ERROR'), { code: 'ER_ACCESS_DENIED_ERROR' }), 'fatal'],
    ['configuration', new Error('TLS 证书配置无效'), 'fatal'],
    ['permission', new Error('permission denied for table orders'), 'permission'],
    ['statement timeout', new Error('statement timeout'), 'unavailable'],
  ]
  for (const [name, error, expected] of cases) {
    const kind = name === 'statement timeout'
      ? catalogErrorKind(error, { isStatementTimeout: () => true })
      : catalogErrorKind(error)
    assert.equal(kind, expected, name)
  }
})

test('connection memo enforces ttl, refresh, eviction and connection isolation', () => {
  let now = 0
  const memo = createConnectionMemo({ ttlMs: 60_000, maxEntries: 2, now: () => now })
  const first = {}, second = {}
  memo.write(first, 'a', 1)
  memo.write(first, 'b', 2)
  memo.write(first, 'c', 3)
  assert.equal(memo.read(first, 'a'), undefined, '超过条数上限淘汰最旧条目')
  assert.equal(memo.read(first, 'c'), 3)
  now = 60_000
  assert.equal(memo.read(first, 'c'), undefined, 'TTL 到期后失效')
  memo.write(first, 'd', 4)
  assert.equal(memo.read(first, 'd', { refresh: true }), undefined, 'refresh 立即失效')
  memo.write(first, 'e', 5)
  assert.equal(memo.take(first, 'e'), 5)
  assert.equal(memo.read(first, 'e'), undefined)
  memo.write(first, 'x', 1)
  assert.equal(memo.read(second, 'x'), undefined, '不同连接缓存互不串数据')
})

test('PostgreSQL detail read degrades permission failure but propagates network loss', async () => {
  const table = { kind: 'table', schema: 'public', table: 'orders', detailScope: 'indexes' }
  const denied = Object.assign(new Error('permission denied for table orders'), { code: '42501' })
  const deniedConnection = { query: async () => { throw denied } }
  const unavailable = await pgRead(deniedConnection, table)
  assert.equal(unavailable.indexes.status, 'unavailable')
  assert.deepEqual(unavailable.indexes.values, [])

  const lost = Object.assign(new Error('Connection terminated unexpectedly'), { code: 'ECONNRESET' })
  const lostConnection = { query: async () => { throw lost } }
  await assert.rejects(() => pgRead(lostConnection, table), error => error === lost)
})

test('PostgreSQL catalog queries carry a bounded per-query timeout', async () => {
  const seen = []
  const connection = {
    query: async config => {
      seen.push(config)
      return { rows: [{ name: 'public' }] }
    },
  }
  await pgRead(connection, { kind: 'schemas' })
  assert.equal(typeof seen[0].query_timeout, 'number')
  assert.ok(seen[0].query_timeout > 0 && seen[0].query_timeout <= DRIVER_TIMEOUTS.metadata)
})

test('PostgreSQL table statistics queries carry a bounded per-query timeout', async () => {
  const seen = []
  const connection = { query: async config => { seen.push(config); return { rows: [] } } }
  await pgTableStats(connection, { schema: 'public', tables: ['orders'] })
  assert.equal(typeof seen[0].query_timeout, 'number')
  assert.ok(seen[0].query_timeout > 0 && seen[0].query_timeout <= DRIVER_TIMEOUTS.metadata)
})

test('PostgreSQL table statistics classify permission as unavailable and keep network errors fatal', async () => {
  const input = { schema: 'public', tables: ['orders'] }
  const denied = Object.assign(new Error('permission denied for table orders'), { code: '42501' })
  const unavailable = await pgTableStats({ query: async () => { throw denied } }, input)
  assert.deepEqual(unavailable.items, [])
  assert.match(unavailable.source, /权限/)

  const lost = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })
  await assert.rejects(() => pgTableStats({ query: async () => { throw lost } }, input), error => error === lost)
})

function fakeSqlServer(handler) {
  const timeouts = []
  return {
    timeouts,
    connection: {
      request() {
        const inputs = {}
        const request = {
          timeout: undefined,
          input(name, value) { inputs[name] = value; return request },
          async query(sql) {
            timeouts.push(request.timeout)
            return handler(sql, inputs)
          },
        }
        return request
      },
    },
  }
}

test('SQL Server detail read degrades permission and timeout failures but propagates network loss', async () => {
  const input = { kind: 'table', schema: 'sales', table: 'orders', detailScope: 'storage' }
  const columnsResult = { recordset: [] }
  const denied = Object.assign(new Error('The user does not have permission to perform this action.'), { number: 297 })
  const deniedFake = fakeSqlServer(sql => {
    if (/sys\.columns|sys\.objects/i.test(sql)) return columnsResult
    throw denied
  })
  const unavailable = await sqlserverRead(deniedFake.connection, input)
  assert.equal(unavailable.storage.status, 'unavailable')
  assert.deepEqual(unavailable.storage.values, [])

  const timeout = Object.assign(new Error('Timeout: Request failed to complete in 1500ms'), { code: 'ETIMEOUT' })
  const timeoutFake = fakeSqlServer(sql => {
    if (/sys\.columns|sys\.objects/i.test(sql)) return columnsResult
    throw timeout
  })
  const timedOut = await sqlserverRead(timeoutFake.connection, input)
  assert.equal(timedOut.storage.status, 'unavailable')

  const lost = Object.assign(new Error('Connection lost - read ECONNRESET'), { code: 'ECONNRESET' })
  const lostFake = fakeSqlServer(sql => {
    if (/sys\.columns|sys\.objects/i.test(sql)) return columnsResult
    throw lost
  })
  await assert.rejects(() => sqlserverRead(lostFake.connection, input), error => error === lost)
})

test('SQL Server catalog queries set request timeout from the metadata budget', async () => {
  const { connection, timeouts } = fakeSqlServer(() => ({ recordset: [{ name: 'sales' }] }))
  await sqlserverRead(connection, { kind: 'schemas' })
  assert.equal(timeouts.length, 1)
  assert.ok(timeouts[0] > 0 && timeouts[0] <= DRIVER_TIMEOUTS.metadata)
})