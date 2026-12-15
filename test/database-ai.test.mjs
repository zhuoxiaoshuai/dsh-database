import { defineTool } from '@deepseek-ai/dsh-tools'
import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { registerDatabase } from '../src/host/register.ts'
import { registerAiTools } from '../src/host/ai-tools.ts'
import { connectionInput, temporaryDirectory } from './helpers.mjs'
import { format } from 'sql-formatter'

const workerUrl = pathToFileURL(join(process.cwd(), 'test/fixtures/database-worker.mjs'))
const input = connectionInput({ password: 'super-secret' })

function fixture(t) {
  const oldHome = process.env.DSH_HOME
  const oldAppdata = process.env.APPDATA
  const directory = temporaryDirectory(t, 'database-ai-')
  // APPDATA 一并隔离：mergeLocalRoots 会把 APPDATA\dsh-desktop\harness 的真实本机连接并进临时根
  process.env.DSH_HOME = directory
  process.env.APPDATA = join(directory, 'appdata')
  const routes = new Map(), tools = new Map()
  const ctx = {
    sessions: { get: id => id === 'conversation-a' || id === 'conversation-b' ? { id } : undefined },
    connection: { admit: () => ({ peer: { principal: { kind: 'owner' } } }) },
    webServer: { register: route => { routes.set(route.path, route); return () => routes.delete(route.path) } },
    tools: { register: tool => tools.set(tool.name, tool) },
    on() { return () => {} },
  }
  const registration = registerDatabase(ctx, workerUrl)
  t.after(async () => {
    await registration.dispose()
    if (oldHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = oldHome
    if (oldAppdata === undefined) delete process.env.APPDATA
    else process.env.APPDATA = oldAppdata
  })
  return { routes, tools }
}

async function invoke(route, { method = 'GET', owner = 'conversation-a', body, signal } = {}) {
  if (body?.id && ['shared-query-update', 'shared-query-control', 'shared-query-run', 'execution-document-update', 'execution-document-control'].includes(body.action) && !Object.hasOwn(body, 'revision')) {
    const fresh = JSON.parse((await invoke(route, { method: 'POST', owner, body: { action: 'execution-document-get', id: body.id } })).body).document
    body = { ...body, revision: fresh?.revision }
  }
  if (body?.id && ['shared-query-update', 'shared-query-control', 'shared-query-run', 'execution-document-update', 'execution-document-control'].includes(body.action) && !Object.hasOwn(body, 'generation')) {
    const snapshot = JSON.parse((await invoke(route, { owner })).body)
    body = { ...body, generation: snapshot.connections.find(item => item.id === body.id)?.generation }
  }
  const payload = body ? Buffer.from(JSON.stringify(body)) : undefined
  return new Promise((resolve, reject) => {
    if (signal?.aborted) reject(new Error('aborted'))
    const response = {
      status: 200, headers: {}, body: '', destroyed: false, writableEnded: false,
      writeHead(status, headers = {}) { this.status = status; Object.assign(this.headers, headers) },
      end(text = '') { this.body += String(text); this.writableEnded = true; resolve(this) },
      once(name, fn) { if (name === 'close' && signal) signal.addEventListener('abort', fn, { once: true }) },
      off() {},
    }
    const request = {
      method,
      url: `/plugins/database/connections?conversationId=${owner}`,
      headers: body ? { 'content-type': 'application/json' } : {},
      async *[Symbol.asyncIterator]() { if (payload) yield payload },
    }
    route.handler(request, response)
  })
}

const exec = (tool, args, extra = {}) => tool.execute(args, {
  callId: extra.callId || 'call-1',
  rootCallId: extra.rootCallId || 'root-1',
  agent: { session: { id: extra.owner || 'conversation-a' } },
  signal: extra.signal || new AbortController().signal,
})

// R9：AI 工具失败统一返回信封，不再抛异常；断言仍校验原始错误文案与类别。
async function fails(promise, pattern) {
  const body = JSON.parse(await promise)
  assert.equal(body.ok, false)
  assert.equal(typeof body.category, 'string')
  assert.equal(typeof body.retryable, 'boolean')
  if (pattern) assert.match(body.message || body.error || '', pattern)
  return body
}

test('AI DML executes directly in SIT without an approval step', async t => {
  const { routes, tools } = fixture(t)
  const route = routes.get('/plugins/database/connections')
  const connected = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'connect', input } })).body)
  const args = { connectionId: connected.id, generation: connected.generation, schema: 'app' }
  for (const sql of ['INSERT INTO records (id) VALUES (2)', "UPDATE records SET note = 'x'", 'DELETE FROM records WHERE id = 3']) {
    const output = JSON.parse(await exec(tools.get('database_execute_sql'), { ...args, taskId: 'task-20261202-sit-write', sql }))
    assert.equal(output.status, 'succeeded', sql)
    assert.equal(output.executed, true, sql)
  }
})

test('database_execute_sql derives the default schema without a prior status call', async t => {
  const { routes, tools } = fixture(t)
  const route = routes.get('/plugins/database/connections')
  const connected = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'connect', input } })).body)
  const run = JSON.parse(await exec(tools.get('database_execute_sql'), { connectionId: connected.id, sql: 'SELECT id FROM records' }))
  assert.equal(run.status, 'succeeded')
  assert.equal(run.schema, 'app')
  assert.equal(run.resolvedSchema, 'app')
  assert.equal(run.schemaSource, 'connection-default')
})

test('database_execute_sql keeps explicit schema and explains its source', async t => {
  const { routes, tools } = fixture(t)
  const route = routes.get('/plugins/database/connections')
  const connected = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'connect', input } })).body)
  const run = JSON.parse(await exec(tools.get('database_execute_sql'), { connectionId: connected.id, schema: 'other', sql: 'SELECT id FROM records' }))
  assert.equal(run.status, 'succeeded')
  assert.equal(run.resolvedSchema, 'other')
  assert.equal(run.schemaSource, 'explicit')
})

test('Oracle execute derives the login user, never the Service Name', async t => {
  const { routes, tools } = fixture(t)
  const route = routes.get('/plugins/database/connections')
  const connected = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'connect', input: connectionInput({ dialect: 'oracle', database: 'ORCLPDB1' }) } })).body)
  const run = JSON.parse(await exec(tools.get('database_execute_sql'), { connectionId: connected.id, sql: 'SELECT id FROM records' }))
  assert.equal(run.status, 'succeeded')
  assert.equal(run.resolvedSchema, 'reader')
  assert.notEqual(run.resolvedSchema, 'ORCLPDB1')
})


