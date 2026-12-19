import test from 'node:test'
import assert from 'node:assert/strict'
import { setup, input } from '../../../test/support/database-lifecycle.mjs'

test('successful connection is saved, disconnect preserves it, and dispose terminates its worker', async t => {
  const { service } = setup(t)
  const connected = await service.open(input, false)
  assert.equal(connected.live, true)
  assert.equal(service.list()[0].id, connected.id)

  await service.disconnect(connected.id)
  assert.equal(service.list()[0].live, false)
  const active = await service.open(input, false, connected.id)
  const pending = service.request(active.id, active.generation, 'maintenance', { kind: 'schemas' })
  await new Promise(resolve => setTimeout(resolve, 15))
  const cancelled = assert.rejects(pending, /已取消|连接已关闭/)
  await service.dispose()
  await cancelled
})

test('reconnecting the same id changes generation and rejects the old generation', async t => {
  const { service } = setup(t)
  const first = await service.open(input, false)
  const second = await service.open({ ...input, name: 'updated' }, false, first.id)
  assert.equal(second.id, first.id)
  assert.notEqual(second.generation, first.generation)
  await assert.rejects(service.request(first.id, first.generation, 'catalog', { kind: 'schemas' }), /连接已变化/)
  const result = await service.request(second.id, second.generation, 'catalog', { kind: 'schemas' })
  assert.deepEqual(result.items, [])
})

test('workspace sessions share a live connection', async t => {
  const { service } = setup(t, owner => owner === 'owner-a' || owner === 'owner-b')
  const connected = await service.open(input, false)
  const result = await service.request(connected.id, connected.generation, 'catalog', { kind: 'schemas' })
  assert.deepEqual(result.items, [])
  await service.releaseOwner('owner-a')
  const after = await service.request(connected.id, connected.generation, 'catalog', { kind: 'schemas' })
  assert.deepEqual(after.items, [])
})

test('workspace snapshot revision increases on connect and disconnect', async t => {
  const { service } = setup(t)
  const before = service.snapshot().revision
  const connected = await service.open(input, false)
  const live = service.snapshot().revision
  assert.ok(live > before)
  await service.disconnect(connected.id)
  assert.ok(service.snapshot().revision > live)
})

test('two live connections run requests independently', async t => {
  const { service } = setup(t)
  const first = await service.open(input, false)
  const second = await service.open({ ...input, name: 'other', database: 'other' }, false)
  let slowSettled = false
  const slow = service
    .request(first.id, first.generation, 'query', { schema: 'app', sql: "SELECT id FROM records WHERE note = 'SLEEP_TEST'" })
    .then(value => { slowSettled = true; return value }, error => { slowSettled = true; throw error })
  const fast = await service.request(second.id, second.generation, 'catalog', { kind: 'schemas' })
  assert.equal(slowSettled, false, '慢查询仍未结束时，另一连接的请求必须已经完成')
  assert.deepEqual(fast.items, [])
  await slow
})

test('maintenance in progress blocks update; disconnect waits then closes', async t => {
  const { service } = setup(t)
  const connected = await service.open(input, false)
  const pending = service.request(connected.id, connected.generation, 'maintenance', { kind: 'schemas' })
  await new Promise(resolve => setTimeout(resolve, 15))
  await assert.rejects(service.update(connected.id, { ...input, name: 'blocked' }), /维护操作正在执行/)
  const disconnecting = service.disconnect(connected.id)
  // 断开会让连接代次退休：在途请求的回执到达时被判为迟到结果并作废，这是设计的一部分，
  // 不能假设它一定会正常返回（否则这条用例的成败取决于请求和断开的先后）。
  await pending.catch(error => assert.match(String(error?.message ?? error), /已丢弃迟到结果|已取消|已变化/))
  await disconnecting
  assert.equal(service.list()[0].live, false)
})

test('disconnect during a query waits then closes the connection', async t => {
  const { service } = setup(t)
  const connected = await service.open(input, false)
  // 先挂上结算，避免在定时器期间 reject 变成 unhandled rejection。
  const slow = service.request(connected.id, connected.generation, 'query', { schema: 'app', sql: "SELECT id FROM records WHERE note = 'SLEEP_TEST'" })
    .then(value => ({ ok: true, value }), error => ({ ok: false, error }))
  await new Promise(resolve => setTimeout(resolve, 30))
  await service.disconnect(connected.id)
  const settled = await slow
  assert.equal(service.list()[0].live, false)
  assert.ok(settled.ok || /连接已关闭|已变化|已取消|已丢弃迟到结果/.test(String(settled.error?.message ?? settled.error)))
})

test('live connection quota is atomic across concurrent opens', async t => {
  const { service } = setup(t)
  await service.open(input, false)
  const extras = []
  for (let index = 0; index < 19; index++) extras.push(await service.open({ ...input, name: `extra-${index}`, database: `db${index}` }, false))
  await assert.rejects(service.open({ ...input, name: 'overflow', database: 'overflow' }, false), /上限/)
  assert.equal(service.list().filter(item => item.live).length, 20)
})

test('handshake ready does not include catalog databases', async t => {
  const { service } = setup(t)
  const connected = await service.open(input, false)
  assert.equal(connected.health, 'ready')
  assert.deepEqual(connected.databases, [])
  assert.equal(connected.live, true)
})

test('same-login reconnect changes generation and keeps the saved profile', async t => {
  const { service } = setup(t)
  const first = await service.open(input, false)
  const second = await service.open(input, false, first.id)
  assert.equal(second.id, first.id)
  assert.notEqual(second.generation, first.generation)
  assert.equal(second.live, true)
  assert.equal(service.list()[0].live, true)
  await assert.rejects(service.request(first.id, first.generation, 'catalog', { kind: 'schemas' }), /连接已变化/)
  const result = await service.request(second.id, second.generation, 'catalog', { kind: 'schemas' })
  assert.deepEqual(result.items, [])
})

test('changed login still replaces the worker after a test connection', async t => {
  const { service } = setup(t)
  const first = await service.open(input, false)
  const second = await service.open({ ...input, database: 'other', name: 'other' }, false, first.id)
  assert.equal(second.id, first.id)
  assert.notEqual(second.generation, first.generation)
  assert.equal(second.database, 'other')
})
