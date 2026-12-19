import test from 'node:test'
import assert from 'node:assert/strict'
import { connectionWorkerEntry, connectionWorkerInputs, spawnHostWorker } from '../../support/worker-harness.mjs'

const redisInput = connectionWorkerInputs.redis

for (const testOnly of [false, true]) test(`published redis Worker ${testOnly ? 'test' : 'normal'} initializes its actual source before ready`, async t => {
  const fixture = spawnHostWorker(t, { entry: connectionWorkerEntry('redis'), input: redisInput, testOnly })
  const ready = await fixture.ready
  assert.equal(ready.ready, true, ready.error)
  assert.equal(typeof ready.result.version, 'string')
  if (!testOnly) {
    assert.ok(ready.result.resources.some(resource => resource.state === 'ready'))
    assert.equal(ready.result.runtimeProtocol, 2)
  }
  assert.ok(fixture.messages.some(message => message.fixtureEvent?.args?.[0] === 'PING'))
})

test('published Redis Worker restamps an adopted candidate bucket with the real connection id', async t => {
  const fixture = spawnHostWorker(t, { entry: 'redis-worker.mjs', input: redisInput, connectionId: 'redis-candidate' })
  assert.equal((await fixture.ready).connectionId, 'redis-candidate')
  fixture.worker.postMessage({ requestId: 'adopt', action: 'adopt', connectionId: 'redis-candidate', targetConnectionId: 'redis-real' })
  const adopted = await fixture.wait(message => message.requestId === 'adopt')
  assert.equal(adopted.connectionId, 'redis-real')
  fixture.worker.postMessage({ requestId: 'scan-real', action: 'redis-scan', connectionId: 'redis-real', input: { database: '0', cursor: '0', pattern: '*' } })
  const scan = await fixture.wait(message => message.requestId === 'scan-real' && (message.result || message.error))
  assert.equal(scan.error, undefined)
  assert.equal(scan.connectionId, 'redis-real')
  fixture.worker.postMessage({ requestId: 'shutdown-real', action: 'shutdown', connectionId: 'redis-real' })
  const closed = await fixture.wait(message => message.requestId === 'shutdown-real')
  assert.equal(closed.result.closed, true)
  assert.equal(closed.connectionId, 'redis-real')
})

test('published Redis Worker keeps an active DB1 client when DB2 is opened', async t => {
  const fixture = spawnHostWorker(t, { entry: 'redis-worker.mjs', input: redisInput, workerData: { blockRedisDb1: true } })
  await fixture.ready
  fixture.worker.postMessage({ requestId: 'db1', action: 'redis-scan', input: { database: '1', cursor: '0', pattern: '*' } })
  await fixture.wait(message => String(message.fixtureEvent?.database) === '1' && message.fixtureEvent?.args?.[0] === 'SCAN')
  fixture.worker.postMessage({ requestId: 'db2', action: 'redis-scan', input: { database: '2', cursor: '0', pattern: '*' } })
  await fixture.wait(message => message.requestId === 'db2' && message.result)
  assert.equal(fixture.messages.some(message => message.fixtureEvent?.kind === 'close' && String(message.fixtureEvent.database) === '1'), false)
  fixture.worker.postMessage({ fixtureRelease: true })
  assert.ok((await fixture.wait(message => message.requestId === 'db1' && message.result)).result)
})

test('cancelling a Redis read keeps the shared client alive', async t => {
  const fixture = spawnHostWorker(t, { entry: 'redis-worker.mjs', input: { ...redisInput, database: '1' }, workerData: { blockRedisDb1: true } })
  await fixture.ready
  fixture.worker.postMessage({ requestId: 'home-scan', action: 'redis-scan', input: { database: '1', cursor: '0', match: '*' } })
  await fixture.wait(message => String(message.fixtureEvent?.database) === '1' && message.fixtureEvent?.args?.[0] === 'SCAN')
  fixture.worker.postMessage({ requestId: 'home-scan', cancel: true })
  await new Promise(resolve => setTimeout(resolve, 50))
  assert.equal(fixture.messages.some(message => message.fixtureEvent?.kind === 'close' && String(message.fixtureEvent.database) === '1'), false, 'cancel must not close the shared Redis client')
  fixture.worker.postMessage({ fixtureRelease: true })
  await fixture.wait(message => message.requestId === 'home-scan')
  const scans = () => fixture.messages.filter(message => String(message.fixtureEvent?.database) === '1' && message.fixtureEvent?.args?.[0] === 'SCAN').length
  const before = scans()
  fixture.worker.postMessage({ requestId: 'after-scan', action: 'redis-scan', input: { database: '1', cursor: '0', match: '*' } })
  await fixture.wait(() => scans() > before)
  fixture.worker.postMessage({ fixtureRelease: true })
  assert.ok((await fixture.wait(message => message.requestId === 'after-scan' && message.result)).result)
})

