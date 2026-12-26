import test from 'node:test'
import assert from 'node:assert/strict'
import { RESULT_CARD_TOOLS } from '../../../../src/client/ai-result-tools.ts'
import { AI_RESOLVE_DEFAULT_SCHEMA, resolveAiExecutionTarget } from '../../../../src/host/ai-tool-shared.ts'
import { registerV2CandidateTools } from '../../../../src/host/ai-tools-v2.ts'
import { databaseWorksetPlanProvider, databaseWorksetPlanSource } from '../../../../src/host/database-workset-plan.ts'
import { Worker } from 'node:worker_threads'
import { Readable } from 'node:stream'
import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import { temporaryDirectory } from '../../../support/temp-dir.mjs'
import { ConnectionService } from '../../../../src/host/connection-service.ts'
import { ExecutionStore } from '../../../../src/host/execution-store.ts'
import { connectionApi } from '../../../../src/host/connection-api.ts'
import { memoryPasswordProtector } from '../../../support/memory-password-protector.ts'
import { matchesResultOwner } from '../../../../src/shared/query-sync.ts'
import { aiToolResult } from '../../../../src/host/ai-tool-contract.ts'
import { DEFAULT_QUERY_ROW_LIMIT } from '../../../../src/shared/limits.ts'

// ---- ai-result-tools.test.mjs ----
{
test('should cover both v1 and v2 tool names when resolving result card keys', () => {
  assert.ok(RESULT_CARD_TOOLS.includes('database_execute_sql'), 'v1 工具名作为回退必须保留')
  assert.ok(RESULT_CARD_TOOLS.includes('db_execute'), 'v2 执行工具名必须被接管')
})

test('should not include unrelated tool names when listing card keys', () => {
  // db_status 等只读工具走宿主通用行，卡片只管执行结果。
  assert.equal(RESULT_CARD_TOOLS.includes('db_status'), false)
})

test('should keep keys unique when listing card keys', () => {
  assert.equal(new Set(RESULT_CARD_TOOLS).size, RESULT_CARD_TOOLS.length)
})

test('must drive registration from both v1 and v2 names instead of a single hardcoded key', () => {
  // 防止退回单 key 写死：常量必须同时持有 v1 回退名与 v2 执行名，注册面才不会静默漏渲染。
  assert.equal(RESULT_CARD_TOOLS.length, 2)
  assert.deepEqual([...RESULT_CARD_TOOLS].sort(), ['database_execute_sql', 'db_execute'])
})
}

// ---- ai-schema-resolution.test.mjs ----
{
test('MySQL execution target falls back to the connected database', () => {
  const connection = { dialect: 'mysql', database: 'app', settings: { username: 'root' } }
  assert.deepEqual(resolveAiExecutionTarget(connection, undefined), { schema: 'app', schemaSource: 'connection-default' })
  assert.deepEqual(resolveAiExecutionTarget(connection, '  biz  '), { schema: 'biz', schemaSource: 'explicit' })
  assert.deepEqual(resolveAiExecutionTarget(connection, ''), { schema: 'app', schemaSource: 'connection-default' })
})

test('Oracle execution target never falls back to the Service Name', () => {
  const connection = { dialect: 'oracle', database: 'ORCLPDB1', settings: { username: 'reader' } }
  assert.deepEqual(resolveAiExecutionTarget(connection, undefined), { schema: 'reader', schemaSource: 'connection-default' })
  assert.deepEqual(resolveAiExecutionTarget(connection, 'AUDSYS'), { schema: 'AUDSYS', schemaSource: 'explicit' })
  assert.notEqual(resolveAiExecutionTarget(connection, undefined).schema, connection.database)
})

test('OceanBase Oracle uses the configured database as the default schema', () => {
  const connection = { dialect: 'oceanbase-oracle', database: 'APP', settings: { username: 'reader' } }
  assert.deepEqual(resolveAiExecutionTarget(connection, undefined), { schema: 'APP', schemaSource: 'connection-default' })
})

test('an empty connection target still requires an explicit schema', () => {
  const mysql = { dialect: 'mysql', database: '', settings: { username: 'root' } }
  assert.deepEqual(resolveAiExecutionTarget(mysql, undefined), { schema: '', schemaSource: 'connection-default' })
  assert.deepEqual(resolveAiExecutionTarget({ dialect: 'oracle', database: 'ORCLPDB1' }, undefined), { schema: '', schemaSource: 'connection-default' })
})

test('the rollback switch restores the old explicit-only contract', () => {
  const connection = { dialect: 'mysql', database: 'app', settings: { username: 'root' } }
  assert.equal(AI_RESOLVE_DEFAULT_SCHEMA, true)
  assert.deepEqual(resolveAiExecutionTarget(connection, undefined, false), { schema: '', schemaSource: 'legacy-required' })
  assert.deepEqual(resolveAiExecutionTarget(connection, 'biz', false), { schema: 'biz', schemaSource: 'explicit' })
})
}

