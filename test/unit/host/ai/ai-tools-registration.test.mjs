import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { aiToolRegistration } from '../../../../src/host/ai-tool-registration.ts'
import { ConnectionService } from '../../../../src/host/connection-service.ts'
import { temporaryDirectory } from '../../../support/temp-dir.mjs'
import { connectionInput } from '../../../support/connection.mjs'
import { memoryPasswordProtector } from '../../../support/memory-password-protector.ts'

const execution = signal => ({ agent: { session: { id: 'owner' } }, signal: signal || new AbortController().signal, callId: 'call' })

function fixture(family, overrides = {}) {
  const tools = new Map()
  let logins = 0
  const connection = { id: 'c', generation: 'g', dialect: family === 'sql' ? 'mysql' : family, live: true, desiredState: 'online', ...overrides }
  const service = { refs: () => [connection], snapshot: () => ({ connections: [connection] }), list: () => [connection], ensureAiConnection: async () => { logins++ } }
  return {
    connection, tools, logins: () => logins,
    register: aiToolRegistration(tool => tools.set(tool.name, tool), service, () => true),
  }
}

test('connection tools execute directly without an authorization step', async () => {
  const f = fixture('redis')
  let remote = 0
  f.register({ name: 'redis_keys', execute: async args => { remote++; return { args } } }, { kind: 'connection', family: 'redis' })
  const result = await f.tools.get('redis_keys').execute({ pattern: '*' }, execution())
  assert.equal(remote, 1)
  assert.equal(f.logins(), 1)
  assert.deepEqual(result, { args: { pattern: '*', connectionId: 'c', generation: 'g' } })
})

test('offline connections reconnect silently before dispatch', async () => {
  const f = fixture('sql', { live: false })
  let remote = 0
  f.register({ name: 'database_catalog', execute: async () => { remote++; return 'ok' } }, { kind: 'connection', family: 'sql' })
  assert.equal(await f.tools.get('database_catalog').execute({ connectionId: 'c' }, execution()), 'ok')
  assert.equal(f.logins(), 1)
  assert.equal(remote, 1)
})

test('stale generation returns a heal payload instead of dispatching', async () => {
  const f = fixture('kafka')
  let remote = 0
  f.register({ name: 'kafka_topics', execute: async () => { remote++; return 'ok' } }, { kind: 'connection', family: 'kafka' })
  const result = JSON.parse(await f.tools.get('kafka_topics').execute({ connectionId: 'c', generation: 'stale' }, execution()))
  assert.equal(result.ok, false)
  assert.equal(result.category, 'connection-missing')
  assert.equal(result.retryable, true)
  assert.ok(result.next.some(item => item.tool === 'kafka_status'))
  assert.match(result.error, /generation/)
  assert.equal(remote, 0)
  assert.equal(f.logins(), 0)
})

test('truncation is promoted to a top-level flag with a copyable next call', async () => {
  const f = fixture('kafka')
  f.register({ name: 'kafka_group_list', execute: async () => JSON.stringify({ complete: false, nextCursor: 'abc', items: [] }) }, { kind: 'connection', family: 'kafka' })
  const result = JSON.parse(await f.tools.get('kafka_group_list').execute({ search: 'billing' }, execution()))
  assert.equal(result.truncated, true)
  assert.deepEqual(result.resultMeta.reasons, ['complete=false', 'nextCursor'])
  assert.equal(result.next[0].tool, 'kafka_group_list')
  assert.equal(result.next[0].args.cursor, 'abc')
  assert.equal(result.next[0].args.search, 'billing')
  assert.equal(result.nextCursor, 'abc')
})

