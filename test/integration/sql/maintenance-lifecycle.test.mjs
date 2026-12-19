import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Maintenance } from '../../../src/host/maintenance.mjs'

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
