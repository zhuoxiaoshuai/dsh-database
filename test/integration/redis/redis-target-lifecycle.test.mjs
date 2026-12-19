import { defineTool } from '@deepseek-ai/dsh-tools'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { Worker } from 'node:worker_threads'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { ConnectionService } from '../../../src/host/connection-service.ts'
import { ExecutionStore } from '../../../src/host/execution-store.ts'
import { registerRedisAiTools } from '../../../src/host/redis-ai-tools.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
import { connectionInput } from '../../support/connection.mjs'
import { createRedisTargetFixture, waitForRedis, waitForRedisMarker, REDIS_TARGET_MARKER_DEADLINE } from '../../support/redis-target-fixture.mjs'

for (const mode of ['missing', 'partial', 'delayed']) test(`Redis marker wait is bounded for ${mode} markers`, { timeout: 2000 }, async t => {
  const directory = temporaryDirectory(t, 'redis-marker-')
  const marker = join(directory, 'dispatch.jsonl')
  if (mode === 'partial') writeFileSync(marker, '{"action":"BLOCK"\n{"action":')
  if (mode === 'delayed') {
    const writing = delay(25).then(() => writeFileSync(marker, '{"action":"PING"}\n'))
    await waitForRedisMarker(marker, { timeoutMs: 1000 })
    await writing
    return
  }
  await assert.rejects(waitForRedisMarker(marker, { timeoutMs: 30 }), error => {
    assert.equal(error.message.startsWith(REDIS_TARGET_MARKER_DEADLINE), true)
    assert.equal(error.diagnostic.marker, marker)
    assert.equal(error.diagnostic.raw, mode === 'partial' ? '{"action":"BLOCK"\n{"action":' : '')
    return true
  })
})

for (const operation of ['redis_keys', 'redis_value']) for (const change of ['takeover', 'text', 'database', 'generation', 'cancel']) test(`queued ${operation} rejects ${change} without dispatch and keeps one record`, async t => {
  const f = await createRedisTargetFixture(t)
  const blockers = Array.from({ length: 3 }, () => f.service.executeRedisCommand(f.connection.id, f.connection.generation, { command: 'BLOCK' }))
  await waitForRedis(() => f.dispatched().length === 3)
  const abort = new AbortController()
  const pending = f.invoke(operation, operation === 'redis_keys' ? { match: 'private:queued:*' } : { key: 'private:queued:key' }, abort.signal)
  const rejected = assert.rejects(pending)
  const record = f.executions.list('owner').find(item => item.operation === operation)
  assert.equal(record.status, 'checking')
  assert.equal(record.events.filter(e => e.kind === 'dispatched').length, 0)
  if (change === 'takeover') f.service.controlExecutionDocument(f.connection.id, 'user', undefined, f.connection.generation, f.service.getExecutionDocument(f.connection.id).revision)
  if (change === 'text') f.service.updateExecutionDocument(f.connection.id, 'GET other', 'ai', f.service.getExecutionDocument(f.connection.id).revision, f.connection.generation)
  if (change === 'database') f.service.patchExecutionDocumentContext(f.connection.id, '1', f.connection.generation, f.service.getExecutionDocument(f.connection.id).revision)
  const updating = change === 'generation' ? f.service.open(connectionInput({ dialect: 'redis', database: '1', port: 6379 }), false, f.connection.id) : undefined
  if (change === 'cancel') abort.abort()
  f.releaseBlocks()
  await Promise.allSettled(blockers); await updating; await rejected
  const records = f.executions.list('owner').filter(item => item.operation === operation)
  assert.equal(records.length, 1)
  assert.ok(['failed', 'cancelled'].includes(records[0].status))
  assert.equal(records[0].events.filter(e => e.kind === 'dispatched').length, 0)
  assert.equal(f.dispatched().filter(item => item.action === 'redis-scan' || item.action === 'redis-key').length, 0)
})

