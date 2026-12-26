import test from 'node:test'
import assert from 'node:assert/strict'
import { getRedisDataSource } from '../../support/runtime-providers.mjs'
import { ConnectionService } from '../../../src/host/connection-service.ts'
import { SavedDatabaseConnections } from '../../../src/host/saved-connections.ts'
import { redisPreparedInput } from '../../../src/host/redis-request.ts'
import { redisExecution } from '../../../src/host/data-sources/redis/execution.ts'
import { prepareRedisReadOperation } from '../../../src/host/data-sources/redis/read-operation.ts'
import { EXECUTION_API_ACTIONS } from '../../../src/shared/database-actions.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
import { connectionInput } from '../../support/connection.mjs'
import { withEnv } from '../../support/with-env.mjs'
import { Worker } from 'node:worker_threads'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ExecutionStore } from '../../../src/host/execution-store.ts'
import { waitForRedisMarker } from '../../support/redis-target-fixture.mjs'

// ---- redis-target-adapter.test.mjs ----
{
const home = { host: '127.0.0.1', port: 6379, database: '4', redisMode: 'standalone' }

test('Redis structured adapter rejects unsupported and mutating operations', () => {
  const binding = { database: '0', settings: { redisMode: 'cluster' } }
  assert.throws(() => prepareRedisReadOperation('redis_execute', {}, {}, binding), /尚未开放/)
  assert.throws(() => prepareRedisReadOperation('redis_value', { key: 'key', operation: 'delete' }, {}, binding), /只允许/)
  assert.throws(() => prepareRedisReadOperation('redis_keys', {}, { database: '1' }, binding), /DB 0/)
  assert.throws(() => prepareRedisReadOperation('redis_value', {}, {}, binding), /Key/)
})

test('redis-command opens the requested database and falls back to the home database', () => {
  const driver = getRedisDataSource('redis').driver
  assert.equal(driver.commandCredentials(home, '2').database, '2')
  assert.equal(driver.commandCredentials(home).database, '4')
  assert.equal(driver.commandCredentials(home, '').database, '4')
  assert.throws(() => driver.commandCredentials({ ...home, database: '0', redisMode: 'cluster' }, '1'), /DB 0/)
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

test('Redis definite error remains failed and module authorization preserves environment/blacklist rules', t => {
  const prepared = redisExecution.prepareText('CONFIG GET secret', { database: '0' })
  assert.equal(prepared.classifyResult({ failed: true }), 'failed')
  for (const environment of ['sit', 'uat', 'pvt']) redisExecution.authorize(prepared, 'user', { environment })
  redisExecution.authorize(prepared, 'ai', { environment: 'sit' })
  for (const environment of ['uat', 'pvt']) assert.throws(() => redisExecution.authorize(prepared, 'ai', { environment }), /不开放/)
  withEnv(t, { DSH_REDIS_COMMAND_BLACKLIST: '["FLUSHALL", ["CONFIG", "GET"]]' })
  assert.throws(() => redisExecution.authorize(prepared, 'user', { environment: 'sit' }), /禁止/)
})

test('readOnly lock refuses Redis write commands and keeps read commands', () => {
  const binding = { environment: 'sit', settings: { readOnly: true } }
  const write = redisExecution.prepareText('SET key value', { database: '0' })
  assert.throws(() => redisExecution.authorize(write, 'user', binding),
    error => /只读锁/.test(error.message) && error.effect === 'none' && error.code === 'POLICY_DENIED')
  const read = redisExecution.prepareText('GET key', { database: '0' })
  assert.equal(redisExecution.authorize(read, 'user', binding).queue, 'manual')
})

}

// ---- redis-target-interruption.test.mjs ----
{
for (const failure of ['HANG', 'TIMEOUT', 'EXIT']) test(`Redis dispatched ${failure} is unknown, sent once and never replayed`, { timeout: 20000 }, async t => {
  const directory = temporaryDirectory(t, 'redis-interruption-')
  const marker = join(directory, 'dispatch.jsonl')
  const executions = new ExecutionStore(directory)
  let worker
  const service = new ConnectionService({
    sessionValid: () => true, storageDirectory: directory, executions, resourceCleanupGraceMs: 120,
    workerFactory: () => { worker = new Worker(new URL('../../fixtures/redis-queue-worker.mjs', import.meta.url), { workerData: { marker } }); return worker },
  })
  t.after(() => service.dispose())
  const connection = await service.open(connectionInput({ dialect: 'redis', database: '0', port: 6379 }), false)
  const controller = new AbortController()
  const events = []
  const emit = executions.emitWorkbench.bind(executions)
  executions.emitWorkbench = (owner, event) => { events.push(event); emit(owner, event) }
  const document = service.updateExecutionDocument(connection.id, failure, 'user', service.getExecutionDocument(connection.id).revision, connection.generation)
  const pending = service.executeText({ owner: 'owner', connectionId: connection.id, generation: connection.generation, text: failure, signal: controller.signal, initiator: 'user', queryRevision: document.revision, context: document.context })
  const rejected = assert.rejects(pending)
  await waitForRedisMarker(marker, { worker })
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
}
