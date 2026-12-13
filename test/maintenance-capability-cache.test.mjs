import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Maintenance } from '../src/host/maintenance.mjs'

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

test('B03 the seventeenth SQLite table only evicts the oldest enableable capability', async t => {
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

test('B03 disabling and changing policy revision invalidate earlier IDs and checks', async t => {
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

test('B03 refreshing checks is connection-wide and retains existing client IDs for rebind', async t => {
  const { instance, check, enable } = fixture(t)
  const first = await check(1), second = await check(2)
  instance.invalidate()
  assert.notEqual((await check(1)).id, first.id)
  assert.notEqual((await check(2)).id, second.id)
  assert.deepEqual(await enable(first), { enabled: true })
  assert.deepEqual(await enable(second), { enabled: true })
})

test('B03 a check started before disable cannot publish an ID or remove the newer check', async t => {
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