for (const environment of ['sit', 'uat', 'pvt']) test(`Redis read tools preserve ${environment} output, target, history and document`, async t => {
  const f = await createRedisTargetFixture(t, environment)
  f.service.patchExecutionDocumentContext(f.connection.id, '2', f.connection.generation, f.service.getExecutionDocument(f.connection.id).revision)
  f.events.length = 0
  const document = f.service.getExecutionDocument(f.connection.id)
  const scan = JSON.parse(await f.invoke('redis_keys', { cursor: '5', match: 'private:pattern:*' }))
  const value = JSON.parse(await f.invoke('redis_value', { key: 'private:key', offset: 7 }))
  assert.deepEqual(scan.keys, ['fixture:key']); assert.equal(value.keyType, 'string')
  assert.equal(value.value.result.value, 'SECRET_PAYLOAD')
  assert.ok(scan.executionId && value.executionId)
  assert.equal(scan.executionStatus, undefined); assert.equal(value.executionStatus, undefined)
  const records = f.executions.list('owner')
  assert.equal(records.length, 2)
  assert.ok(records.every(item => item.type === 'tool' && item.initiator === 'ai' && item.historyVisible && item.callId === 'read-call' && item.rootCallId === 'read-root' && item.status === 'succeeded' && item.events.filter(e => e.kind === 'dispatched').length === 1))
  assert.equal(records.find(item => item.operation === 'redis_value').title, `Redis READ · Key ${createHash('sha256').update('private:key').digest('hex').slice(0, 12)}`)
  assert.deepEqual(f.service.getExecutionDocument(f.connection.id), document)
  assert.equal(f.events.length, 0)
  assert.ok(f.dispatched().every(item => item.input.database === '2'))
  assert.equal(f.dispatched()[0].input.cursor, '5'); assert.equal(f.dispatched()[1].input.offset, 7)
  const saved = readFileSync(join(f.directory, 'ai-executions.json'), 'utf8')
  for (const secret of ['private:key', 'private:pattern', 'SECRET_PAYLOAD']) assert.ok(!saved.includes(secret))
  if (environment !== 'sit') await assert.rejects(f.invoke('redis_execute', { command: 'PING' }), /不开放/)
})

for (const operation of ['redis_keys', 'redis_value']) test(`${operation} cancellation and failure use safe summaries without closing other reads`, async t => {
  const f = await createRedisTargetFixture(t)
  const input = selector => operation === 'redis_keys' ? { match: selector } : { key: selector }
  const abort = new AbortController()
  const pending = f.invoke(operation, input('fixture:delay'), abort.signal)
  const rejected = assert.rejects(pending)
  await waitForRedis(() => f.dispatched().length === 1)
  abort.abort(); await rejected
  assert.equal(f.executions.list('owner')[0].status, 'cancelled')
  await assert.rejects(f.invoke(operation, input('fixture:error-private')), /NOPERM/)
  const failed = f.executions.list('owner').find(item => item.status === 'failed')
  assert.ok(failed)
  assert.ok(JSON.parse(await f.invoke(operation, input('fixture:ok'))).executionId)
  assert.equal(f.service.list()[0].generation, f.connection.generation)
  const saved = readFileSync(join(f.directory, 'ai-executions.json'), 'utf8')
  assert.equal(failed.conclusion, `Redis ${operation === 'redis_keys' ? 'SCAN' : 'READ'} 读取失败。`)
  for (const secret of ['fixture:error-private', 'SECRET_PAYLOAD', 'NOPERM']) {
    assert.ok(!saved.includes(secret))
    assert.ok(!JSON.stringify(failed).includes(secret))
  }
})

test('Redis metadata action returns server command docs without creating a record', async t => {
  const f = await createRedisTargetFixture(t)
  const metadata = await f.service.sourceNative({ sourceId: 'redis', connectionId: f.connection.id, generation: f.connection.generation,
    action: 'redis-metadata', input: {}, actor: 'user' })
  assert.equal(metadata.source, 'docs')
  assert.equal(metadata.commands.strlen.arguments[0].type, 'key')
  assert.equal(f.executions.list('owner').length, 0)
  assert.equal(f.dispatched().length, 0)
})

