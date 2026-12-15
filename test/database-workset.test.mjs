import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { registerDatabase } from '../src/host/register.ts'
import { DATABASE_PLUGIN, registerDatabaseWorkset, worksetTargets } from '../src/host/workset.ts'
import { temporaryDirectory } from './helpers.mjs'

const workerUrl = pathToFileURL(join(process.cwd(), 'test/fixtures/database-worker.mjs'))

test('workset targets carry connection identity, environment and dialect', () => {
  const targets = worksetTargets([
    { id: 'c1', name: 'SIT 主库', dialect: 'mysql', environment: 'sit', database: 'app', version: '' },
    { id: 'c2', name: 'Redis 缓存', dialect: 'redis', environment: 'uat', database: '', version: '' },
  ])
  assert.deepEqual(targets, [
    { id: 'c1', label: 'SIT 主库', environment: 'sit', kind: 'mysql' },
    { id: 'c2', label: 'Redis 缓存', environment: 'uat', kind: 'redis' },
  ])
})

test('database declares current tools and saved connections to the workset registry', t => {
  const oldHome = process.env.DSH_HOME
  const directory = temporaryDirectory(t, 'database-workset-')
  process.env.DSH_HOME = directory
  const declarations = []
  const entries = { register(declaration) { declarations.push(declaration); return () => {} } }
  const ctx = {
    sessions: { get: () => undefined },
    connection: { admit: () => ({ peer: {} }) },
    webServer: { register: () => () => {} },
    tools: { register() {} },
    on() { return () => {} },
    reflect: { get: name => name === 'worksetEntries' ? entries : undefined },
  }
  const registration = registerDatabase(ctx, workerUrl)
  t.after(async () => {
    await registration.dispose()
    if (oldHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = oldHome
  })
  const tools = ['database_execute_sql', 'redis_execute', 'kafka_peek']
  registerDatabaseWorkset(ctx, { tools, connections: registration.connections })
  assert.equal(declarations.length, 1)
  assert.equal(declarations[0].plugin, DATABASE_PLUGIN)
  assert.deepEqual(declarations[0].tools, tools)
  assert.equal(declarations[0].instanceArg, 'connectionId')
  assert.deepEqual(declarations[0].instances(), [])
  assert.ok(registration.tools.includes('database_execute_sql'), 'registered tools are reported for the declaration')
  assert.ok(registration.tools.includes('database_status'))
})