// ---- ai-write-audit.test.mjs ----
{
/** 成功执行的最小回执：字段与 SqlAiPort.runSharedQuery 的返回形状一致。 */
function succeededOutcome(sql) {
  return {
    model: { ok: true, columns: ['id'], rows: [['1']], rowCount: 1, truncated: false, elapsedMs: 1 },
    result: { columns: ['id'], rows: [['1']], truncated: false, elapsedMs: 1 },
    tables: ['records'],
    sql,
    executionId: 'exec-1',
    status: 'succeeded',
  }
}

/**
 * 最小 SQL AI 端口与工具注册表：只覆盖 database_execute_sql 执行路径。
 * @param {{ runSharedQuery?: (input: { sql: string }) => Promise<object>, audit?: false }} [options]
 */
function fixture(options = {}) {
  const events = []
  const tools = new Map()
  const connections = [{
    id: 'c1', name: 'fixture', dialect: 'mysql', family: 'sql', environment: 'sit',
    generation: 'g1', live: true, database: 'app', version: 'fixture-1',
    health: 'ready', lastActive: true, hasPassword: false, readOnly: false,
  }]
  const executions = { storageDegraded: false, get: () => undefined, annotate() {} }
  const service = {
    list: () => connections,
    refs: () => connections,
    ensureAiConnection: async () => {},
    storageDegraded: false,
    templates: { list: () => [], libraryCount: () => 0 },
    getSharedQuery: () => ({ sql: '', schema: 'app', revision: 1, controller: 'ai' }),
    runSharedQuery: options.runSharedQuery ?? (async input => succeededOutcome(input.sql)),
  }
  const ctx = {
    tools: { register(tool) { tools.set(tool.name, tool) } },
    // audit === false 时不注入 sink，用于验证零行为变化。
    ...(options.audit === false ? {} : { audit: { async append(event) { events.push(event); return true } } }),
  }
  registerV2CandidateTools(ctx, service, executions, id => id === 'owner')
  const execution = { agent: { session: { id: 'owner' } }, signal: new AbortController().signal }
  return { tools, execution, events }
}

async function runSql(app, sql) {
  return JSON.parse(await app.tools.get('db_execute').execute({ connectionId: 'c1', command: sql }, app.execution))
}

test('should append an allowed event when an AI write statement succeeds', async () => {
  const app = fixture()
  const sql = "UPDATE records SET note = 'x' WHERE id = 1"

  const output = await runSql(app, sql)

  assert.equal(output.status, 'succeeded')
  assert.equal(app.events.length, 1)
  const [event] = app.events
  assert.equal(event.source, 'sql')
  assert.equal(event.kind, 'write-allowed')
  assert.equal(event.outcome, 'allowed')
  assert.equal(event.connectionId, 'c1')
  assert.equal(event.connectionName, 'fixture')
  assert.equal(event.environment, 'sit')
  assert.equal(event.schema, 'app')
  // 可得的上下文：连接有默认库时 target 用 schema。
  assert.equal(event.target, 'app')
  assert.equal(event.statementKind, 'update')
  assert.deepEqual(event.tables, ['records'])
  assert.equal(event.executionId, 'exec-1')
  assert.equal(event.sessionId, 'owner')
  // sha256 只用于定位语句，必须是 64 位十六进制摘要。
  assert.match(event.sqlSha256, /^[0-9a-f]{64}$/)
})

test('should not audit a read-only select when it succeeds', async () => {
  const app = fixture()

  const output = await runSql(app, 'SELECT id FROM records')

  assert.equal(output.status, 'succeeded')
  assert.equal(app.events.length, 0)
})

test('should append an unknown event when the write outcome is unknown', async () => {
  const app = fixture({
    runSharedQuery: async () => {
      throw Object.assign(new Error('写入结果未知'), { effect: 'unknown', executionId: 'exec-u1', steps: [] })
    },
  })

  const output = await runSql(app, "UPDATE records SET note = 'x'")

  // 部分执行回执保持原样；审计事件只追加在旁路。
  assert.equal(output.code, 'PARTIAL_EXECUTION')
  assert.equal(output.status, 'unknown')
  assert.equal(app.events.length, 1)
  const [event] = app.events
  assert.equal(event.kind, 'write-unknown')
  assert.equal(event.outcome, 'unknown')
  assert.equal(event.reason, 'effect-unknown')
  assert.equal(event.executionId, 'exec-u1')
  assert.equal(event.connectionId, 'c1')
  assert.equal(event.environment, 'sit')
  assert.equal(event.sessionId, 'owner')
  // 失败事件同样带可得的目标上下文。
  assert.equal(event.target, 'app')
  assert.match(event.sqlSha256, /^[0-9a-f]{64}$/)
})

test('should append an error event when a write fails with a normal error', async () => {
  const app = fixture({
    runSharedQuery: async () => {
      throw Object.assign(new Error('写入失败'), { executionStatus: 'failed', executionId: 'exec-e1', steps: [] })
    },
  })

  const output = await runSql(app, "DELETE FROM records WHERE id = 1")

  assert.equal(output.code, 'PARTIAL_EXECUTION')
  assert.equal(app.events.length, 1)
  const [event] = app.events
  assert.equal(event.kind, 'write-error')
  assert.equal(event.outcome, 'failed')
  assert.equal(event.errorCode, 'failed')
  assert.equal(event.executionId, 'exec-e1')
  assert.equal(event.connectionId, 'c1')
  assert.equal(event.environment, 'sit')
  assert.equal(event.sessionId, 'owner')
  // 失败事件同样带可得的目标上下文。
  assert.equal(event.target, 'app')
  assert.match(event.sqlSha256, /^[0-9a-f]{64}$/)
})

test('should not audit an sql run when no sink is provided', async () => {
  const app = fixture({ audit: false })

  const output = await runSql(app, "UPDATE records SET note = 'x'")

  // 没有 sink 时执行结果与以前完全一致，也不产生任何审计副作用。
  assert.equal(output.status, 'succeeded')
  assert.equal(output.ok, true)
  assert.equal(app.events.length, 0)
})

test('should never include the sql text or parameters in audit events', async () => {
  const app = fixture()
  const sql = "UPDATE records SET note = 'secret-marker-123' WHERE id = 1"

  await runSql(app, sql)

  assert.equal(app.events.length, 1)
  const [event] = app.events
  const serialized = JSON.stringify(event)
  assert.equal(serialized.includes(sql), false)
  assert.equal(serialized.includes('secret-marker-123'), false)
  assert.equal(serialized.includes('UPDATE'), false)
  assert.equal('sql' in event, false)
  assert.equal('params' in event, false)
})
}

