/**
 * 基线：锁住 v1 的 24 个工具定义、参数、路由与派发行为。
 *
 * 目的不是「再测一遍功能」，而是让后续 B/R/A 批次能证明：
 * - 哪些东西**故意没变**（本文件全绿）
 * - 哪些东西**明确变更**（需同时改快照并说明契约变更）
 *
 * 断言对象一律是真实注册包装层与受控服务的可观测结果：
 * 工具名、参数 schema、路由类型、实际目标 connectionId/generation、派发次数。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import {
  OWNER, connectionOf, createControlledService, createRealHost, createSurface, describeSurface,
} from '../../support/ai-harness.mjs'
import { ExecutionStore } from '../../../src/host/execution-store.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
import { connectionInput } from '../../support/connection.mjs'
import { withEnv } from '../../support/with-env.mjs'
import { sourceAiModules } from '../../../src/host/data-sources/ai-modules.ts'
import { supportedAllDataSources } from '../../../src/shared/data-sources/registry.ts'

const GOLDEN = JSON.parse(readFileSync(new URL('../../fixtures/ai-tool-baseline.v1.json', import.meta.url), 'utf8'))
const SQL_DIALECTS = ['mysql', 'oceanbase-mysql', 'oracle', 'oceanbase-oracle', 'sqlite', 'sqlserver', 'postgresql']

function surfaceWith(connections) {
  const executions = new ExecutionStore(mkdtempSync(join(tmpdir(), 'ai-baseline-')), 'sync')
  const control = createControlledService({ connections })
  return { ...control, surface: createSurface({ service: control.service, executions }) }
}

/** 只保留「派发」类调用：登录与文档写入单独看，不混进业务派发计数。 */
const businessDispatch = record => !['ensureAiConnection', 'updateExecutionDocument'].includes(record.method)

test('registration surface matches the v1 baseline snapshot item by item', () => {
  const f = surfaceWith([
    connectionOf({ id: 'conn-sql-a', name: '订单库', lastActive: true }),
    connectionOf({ id: 'conn-redis', name: '缓存', dialect: 'redis', database: '0' }),
    connectionOf({ id: 'conn-kafka', name: '消息', dialect: 'kafka', database: '' }),
    connectionOf({ id: 'conn-nacos', name: '配置', dialect: 'nacos', database: '' }),
  ])
  const described = describeSurface(f.surface)
  assert.equal(described.toolCount, 24, 'v1 注册面是 24 个工具')
  assert.equal(described.duplicateNames, 0, '同名工具不得注册两次')
  const actual = new Map(described.tools.map(tool => [tool.name, tool]))
  const expected = new Map(GOLDEN.tools.map(tool => [tool.name, tool]))
  assert.deepEqual([...actual.keys()], [...expected.keys()], '工具名集合与基线一致')
  for (const [name, want] of expected) {
    const got = actual.get(name)
    const { name: _ignored, ...rest } = want
    assert.deepEqual({
      description: got.description,
      descriptionBytes: got.descriptionBytes,
      schemaBytes: got.schemaBytes,
      outputType: got.outputType,
      concurrencySafe: got.concurrencySafe,
      route: got.route,
      requiresConnectionWhen: got.requiresConnectionWhen,
      parameters: got.parameters,
    }, rest, `${name} 的定义与基线不一致`)
  }
})

test('ten data sources are covered by four registration groups, each registered once', () => {
  const ids = sourceAiModules.ids()
  assert.deepEqual([...ids], [...supportedAllDataSources])
  const keys = ids.map(id => sourceAiModules.get(id).key)
  assert.equal(keys.length, ids.length)
  assert.deepEqual([...new Set(keys)].sort(), ['kafka', 'nacos', 'redis', 'sql'])
  const sqlKeys = ids.filter(id => SQL_DIALECTS.includes(id)).map(id => sourceAiModules.get(id).key)
  assert.deepEqual([...new Set(sqlKeys)], ['sql'], '7 个 SQL 方言共用一个注册组')
})

