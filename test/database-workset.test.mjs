import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ConnectionService } from '../src/host/connection-service.ts'
import { registerDatabase } from '../src/host/register.ts'
import { DATABASE_PLUGIN, DATABASE_WORKSET_FIELDS, registerDatabaseWorkset } from '../src/host/workset.ts'
import { temporaryDirectory } from './helpers.mjs'

const workerUrl = pathToFileURL(join(process.cwd(), 'test/fixtures/database-worker.mjs'))

/** 注册清单的期望值：26 个 AI 工具，新增或改名必须同步这里。 */
const EXPECTED_TOOLS = [
  'database_status', 'database_import_connections', 'database_catalog', 'database_templates',
  'database_read_collab', 'database_execute_sql',
  'kafka_status', 'kafka_topics', 'kafka_describe', 'kafka_scan', 'kafka_peek', 'kafka_groups',
  'kafka_group', 'kafka_group_topic', 'kafka_group_topics', 'kafka_time_offsets',
  'kafka_set_group_offsets', 'kafka_produce', 'kafka_produce_batch', 'kafka_create_topic',
  'kafka_tombstone', 'kafka_topic_config',
  'redis_status', 'redis_keys', 'redis_value', 'redis_execute',
].sort()

function fixture(t) {
  const oldHome = process.env.DSH_HOME
  const directory = temporaryDirectory(t, 'database-workset-')
  process.env.DSH_HOME = directory
  const declarations = []
  const entries = { register(declaration) { declarations.push(declaration); return () => declarations.splice(declarations.indexOf(declaration), 1) } }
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
  return { registration, declarations, ctx, directory }
}

test('database declares its tools, target arg and business fields to the workset registry', t => {
  const { registration, declarations, ctx } = fixture(t)
  registerDatabaseWorkset(ctx, { tools: registration.tools, connections: registration.connections })
  assert.equal(declarations.length, 1)
  const declaration = declarations[0]
  assert.equal(declaration.plugin, DATABASE_PLUGIN)
  assert.equal(declaration.group, '数据')
  assert.equal(declaration.label, '数据库')
  assert.equal(declaration.category, '数据')
  assert.equal(declaration.order, 30)
  assert.equal(declaration.instanceArg, 'connectionId')
  assert.deepEqual([...registration.tools].sort(), EXPECTED_TOOLS, 'declaration covers every registered tool')
  assert.deepEqual(declaration.tools, registration.tools)
  assert.deepEqual(declaration.fields, DATABASE_WORKSET_FIELDS)
  assert.deepEqual(declaration.fields.map(field => [field.key, field.type]), [
    ['schema', 'text'], ['limit', 'number'], ['publish', 'select'], ['brief', 'switch'],
  ])
  assert.equal(declaration.fields[0].arg, 'schema')
  assert.equal(declaration.fields[1].arg, 'limit')
  assert.equal(declaration.fields[1].default, 200)
  assert.deepEqual(declaration.instances(), [])
})

test('workset targets follow saved connections without a session', t => {
  const { registration, declarations, ctx, directory } = fixture(t)
  const seed = new ConnectionService(() => true, join(directory, 'database'))
  t.after(() => seed.dispose())
  const imported = seed.importConnections('owner-a', [
    { name: 'SIT 主库', dialect: 'mysql', host: '10.0.0.1', port: 3306, database: 'app', username: 'root', environment: 'sit' },
    { name: 'UAT 缓存', dialect: 'redis', host: '10.0.0.2', port: 6379, database: '0', redisMode: 'standalone', username: '', environment: 'uat' },
  ])
  assert.deepEqual(imported.skipped, [])
  registerDatabaseWorkset(ctx, { tools: registration.tools, connections: registration.connections })
  assert.deepEqual(declarations[0].instances(), [
    { id: imported.created[0].id, label: 'SIT 主库', environment: 'sit', kind: 'mysql' },
    { id: imported.created[1].id, label: 'UAT 缓存', environment: 'uat', kind: 'redis' },
  ])
})

test('a damaged workspace file degrades to an empty target list instead of failing the catalog', t => {
  const { registration, declarations, ctx, directory } = fixture(t)
  mkdirSync(join(directory, 'database'), { recursive: true })
  writeFileSync(join(directory, 'database', 'database-workspace.json'), '{ damaged', 'utf8')
  assert.deepEqual(registration.connections(), [])
  registerDatabaseWorkset(ctx, { tools: registration.tools, connections: registration.connections })
  assert.deepEqual(declarations[0].instances(), [])
})