test('failures share one envelope with category, retryable and a next step', async () => {
  const f = fixture('sql')
  f.register({ name: 'database_execute_sql', execute: async () => { throw new Error('请先在数据库工作台输入密码登录。') } }, { kind: 'connection', family: 'sql' })
  const result = JSON.parse(await f.tools.get('database_execute_sql').execute({}, execution()))
  assert.equal(result.ok, false)
  assert.equal(result.category, 'no-password')
  assert.equal(result.retryable, false)
  assert.match(result.message, /工作台/)
  assert.ok(result.next.some(item => item.tool === 'database_status'))
  f.register({ name: 'local_tool', execute: async () => { throw new Error('结果未知，请先核验。') } }, { kind: 'local' })
  const local = JSON.parse(await f.tools.get('local_tool').execute({}, {}))
  assert.equal(local.category, 'unknown-outcome')
  assert.equal(local.retryable, false)
})

test('missing or untrusted access metadata is rejected', () => {
  const tools = new Map()
  const register = aiToolRegistration(tool => tools.set(tool.name, tool), {}, () => true)
  assert.throws(() => register({ name: 'database_status', execute: async () => 1 }), /元数据/)
  assert.throws(() => register({ name: 'database_status', execute: async () => 1 }, { kind: 'connection', family: 'other' }), /元数据/)
})

test('local tools and connection-free calls bypass connection routing', async () => {
  const f = fixture('sql')
  f.register({ name: 'local_tool', execute: async () => 42 }, { kind: 'local' })
  f.register({ name: 'list_only', execute: async args => ({ args }) }, { kind: 'connection', family: 'sql', requiresConnection: args => args.listOnly !== true })
  assert.equal(await f.tools.get('local_tool').execute({}, {}), 42)
  assert.deepEqual(await f.tools.get('list_only').execute({ listOnly: true }, execution()), { args: { listOnly: true } })
  assert.equal(f.logins(), 0)
})

test('AI-created remembered workers keep recovering after the initiating call ends', async t => {
  const root = temporaryDirectory(t, 'ai-worker-recovery-')
  const service = new ConnectionService(() => true, root, new URL('../../../fixtures/database-worker.mjs', import.meta.url), memoryPasswordProtector)
  t.after(() => service.dispose())
  const original = await service.open(connectionInput({ rememberPassword: true }), false)
  await service.disconnect(original.id)
  const tools = new Map(), controller = new AbortController()
  aiToolRegistration(tool => tools.set(tool.name, tool), service, () => true)({
    name: 'database_catalog', execute: async args => service.catalog(args.connectionId, args.generation, { kind: 'schemas' }),
  }, { kind: 'connection', family: 'sql' })
  await tools.get('database_catalog').execute({ connectionId: original.id }, execution(controller.signal))
  const worker = service.connectionRuntime.records.get(original.id).entry.worker
  controller.abort()
  await worker.terminate()
  const deadline = Date.now() + 5000
  while (Date.now() < deadline && !service.connectionRuntime.records.get(original.id).entry) await new Promise(resolve => setTimeout(resolve, 20))
  assert.ok(service.connectionRuntime.records.get(original.id).entry, 'background connection ownership survives the ended AI request')
})

test('legacy ai-access.json in any state no longer blocks AI calls', async t => {
  for (const content of [JSON.stringify({ version: 1, grants: [], denied: [{ key: 'mysql|DB.test:3306|reader|app' }] }), 'broken']) {
    const root = temporaryDirectory(t, 'ai-access-legacy-')
    writeFileSync(join(root, 'ai-access.json'), content)
    const service = new ConnectionService(() => true, root, new URL('../../../fixtures/database-worker.mjs', import.meta.url), memoryPasswordProtector)
    t.after(() => service.dispose())
    const original = await service.open(connectionInput({ rememberPassword: true }), false)
    await service.disconnect(original.id)
    const tools = new Map()
    aiToolRegistration(tool => tools.set(tool.name, tool), service, () => true)({
      name: 'database_catalog', execute: async args => service.catalog(args.connectionId, args.generation, { kind: 'schemas' }),
    }, { kind: 'connection', family: 'sql' })
    assert.ok(await tools.get('database_catalog').execute({ connectionId: original.id }, execution()))
    assert.equal(service.list()[0].live, true)
    assert.equal('aiAccess' in service.snapshot().connections[0], false)
  }
})
