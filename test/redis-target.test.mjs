import { waitForCondition } from './helpers/wait-for.mjs'
import { defineTool } from '@deepseek-ai/dsh-tools'
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { Worker } from 'node:worker_threads'
import { join } from 'node:path'
import { getRedisDataSource } from './helpers/runtime-providers.mjs'
import { ConnectionService } from '../src/host/connection-service.ts'
import { ExecutionStore } from '../src/host/execution-store.ts'
import { SavedDatabaseConnections } from '../src/host/saved-connections.ts'
import { registerRedisAiTools } from '../src/host/redis-ai-tools.ts'
import { redisPreparedInput } from '../src/host/redis-request.ts'
import { redisExecution } from '../src/host/data-sources/redis/execution.ts'
import { prepareRedisReadOperation } from '../src/host/data-sources/redis/read-operation.ts'
import { createHash } from 'node:crypto'
import { EXECUTION_API_ACTIONS } from '../src/shared/database-actions.ts'

import { connectionInput, temporaryDirectory } from './helpers.mjs'

const home = { host: '127.0.0.1', port: 6379, database: '4', redisMode: 'standalone' }

async function readFixture(t, environment = 'sit', workerFactory) {
  const directory = temporaryDirectory(t, 'redis-read-')
  const marker = join(directory, 'dispatch.jsonl')
  const executions = new ExecutionStore(directory)
  let worker
  const service = new ConnectionService(() => true, directory, undefined, undefined, executions, undefined,
    () => { worker = workerFactory ? workerFactory(marker) : new Worker(new URL('./fixtures/redis-queue-worker.mjs', import.meta.url), { workerData: { marker, blockUntilReleased: true } }); return worker })
  t.after(async () => { await service.dispose(); executions.dispose() })
  const connection = await service.open(connectionInput({ dialect: 'redis', database: '4', port: 6379, environment }), false)
  const tools = new Map()
  registerRedisAiTools({ defineTool, tools: { register(tool) { tools.set(tool.name, tool) } } }, service, executions, id => id === 'owner')
  const events = [], emit = executions.emitWorkbench.bind(executions)
  executions.emitWorkbench = (owner, event) => { events.push(event); emit(owner, event) }
  // 工具已合并为 redis_key；测试仍按内部操作名书写，这里统一映射。
  const invoke = (operation, input = {}, signal) => {
    const merged = operation === 'redis_keys' || operation === 'redis_value'
    const name = merged ? 'redis_key' : operation
    const args = merged ? { action: operation === 'redis_value' ? 'read' : 'scan', ...input } : input
    return tools.get(name).execute({ connectionId: connection.id, generation: connection.generation, ...args },
      { agent: { session: { id: 'owner' } }, callId: 'read-call', rootCallId: 'read-root', signal })
  }
  const dispatched = () => existsSync(marker) ? readFileSync(marker, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : []
  return { directory, marker, executions, service, connection, events, invoke, dispatched, releaseBlocks: () => { try { worker.postMessage({ fixtureRelease: true }) } catch { /* old generation terminated */ } } }
}
const waitFor = check => waitForCondition(check, { timeoutMs: 5000, message: 'redis-target fixture deadline' })
const markerDeadline = 'redis-target marker deadline'

function markerRecords(marker) {
  const raw = existsSync(marker) ? readFileSync(marker, 'utf8') : ''
  try {
    const records = raw.split('\n').filter(line => line.trim()).map(line => JSON.parse(line))
    return { raw, records }
  } catch (error) {
    error.markerRaw = raw
    throw error
  }
}

async function waitForMarker(marker, { count = 1, timeoutMs = 5000, worker } = {}) {
  let raw = ''
  try {
    return await waitForCondition(() => {
      try {
        const snapshot = markerRecords(marker)
        raw = snapshot.raw
        return snapshot.records.length >= count
      } catch (error) {
        // A missing or partially appended line is not yet a dispatched record.
        if (error.code === 'ENOENT' || error instanceof SyntaxError) {
          raw = error.markerRaw ?? ''
          return false
        }
        throw error
      }
    }, { timeoutMs, message: markerDeadline })
  } catch (error) {
    if (error.message !== markerDeadline) throw error
    error.diagnostic = { marker, raw, workerThreadId: worker?.threadId }
    error.message += `; marker=${marker}; raw=${JSON.stringify(raw)}; workerThreadId=${worker?.threadId ?? 'unknown'}`
    throw error
  }
}

for (const mode of ['missing', 'partial', 'delayed']) test(`Redis marker wait is bounded for ${mode} markers`, { timeout: 2000 }, async t => {
  const directory = temporaryDirectory(t, 'redis-marker-')
  const marker = join(directory, 'dispatch.jsonl')
  if (mode === 'partial') writeFileSync(marker, '{"action":"BLOCK"\n{"action":')
  if (mode === 'delayed') {
    const writing = delay(25).then(() => writeFileSync(marker, '{"action":"PING"}\n'))
    await waitForMarker(marker, { timeoutMs: 1000 })
    await writing
    return
  }
  await assert.rejects(waitForMarker(marker, { timeoutMs: 30 }), error => {
    assert.equal(error.message.startsWith(markerDeadline), true)
    assert.equal(error.diagnostic.marker, marker)
    assert.equal(error.diagnostic.raw, mode === 'partial' ? '{"action":"BLOCK"\n{"action":' : '')
    return true
  })
})

for (const operation of ['redis_keys', 'redis_value']) for (const change of ['takeover', 'text', 'database', 'generation', 'cancel']) test(`queued ${operation} rejects ${change} without dispatch and keeps one record`, async t => {
  const f = await readFixture(t)
  const blockers = Array.from({ length: 3 }, () => f.service.executeRedisCommand(f.connection.id, f.connection.generation, { command: 'BLOCK' }))
  await waitFor(() => f.dispatched().length === 3)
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
  const f = await readFixture(t, environment)
  // AI 工具的 owner 就是会话 id：文档只按会话读写（S-I10），测试也按同一作用域改文档。
  f.service.patchExecutionDocumentContext(f.connection.id, '2', f.connection.generation, f.service.getExecutionDocument(f.connection.id, undefined, 'owner').revision, 'owner')
  f.events.length = 0
  const document = f.service.getExecutionDocument(f.connection.id, undefined, 'owner')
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
  assert.deepEqual(f.service.getExecutionDocument(f.connection.id, undefined, 'owner'), document)
  assert.equal(f.events.length, 0)
  assert.ok(f.dispatched().every(item => item.input.database === '2'))
  assert.equal(f.dispatched()[0].input.cursor, '5'); assert.equal(f.dispatched()[1].input.offset, 7)
  const saved = readFileSync(join(f.directory, 'ai-executions.json'), 'utf8')
  for (const secret of ['private:key', 'private:pattern', 'SECRET_PAYLOAD']) assert.ok(!saved.includes(secret))
  if (environment !== 'sit') await assert.rejects(f.invoke('redis_execute', { command: 'PING' }), /不开放/)
})

test('Redis structured adapter rejects unsupported and mutating operations', () => {
  const binding = { database: '0', settings: { redisMode: 'cluster' } }
  assert.throws(() => prepareRedisReadOperation('redis_execute', {}, {}, binding), /尚未开放/)
  assert.throws(() => prepareRedisReadOperation('redis_value', { key: 'key', operation: 'delete' }, {}, binding), /只允许/)
  assert.throws(() => prepareRedisReadOperation('redis_keys', {}, { database: '1' }, binding), /DB 0/)
  assert.throws(() => prepareRedisReadOperation('redis_value', {}, {}, binding), /Key/)
})

for (const operation of ['redis_keys', 'redis_value']) test(`${operation} cancellation and failure use safe summaries without closing other reads`, async t => {
  const f = await readFixture(t)
  const input = selector => operation === 'redis_keys' ? { match: selector } : { key: selector }
  const abort = new AbortController()
  const pending = f.invoke(operation, input('fixture:delay'), abort.signal)
  const rejected = assert.rejects(pending)
  await waitFor(() => f.dispatched().length === 1)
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
  const f = await readFixture(t)
  const metadata = await f.service.sourceNative({ sourceId: 'redis', connectionId: f.connection.id, generation: f.connection.generation,
    action: 'redis-metadata', input: {}, actor: 'user' })
  assert.equal(metadata.source, 'docs')
  assert.equal(metadata.commands.strlen.arguments[0].type, 'key')
  assert.equal(f.executions.list('owner').length, 0)
  assert.equal(f.dispatched().length, 0)
})

test('Redis native browsing uses the manual reserve while a third AI lookup is queued', async t => {
  const f = await readFixture(t)
  const abort = new AbortController()
  const reads = Array.from({ length: 3 }, () => f.invoke('redis_keys', { match: 'fixture:hang' }, abort.signal))
  const settled = Promise.allSettled(reads)
  try {
    await waitFor(() => f.dispatched().length === 2)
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
  const f = await readFixture(t, 'sit', marker => {
    worker = new Worker(new URL('./fixtures/redis-queue-worker.mjs', import.meta.url), { workerData: { marker } })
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
  const url = new URL('./fixtures/redis-queue-worker.mjs', import.meta.url)
  url.searchParams.set('marker', marker)
  const executions = new ExecutionStore(directory)
  let worker
  const service = new ConnectionService(() => true, directory, undefined, undefined, executions, undefined, () => { worker = new Worker(url, { workerData: { marker, blockUntilReleased: true } }); return worker })
  t.after(() => service.dispose())
  const connection = await service.open(connectionInput({ dialect: 'redis', port: 6379, database: '0', redisMode: 'standalone' }), false)
  const { id, generation } = connection
  const document = service.updateExecutionDocument(id, 'PING', actor, service.getExecutionDocument(id).revision, generation)
  const blockers = Array.from({ length: 3 }, () => service.executeRedisCommand(id, generation, { command: 'BLOCK' }))
  await waitForMarker(marker, { count: 3, worker })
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

test('redis-command opens the requested database and falls back to the home database', () => {
  const driver = getRedisDataSource('redis').driver
  assert.equal(driver.commandCredentials(home, '2').database, '2')
  assert.equal(driver.commandCredentials(home).database, '4')
  assert.equal(driver.commandCredentials(home, '').database, '4')
  assert.throws(() => driver.commandCredentials({ ...home, database: '0', redisMode: 'cluster' }, '1'), /DB 0/)
  const worker = readFileSync(new URL('../src/host/redis-worker.mjs', import.meta.url), 'utf8')
  assert.match(worker, /commandCredentials\(credentials, message\.input\?\.database\)/)
})

test('host redis-command keeps the validated database instead of dropping it', () => {
  const prepared = redisExecution.prepareText('GET one', { database: '2' }).input
  assert.deepEqual(prepared.args, ['GET', 'one'])
  assert.equal(prepared.database, '2')
  assert.equal(redisExecution.normalizeContext(undefined, { database: '4' }).database, '4')
  assert.equal(redisPreparedInput('redis-scan', { cursor: '0', match: 'a*' }, '3').database, '3')
  // withTypes 是 Key 树按类型显示图标的唯一来源：API 边界把它丢掉会让整棵树退回中性图标。
  assert.deepEqual(redisPreparedInput('redis-scan', { cursor: '0', match: 'a*', withTypes: true }, '3'), { cursor: '0', match: 'a*', withTypes: true, database: '3' })
  assert.equal('withTypes' in redisPreparedInput('redis-scan', { cursor: '0', match: 'a*', withTypes: 'yes' }, undefined), false)
  assert.throws(() => redisExecution.normalizeContext({ database: 'nope' }, { database: '0' }), /0–65535/)
})

test('shared query confirm is gone and redis context is not a user edit', async t => {
  assert.equal(EXECUTION_API_ACTIONS.includes('shared-query-confirm'), false)
  assert.equal(EXECUTION_API_ACTIONS.includes('execution-document-context'), true)
  assert.equal(existsSync(new URL('../src/approval-ledger.ts', import.meta.url)), false)
  assert.equal(readFileSync(new URL('../src/host/connection-api.ts', import.meta.url), 'utf8').includes('shared-query-confirm'), false)
  const directory = temporaryDirectory(t, 'redis-context-')
  new SavedDatabaseConnections(directory).save({
    connections: [{ id: 'redis-1', settings: connectionInput({ dialect: 'redis', port: 6379, database: '0', redisMode: 'standalone' }) }],
  })
  const service = new ConnectionService(() => true, directory)
  t.after(async () => { await service.dispose() })
  const initial = service.getExecutionDocument('redis-1')
  const patched = service.patchExecutionDocumentContext('redis-1', '3', undefined, service.getExecutionDocument('redis-1').revision)
  assert.equal(patched.context.database, '3')
  assert.equal(patched.text, initial.text)
  assert.equal(patched.revision, initial.revision + 1)
  assert.equal(patched.controller, 'ai')
  assert.deepEqual(service.patchExecutionDocumentContext('redis-1', '3', undefined, service.getExecutionDocument('redis-1').revision), patched)
  const clusterDirectory = temporaryDirectory(t, 'redis-cluster-')
  new SavedDatabaseConnections(clusterDirectory).save({
    connections: [{ id: 'redis-cluster', settings: connectionInput({ dialect: 'redis', port: 6379, database: '0', redisMode: 'cluster' }) }],
  })
  const cluster = new ConnectionService(() => true, clusterDirectory)
  t.after(async () => { await cluster.dispose() })
  assert.throws(() => cluster.patchExecutionDocumentContext('redis-cluster', '1', undefined, cluster.getExecutionDocument('redis-cluster').revision), /DB 0/)
})

test('all Redis command entrypoints share one record, safe history and one document event', async t => {
  const directory = temporaryDirectory(t, 'redis-standard-')
  const marker = join(directory, 'dispatch.jsonl')
  const executions = new ExecutionStore(directory)
  const service = new ConnectionService(() => true, directory, undefined, undefined, executions, undefined,
    () => new Worker(new URL('./fixtures/redis-queue-worker.mjs', import.meta.url), { workerData: { marker } }))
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

for (const failure of ['HANG', 'TIMEOUT', 'EXIT']) test(`Redis dispatched ${failure} is unknown, sent once and never replayed`, { timeout: 20000 }, async t => {
  const directory = temporaryDirectory(t, 'redis-interruption-')
  const marker = join(directory, 'dispatch.jsonl')
  const executions = new ExecutionStore(directory)
  let worker
  const service = new ConnectionService(() => true, directory, undefined, undefined, executions, undefined,
    () => { worker = new Worker(new URL('./fixtures/redis-queue-worker.mjs', import.meta.url), { workerData: { marker } }); return worker })
  t.after(() => service.dispose())
  const connection = await service.open(connectionInput({ dialect: 'redis', database: '0', port: 6379 }), false)
  const controller = new AbortController()
  const events = []
  const emit = executions.emitWorkbench.bind(executions)
  executions.emitWorkbench = (owner, event) => { events.push(event); emit(owner, event) }
  const document = service.updateExecutionDocument(connection.id, failure, 'user', service.getExecutionDocument(connection.id).revision, connection.generation)
  const pending = service.executeText({ owner: 'owner', connectionId: connection.id, generation: connection.generation, text: failure, signal: controller.signal, initiator: 'user', queryRevision: document.revision, context: document.context })
  const rejected = assert.rejects(pending)
  await waitForMarker(marker, { worker })
  if (failure === 'HANG') controller.abort()
  await rejected
  assert.equal(executions.list('owner')[0].status, 'unknown')
  const finished = events.filter(event => event.type === 'EXECUTION_FINISHED')
  if (failure === 'EXIT') assert.equal(finished.length, 0, 'retired worker cannot install a current result; its history remains unknown')
  else {
    assert.equal(finished.length, 1)
    assert.equal(finished[0].status, 'unknown')
    assert.equal(finished[0].sourceResult.executionStatus, 'unknown')
  }
  assert.equal(readFileSync(marker, 'utf8').trim().split('\n').length, 1)
})

test('Redis tools return live connections when the handle is missing, stale, or ambiguous', async () => {
  const tools = new Map()
  const connections = [
    { id: 'r1', dialect: 'redis', generation: 'g1', live: true, name: 'one', environment: 'sit', database: '0', version: '' },
    { id: 'r2', dialect: 'redis', generation: 'g2', live: true, name: 'two', environment: 'sit', database: '0', version: '' },
  ]
  const service = {
    list: () => connections,

    getExecutionDocument: () => ({ controller: 'ai', revision: 1, text: '' }),
    executeRedisReadTool: async (_session, id, generation) => ({ id, generation, keys: [] }),
  }
  registerRedisAiTools({ defineTool, tools: { register(tool) { tools.set(tool.name, tool) } } }, service, {}, id => id === 'owner')
  const execution = { agent: { session: { id: 'owner' } }, callId: 'c', rootCallId: 'r', signal: new AbortController().signal }
  assert.match(tools.get('redis_status').description, /缓存/)
  const listed = JSON.parse(await tools.get('redis_status').execute({}, execution))
  assert.equal(listed.next[0].tool, 'redis_key')
  assert.equal(listed.next[0].args.action, 'scan')
  assert.equal(listed.next[0].args.connectionId, 'r1')
  const ambiguous = JSON.parse(await tools.get('redis_key').execute({ action: 'scan' }, execution))
  assert.equal(ambiguous.ok, false)
  assert.equal(ambiguous.connections.length, 2)
  assert.match(ambiguous.help, /redis_status/)
  const stale = JSON.parse(await tools.get('redis_key').execute({ action: 'read', connectionId: 'r1', generation: 'old', key: 'k' }, execution))
  assert.equal(stale.ok, false)
  assert.equal(stale.connections.find(item => item.connectionId === 'r1').generation, 'g1')
  connections.pop()
  const omitted = JSON.parse(await tools.get('redis_key').execute({ action: 'scan' }, execution))
  assert.equal(omitted.id, 'r1')
  assert.equal(omitted.generation, 'g1')
})

test('Redis definite error remains failed and module authorization preserves environment/blacklist rules', () => {
  const prepared = redisExecution.prepareText('CONFIG GET secret', { database: '0' })
  assert.equal(prepared.classifyResult({ failed: true }), 'failed')
  for (const environment of ['sit', 'uat', 'pvt']) redisExecution.authorize(prepared, 'user', { environment })
  redisExecution.authorize(prepared, 'ai', { environment: 'sit' })
  for (const environment of ['uat', 'pvt']) assert.throws(() => redisExecution.authorize(prepared, 'ai', { environment }), /不开放/)
  const previous = process.env.DSH_REDIS_COMMAND_BLACKLIST
  try {
    process.env.DSH_REDIS_COMMAND_BLACKLIST = '["FLUSHALL", ["CONFIG", "GET"]]'
    assert.throws(() => redisExecution.authorize(prepared, 'user', { environment: 'sit' }), /禁止/)
  } finally { if (previous === undefined) delete process.env.DSH_REDIS_COMMAND_BLACKLIST; else process.env.DSH_REDIS_COMMAND_BLACKLIST = previous }
})

test('readOnly lock refuses Redis write commands and keeps read commands', () => {
  const binding = { environment: 'sit', settings: { readOnly: true } }
  const write = redisExecution.prepareText('SET key value', { database: '0' })
  assert.throws(() => redisExecution.authorize(write, 'user', binding),
    error => /只读锁/.test(error.message) && error.effect === 'none' && error.code === 'POLICY_DENIED')
  const read = redisExecution.prepareText('GET key', { database: '0' })
  assert.equal(redisExecution.authorize(read, 'user', binding).queue, 'manual')
})

test('Redis AI write tool refuses a readOnly connection without dispatching', async () => {
  const tools = new Map()
  const connections = [{ id: 'r1', dialect: 'redis', generation: 'g1', live: true, name: 'one', environment: 'sit', database: '0', version: '', readOnly: true }]
  let dispatched = 0
  const service = {
    list: () => connections,
    getExecutionDocument: () => ({ controller: 'ai', revision: 1, text: '' }),
    updateExecutionDocument: () => { throw new Error('readOnly 连接不应改写执行文档') },
    executeText: async () => { dispatched += 1; return {} },
    executeRedisReadTool: async () => ({ keys: [] }),
  }
  registerRedisAiTools({ defineTool, tools: { register(tool) { tools.set(tool.name, tool) } } }, service, {}, id => id === 'owner')
  const execution = { agent: { session: { id: 'owner' } }, callId: 'c', rootCallId: 'r', signal: new AbortController().signal }
  await assert.rejects(tools.get('redis_execute').execute({ connectionId: 'r1', generation: 'g1', command: 'SET key value' }, execution), /只读锁/)
  assert.equal(dispatched, 0)
  await tools.get('redis_key').execute({ action: 'scan', connectionId: 'r1', generation: 'g1' }, execution)
  assert.equal(dispatched, 0)
})