test('AI writes remain read-only outside SIT', async t => {
  const { routes, tools } = fixture(t)
  const route = routes.get('/plugins/database/connections')
  const connected = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'connect', input: connectionInput({ environment: 'uat' }) } })).body)
  const args = { connectionId: connected.id, generation: connected.generation, schema: 'app' }
  const blocked = await fails(exec(tools.get('database_execute_sql'), { ...args, sql: 'INSERT INTO records (id) VALUES (2)' }), /只读权限连接不能提交写入/)
  assert.equal(blocked.category, 'permission-denied')
  const read = JSON.parse(await exec(tools.get('database_execute_sql'), { ...args, sql: 'SELECT id FROM records' }))
  assert.equal(read.status, 'succeeded')
})





test('history returns stored results without a 20-row cap and stays queryable by task id', async t => {
  const { routes, tools } = fixture(t)
  const route = routes.get('/plugins/database/connections')
  const connected = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'connect', input } })).body)
  const taskId = 'task-20261202-history'
  const run = JSON.parse(await exec(tools.get('database_execute_sql'), { connectionId: connected.id, generation: connected.generation, schema: 'app', taskId, sql: 'SELECT MANY_ROWS' }))
  assert.equal(run.rowCount, 25)
  const detail = JSON.parse(await exec(tools.get('database_history'), { executionId: run.executionId, includeResult: true }))
  assert.equal(detail.entry.result.rows.length, 25)
  assert.equal(detail.entry.result.truncated, false)
  const listed = JSON.parse(await exec(tools.get('database_history'), { taskId }))
  assert.equal(listed.total, 1)
  assert.equal(listed.entries[0].taskId, taskId)
})

test('single history entry never ships both result and resultEnvelope', async t => {
  const { routes, tools } = fixture(t)
  const route = routes.get('/plugins/database/connections')
  const connected = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'connect', input } })).body)
  const run = JSON.parse(await exec(tools.get('database_execute_sql'), { connectionId: connected.id, generation: connected.generation, schema: 'app', sql: 'SELECT id FROM records' }))
  const detail = JSON.parse(await exec(tools.get('database_history'), { executionId: run.executionId, includeResult: true }))
  assert.ok(detail.entry.result)
  assert.equal(Object.hasOwn(detail.entry, 'resultEnvelope'), false)
})

test('registered local tool record is isolated by authenticated conversation and leaves ordinary queries unrecorded', async t => {
  const { routes, tools } = fixture(t), route = routes.get('/plugins/database/connections')
  const api = body => invoke(route, {method: 'POST', body})
  const connection = JSON.parse((await api({action: 'connect', input})).body)
  const before = JSON.parse((await api({action: 'shared-query-get', id: connection.id})).body)
  const output = JSON.parse(await exec(tools.get('database_execute_sql'), { action: 'read', scope: 'tabs' }))
  const detail = JSON.parse((await api({action: 'execution-get', executionId: output.executionId})).body)
  assert.equal(detail.status, 'succeeded'); assert.equal(detail.callId, 'call-1'); assert.equal(detail.rootCallId, 'root-1')
  assert.equal(detail.historyVisible, false); assert.equal(detail.type, 'tool')
  assert.equal(detail.events.some(e => e.kind === 'dispatched'), false)
  const other = await invoke(route, {method: 'POST', owner: 'conversation-b', body: {action: 'execution-get', executionId: output.executionId}})
  assert.notEqual(other.status, 200)
  await exec(tools.get('database_execute_sql'), {action: 'read', connectionId: connection.id})
  for (const action of ['query', 'manual-query']) {
    const response = await api({action, id: connection.id, generation: connection.generation, input: {sql: 'SELECT id FROM records', schema: 'app'}})
    assert.equal(response.status, 200)
  }
  assert.equal(JSON.parse((await api({action: 'execution-list'})).body).items.length, 1)
  assert.deepEqual(JSON.parse((await api({action: 'shared-query-get', id: connection.id})).body), before)
})

for (const dialect of ['mysql', 'oracle']) test(`${dialect} authenticated browser query boundary rejects spoofing without records or document writes`, async t => {
  const { routes } = fixture(t)
  const route = routes.get('/plugins/database/connections')
  const api = body => invoke(route, { method: 'POST', body })
  const connection = JSON.parse((await api({ action: 'connect', input: { ...input, dialect } })).body)
  const sql = "select 'two  spaces' as value /* retained */ from records"
  const saved = JSON.parse((await api({ action: 'shared-query-update', id: connection.id, patch: { sql, schema: 'app' } })).body).sharedQuery
  const get = async () => JSON.parse((await api({ action: 'shared-query-get', id: connection.id })).body).sharedQuery
  for (const source of ['ai', 'system', 'unknown']) assert.equal((await api({ action: 'shared-query-update', id: connection.id, source, patch: { sql: 'SELECT forged' } })).status, 400)
  for (const key of ['controller', 'controllerReason', 'revision', 'lastExecutionId', 'lastRun', 'unknown']) {
    assert.equal((await api({ action: 'shared-query-update', id: connection.id, patch: { sql: 'SELECT forged', [key]: 'injected' } })).status, 400)
  }
  for (const initiator of ['ai', 'system', null]) assert.equal((await api({ action: 'shared-query-run', id: connection.id, generation: connection.generation, sql, schema: 'app', initiator })).status, 400)
  assert.deepEqual(await get(), saved)
  assert.equal(JSON.parse((await api({ action: 'execution-list' })).body).items.length, 0)
  await api({ action: 'workbench', id: connection.id, patch: { sharedQuery: { sql: 'SELECT forged', controller: 'ai', revision: 999 }, aiDocument: { text: 'forged' } } })
  assert.deepEqual(await get(), saved)
  const formatted = format(sql, { language: dialect === 'oracle' ? 'plsql' : 'mysql' })
  for (const controller of ['user', 'ai']) {
    await api({ action: 'shared-query-update', id: connection.id, patch: { sql } })
    const control = JSON.parse((await api({ action: 'shared-query-control', id: connection.id, controller })).body).sharedQuery
    const rejected = await api({ action: 'shared-query-update', id: connection.id, source: 'format', patch: { sql: formatted, schema: 'other' }, revision: control.revision })
    assert.equal(rejected.status, 400)
    assert.deepEqual(await get(), control)
    const good = await api({ action: 'shared-query-update', id: connection.id, source: 'format', patch: { sql: formatted, schema: 'app' }, revision: control.revision })
    assert.equal(good.status, 200)
    assert.equal(JSON.parse(good.body).sharedQuery.controller, controller)
    assert.equal((await api({ action: 'shared-query-update', id: connection.id, source: 'format', patch: { sql }, revision: control.revision })).status, 400)
    assert.equal((await api({ action: 'shared-query-update', id: connection.id, source: 'format', patch: { sql: formatted } })).status, 200)
  }
  assert.equal(JSON.parse((await api({ action: 'execution-list' })).body).items.length, 0)
})

