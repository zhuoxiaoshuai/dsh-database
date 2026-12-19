import assert from 'node:assert/strict'
import { fixture, bridgedTest as test } from '../../../test/support/oceanbase-bridge.mjs'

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