test('Redis native browsing uses the manual reserve while a third AI lookup is queued', async t => {
  const f = await createRedisTargetFixture(t)
  const abort = new AbortController()
  const reads = Array.from({ length: 3 }, () => f.invoke('redis_keys', { match: 'fixture:hang' }, abort.signal))
  const settled = Promise.allSettled(reads)
  try {
    await waitForRedis(() => f.dispatched().length === 2)
    const { id: connectionId, generation } = f.connection
    const result = await f.service.sourceNative({ sourceId: 'redis', connectionId, generation,
      action: 'redis-key', input: { key: 'manual:key', operation: 'delete' }, actor: 'user' })
    assert.equal(result.keyType, 'string')
    assert.deepEqual(f.dispatched().map(entry => entry.action), ['redis-scan', 'redis-scan', 'redis-key'])
    assert.equal(f.executions.list('owner').length, 3, 'manual Key operation has no execution record')
    assert.equal(f.executions.list('owner').filter(record => record.events.some(event => event.kind === 'dispatched')).length, 2)
  } finally {
    abort.abort()
    await settled
  }
  assert.ok(f.executions.list('owner').every(record => record.status === 'cancelled'))
  assert.equal(f.service.list()[0].generation, f.connection.generation)
})

test('read send failure has no dispatched event and cleans Worker listeners', async t => {
  let worker
  const f = await createRedisTargetFixture(t, 'sit', marker => {
    worker = new Worker(new URL('../../fixtures/redis-queue-worker.mjs', import.meta.url), { workerData: { marker } })
    const send = worker.postMessage.bind(worker)
    worker.postMessage = message => { if (message.action === 'redis-scan') throw new Error('send-failure private-key'); send(message) }
    return worker
  })
  const messages = worker.listenerCount('message'), exits = worker.listenerCount('exit')
  await assert.rejects(f.invoke('redis_keys'), /send-failure/)
  assert.equal(f.executions.list('owner')[0].status, 'failed')
  assert.equal(f.executions.list('owner')[0].events.filter(e => e.kind === 'dispatched').length, 0)
  assert.equal(worker.listenerCount('message'), messages); assert.equal(worker.listenerCount('exit'), exits)
  const failed = f.executions.list('owner')[0]
  assert.equal(failed.conclusion, 'Redis SCAN 读取失败。')
  const saved = readFileSync(join(f.directory, 'ai-executions.json'), 'utf8')
  for (const secret of ['send-failure', 'private-key']) {
    assert.ok(!saved.includes(secret))
    assert.ok(!JSON.stringify(failed).includes(secret))
  }
})

