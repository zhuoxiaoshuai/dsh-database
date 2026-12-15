import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createReadonlyQueryPool } from '../src/host/query-pool.mjs'
import { executeSelect } from '../src/host/query.mjs'

for (const mode of ['lost', 'timeout', 'cancel', 'database-rejection']) test(`actual SELECT never replays after ${mode}`, async () => {
  let dispatched = 0, created = 0, destroyed = 0
  const abort = new AbortController()
  const pool = createReadonlyQueryPool({ size: 1,
    create: async () => { created++; return {
      break: async () => {},
      execute: async () => {
        dispatched++
        if (mode === 'cancel') abort.abort()
        throw Object.assign(new Error(mode), { code: mode === 'lost' ? 'NJS-500' : mode === 'database-rejection' ? 'ORA-00942' : 'ORA-12170' })
      },
    } }, prepare: async () => {}, reset: async () => {}, destroy: async () => { destroyed++ },
  })
  try {
    await assert.rejects(executeSelect({ schema: 'HR', sql: 'SELECT V FROM T' }, { dialect: 'oracle' }, abort.signal,
      { pool, authorized: { kind: 'select', sql: 'SELECT V FROM T' } }))
    assert.equal(dispatched, 1, 'one business request reaches the real driver once')
    assert.equal(created, 1)
    assert.equal(destroyed, mode === 'database-rejection' ? 0 : 1)
    const lease = await pool.acquire('HR')
    await lease.release()
    assert.equal(created, mode === 'database-rejection' ? 1 : 2, 'repair may replace a broken resource')
    assert.equal(dispatched, 1, 'resource repair must not dispatch the original statement again')
  } finally { await pool.close() }
})

test('Oracle select fetches rows in batches instead of one at a time', () => {
  const adapter = readFileSync(new URL('../src/host/data-sources/oracle/driver.mjs', import.meta.url), 'utf8')
  assert.ok(adapter.includes('getRows(Math.min(limit, 50))'))
  assert.equal(adapter.includes('getRows(1)'), false)
})