test('seven SQL dialects each land on their own default target, catalog dispatch fires once per call', async () => {
  for (const dialect of SQL_DIALECTS) {
    const f = surfaceWith([connectionOf({ id: `c-${dialect}`, dialect })])
    const catalog = await f.surface.invoke('database_catalog', { kind: 'schemas' })
    assert.ok(catalog.items, `${dialect} 目录应返回 items`)
    const dispatched = f.dispatch.filter(businessDispatch)
    assert.equal(dispatched.length, 1, `${dialect} 应只派发一次`)
    assert.equal(dispatched[0].method, 'executeCatalogTool')
    assert.equal(dispatched[0].connectionId, `c-${dialect}`)
    assert.equal(dispatched[0].generation, 'gen-1')
    assert.equal(f.state.logins, 1)

    const run = await f.surface.invoke('database_execute_sql', { sql: 'SELECT 1' })
    assert.equal(run.status, 'succeeded')
    assert.equal(run.schemaSource, 'connection-default', `${dialect} 未声明 schema 时按方言默认值推导`)
    const executed = f.dispatch.filter(record => record.method === 'runSharedQuery').at(-1)
    assert.equal(executed.connectionId, `c-${dialect}`)
    assert.equal(executed.schema, run.resolvedSchema)
    assert.equal(executed.sql, 'SELECT 1')
  }
})

test('dialect default targets: Oracle login identity, SQLite main, SQL Server dbo', async () => {
  const expectations = { oracle: 'reader', 'oceanbase-oracle': 'app', sqlite: 'main', sqlserver: 'dbo', mysql: 'app' }
  for (const [dialect, schema] of Object.entries(expectations)) {
    const f = surfaceWith([connectionOf({ id: `c-${dialect}`, dialect })])
    const run = await f.surface.invoke('database_execute_sql', { sql: 'SELECT 1' })
    assert.equal(run.resolvedSchema, schema, `${dialect} 默认目标`)
  }
})

test('cross-family tools resolve targets only inside their own family with zero cross-family dispatch', async () => {
  const f = surfaceWith([
    connectionOf({ id: 'sql-a' }),
    connectionOf({ id: 'r-1', dialect: 'redis', database: '0' }),
    connectionOf({ id: 'k-1', dialect: 'kafka', database: '' }),
    connectionOf({ id: 'n-1', dialect: 'nacos', database: '' }),
  ])
  const crossFamily = await f.surface.invoke('redis_key', { action: 'scan', connectionId: 'sql-a' })
  assert.equal(crossFamily.ok, false)
  assert.match(crossFamily.error, /Redis/)
  assert.deepEqual(f.dispatch, [], '跨家族调用不得登录或派发')

  const kafka = await f.surface.invoke('kafka_topics', { action: 'list' })
  assert.equal(f.dispatch.filter(record => record.method === 'executeText').at(-1).connectionId, 'k-1')
  const nacos = await f.surface.invoke('nacos_namespaces', {})
  assert.equal(f.dispatch.filter(record => record.method === 'sourceNative').at(-1).connectionId, 'n-1')
  const redis = await f.surface.invoke('redis_key', { action: 'scan' })
  assert.equal(f.dispatch.filter(record => record.method === 'executeRedisReadTool').at(-1).connectionId, 'r-1')
  assert.ok(kafka && nacos && redis)
})

test('local tools dispatch zero and log in zero', async () => {
  const f = surfaceWith([connectionOf({ id: 'sql-a' })])
  for (const [name, args] of [
    ['database_status', {}],
    ['database_history', { taskId: 'task-1' }],
    ['database_templates', { action: 'libraries' }],
    ['redis_status', {}],
    ['kafka_status', {}],
    ['nacos_status', {}],
  ]) {
    const output = await f.surface.invoke(name, args)
    assert.ok(output !== undefined, `${name} 应返回结果`)
  }
  assert.deepEqual(f.dispatch, [], '本地工具不解析连接、不登录、不派发')
})

