import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { ConnectionService } from '../../../src/host/connection-service.ts'
import { publicConnection } from '../../../src/host/saved-connections.ts'
import { memoryPasswordProtector } from '../../support/memory-password-protector.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
import { connectionInput } from '../../support/connection.mjs'

const tick = () => new Promise(resolve => setImmediate(resolve))

function setup(t, protector = memoryPasswordProtector, owners = new Set(['a', 'b'])) {
  const workers = []
  class FixtureWorker extends EventEmitter {
    requests = []; initial; dead = false
    postMessage(message) {
      if (message.cancel) return
      if (message.action === 'shutdown') { queueMicrotask(() => this.emit('message', { requestId: message.requestId, result: { closed: true } })); return }
      if (!message.requestId) { this.initial = structuredClone(message.input); queueMicrotask(() => this.emit('message', { ready: true, result: { version: 'fixture', database: 'app', elapsedMs: 1, resources: [{ id: 'catalog', epoch: 1, state: 'ready' }] } })) }
      else this.requests.push(message)
    }
    async terminate() { if (!this.dead) { this.dead = true; this.emit('exit', 0) } return 0 }
  }
  const service = new ConnectionService(owner => owners.has(owner), temporaryDirectory(t, 'connection-complete-'), undefined, protector, undefined, undefined, () => {
    const worker = new FixtureWorker()
    workers.push(worker)
    return worker
  })
  t.after(() => service.dispose())
  return { service, workers, owners }
}

test('candidate exit while password protection is pending cannot publish an online connection', async t => {
  let release
  const { service, workers } = setup(t, { ...memoryPasswordProtector, protect: async value => { await new Promise(resolve => { release = resolve }); return memoryPasswordProtector.protect(value) } })
  const pending = service.open(connectionInput({ rememberPassword: true }), false)
  const outcome = pending.catch(error => error)
  for (let index = 0; index < 100 && !release; index++) await tick()
  if (!release) throw await outcome
  await workers[0].terminate(); release()
  assert.ok(await outcome instanceof Error)
  assert.equal(service.list().some(row => row.live), false)
})

test('a folder move during password protection is preserved by the pending edit', async t => {
  let release, block = false
  const { service } = setup(t, { ...memoryPasswordProtector, protect: async value => { if (block) await new Promise(resolve => { release = resolve }); return memoryPasswordProtector.protect(value) } })
  const original = await service.open(connectionInput({ rememberPassword: true }), false)
  service.organizeWorkspace({ folders: [{ id: 'f', name: 'Folder' }], connections: [{ id: original.id }] })
  block = true
  const pending = service.update(original.id, connectionInput({ name: 'edited', host: 'other.test', rememberPassword: true }))
  const outcome = pending.catch(error => error)
  for (let index = 0; index < 100 && !release; index++) await tick()
  if (!release) throw await outcome
  const before = service.snapshot()
  service.moveConnection({ id: original.id, revision: before.structureRevision, beforeId: null, folderId: 'f' })
  release()
  const updated = await outcome
  assert.equal(updated.name, 'edited')
  assert.equal(service.list()[0].folderId, 'f')
  assert.equal(service.list()[0].name, 'edited')
})

test('connection snapshots include independent cloned resource states', () => {
  const resources = [{ id: 'catalog', epoch: 2, state: 'degraded', category: 'network' }]
  const result = publicConnection({ id: 'c', settings: connectionInput() }, { id: 'c', live: true, resources, configRevision: 3 })
  assert.deepEqual(result.resources, resources); assert.equal(result.configRevision, 3)
  result.resources[0].state = 'ready'; assert.equal(resources[0].state, 'degraded')
})

test('replacing a saved login preserves folder ownership', async t => {
  const { service } = setup(t)
  const original = await service.open(connectionInput(), false)
  service.organizeWorkspace({ folders: [{ id: 'f', name: 'Folder' }], connections: [{ id: original.id, folderId: 'f' }] })
  await service.update(original.id, connectionInput({ host: 'other.test' }))
  assert.equal(service.list()[0].folderId, 'f')
})

test('same login policy updates stamp current policy and configuration revision on new dispatches', async t => {
  const { service, workers } = setup(t)
  const original = await service.open(connectionInput({ rememberPassword: true }), false)
  const updated = await service.update(original.id, connectionInput({ password: '', useSavedPassword: true, rememberPassword: true, environment: 'uat' }))
  const pending = service.catalog(original.id, original.generation, { kind: 'schemas' })
  await tick()
  const request = workers[0].requests.shift()
  workers[0].emit('message', { requestId: request.requestId, result: { items: [] } })
  await pending
  assert.equal(workers.length, 1); assert.equal(request.policy.environment, 'uat')
  assert.equal(request.policy.configRevision, updated.configRevision)
  assert.ok(updated.configRevision > original.configRevision)
})

test('resource recovery survives removal of the conversation that accepted the login', async t => {
  const { service, workers, owners } = setup(t)
  await service.open(connectionInput({ rememberPassword: true }), false)
  owners.delete('a'); await service.releaseOwner('a')
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 })
  workers[0].emit('message', { resource: { id: 'catalog', epoch: 1, state: 'degraded', category: 'network' } })
  t.mock.timers.tick(service.list()[0].lifecycle.nextRetryAt - Date.now()); await tick()
  const request = workers[0].requests.shift()
  assert.equal(request?.action, 'revive')
  workers[0].emit('message', { requestId: request.requestId, result: { version: 'fixture', database: 'app' } })
  await tick()
})