test('the shared execution-document endpoint runs SQL after human takeover', async t => {
  const { routes } = fixture(t)
  const route = routes.get('/plugins/database/connections')
  const connected = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'connect', input } })).body)
  const updatedResponse = await invoke(route, { method: 'POST', body: {
    action: 'execution-document-update', id: connected.id, generation: connected.generation, text: 'SELECT id FROM records', revision: 1,
  } })
  assert.equal(updatedResponse.status, 200)
  const updated = JSON.parse(updatedResponse.body).document
  assert.equal(updated.sourceId, 'mysql')
  assert.equal(updated.controller, 'user')
  const runResponse = await invoke(route, { method: 'POST', body: {
    action: 'execution-document-run', id: connected.id, generation: connected.generation, revision: updated.revision,
  } })
  assert.equal(runResponse.status, 200)
  const result = JSON.parse(runResponse.body)
  assert.ok(result.result || result.rows || result.executionId)
  const staleResponse = await invoke(route, { method: 'POST', body: {
    action: 'execution-document-run', id: connected.id, generation: connected.generation, revision: updated.revision - 1,
  } })
  assert.notEqual(staleResponse.status, 200)
})

test('authenticated explorer requests use the connection source and reject an old generation', async t => {
  const { routes } = fixture(t)
  const route = routes.get('/plugins/database/connections')
  const connected = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'connect', input } })).body)
  const listed = await invoke(route, { method: 'POST', body: {
    action: 'explorer-list', id: connected.id, generation: connected.generation, input: {},
  } })
  assert.equal(listed.status, 200)
  const page = JSON.parse(listed.body)
  assert.equal(page.sourceId, 'mysql')
  assert.ok(Array.isArray(page.nodes))
  const stale = await invoke(route, { method: 'POST', body: {
    action: 'explorer-list', id: connected.id, generation: 'old-generation', input: {},
  } })
  assert.notEqual(stale.status, 200)
})

test('AI cannot publish or tidy experiences; the library stays human-owned', async t => {
  const { routes, tools } = fixture(t)
  const route = routes.get('/plugins/database/connections')
  const connected = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'connect', input } })).body)
  await fails(exec(tools.get('database_templates'), {
    action: 'save', connectionId: connected.id, generation: connected.generation,
    sql: 'SELECT id FROM records', title: 'AI 保存的经验',
  }), /invalid arguments|只读/)
  await fails(exec(tools.get('database_templates'), {
    action: 'propose', connectionId: connected.id, generation: connected.generation, changes: [],
  }), /invalid arguments|只读/)
  const listed = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'template-search', connectionId: connected.id, dialect: 'mysql' } })).body)
  assert.deepEqual(listed.items, [])
})

test('knowledge-template canonical action and template facade share one response', async t => {
  const { routes } = fixture(t)
  const route = routes.get('/plugins/database/connections')
  const connected = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'connect', input } })).body)
  const legacy = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'template-search', connectionId: connected.id, dialect: 'mysql' } })).body)
  const canonical = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'knowledge-template-search', connectionId: connected.id, dialect: 'mysql' } })).body)
  assert.deepEqual(canonical, legacy)
})

test('knowledge-template search without a connection returns the same empty list', async t => {
  const { routes } = fixture(t)
  const route = routes.get('/plugins/database/connections')
  const body = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'knowledge-template-search' } })).body)
  assert.deepEqual(body, { items: [] })
})

test('unregistered knowledge actions fail at admission instead of reaching a provider', async t => {
  const { routes } = fixture(t)
  const route = routes.get('/plugins/database/connections')
  const response = await invoke(route, { method: 'POST', body: { action: 'knowledge-unknown' } })
  assert.equal(response.status, 400)
  assert.match(response.body, /知识动作未登记/)
})


test('database tool schemas stay short and route once from status', t => {
  const { tools } = fixture(t)
  const databaseTools = [...tools.values()].filter(tool => tool.name.startsWith('database_'))
  assert.equal(databaseTools.length, 6)
  assert.deepEqual(databaseTools.map(tool => tool.name).sort(), [
    'database_catalog',
    'database_execute_sql',
    'database_history',
    'database_import_connections',
    'database_status',
    'database_templates',
  ])
  assert.equal(tools.has('database_read_collab'), false)
  assert.equal(tools.has('database_query_readonly'), false)
  assert.equal(tools.has('database_explain_plan'), false)
  assert.equal(tools.has('database_list_connections'), false)
  assert.equal(tools.has('database_dml_draft'), false)
  assert.equal(tools.has('database_ddl_draft'), false)
  assert.equal(tools.has('database_analyze_table_draft'), false)
  const status = tools.get('database_status')
  assert.match(status.description, /查库用 database_\*/)
  assert.match(tools.get('database_execute_sql').description, /action=read/)
  assert.match(JSON.stringify(tools.get('database_execute_sql').parameters), /最近活动的 SQL/)
  assert.match(tools.get('database_execute_sql').description, /不要带 action/)
  assert.doesNotMatch(status.description, /topic=all/)
  const resident = databaseTools.reduce((sum, tool) => sum + String(tool.description || '').length, 0)
  assert.ok(resident < 400, `resident descriptions are ${resident} chars`)
  for (const tool of databaseTools) {
    assert.ok(tool.description.length <= 90, `${tool.name} description is ${tool.description.length} chars`)
    if (tool.name !== 'database_status') {
      assert.doesNotMatch(tool.description, /Skill|Shell/)
    }
  }
})

test('database_status lists only live SQL connections and omits redis from next', async () => {
  const tools = new Map()
  const service = {
    list: () => [
      { id: 'sql1', dialect: 'mysql', generation: 'g1', live: true, name: 'sql', environment: 'sit', database: 'app', version: '', workbench: { sharedQuery: { controller: 'ai', revision: 1 } } },
      { id: 'r1', dialect: 'redis', generation: 'g2', live: true, name: 'cache', environment: 'sit', database: '0', version: '' },
    ],

    storageDegraded: false,
    templates: { list: () => [], libraryCount: () => 0 },
  }
  registerAiTools({ defineTool, tools: { register(tool) { tools.set(tool.name, tool) } } }, service, { storageDegraded: false }, id => id === 'owner')
  const status = JSON.parse(await tools.get('database_status').execute({}, { agent: { session: { id: 'owner' } } }))
  assert.deepEqual(status.connections.map(item => item.connectionId), ['sql1'])
  assert.equal(status.note, undefined)
  assert.equal(status.next.every(item => typeof item === 'object' && String(item.tool).startsWith('database_')), true)
  assert.equal(status.next.some(item => item.args?.connectionId === 'r1'), false)
  const catalogAt = status.next.findIndex(item => item.tool === 'database_catalog')
  const readAt = status.next.findIndex(item => item.tool === 'database_execute_sql')
  assert.ok(catalogAt >= 0 && readAt > catalogAt)
})