test('cancelling a Redis read does not quarantine the shared resource for the next read', async t => {
  const fixture = spawnHostWorker(t, { entry: 'redis-worker.mjs', input: { ...redisInput, database: '1' }, workerData: { blockRedisDb1: true } })
  await fixture.ready
  const scans = () => fixture.messages.filter(message => String(message.fixtureEvent?.database) === '1' && message.fixtureEvent?.args?.[0] === 'SCAN').length
  fixture.worker.postMessage({ requestId: 'first', action: 'redis-scan', input: { database: '1', cursor: '0', match: '*' } })
  await fixture.wait(() => scans() === 1)
  fixture.worker.postMessage({ requestId: 'first', cancel: true })
  fixture.worker.postMessage({ requestId: 'second', action: 'redis-scan', input: { database: '1', cursor: '0', match: '*' } })
  await fixture.wait(() => scans() === 2)
  assert.equal(fixture.messages.some(message => message.requestId === 'second' && message.code === 'connection_busy'), false)
  fixture.worker.postMessage({ fixtureRelease: true })
  await fixture.wait(message => message.requestId === 'second' && (message.result || message.error))
})

test('a Redis revive while a read is in flight retires the old client only after the read releases its lease', async t => {
  const fixture = spawnHostWorker(t, { entry: 'redis-worker.mjs', input: { ...redisInput, database: '1' }, workerData: { blockRedisDb1: true } })
  await fixture.ready
  const closed = () => fixture.messages.some(message => message.fixtureEvent?.kind === 'close' && String(message.fixtureEvent.database) === '1')
  fixture.worker.postMessage({ requestId: 'reading', action: 'redis-scan', input: { database: '1', cursor: '0', match: '*' } })
  await fixture.wait(message => String(message.fixtureEvent?.database) === '1' && message.fixtureEvent?.args?.[0] === 'SCAN')
  fixture.worker.postMessage({ requestId: 'revive', action: 'revive', input: { resources: ['transport'] } })
  const revived = await fixture.wait(message => message.requestId === 'revive' && (message.result || message.error))
  assert.equal(revived.error, undefined)
  assert.equal(closed(), false, 'the leased Redis client must stay open during revive')
  assert.equal(fixture.messages.some(message => message.resource?.id === 'transport' && message.resource?.state === 'degraded'), false, 'intentional retire must not publish degraded')
  fixture.worker.postMessage({ fixtureRelease: true })
  await fixture.wait(message => message.requestId === 'reading' && (message.result || message.error))
  await fixture.wait(() => closed())
})

test('a Redis revive repairs both the transport and a requested database client', async t => {
  const fixture = spawnHostWorker(t, { entry: 'redis-worker.mjs', input: { ...redisInput, database: '0' } })
  await fixture.ready
  const opens = () => fixture.messages.filter(message => message.fixtureEvent?.kind === 'open' && String(message.fixtureEvent.database) === '1').length
  fixture.worker.postMessage({ requestId: 'db1', action: 'redis-scan', input: { database: '1', cursor: '0', match: '*' } })
  await fixture.wait(message => message.requestId === 'db1' && message.result)
  assert.equal(opens(), 1)
  fixture.worker.postMessage({ requestId: 'repair', action: 'revive', input: { resources: ['transport', 'db:1'] } })
  const repaired = await fixture.wait(message => message.requestId === 'repair' && (message.result || message.error))
  assert.equal(repaired.error, undefined)
  await fixture.wait(() => opens() === 2)
})