test('omitted connection prefers the most recently active; explicit target overrides the active one', async () => {
  const f = surfaceWith([
    connectionOf({ id: 'sql-a', name: '同名库', generation: 'gen-a' }),
    connectionOf({ id: 'sql-b', name: '同名库', generation: 'gen-b', lastActive: true }),
  ])
  await f.surface.invoke('database_catalog', { kind: 'schemas' })
  assert.equal(f.dispatch.filter(record => record.method === 'executeCatalogTool').at(-1).connectionId, 'sql-b', '省略时用最近活跃连接')

  await f.surface.invoke('database_catalog', { kind: 'schemas', connectionId: 'sql-a' })
  const explicit = f.dispatch.filter(record => record.method === 'executeCatalogTool').at(-1)
  assert.equal(explicit.connectionId, 'sql-a', '显式目标不得被活跃项顶替')
  assert.equal(explicit.generation, 'gen-a')

  const much = await f.surface.invoke('database_execute_sql', { sql: 'SELECT 1', connectionId: 'sql-a' })
  assert.equal(f.dispatch.filter(record => record.method === 'runSharedQuery').at(-1).connectionId, 'sql-a')
  assert.equal(much.status, 'succeeded')
})

test('stale generation neither logs in nor dispatches; receipt reports the current generation', async () => {
  const f = surfaceWith([connectionOf({ id: 'sql-a', generation: 'gen-a' })])
  const stale = await f.surface.invoke('database_catalog', { kind: 'schemas', connectionId: 'sql-a', generation: 'gen-old' })
  assert.equal(stale.ok, false)
  assert.equal(stale.category, 'connection-missing')
  assert.equal(stale.connections[0].connectionId, 'sql-a')
  assert.equal(stale.connections[0].generation, 'gen-a')
  assert.deepEqual(f.dispatch, [])
  assert.equal(f.state.logins, 0)
})

test('real ConnectionService with controlled worker dispatches once, drives one request, records one execution', async t => {
  const directory = temporaryDirectory(t, 'ai-baseline-host-')
  const dispatchFile = join(directory, 'worker-dispatch.jsonl')
  // Worker 的 import.meta.url 会丢掉查询串，打点路径只能经环境变量传入（本进程内的用例串行）。
  withEnv(t, { DSH_HOME: directory, APPDATA: join(directory, 'appdata'), DSH_DB_WORKER_DISPATCH_LOG: dispatchFile })
  const workerUrl = pathToFileURL(join(process.cwd(), 'test/fixtures/database-worker.mjs'))
  const host = createRealHost({ workerUrl })
  t.after(async () => {
    await host.registration.dispose()
  })
  const route = host.routes.get('/plugins/database/connections')
  const api = body => new Promise((resolve, reject) => {
    const payload = Buffer.from(JSON.stringify(body))
    const response = {
      status: 200, headers: {}, body: '', destroyed: false, writableEnded: false,
      writeHead(status, headers = {}) { this.status = status; Object.assign(this.headers, headers) },
      end(text = '') { this.body += String(text); this.writableEnded = true; resolve(this) },
      once() {}, off() {},
    }
    try {
      route.handler({ method: 'POST', url: `/plugins/database/connections?conversationId=${OWNER}`, headers: { 'content-type': 'application/json' }, async *[Symbol.asyncIterator]() { yield payload } }, response)
    } catch (error) { reject(error) }
  })
  const connected = JSON.parse((await api({ action: 'connect', input: connectionInput() })).body)
  const readDispatch = () => existsSync(dispatchFile)
    ? readFileSync(dispatchFile, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
    : []
  const catalog = await host.invoke('database_catalog', { kind: 'schemas', connectionId: connected.id, generation: connected.generation })
  assert.ok(catalog.executionId, '目录读取应留下执行记录')
  const schemaRequests = readDispatch().filter(entry => entry.kind === 'schemas')
  assert.equal(schemaRequests.length, 1, '驱动实际只收到一次目录请求')
  const records = JSON.parse((await api({ action: 'execution-list' })).body).items
  assert.equal(records.length, 1, '执行记录只应有一条')
  assert.equal(records[0].connectionId, connected.id)
  assert.equal(records[0].operation, 'database_catalog')
  assert.equal(host.tools.size, 24, '真实宿主同样注册 24 个工具')
})