test('database_status loads a call guide only when topic is set', async t => {
  const { tools } = fixture(t)
  const status = JSON.parse(await exec(tools.get('database_status'), {}))
  assert.equal(status.guide, undefined)
  assert.match(status.help, /工具名或 workflow/)
  assert.doesNotMatch(status.help, /topic=all/)
  const queryGuide = JSON.parse(await exec(tools.get('database_status'), { topic: 'database_execute_sql' }))
  assert.equal(queryGuide.topic, 'database_execute_sql')
  assert.match(queryGuide.args, /publish/)
  assert.match(queryGuide.guide, /publish=model/)
  assert.match(queryGuide.guide, /EXPLAIN/)
  assert.ok(queryGuide.guide.length <= 500)
  const templateGuide = JSON.parse(await exec(tools.get('database_status'), { topic: 'database_templates' }))
  assert.match(templateGuide.guide, /libraries/)
  assert.match(templateGuide.guide, /只读/)
  assert.match(templateGuide.guide, /cluster/)
  assert.doesNotMatch(templateGuide.guide, /propose|save/)
  assert.ok(templateGuide.guide.length <= 500)
  assert.equal(queryGuide.connections, undefined)
  const aliased = JSON.parse(await exec(tools.get('database_status'), { topic: 'database_query_readonly' }))
  assert.equal(aliased.topic, 'database_execute_sql')
  assert.equal(aliased.alias, 'database_query_readonly')
  const dumped = JSON.parse(await exec(tools.get('database_status'), { topic: 'all' }))
  assert.equal(dumped.error, '未知 topic。')
  assert.ok(dumped.topics.includes('workflow'))
  assert.ok(dumped.topics.includes('database_catalog'))
  assert.equal(dumped.guides, undefined)
  const unknown = JSON.parse(await exec(tools.get('database_status'), { topic: 'bash' }))
  assert.equal(unknown.error, '未知 topic。')
  assert.ok(unknown.topics.includes('workflow'))
  assert.ok(unknown.topics.includes('database_execute_sql'))
  assert.equal(unknown.topics.includes('database_query_readonly'), false)
})

test('connection action dispatcher preserves unsupported-action responses', async t => {
  const { routes } = fixture(t)
  const route = routes.get('/plugins/database/connections')
  const unknown = await invoke(route, { method: 'POST', body: { action: 'future-action' } })
  assert.equal(unknown.status, 400)
  assert.deepEqual(JSON.parse(unknown.body), { error: '不支持此操作。' })
  const malformed = await invoke(route, { method: 'POST', body: { action: 'execution-get' } })
  assert.equal(malformed.status, 400)
  assert.deepEqual(JSON.parse(malformed.body), { error: '不支持此操作。' })
})

test('AI metadata and readonly query share execution ids and return cell values', async t => {
  const { routes, tools } = fixture(t)
  const route = routes.get('/plugins/database/connections')
  const connected = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'connect', input } })).body)
  const args = { connectionId: connected.id, generation: connected.generation, schema: 'app' }
  const status = JSON.parse(await exec(tools.get('database_status'), {}))
  assert.equal(status.connections[0].connectionId, connected.id)
  assert.ok(status.next.some(item => item.tool === 'database_catalog' && item.args.connectionId === connected.id && item.args.generation === connected.generation && item.args.kind === 'schemas'))
  assert.ok(status.next.some(item => item.tool === 'database_execute_sql' && item.args.action === 'read' && item.args.connectionId === connected.id))
  const catalogAt = status.next.findIndex(item => item.tool === 'database_catalog')
  const readAt = status.next.findIndex(item => item.tool === 'database_execute_sql' && item.args.action === 'read')
  assert.ok(catalogAt >= 0 && readAt > catalogAt)
  assert.equal(status.next.some(item => item.tool === 'database_search_tables'), false)
  assert.equal(JSON.stringify(status).includes('super-secret'), false)
  const schemas = JSON.parse(await exec(tools.get('database_catalog'), { ...args, kind: 'schemas' }))
  assert.ok(schemas.executionId)
  assert.match(schemas.sql, /SHOW DATABASES/)
  const tables = JSON.parse(await exec(tools.get('database_catalog'), { ...args, kind: 'tables', search: 'rec' }))
  assert.equal(tables.estimated, true)
  assert.equal(tables.sql, 'SHOW FULL TABLES FROM `app`')
  const searchDetail = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'execution-get', executionId: tables.executionId } })).body)
  assert.equal(searchDetail.draft.kind, 'query')
  assert.equal(searchDetail.sql, 'SHOW FULL TABLES FROM `app`')
  assert.match(searchDetail.draft.sql, /SELECT \*/)
  assert.match(searchDetail.title, /查找 app 中匹配“rec”的表/)
  assert.match(searchDetail.reason, /定位/)
  assert.match(searchDetail.conclusion, /查询成功|未找到/)
  assert.equal(searchDetail.operation, 'database_catalog')
  assert.equal(searchDetail.title.includes('database_search_tables'), false)
  const described = JSON.parse(await exec(tools.get('database_catalog'), { ...args, kind: 'table', table: 'records' }))
  assert.equal(described.indexes.status, 'unavailable')
  assert.match(described.indexes.reason, /无权/)
  const queried = JSON.parse(await exec(tools.get('database_execute_sql'), { ...args, sql: 'SELECT id, note FROM records', limit: 10 }))
  assert.equal(queried.ok, true)
  assert.equal(queried.rowCount, 1)
  assert.deepEqual(queried.rows[0], ['1', 'secret-value'])
  assert.ok(queried.rows.length <= 100)
  const detail = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'execution-get', executionId: queried.executionId } })).body)
  assert.equal(detail.callId, 'call-1')
  assert.equal(detail.rootCallId, 'root-1')
  assert.equal(detail.historyVisible, false)
  assert.equal(detail.events.filter(event => event.kind === 'dispatched').length, 1)
  const listed = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'execution-list' } })).body)
  assert.equal(listed.items.filter(item => item.sql === 'SELECT id, note FROM records').length, 1)
  assert.deepEqual(detail.result.rows[0], ['1', 'secret-value'])
  const deleted = JSON.parse(await exec(tools.get('database_execute_sql'), { ...args, sql: 'DELETE FROM records' }))
  assert.equal(deleted.status, 'succeeded')
  assert.equal(deleted.executed, true)
  assert.equal(typeof deleted.published, 'boolean')
  assert.equal(deleted.initiator, 'ai')
  assert.equal(deleted.sql.includes('DELETE'), true)
  const quiet = JSON.parse(await exec(tools.get('database_execute_sql'), { ...args, sql: 'SELECT id FROM records', publish: 'model' }))
  assert.equal(quiet.executed, true)
  assert.equal(quiet.published, false)
  assert.equal(quiet.publish, 'model')
  const script = 'SELECT id FROM records; SELECT 2'
  const multi = JSON.parse(await exec(tools.get('database_execute_sql'), { ...args, sql: script }))
  assert.equal(multi.ok, true)
  assert.equal(multi.statements.length, 2)
  assert.equal(multi.message, '已执行 2 条')
  const multiDetail = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'execution-get', executionId: multi.executionId } })).body)
  assert.equal(multiDetail.operation, 'database_execute_sql')
  assert.equal(multiDetail.sql, script)
  assert.equal(multiDetail.result.batch.length, 2)
  await fails(exec(tools.get('database_execute_sql'), { ...args, sql: Array.from({ length: 9 }, (_, index) => `SELECT ${index + 1}`).join('; ') }), /最多执行 8 条/)
  await fails(exec(tools.get('database_execute_sql'), { ...args, sql: 'INSERT INTO records (id) VALUES (7); SELECT missing_column FROM records' }))
  const kept = JSON.parse(await exec(tools.get('database_execute_sql'), { ...args, sql: 'SELECT id FROM records WHERE id = 7' }))
  assert.equal(kept.rowCount, 1)
  const locked = JSON.parse(await exec(tools.get('database_execute_sql'), { ...args, sql: 'SELECT * FROM records FOR UPDATE' }))
  assert.equal(locked.ok, true)
  await fails(exec(tools.get('database_execute_sql'), { ...args, sql: 'SHOW INDEX FROM records' }), /暂不执行 SHOW/)
  const explained = JSON.parse(await exec(tools.get('database_execute_sql'), { ...args, sql: 'EXPLAIN SELECT id FROM records' }))
  assert.equal(explained.ok, true)
  assert.ok(explained.executionId)
})

