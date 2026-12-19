import test from 'node:test'
import assert from 'node:assert/strict'
import { createReadonlyQueryPool } from '../../../../src/host/query-pool.mjs'
import { executeSelect } from '../../../../src/host/query.mjs'
import { emptySharedQuery } from '../../../support/shared-query.mjs'
import { format } from 'sql-formatter'
import { parseBrowserQueryUpdate, parseBrowserQueryInitiator, validateBrowserFormat } from '../../../../src/host/sql-browser-request.ts'
import { SQL_FIELD_MAX_LENGTH } from '../../../../src/shared/limits.ts'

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

test('browser SQL execution cannot claim trusted AI identity', () => {
  for (const value of [undefined, 'user']) assert.equal(parseBrowserQueryInitiator(value), 'user')
  for (const value of ['ai', 'system', '', null, true, {}]) assert.throws(() => parseBrowserQueryInitiator(value))
})

test('browser document patches reject internal fields and malformed values atomically', () => {
  assert.deepEqual(parseBrowserQueryUpdate({}), { source: 'user', patch: {}, revision: undefined })
  assert.deepEqual(parseBrowserQueryUpdate({ patch: { sql: 'SELECT 1', schema: 'app' }, revision: 9 }).patch, { sql: 'SELECT 1', schema: 'app' })
  for (const source of ['ai', 'system', '', null]) assert.throws(() => parseBrowserQueryUpdate({ source }))
  for (const key of ['controller', 'controllerReason', 'revision', 'lastExecutionId', 'lastRun', 'other']) {
    assert.throws(() => parseBrowserQueryUpdate({ patch: { sql: 'SELECT 1', [key]: 'forged' } }))
  }
  for (const patch of [null, [], 'sql', { sql: 1 }, { schema: false }, new Date()]) assert.throws(() => parseBrowserQueryUpdate({ patch }))
  for (const revision of [-1, 1.5, '1', null, Infinity]) assert.throws(() => parseBrowserQueryUpdate({ revision }))
})

for (const [dialect, language, sql] of [
  ['mysql', 'mysql', "select 'a  b' as value /* keep comment */ from `records` where id=1"],
  ['oracle', 'plsql', "select 'a  b' as value /*+ FULL(records) */ from records where id=1"],
]) test(`${dialect} browser format must exactly match the actual dialect and current revision`, () => {
  const current = { ...emptySharedQuery(), sql, schema: 'app', revision: 7, controller: 'ai' }
  const formatted = format(sql, { language })
  validateBrowserFormat(current, { sql: formatted, schema: 'app' }, dialect, 7)
  validateBrowserFormat(current, { sql: formatted }, dialect)
  validateBrowserFormat(current, { sql }, dialect, 7)
  assert.equal(current.controller, 'ai')
  assert.throws(() => validateBrowserFormat(current, { sql: formatted }, dialect, 6), /变化/)
  assert.throws(() => validateBrowserFormat(current, { sql: formatted, schema: 'other' }, dialect), /Schema/)
  assert.throws(() => validateBrowserFormat(current, { sql: formatted.replace('a  b', 'a b') }, dialect), /不一致/)
  assert.throws(() => validateBrowserFormat(current, { sql: formatted + ' -- injected' }, dialect), /不一致/)
  assert.throws(() => validateBrowserFormat(current, { sql: 'x'.repeat(SQL_FIELD_MAX_LENGTH + 1) }, dialect), /上限/)
})
