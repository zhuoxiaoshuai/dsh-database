import test from 'node:test'
import assert from 'node:assert/strict'
import { fanoutSearch, searchSchemas, waitWithinDeadline } from '../../../../src/host/ai-fanout-search.ts'

test('searchSchemas: exact match first, source order stable across repeated runs', async () => {
  const schemas = ['APP', 'sales', 'report']
  const queryBatch = () => ({
    items: [
      { schema: 'sales', name: 'orders_history' },
      { schema: 'report', name: 'orders' },
      { schema: 'APP', name: 'Orders' },
    ],
    more: false,
  })
  const input = { connectionId: 'conn-a', target: 'A', schemas, search: 'orders', maxResults: 50, query: () => ({ items: [] }), queryBatch }
  const first = await searchSchemas(input)
  const second = await searchSchemas(input)
  assert.equal(first.complete, true)
  assert.equal(first.matchedCount, 3)
  assert.deepEqual(first.results.map(item => `${item.schema}.${item.name}`), ['APP.Orders', 'report.orders', 'sales.orders_history'])
  assert.deepEqual(second.results, first.results)
})

test('searchSchemas: batch unsupported falls back to per-schema queries', async () => {
  const calls = []
  const outcome = await searchSchemas({
    connectionId: 'conn-a',
    target: 'A',
    schemas: ['app', 'report'],
    search: 'orders',
    maxResults: 50,
    queryBatch: () => ({ batchUnsupported: true }),
    query: schema => {
      calls.push(schema)
      return { items: [{ name: `${schema}_orders` }], more: false }
    },
  })
  assert.equal(outcome.complete, true)
  assert.equal(outcome.batchFallback, true)
  assert.deepEqual(calls, ['app', 'report'])
  assert.deepEqual(outcome.results.map(item => `${item.schema}.${item.name}`), ['app.app_orders', 'report.report_orders'])
})

test('searchSchemas: permission failure of batch query does not degrade to per-schema reads', async () => {
  const calls = []
  const outcome = await searchSchemas({
    connectionId: 'conn-a',
    target: 'A',
    schemas: ['app', 'report'],
    search: 'orders',
    maxResults: 50,
    queryBatch: () => { throw Object.assign(new Error('permission denied'), { code: 'CATALOG_DENIED' }) },
    query: schema => { calls.push(schema); return { items: [], more: false } },
  })
  assert.equal(outcome.complete, false)
  assert.equal(outcome.coverageComplete, false)
  assert.equal(outcome.batchFallback, false)
  assert.deepEqual(calls, [])
  assert.equal(outcome.failed[0].code, 'CATALOG_DENIED')
  assert.deepEqual(outcome.remainingSchemas, [])
})

test('searchSchemas: deadline preserves completed group results and reports remaining schemas', async () => {
  let now = 0
  const deadlineAt = 10
  const seen = []
  const outcome = await searchSchemas({
    connectionId: 'conn-a',
    target: 'A',
    schemas: Array.from({ length: 21 }, (_, index) => `s${index}`),
    search: 'orders',
    maxResults: 50,
    deadlineAt,
    now: () => now,
    queryBatch: schemas => {
      seen.push([...schemas])
      const result = { items: [{ schema: schemas[0], name: 'orders' }], more: false }
      now = deadlineAt
      return result
    },
    query: () => ({ items: [], more: false }),
  })
  assert.equal(seen.length, 1)
  assert.equal(outcome.results.length, 1)
  assert.equal(outcome.results[0].schema, 's0')
  assert.equal(outcome.coverageComplete, false)
  assert.equal(outcome.deadlineExceeded, true)
  assert.deepEqual(outcome.remainingSchemas, ['s20'])
})

test('searchSchemas: exhausted budget retains earlier hits and marks unsearched schemas', async () => {
  let allowed = 1
  const outcome = await searchSchemas({
    connectionId: 'conn-a',
    target: 'A',
    schemas: ['s1', 's2', 's3'],
    search: 'orders',
    maxResults: 50,
    takeBudget: () => allowed-- > 0,
    query: schema => ({ items: [{ name: `${schema}_orders` }], more: false }),
  })
  assert.equal(outcome.results.length, 1)
  assert.equal(outcome.results[0].schema, 's1')
  assert.equal(outcome.budgetExhausted, true)
  assert.equal(outcome.complete, false)
  assert.deepEqual(outcome.remainingSchemas, ['s2', 's3'])
})

test('waitWithinDeadline ignores late results after the deadline has passed', async () => {
  let resolveLate
  const late = new Promise(resolve => { resolveLate = resolve })
  const waited = await waitWithinDeadline(late, 0, () => 0)
  assert.deepEqual(waited, { timedOut: true })
  resolveLate({ items: [{ name: 'late' }], more: false })
  await Promise.resolve()
})

test('fanoutSearch: merges targets in input order and keeps failed target visible', async () => {
  const outcome = await fanoutSearch({
    targets: [
      { connectionId: 'a', target: 'A', schemas: ['s1'] },
      { connectionId: 'b', target: 'B', schemas: ['s1'] },
    ],
    skipped: [],
    search: 'orders',
    maxResults: 50,
    query: (target) => target.connectionId === 'a'
      ? { items: [{ schema: 's1', name: 'orders' }], more: false }
      : { ok: false, code: 'CATALOG_TIMEOUT', error: '目录超时' },
  })
  assert.equal(outcome.coverageComplete, false)
  assert.equal(outcome.complete, false)
  assert.equal(outcome.matchedCount, 1)
  assert.deepEqual(outcome.results.map(item => item.connectionId), ['a'])
  assert.equal(outcome.failed[0].connectionId, 'b')
  assert.equal(outcome.failed[0].code, 'CATALOG_TIMEOUT')
})