test('database_execute_sql action=read reads the AI Query editor', async t => {
  const { routes, tools } = fixture(t)
  const route = routes.get('/plugins/database/connections')
  const wrongAction = await fails(exec(tools.get('database_execute_sql'), {}), /action=read/)
  assert.equal(wrongAction.category, 'validation')
  assert.equal(wrongAction.retryable, true)
  assert.ok(Array.isArray(wrongAction.next) && wrongAction.next.length > 0)
  const unread = JSON.parse(await exec(tools.get('database_execute_sql'), { action: 'read' }))
  assert.equal(unread.ok, false)
  assert.match(unread.help, /database_status/)
  assert.match(unread.error, /请先连接/)
  const connected = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'connect', input } })).body)
  const args = { connectionId: connected.id, generation: connected.generation, schema: 'app' }
  const empty = JSON.parse(await exec(tools.get('database_execute_sql'), { action: 'read' }))
  assert.equal(empty.action, 'read')
  assert.equal(empty.empty, true)
  assert.equal(empty.sql, undefined)
  assert.equal(empty.connectionId, connected.id)
  assert.equal(empty.ok, undefined)
  assert.match(empty.help, /省略 action/)
  const ran = JSON.parse(await exec(tools.get('database_execute_sql'), { ...args, sql: 'SELECT id FROM records' }))
  assert.equal(ran.ok, true)
  const mixed = JSON.parse(await exec(tools.get('database_execute_sql'), { ...args, action: 'read', sql: 'SELECT id FROM records' }))
  assert.equal(mixed.ok, true)
  const showTables = JSON.parse(await exec(tools.get('database_execute_sql'), { ...args, action: 'read', sql: 'SHOW TABLES' }))
  assert.equal(showTables.ok, false)
  assert.match(showTables.help, /database_catalog/)
  const tables = JSON.parse(await exec(tools.get('database_catalog'), { kind: 'tables' }))
  assert.ok(Array.isArray(tables.items))
  const seen = JSON.parse(await exec(tools.get('database_execute_sql'), { action: 'read' }))
  assert.equal(seen.action, 'read')
  assert.match(seen.sql, /SELECT id FROM records/)
  assert.equal(seen.ok, undefined)
  assert.equal(seen.rows, undefined)
})

test('database_execute_sql action=read heals handles and stays on SQL', async () => {
  const tools = new Map()
  const queries = new Map()
  const connections = []
  let lastActiveId
  const reads = []
  const service = {
    list: () => connections,
    snapshot: () => ({ lastActiveId, connections }),
    getSharedQuery: id => {
      reads.push(id)
      return queries.get(id) || { sql: '', schema: '', revision: 1, controller: 'ai' }
    },
  }
  registerAiTools({ defineTool, tools: { register(tool) { tools.set(tool.name, tool) } } }, service, { storageDegraded: false }, id => id === 'owner')
  const execution = { agent: { session: { id: 'owner' } }, callId: 'c', rootCallId: 'r', signal: new AbortController().signal }
  const read = args => tools.get('database_execute_sql').execute({ action: 'read', ...args }, execution).then(JSON.parse)

  const none = await read({})
  assert.equal(none.ok, false)
  assert.match(none.help, /database_status/)
  assert.deepEqual(none.connections, [])
  assert.equal(reads.length, 0)

  connections.push(
    { id: 'sql1', dialect: 'mysql', generation: 'g1', live: true, name: 'one', database: 'app' },
    { id: 'cache', dialect: 'redis', generation: 'gr', live: true, name: 'cache', database: '0' },
  )
  lastActiveId = 'cache'
  queries.set('sql1', { sql: 'SELECT 1', schema: 'app', revision: 2, controller: 'ai' })
  const only = await read({})
  assert.equal(only.connectionId, 'sql1')
  assert.equal(only.sql, 'SELECT 1')
  assert.deepEqual(reads, ['sql1'])

  const stale = await read({ connectionId: 'sql1', generation: 'old' })
  assert.equal(stale.ok, false)
  assert.equal(stale.connections.find(item => item.connectionId === 'sql1').generation, 'g1')
  assert.match(stale.help, /database_status/)
  assert.deepEqual(reads, ['sql1'])

  queries.set('sql1', { sql: '   ', schema: '', revision: 1, controller: 'ai' })
  const blank = await read({ connectionId: 'sql1', generation: 'g1' })
  assert.equal(blank.empty, true)
  assert.equal(blank.sql, undefined)
  assert.equal(blank.schema, undefined)
  assert.equal(blank.ok, undefined)
  assert.match(blank.help, /省略 action/)

  connections.push({ id: 'sql2', dialect: 'oracle', generation: 'g2', live: true, name: 'two', database: 'APP' })
  queries.set('sql2', { sql: 'SELECT 2 FROM dual', schema: 'APP', revision: 1, controller: 'ai' })
  lastActiveId = 'cache'
  const mixed = await read({})
  assert.equal(mixed.ok, false)
  assert.deepEqual(mixed.connections.map(item => item.connectionId), ['sql1', 'sql2'])
  assert.equal(reads.includes('cache'), false)
  assert.equal(reads.at(-1), 'sql1')

  lastActiveId = 'sql2'
  const active = await read({})
  assert.equal(active.connectionId, 'sql2')
  assert.match(active.sql, /SELECT 2/)
  assert.equal(reads.at(-1), 'sql2')

  const foreign = await read({ connectionId: 'cache', generation: 'gr' })
  assert.equal(foreign.ok, false)
  assert.match(foreign.error, /SQL/)
  assert.equal(foreign.connections.some(item => item.dialect === 'redis'), false)

  const executeGuess = JSON.parse(await tools.get('database_execute_sql').execute({ sql: 'SELECT 1', schema: 'app' }, execution))
  assert.equal(executeGuess.ok, false)
  assert.deepEqual(executeGuess.connections.map(item => item.connectionId), ['sql1', 'sql2'])
})