for (const actor of ['ai', 'user']) for (const change of ['takeover', 'text', 'database', 'generation']) test(`real Redis ${actor} document queue rejects stale ${change} before Worker dispatch`, { timeout: 15000 }, async t => {
  const directory = temporaryDirectory(t, 'redis-queue-')
  const marker = join(directory, 'dispatch.jsonl')
  const url = new URL('../../fixtures/redis-queue-worker.mjs', import.meta.url)
  url.searchParams.set('marker', marker)
  const executions = new ExecutionStore(directory)
  let worker
  const service = new ConnectionService(() => true, directory, undefined, undefined, executions, undefined, () => { worker = new Worker(url, { workerData: { marker, blockUntilReleased: true } }); return worker })
  t.after(() => service.dispose())
  const connection = await service.open(connectionInput({ dialect: 'redis', port: 6379, database: '0', redisMode: 'standalone' }), false)
  const { id, generation } = connection
  const document = service.updateExecutionDocument(id, 'PING', actor, service.getExecutionDocument(id).revision, generation)
  const blockers = Array.from({ length: 3 }, () => service.executeRedisCommand(id, generation, { command: 'BLOCK' }))
  await waitForRedisMarker(marker, { count: 3, worker })
  const pending = actor === 'ai'
    ? service.executeRedisCommand(id, generation, { command: 'PING' }, undefined, 'ai', { queryRevision: document.revision })
    : service.runExecutionDocument(id, generation, document.revision)
  const rejected = assert.rejects(pending)
  if (change === 'takeover') service.controlExecutionDocument(id, actor === 'ai' ? 'user' : 'ai', undefined, generation, service.getExecutionDocument(id).revision)
  if (change === 'text') service.updateExecutionDocument(id, 'GET other', 'user', document.revision, generation)
  if (change === 'database') service.patchExecutionDocumentContext(id, '1', generation, document.revision)
  const updating = change === 'generation' ? service.open(connectionInput({ dialect: 'redis', port: 6379, database: '1', redisMode: 'standalone' }), false, id) : undefined
  try { worker.postMessage({ fixtureRelease: true }) } catch { /* old generation terminated */ }
  await Promise.allSettled(blockers)
  await updating
  await rejected
  const dispatched = readFileSync(marker, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.equal(dispatched.filter(item => item.input?.args?.[0] === 'PING').length, 0)
  if (actor === 'user') assert.equal(executions.list('owner').filter(item => item.title === 'Redis PING').length, 1, 'the rejected document keeps a single main record')
})

test('all Redis command entrypoints share one record, safe history and one document event', async t => {
  const directory = temporaryDirectory(t, 'redis-standard-')
  const marker = join(directory, 'dispatch.jsonl')
  const executions = new ExecutionStore(directory)
  const service = new ConnectionService(() => true, directory, undefined, undefined, executions, undefined,
    () => new Worker(new URL('../../fixtures/redis-queue-worker.mjs', import.meta.url), { workerData: { marker } }))
  t.after(() => service.dispose())
  const connection = await service.open(connectionInput({ dialect: 'redis', database: '4', port: 6379 }), false)
  const events = []
  const emit = executions.emitWorkbench.bind(executions)
  executions.emitWorkbench = (owner, event) => { events.push(event); emit(owner, event) }
  await service.executeRedisCommand(connection.id, connection.generation, { command: 'GET secret-key' })
  await service.executeText({ owner: 'owner', connectionId: connection.id, generation: connection.generation, text: 'GET secret-key', initiator: 'user', context: { database: '2' } })
  const document = service.updateExecutionDocument(connection.id, 'GET secret-key', 'user', service.getExecutionDocument(connection.id).revision, connection.generation)
  await service.runExecutionDocument(connection.id, connection.generation, document.revision)
  service.controlExecutionDocument(connection.id, 'ai', undefined, connection.generation, service.getExecutionDocument(connection.id).revision)
  const tools = []
  registerRedisAiTools({ defineTool, tools: { register(tool) { tools.push(tool) } } }, service, executions, () => true)
  const result = JSON.parse(await tools.find(tool => tool.name === 'redis_execute').execute({ connectionId: connection.id, generation: connection.generation, command: 'GET secret-key' }, { agent: { session: { id: 'owner' } }, callId: 'call', rootCallId: 'root' }))
  const records = executions.list('owner')
  assert.equal(records.length, 4)
  assert.ok(records.every(item => item.operation === 'redis_execute' && item.events.filter(e => e.kind === 'dispatched').length === 1))
  const ai = records.find(item => item.executionId === result.executionId)
  assert.equal(ai.type, 'tool'); assert.equal(ai.callId, 'call'); assert.equal(ai.rootCallId, 'root')
  assert.ok(records.filter(item => item.initiator === 'user').every(item => item.type === 'query'))
  assert.equal(events.filter(event => event.type === 'EXECUTION_FINISHED').length, 2)
  assert.ok(!readFileSync(join(directory, 'ai-executions.json'), 'utf8').includes('secret-key'))
  const dispatched = readFileSync(marker, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.equal(dispatched[0].input.database, '4', 'old action uses saved default DB')
  assert.equal(dispatched[1].input.database, '2', 'standard text uses captured context')
})