// ---- database-workset-plan.test.mjs ----
{
/**
 * 契约单测：`database-workset-plan.ts` 自身。
 *
 * 与 `ai-v2-workset-*.test.mjs` 的分工：那两份用 `plans` 替身证明派发链路的参数落地；
 * 这里直测**真实 provider 的投影与拒绝分支**，即工作集 `worksetPlans.read` 的下游契约：
 * 未确认 / 非本机环境 / 条目字段透传 / 每次重读。
 *
 * 方案不限定连接：provider 只交会话版本与条目 `fields`，不投影任何连接清单。
 */

const SESSION = 'session-1'

/** 假宿主 ctx：只实现 `get`（第二参是 strict，不是缺省值），与真实 Workset 注册的服务形状一致。 */
function contextOf({ plan, withPlans = true, withEntries = false, read } = {}) {
  return {
    get(name) {
      if (name === 'worksetPlans') {
        if (!withPlans) return undefined
        return { read: read ?? (id => (id === SESSION && plan !== undefined ? structuredClone(plan) : undefined)) }
      }
      if (name === 'worksetEntries') return withEntries ? { register: () => () => {} } : undefined
      return undefined
    },
  }
}

const planOf = ({ entries = [], revision = 3, environmentId = 'local', injectedTools = ['db_read'] } = {}) => ({
  revision, environment: { id: environmentId }, injectedTools, entries,
})

const dbEntry = (fields) => [{ plugin: 'dsh-db-suite', ...(fields === undefined ? {} : { fields }) }]

test('should report the workset plan source by probing worksetPlans first', () => {
  assert.equal(databaseWorksetPlanSource(contextOf({ withPlans: false })), 'none')
  assert.equal(databaseWorksetPlanSource(contextOf({ withPlans: false, withEntries: true })), 'entries-only')
  assert.equal(databaseWorksetPlanSource(contextOf({ plan: planOf() })), 'plans')
})

test('should return undefined when the session has no confirmed plan', () => {
  // 旧版工作集没有服务；新版服务对未确认会话返回 undefined。
  assert.equal(databaseWorksetPlanProvider(contextOf({ withPlans: false }))(SESSION), undefined)
  assert.equal(databaseWorksetPlanProvider(contextOf({ plan: undefined }))(SESSION), undefined)
})

test('should pass through the session id and revision when the plan is confirmed', () => {
  const plan = planOf({ revision: 7, entries: [] })

  const snapshot = databaseWorksetPlanProvider(contextOf({ plan }))(SESSION)

  assert.equal(snapshot.sessionId, SESSION)
  assert.equal(snapshot.revision, 7)
  assert.equal('fields' in snapshot, false, '方案没为本插件建条目时只有版本，没有默认值')
  // 连接清单不参与方案：快照里不允许出现目标/连接字段。
  assert.deepEqual(Object.keys(snapshot).sort(), ['revision', 'sessionId'])
})

test('should carry the entry fields as-is for the dispatcher to interpret', () => {
  const fields = { schema: 'shop', limit: 200, publish: 'model' }
  const plan = planOf({ entries: dbEntry(fields) })

  const snapshot = databaseWorksetPlanProvider(contextOf({ plan }))(SESSION)

  assert.deepEqual(snapshot.fields, fields)
})

test('should ignore legacy instance keys left over in old records', () => {
  // 旧版方案条目可能还带着实例/目标字样：provider 不读它们，也不再据此投影连接。
  const plan = planOf({
    entries: [{
      plugin: 'dsh-db-suite',
      instances: [{ id: 'sql-a', children: ['orders'] }],
      instance: { id: 'sql-a' },
      fields: { schema: 'shop' },
    }],
  })

  const snapshot = databaseWorksetPlanProvider(contextOf({ plan }))(SESSION)

  assert.deepEqual(snapshot.fields, { schema: 'shop' })
  assert.deepEqual(Object.keys(snapshot).sort(), ['fields', 'revision', 'sessionId'])
})

test('should take fields only from the dsh-db-suite entry', () => {
  const plan = planOf({
    entries: [
      { plugin: 'dsh-web-suite', fields: { schema: 'web' } },
      { plugin: 'dsh-db-suite', fields: { schema: 'shop' } },
    ],
  })

  assert.deepEqual(databaseWorksetPlanProvider(contextOf({ plan }))(SESSION).fields, { schema: 'shop' })
})

test('should reject a plan bound to a non-local environment', () => {
  const plan = planOf({ entries: dbEntry({ schema: 'shop' }), environmentId: 'staging' })

  assert.throws(
    () => databaseWorksetPlanProvider(contextOf({ plan }))(SESSION),
    error => error.code === 'WORKSET_PLAN_UNAVAILABLE'
      && error.category === 'permission-denied'
      && error.phase === 'check'
      && error.effect === 'none'
      && error.retryable === false,
  )
})

test('should re-read the plan on every call so a revision change is observable', () => {
  const read = (() => {
    let revision = 3
    return () => {
      const plan = planOf({ revision, entries: dbEntry({ schema: 'shop' }) })
      revision += 2
      return plan
    }
  })()
  const provider = databaseWorksetPlanProvider(contextOf({ read }))

  assert.equal(provider(SESSION).revision, 3)
  assert.equal(provider(SESSION).revision, 5, '等待后复核必须看到新版本，不能缓存')
})
}