test('AI cancel, conversation isolation, reconnect late results, and SIT writes', async t => {
  const { routes, tools } = fixture(t)
  const route = routes.get('/plugins/database/connections')
  const connected = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'connect', input } })).body)
  const args = { connectionId: connected.id, generation: connected.generation, schema: 'app' }
  const controller = new AbortController()
  const pending = exec(tools.get('database_execute_sql'), { ...args, sql: 'SELECT id FROM records WHERE note = \'SLEEP_TEST\'' }, { signal: controller.signal, callId: 'slow' })
  await new Promise(resolve => setTimeout(resolve, 30))
  const listed = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'execution-list' } })).body)
  const running = listed.items.find(item => item.callId === 'slow')
  assert.ok(running)
  const cancelled = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'execution-cancel', executionId: running.executionId } })).body)
  assert.ok(['cancelled', 'unknown'].includes(cancelled.status))
  await pending.catch(() => {})
  const other = JSON.parse((await invoke(route, { method: 'POST', owner: 'conversation-b', body: { action: 'execution-list' } })).body)
  assert.equal(other.items.length, 0)
  const reconnected = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'update', id: connected.id, input } })).body)
  assert.notEqual(reconnected.generation, connected.generation)
  const stale = listed.items[0]
  const after = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'execution-get', executionId: stale.executionId } })).body)
  assert.ok(['unknown', 'cancelled', 'succeeded', 'failed'].includes(after.status))
  const inserted = JSON.parse(await exec(tools.get('database_execute_sql'), {
    ...args, connectionId: reconnected.id, generation: reconnected.generation,
    sql: 'INSERT INTO records (id) VALUES (1)',
  }))
  assert.equal(inserted.status, 'succeeded')
  assert.ok(inserted.sql)
  const prod = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'connect', input: { ...input, name: 'prod', environment: 'prod' } } })).body)
  const readonly = await fails(exec(tools.get('database_execute_sql'), {
    connectionId: prod.id, generation: prod.generation, schema: 'app', sql: 'INSERT INTO records (id) VALUES (9)',
  }), /只读/)
  assert.equal(readonly.category, 'permission-denied')
  assert.equal(readonly.retryable, false)
})

test('shared AI query CAS, busy, controlLost, and isolated workbenches', async t => {
  const { routes, tools } = fixture(t)
  const route = routes.get('/plugins/database/connections')
  const connected = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'connect', input } })).body)
  const other = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'connect', input: { ...input, name: 'other' } } })).body)
  const args = { connectionId: connected.id, generation: connected.generation, schema: 'app' }
  await invoke(route, { method: 'POST', body: { action: 'shared-query-control', id: connected.id, controller: 'ai' } })
  const first = JSON.parse(await exec(tools.get('database_execute_sql'), { ...args, sql: 'SELECT id, note FROM records', limit: 10 }))
  assert.deepEqual(first.rows[0], ['1', 'secret-value'])
  const collab = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'shared-query-get', id: connected.id } })).body)
  assert.equal(collab.sharedQuery.sql.includes('SELECT id, note FROM records'), true)
  assert.equal(collab.sharedQuery.controller, 'ai')
  const otherQuery = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'shared-query-get', id: other.id } })).body)
  // S-I10 起会话 AI 文档只有一份（conversations/<hash>.json），同一会话里换个连接看到的是同一份文档；
  // 「互不影响」改为按会话隔离：别的会话看不到本会话的文档。
  assert.equal(otherQuery.sharedQuery.sql, collab.sharedQuery.sql, '同一会话内 AI 文档只有一份')
  const otherConversation = JSON.parse((await invoke(route, { owner: 'conversation-b', method: 'POST', body: { action: 'shared-query-get', id: other.id } })).body)
  assert.equal(otherConversation.sharedQuery.sql || '', '', 'AI 文档按会话隔离')
  await invoke(route, { method: 'POST', body: { action: 'shared-query-control', id: connected.id, controller: 'user' } })
  const userRun = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'shared-query-run', id: connected.id, generation: connected.generation, schema: 'app', sql: collab.sharedQuery.sql, initiator: 'user' } })).body)
  assert.equal(userRun.status, 'succeeded')
  assert.ok(userRun.result.rows)
  // 人工 SQL 不做语句授权，host 不下发 authorized，替身记录到 false 是预期行为。
  assert.equal(userRun.result.trustedAuthorization, false)
  const listed = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'execution-list' } })).body)
  assert.ok(listed.items.some(item => item.initiator === 'user'))
  await invoke(route, { method: 'POST', body: { action: 'shared-query-control', id: connected.id, controller: 'ai' } })
  const systemWrite = await invoke(route, { method: 'POST', body: { action: 'shared-query-update', id: connected.id, source: 'system', patch: { sql: 'SELECT id FROM records' }, revision: collab.sharedQuery.revision } })
  assert.equal(systemWrite.status, 400)
  assert.equal(JSON.parse((await invoke(route, { method: 'POST', body: { action: 'shared-query-get', id: connected.id } })).body).sharedQuery.controller, 'ai')
  await invoke(route, { method: 'POST', body: { action: 'shared-query-update', id: connected.id, source: 'user', patch: { sql: 'SELECT 1' } } })
  await fails(exec(tools.get('database_execute_sql'), { ...args, sql: 'SELECT id FROM records' }), /接管/)
  await invoke(route, { method: 'POST', body: { action: 'shared-query-control', id: connected.id, controller: 'ai' } })
  const write = JSON.parse(await exec(tools.get('database_execute_sql'), { ...args, sql: 'INSERT INTO records (id) VALUES (1)' }))
  assert.equal(write.status, 'succeeded')
  const controller = new AbortController()
  const pending = exec(tools.get('database_execute_sql'), { ...args, sql: 'SELECT id FROM records WHERE note = \'SLEEP_TEST\'' }, { signal: controller.signal, callId: 'busy-1' })
  await new Promise(resolve => setTimeout(resolve, 40))
  const during = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'shared-query-get', id: connected.id } })).body)
  assert.equal(during.sharedQuery.sql.includes('SLEEP_TEST'), true)
  const waited = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'execution-wait', revision: 0 } })).body)
  assert.ok((waited.events || []).some(event => event.type === 'EXECUTION_DOCUMENT_CHANGED' && String(event.document?.text || '').includes('SLEEP_TEST')))
  const busy = await fails(exec(tools.get('database_execute_sql'), { ...args, sql: 'SELECT id FROM records' }, { callId: 'busy-2' }), /已有查询/)
  assert.equal(busy.category, 'busy')
  assert.equal(busy.retryable, true)
  await invoke(route, { method: 'POST', body: { action: 'shared-query-update', id: connected.id, source: 'user', patch: { sql: 'SELECT taken' } } })
  const lost = JSON.parse(await pending)
  assert.equal(lost.controlLost, true)
  assert.ok(lost.rows)
})

