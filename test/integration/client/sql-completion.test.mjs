import test from 'node:test'
import assert from 'node:assert/strict'
import { SchemaCache } from '../../../src/client/schema/schema-cache.ts'
import { createSqlCompletionSource } from '../../../src/client/sql/completion/source.ts'
import { waitForCondition } from '../../support/wait-for.mjs'

const connection = { id: 'stats', generation: 'g', dialect: 'mysql' }

test('a narrow table prefix only requests matching comments', async t => {
  const items = Array.from({ length: 100 }, (_, i) => ({ name: i ? 't_' + i : 'xyz_orders', kind: 'BASE TABLE' }))
  const requests = []
  const cache = new SchemaCache(async () => ({ items }), {
    tableStats: async (_, input) => { requests.push(input.tables); return { items: [] } },
  })
  t.after(() => cache.cancelPending())
  await cache.loadTables(connection, 'biz')
  const source = createSqlCompletionSource(() => ({ dialect: 'mysql', connection, schema: 'biz', cache }))
  const doc = 'SELECT * FROM xyz'
  const result = source({ state: { doc }, pos: doc.length, explicit: false })
  assert.deepEqual(result.options.map(item => item.label), ['xyz_orders'])
  await waitForCondition(() => requests.length, { timeoutMs: 2000, message: 'missing stats request' })
  assert.deepEqual(requests, [['xyz_orders']])
})

test('failed statistics batches release queued rows for manual retry', async t => {
  let fail = true
  const cache = new SchemaCache(async () => ({ items: [] }), { tableStats: async (_, input) => {
    if (fail) throw new Error('stats unavailable')
    return { items: input.tables.map(name => ({ name, comment: 'ok' })) }
  } })
  t.after(() => cache.cancelPending())
  const status = name => cache.statsStatus(connection, 'biz', name)?.status
  cache.loadTableStats(connection, 'biz', Array.from({ length: 101 }, (_, i) => 't' + i))
  await waitForCondition(() => status('t0') === 'error', { timeoutMs: 5000, message: 'retry limit' })
  assert.notEqual(status('t100'), 'loading')
  fail = false
  cache.loadTableStats(connection, 'biz', ['t100'], { force: true })
  await waitForCondition(() => status('t100') === 'ready', { timeoutMs: 2000, message: 'manual retry' })
  assert.equal(cache.statsSnapshot(connection, 'biz', 't100').comment, 'ok')
})

test('cold comment search finds a table outside the first window', async t => {
  const items = Array.from({ length: 100 }, (_, i) => ({ name: 't_' + i, kind: 'BASE TABLE' }))
  const cache = new SchemaCache(async () => ({ items }), {
    tableStats: async (_, input) => ({ items: input.tables.map(name => ({ name, comment: name === 't_99' ? '凭证记录' : '' })) }),
  })
  t.after(() => cache.cancelPending())
  await cache.loadTables(connection, 'biz')
  const live = { dialect: 'mysql', connection, schema: 'biz', cache }
  const source = createSqlCompletionSource(() => live)
  const doc = 'SELECT * FROM 凭证'
  const context = { state: { doc }, pos: doc.length, explicit: false }
  assert.equal(source(context), null)
  await waitForCondition(() => cache.statsStatus(connection, 'biz', 't_99')?.status === 'ready', { timeoutMs: 2000, message: 'missing comment' })
  assert.deepEqual(source(context).options.map(item => item.label), ['t_99'])
})

test('refreshing an open table list does not enqueue the next window', async t => {
  const items = Array.from({ length: 100 }, (_, i) => ({ name: 't_' + i, kind: 'BASE TABLE' }))
  const cache = new SchemaCache(async () => ({ items }), {
    tableStats: async (_, input) => ({ items: input.tables.map(name => ({ name, comment: 'loaded' })) }),
  })
  t.after(() => cache.cancelPending())
  await cache.loadTables(connection, 'biz')
  const source = createSqlCompletionSource(() => ({ dialect: 'mysql', connection, schema: 'biz', cache }))
  const doc = 'SELECT * FROM '
  const context = { state: { doc }, pos: doc.length, explicit: false }
  const first = source(context)
  await waitForCondition(() => cache.statsStatus(connection, 'biz', 't_0')?.status === 'ready', { timeoutMs: 2000, message: 'missing first window' })
  const refreshed = first.update(first, first.from, first.to, context)
  assert.equal(refreshed.options.length, 100)
  assert.equal(refreshed.options.filter(item => item.detail === 'loaded').length, 24)
  assert.equal(items.filter(item => cache.statsStatus(connection, 'biz', item.name)).length, 24)
})

for (const prefix of ['xyz', 'xyznotfound', 'biz.xyz', 'xyznotfound ', 'xyz_orders o, xyz']) {
  test(`typing table prefix ${prefix} never requests columns for the prefix`, async t => {
    const reads = []
    const cache = new SchemaCache(async (_, input) => {
      if (input.kind === 'tables') return { items: [{ name: 'xyz_orders', kind: 'BASE TABLE' }] }
      reads.push(input.table)
      return { columns: [{ name: 'id' }] }
    })
    t.after(() => cache.cancelPending())
    await cache.loadTables(connection, 'biz')
    const source = createSqlCompletionSource(() => ({ dialect: 'mysql', connection, schema: 'biz', cache }))
    const prefetch = t.mock.method(cache, 'prefetchColumns')
    const doc = 'SELECT * FROM ' + prefix
    source({ state: { doc }, pos: doc.length, explicit: false })
    const sql = 'SELECT o. FROM xyz_orders o'
    source({ state: { doc: sql }, pos: 'SELECT o.'.length, explicit: false })
    await waitForCondition(() => reads.includes('xyz_orders'), { timeoutMs: 2000, message: 'missing real table prefetch' })
    assert.deepEqual(reads, ['xyz_orders'])
    assert.deepEqual([...new Set(prefetch.mock.calls.flatMap(call => call.arguments[2]))], ['xyz_orders'])
  })
}

test('an unknown Latin prefix does not schedule a directory-wide statistics search', async t => {
  const cache = new SchemaCache(async () => ({ items: [{ name: 'orders', kind: 'BASE TABLE' }] }), {
    tableStats: async () => ({ items: [] }),
  })
  t.after(() => cache.cancelPending())
  const schedule = t.mock.method(cache, 'deferTableStats', () => () => {})
  await cache.loadTables(connection, 'biz')
  const source = createSqlCompletionSource(() => ({ dialect: 'mysql', connection, schema: 'biz', cache }))
  const doc = 'SELECT * FROM xyznotfound'
  assert.equal(source({ state: { doc }, pos: doc.length, explicit: false }), null)
  assert.equal(schedule.mock.callCount(), 0)
})
