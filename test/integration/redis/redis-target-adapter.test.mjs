import { defineTool } from '@deepseek-ai/dsh-tools'
import test from 'node:test'
import assert from 'node:assert/strict'
import { getRedisDataSource } from '../../support/runtime-providers.mjs'
import { ConnectionService } from '../../../src/host/connection-service.ts'
import { SavedDatabaseConnections } from '../../../src/host/saved-connections.ts'
import { registerRedisAiTools } from '../../../src/host/redis-ai-tools.ts'
import { redisPreparedInput } from '../../../src/host/redis-request.ts'
import { redisExecution } from '../../../src/host/data-sources/redis/execution.ts'
import { prepareRedisReadOperation } from '../../../src/host/data-sources/redis/read-operation.ts'
import { EXECUTION_API_ACTIONS } from '../../../src/shared/database-actions.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
import { connectionInput } from '../../support/connection.mjs'
import { withEnv } from '../../support/with-env.mjs'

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