test('AI verify COUNT does not overwrite published result SQL or lastRun', async t => {
  const { routes, tools } = fixture(t)
  const route = routes.get('/plugins/database/connections')
  const connected = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'connect', input } })).body)
  const args = { connectionId: connected.id, generation: connected.generation, schema: 'app' }
  const first = JSON.parse(await exec(tools.get('database_execute_sql'), { ...args, sql: 'SELECT id, note FROM records', limit: 10 }))
  assert.equal(first.rowCount, 1)
  const afterSelect = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'shared-query-get', id: connected.id } })).body)
  assert.equal(afterSelect.sharedQuery.sql.includes('SELECT id, note FROM records'), true)
  const publishedId = afterSelect.sharedQuery.lastExecutionId
  const counted = JSON.parse(await exec(tools.get('database_execute_sql'), { ...args, sql: 'SELECT COUNT(*) FROM records' }))
  assert.equal(counted.rowCount, 1)
  const afterCount = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'shared-query-get', id: connected.id } })).body)
  assert.deepEqual(afterCount.sharedQuery, afterSelect.sharedQuery, 'verification preserves the published document and result projection')
  const publishedCount = JSON.parse(await exec(tools.get('database_execute_sql'), { ...args, sql: 'SELECT COUNT(*) FROM records', publish: 'workbench' }))
  assert.equal(publishedCount.rowCount, 1)
  const afterPublish = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'shared-query-get', id: connected.id } })).body)
  assert.equal(afterPublish.sharedQuery.sql.includes('SELECT COUNT(*) FROM records'), true)
  assert.notEqual(afterPublish.sharedQuery.lastExecutionId, publishedId)
  await exec(tools.get('database_execute_sql'), { ...args, sql: 'SELECT id, note FROM records', publish: 'model' })
  const afterHidden = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'shared-query-get', id: connected.id } })).body)
  assert.deepEqual(afterHidden.sharedQuery, afterPublish.sharedQuery, 'explicit verification does not publish SQL')
  assert.equal(afterHidden.sharedQuery.lastExecutionId, afterPublish.sharedQuery.lastExecutionId)
})

test('verify queries do not occupy the per-connection run lock', async t => {
  const { routes, tools } = fixture(t)
  const route = routes.get('/plugins/database/connections')
  const connected = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'connect', input } })).body)
  const args = { connectionId: connected.id, generation: connected.generation, schema: 'app' }
  const controller = new AbortController()
  const pending = exec(tools.get('database_execute_sql'), { ...args, sql: 'SELECT id FROM records WHERE note = \'SLEEP_TEST\'', publish: 'model' }, { signal: controller.signal, callId: 'verify-slow' })
  await new Promise(resolve => setTimeout(resolve, 40))
  const during = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'shared-query-get', id: connected.id } })).body)
  assert.equal((during.sharedQuery.sql || '').includes('SLEEP_TEST'), false, 'verification must not publish into the editor')
  const result = JSON.parse(await exec(tools.get('database_execute_sql'), { ...args, sql: 'SELECT id FROM records', publish: 'workbench' }, { callId: 'result-during-verify' }))
  assert.equal(result.ok, true)
  controller.abort()
  await pending.catch(() => {})
})

test('SIT query returns raw cell values without redaction', async t => {
  const oldHome = process.env.DSH_HOME
  const oldAppdata = process.env.APPDATA
  const directory = temporaryDirectory(t, 'database-ai-rules-')
  // APPDATA 一并隔离：mergeLocalRoots 会把 APPDATA\dsh-desktop\harness 的真实本机连接并进临时根
  process.env.DSH_HOME = directory
  process.env.APPDATA = join(directory, 'appdata')
  const routes = new Map(), tools = new Map()
  const ctx = {
    sessions: { get: id => id === 'conversation-a' ? { id } : undefined },
    connection: { admit: () => ({ peer: { principal: { kind: 'owner' } } }) },
    webServer: { register: route => { routes.set(route.path, route); return () => routes.delete(route.path) } },
    tools: { register: tool => tools.set(tool.name, tool) },
    on() { return () => {} },
  }
  const registration = registerDatabase(ctx, workerUrl)
  t.after(async () => {
    await registration.dispose()
    if (oldHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = oldHome
    if (oldAppdata === undefined) delete process.env.APPDATA
    else process.env.APPDATA = oldAppdata
  })
  const route = routes.get('/plugins/database/connections')
  const connected = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'connect', input: connectionInput({ redactionRules: [{ column: 'note', action: 'mask' }] }) } })).body)
  const args = { connectionId: connected.id, generation: connected.generation, schema: 'app' }
  const status = JSON.parse(await exec(tools.get('database_status'), {}))
  assert.equal(status.connections[0].environment, 'sit')
  const queried = JSON.parse(await exec(tools.get('database_execute_sql'), { ...args, sql: 'SELECT id, note FROM records', limit: 10 }))
  assert.deepEqual(queried.rows[0], ['1', 'secret-value'])
  assert.ok(queried.rows.length <= 100)
})