// ---- fact-adoption.test.mjs ----
{
async function fixture(t, dialect) {
  const { directory, cleanup } = temporaryDirectory('dsh-fact-adoption-')
  const executions = new ExecutionStore(directory)
  const service = new ConnectionService(() => true, directory, undefined, memoryPasswordProtector, executions, undefined,
    () => new Worker(new URL('../../../../test/fixtures/' + (dialect === 'redis' ? 'redis-queue-worker.mjs' : 'sql-operation-worker.mjs'), import.meta.url), { workerData: { marker: join(directory, 'dispatch.jsonl') } }))
  t.after(async () => { await service.dispose(); await executions.dispose(); cleanup() })
  const input = { name: dialect, dialect, host: 'fixture.test', port: dialect === 'redis' ? 6379 : 3306,
    database: dialect === 'redis' ? '0' : 'app', oracleMode: 'service', redisMode: 'standalone', username: 'reader', password: 'fixture', environment: 'uat' }
  const connection = await service.open(input, false)
  return { service, executions, input, connection }
}
async function api(f, body) {
  const request = Readable.from([Buffer.from(JSON.stringify(body))]); request.method = 'POST'; request.headers = { 'content-type': 'application/json' }
  const response = Object.assign(new EventEmitter(), { destroyed: false, writeHead(status) { this.status = status }, end(body) { this.body = JSON.parse(body); this.writableEnded = true } })
  await connectionApi(f.service, f.executions, 'owner', request, response)
  return { status: response.status, body: response.body }
}

for (const dialect of ['mysql', 'oracle']) {
  test(dialect + ' browser document API enforces control, revision and generation', async t => {
    const f = await fixture(t, dialect)
    const { id, generation } = f.connection
    const document = f.service.updateExecutionDocument(id, 'SELECT 1', 'ai', f.service.getExecutionDocument(id).revision, generation, { schema: 'app' })
    const base = { id, generation, revision: document.revision }
    const response = await api(f, { action: 'execution-document-run', ...base })
    assert.equal(response.status, 400); assert.match(response.body.error, /接管/)
    assert.equal(f.executions.list('owner').length, 0)
    const reconnected = await f.service.open(f.input, false, id)
    assert.equal(reconnected.id, id); assert.notEqual(reconnected.generation, generation)
    for (const change of [{ generation }, { generation: undefined }, { generation: reconnected.generation, revision: undefined }]) {
      for (const body of [
        { action: 'execution-document-update', ...base, ...change, text: 'SELECT 99', context: { schema: 'other' } },
        { action: 'execution-document-control', ...base, ...change, controller: 'user' },
      ]) {
        const denied = await api(f, body)
        assert.equal(denied.status, 400, body.action + JSON.stringify(change))
      }
    }
    assert.equal(f.service.getExecutionDocument(id).text, 'SELECT 1')
    const edited = await api(f, { action: 'execution-document-update', id, generation: reconnected.generation, revision: document.revision,
      text: 'SELECT 2', context: { schema: 'other' } })
    assert.equal(edited.status, 200); assert.equal(edited.body.document.controller, 'user')
    const current = f.service.getExecutionDocument(id)
    assert.equal(current.text, 'SELECT 2'); assert.equal(current.context.schema, 'other'); assert.equal(current.revision, document.revision + 1)
    await f.service.disconnect(id)
    const offline = await api(f, { action: 'execution-document-update', id, revision: current.revision, text: 'SELECT offline', context: { schema: 'other' } })
    assert.equal(offline.status, 200)
    assert.equal((await api(f, { action: 'execution-document-run', id, revision: offline.body.document.revision })).status, 400)
  })
  test(dialect + ' direct success and failure carry the same immutable identity as events', async t => {
    const f = await fixture(t, dialect)
    const { id, generation } = f.connection
    for (const text of ['SELECT 1', 'SELECT FIXTURE_ERROR']) {
      const document = f.service.updateExecutionDocument(id, text, 'user', f.service.getExecutionDocument(id).revision, generation, { schema: 'app' })
      const response = await api(f, { action: 'execution-document-run', id, generation, revision: document.revision })
      assert.equal(response.status, text.includes('ERROR') ? 400 : 200)
      const owner = { connectionId: id, generation, context: { schema: 'app' }, sql: text, queryRevision: document.revision, controller: 'user' }
      assert.equal(matchesResultOwner(response.body, owner), true)
      const record = f.executions.list('owner').find(item => item.executionId === response.body.executionId)
      assert.equal(matchesResultOwner(record, owner), true)
      assert.equal(response.body.schema, undefined, '回执身份只保留完整 context，不再另带 schema 快照')
      assert.equal(matchesResultOwner(response.body, { ...owner, context: { schema: 'other' } }), false, '目标不同的回执不得采纳')
      assert.equal(matchesResultOwner(response.body, { ...owner, context: undefined, schema: 'app' }), false, '只带 schema 的 owner 不再判定归属')
    }
  })
}

test('UAT Redis document button is human execution with complete document identity', async t => {
  const f = await fixture(t, 'redis')
  const { id, generation } = f.connection
  const document = f.service.updateExecutionDocument(id, 'PING', 'user', f.service.getExecutionDocument(id).revision, generation, { database: '0' })
  const response = await api(f, { action: 'execution-document-run', id, generation, revision: document.revision })
  assert.equal(response.status, 200)
  assert.equal(matchesResultOwner(response.body, { connectionId: id, generation, context: { database: '0' }, sql: 'PING', queryRevision: document.revision, controller: 'user' }), true)
  assert.equal(f.executions.list('owner')[0].initiator, 'user')
})
}

// ---- tool-result-truncation.test.mjs ----
{
/**
 * 截断引导：已达服务器上限时不再给可执行 next；未达上限时续读上限不得越过服务端上限。
 *
 * 行为覆盖用例；行为断言保持不变。
 */

test('truncation guidance never suggests a limit beyond the server cap', () => {
  const atCap = JSON.parse(aiToolResult('db_read', { kind: 'table', limit: DEFAULT_QUERY_ROW_LIMIT }, JSON.stringify({ truncated: true, rows: [] })))
  // 已达上限时不再给可执行 next：同一参数只会拿回同样多的行，改为 guidance 要求收窄。
  assert.deepEqual(atCap.next, [])
  assert.match(String(atCap.guidance), /收窄/)

  const belowCap = JSON.parse(aiToolResult('db_read', { kind: 'table', limit: 100 }, JSON.stringify({ truncated: true, rows: [] })))
  const nextLimit = belowCap.next[0].args.limit
  assert.ok(nextLimit > 100 && nextLimit <= DEFAULT_QUERY_ROW_LIMIT)
})
}