test('SQL tools fill the only live connection and return connections when the handle cannot be used', async t => {
  const { routes, tools } = fixture(t)
  const route = routes.get('/plugins/database/connections')
  const connected = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'connect', input } })).body)
  const omitted = JSON.parse(await exec(tools.get('database_catalog'), { kind: 'schemas' }))
  assert.ok(omitted.executionId)
  assert.equal(omitted.ok, undefined)
  const currentGeneration = JSON.parse(await exec(tools.get('database_catalog'), { connectionId: connected.id, kind: 'schemas' }))
  assert.ok(currentGeneration.executionId)
  const stale = JSON.parse(await exec(tools.get('database_catalog'), { connectionId: connected.id, generation: 'old-generation', kind: 'schemas' }))
  assert.equal(stale.ok, false)
  assert.match(stale.error, /generation/)
  assert.equal(stale.connections[0].connectionId, connected.id)
  assert.equal(stale.connections[0].generation, connected.generation)
  assert.match(stale.help, /database_status/)
  const second = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'connect', input: connectionInput({ name: 'other', database: 'other' }) } })).body)
  assert.notEqual(second.id, connected.id)
  const ambiguous = JSON.parse(await exec(tools.get('database_catalog'), { kind: 'schemas' }))
  assert.equal(ambiguous.ok, false)
  assert.equal(ambiguous.connections.length, 2)
  const executed = JSON.parse(await exec(tools.get('database_execute_sql'), { connectionId: connected.id, schema: 'app', sql: 'SELECT 1' }))
  assert.equal(executed.ok, true)
})

test('database_status caps connections and next suggestions', async t => {
  const { tools } = fixture(t)
  const imported = JSON.parse(await exec(tools.get('database_import_connections'), {
    connections: Array.from({ length: 25 }, (_, index) => ({ name: `m${index}`, dialect: 'mysql', host: `db${index}.test`, port: 3306, database: 'app', username: 'reader' })),
  }))
  assert.equal(imported.created.length, 25)
  const status = JSON.parse(await exec(tools.get('database_status'), {}))
  assert.equal(status.connections.length, 20)
  assert.equal(status.connectionsOmitted, 5)
  assert.equal(status.next.length, 6)
  assert.equal(status.nextOmitted, status.connections.length * 2 - 6)
  assert.equal(status.next.every(item => typeof item === 'object' && typeof item.tool === 'string'), true)
})

test('execute_sql without a derivable schema returns a copyable example instead of only prose', async t => {
  const { routes, tools } = fixture(t)
  const connected = JSON.parse((await invoke(routes.get('/plugins/database/connections'), { method: 'POST', body: { action: 'connect', input: connectionInput({ database: '' }) } })).body)
  const missing = JSON.parse(await exec(tools.get('database_execute_sql'), { connectionId: connected.id, generation: connected.generation, sql: 'SELECT 1' }))
  assert.equal(missing.ok, false)
  assert.equal(missing.missing, 'schema')
  assert.equal(missing.example.sql, 'SELECT 1')
  assert.equal(missing.example.schema, '<库名>')
  // 缺 schema 是参数问题，不是连接问题：以前报 connection-missing 会把人送去查连接。
  assert.equal(missing.category, 'validation')
  assert.equal(missing.code, 'SCHEMA_REQUIRED')
  assert.equal(missing.next[0].tool, 'database_catalog')
  assert.equal(missing.next[0].args.kind, 'schemas')
})

test('execution-latest hydrates the last displayable result for a connection', async t => {
  const { routes, tools } = fixture(t)
  const route = routes.get('/plugins/database/connections')
  const connected = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'connect', input } })).body)
  const args = { connectionId: connected.id, generation: connected.generation, schema: 'app' }
  await invoke(route, { method: 'POST', body: { action: 'shared-query-control', id: connected.id, controller: 'ai' } })
  const queried = JSON.parse(await exec(tools.get('database_execute_sql'), { ...args, sql: 'SELECT id FROM records', limit: 10 }))
  const latest = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'execution-latest', id: connected.id } })).body)
  assert.equal(latest.execution.executionId, queried.executionId)
  assert.equal(latest.execution.queryRevision, queried.executionId ? latest.execution.queryRevision : undefined)
  assert.ok(latest.execution.result.rows)
  const takeover = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'shared-query-control', id: connected.id, controller: 'user', reason: 'user-takeover' } })).body)
  assert.equal(takeover.sharedQuery.controller, 'user')
  const formatted = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'shared-query-update', id: connected.id, source: 'format', patch: { sql: 'SELECT id FROM records' } } })).body)
  assert.equal(formatted.sharedQuery.controller, 'user')
})

test('database expect returns pass/fail/unknown and persists the verdict with the task id', async t => {
  const { routes, tools } = fixture(t)
  const route = routes.get('/plugins/database/connections')
  const connected = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'connect', input } })).body)
  const args = { connectionId: connected.id, generation: connected.generation, schema: 'app' }
  const taskId = 'task-20261202-db-expect'

  const passed = JSON.parse(await exec(tools.get('database_execute_sql'), {
    ...args,
    taskId,
    sql: 'SELECT id, note FROM records',
    expect: { rowCount: 1, firstRow: { id: 1, note: 'secret-value' } },
  }))
  assert.equal(passed.verdict, 'pass')
  assert.equal(passed.checks.length, 3)
  assert.ok(passed.checks.every(check => check.pass === true))

  const failed = JSON.parse(await exec(tools.get('database_execute_sql'), {
    ...args,
    taskId,
    sql: 'SELECT id, note FROM records',
    expect: { firstRow: { id: 2 } },
  }))
  assert.equal(failed.verdict, 'fail')

  const unknown = JSON.parse(await exec(tools.get('database_execute_sql'), {
    ...args,
    sql: 'SELECT id, note FROM records',
  }))
  assert.equal(unknown.verdict, 'unknown')
  assert.deepEqual(unknown.checks, [])

  const listed = JSON.parse(await exec(tools.get('database_history'), { taskId }))
  assert.equal(listed.entries.length, 2)
  assert.deepEqual(new Set(listed.entries.map(entry => entry.verdict)), new Set(['pass', 'fail']))
  const detail = JSON.parse(await exec(tools.get('database_history'), { executionId: passed.executionId }))
  assert.equal(detail.entry.verdict, 'pass')
  assert.equal(detail.entry.checks.length, 3)

  const bad = JSON.parse(await exec(tools.get('database_execute_sql'), {
    ...args,
    sql: 'SELECT id FROM records',
    expect: 'rowCount=1',
  }))
  assert.equal(bad.ok, false)
  assert.match(bad.message || bad.error, /expect 必须是对象/)
})

test('failed database execution records an unknown verdict under the task id', async t => {
  const { routes, tools } = fixture(t)
  const route = routes.get('/plugins/database/connections')
  const connected = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'connect', input } })).body)
  const args = { connectionId: connected.id, generation: connected.generation, schema: 'app' }
  const taskId = 'task-20261202-failed-expect'
  await fails(exec(tools.get('database_execute_sql'), {
    ...args,
    taskId,
    sql: 'INSERT INTO records (id) VALUES (7); SELECT missing_column FROM records',
  }))
  const history = JSON.parse(await exec(tools.get('database_history'), { taskId }))
  assert.equal(history.total, 1)
  assert.equal(history.entries[0].verdict, 'unknown')
})
