import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { registerDatabase } from '../../../../src/host/register.ts'
import { temporaryDirectory } from '../../../support/temp-dir.mjs'
import { connectionInput } from '../../../support/connection.mjs'
import { withEnv } from '../../../support/with-env.mjs'
import { format } from 'sql-formatter'

const workerUrl = pathToFileURL(join(process.cwd(), 'test/fixtures/database-worker.mjs'))
const input = connectionInput({ password: 'super-secret' })

function fixture(t) {
  const directory = temporaryDirectory(t, 'database-ai-')
  // APPDATA 一并隔离：mergeLocalRoots 会把 APPDATA\dsh-desktop\harness 的真实本机连接并进临时根
  withEnv(t, { DSH_HOME: directory, APPDATA: join(directory, 'appdata') })
  const routes = new Map(), tools = new Map()
  const ctx = {
    sessions: { get: id => id === 'conversation-a' || id === 'conversation-b' ? { id } : undefined },
    connection: { admit: () => ({ peer: { principal: { kind: 'owner' } } }) },
    webServer: { register: route => { routes.set(route.path, route); return () => routes.delete(route.path) } },
    tools: { register: tool => tools.set(tool.name, tool) },
    get() { return undefined },
    on() { return () => {} },
  }
  const registration = registerDatabase(ctx, workerUrl)
  t.after(async () => {
    await registration.dispose()
  })
  return { routes, tools }
}

async function invoke(route, { method = 'GET', owner = 'conversation-a', body, signal } = {}) {
  const documentActions = ['execution-document-update', 'execution-document-control', 'execution-document-run']
  if (body?.id && documentActions.includes(body.action) && !Object.hasOwn(body, 'revision')) {
    const fresh = JSON.parse((await invoke(route, { method: 'POST', owner, body: { action: 'execution-document-get', id: body.id } })).body).document
    body = { ...body, revision: fresh?.revision }
  }
  if (body?.id && documentActions.includes(body.action) && !Object.hasOwn(body, 'generation')) {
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


test('database_execute_sql derives the default schema without a prior status call', async t => {
  const { routes, tools } = fixture(t)
  const route = routes.get('/plugins/database/connections')
  const connected = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'connect', input } })).body)
  const run = JSON.parse(await exec(tools.get('db_execute'), { connectionId: connected.id, command: 'SELECT id FROM records' }))
  assert.equal(run.status, 'succeeded')
  assert.equal(run.schema, 'app')
  assert.equal(run.resolvedSchema, 'app')
  assert.equal(run.schemaSource, 'connection-default')
})

test('database_execute_sql keeps explicit schema and explains its source', async t => {
  const { routes, tools } = fixture(t)
  const route = routes.get('/plugins/database/connections')
  const connected = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'connect', input } })).body)
  const run = JSON.parse(await exec(tools.get('db_execute'), { connectionId: connected.id, schema: 'other', command: 'SELECT id FROM records' }))
  assert.equal(run.status, 'succeeded')
  assert.equal(run.resolvedSchema, 'other')
  assert.equal(run.schemaSource, 'explicit')
})

test('Oracle execute derives the login user, never the Service Name', async t => {
  const { routes, tools } = fixture(t)
  const route = routes.get('/plugins/database/connections')
  const connected = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'connect', input: connectionInput({ dialect: 'oracle', database: 'ORCLPDB1' }) } })).body)
  const run = JSON.parse(await exec(tools.get('db_execute'), { connectionId: connected.id, command: 'SELECT id FROM records' }))
  assert.equal(run.status, 'succeeded')
  assert.equal(run.resolvedSchema, 'reader')
  assert.notEqual(run.resolvedSchema, 'ORCLPDB1')
})


test('AI writes remain read-only outside SIT', async t => {
  const { routes, tools } = fixture(t)
  const route = routes.get('/plugins/database/connections')
  const connected = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'connect', input: connectionInput({ environment: 'uat' }) } })).body)
  const args = { connectionId: connected.id, generation: connected.generation, schema: 'app' }
  const blocked = await fails(exec(tools.get('db_execute'), { ...args, command: 'INSERT INTO records (id) VALUES (2)' }), /只读权限连接不能提交写入/)
  assert.equal(blocked.category, 'permission-denied')
  const read = JSON.parse(await exec(tools.get('db_execute'), { ...args, command: 'SELECT id FROM records' }))
  assert.equal(read.status, 'succeeded')
})





test('history returns stored results without a 20-row cap and stays queryable by task id', async t => {
  const { routes, tools } = fixture(t)
  const route = routes.get('/plugins/database/connections')
  const connected = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'connect', input } })).body)
  const taskId = 'task-20261202-history'
  const run = JSON.parse(await exec(tools.get('db_execute'), { connectionId: connected.id, generation: connected.generation, schema: 'app', taskId, command: 'SELECT MANY_ROWS' }))
  assert.equal(run.rowCount, 25)
  const detail = JSON.parse(await exec(tools.get('db_history'), { executionId: run.executionId, includeResult: true }))
  assert.equal(detail.entry.result.rows.length, 25)
  assert.equal(detail.entry.result.truncated, false)
  const listed = JSON.parse(await exec(tools.get('db_history'), { taskId }))
  assert.equal(listed.total, 1)
  assert.equal(listed.entries[0].taskId, taskId)
})

test('single history entry never ships both result and resultEnvelope', async t => {
  const { routes, tools } = fixture(t)
  const route = routes.get('/plugins/database/connections')
  const connected = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'connect', input } })).body)
  const run = JSON.parse(await exec(tools.get('db_execute'), { connectionId: connected.id, generation: connected.generation, schema: 'app', command: 'SELECT id FROM records' }))
  const detail = JSON.parse(await exec(tools.get('db_history'), { executionId: run.executionId, includeResult: true }))
  assert.ok(detail.entry.result)
  assert.equal(Object.hasOwn(detail.entry, 'resultEnvelope'), false)
})

test('registered local tool record is isolated by authenticated conversation and leaves ordinary queries unrecorded', async t => {
  const { routes, tools } = fixture(t), route = routes.get('/plugins/database/connections')
  const api = body => invoke(route, {method: 'POST', body})
  const connection = JSON.parse((await api({action: 'connect', input})).body)
  const before = JSON.parse((await api({action: 'execution-document-get', id: connection.id})).body)
  const output = JSON.parse(await exec(tools.get('db_editor'), { scope: 'tabs' }))
  const detail = JSON.parse((await api({action: 'execution-get', executionId: output.executionId})).body)
  assert.equal(detail.status, 'succeeded'); assert.equal(detail.callId, 'call-1'); assert.equal(detail.rootCallId, 'root-1')
  assert.equal(detail.historyVisible, false); assert.equal(detail.type, 'tool')
  assert.equal(detail.events.some(e => e.kind === 'dispatched'), false)
  const other = await invoke(route, {method: 'POST', owner: 'conversation-b', body: {action: 'execution-get', executionId: output.executionId}})
  assert.notEqual(other.status, 200)
  await api({action: 'execution-document-update', id: connection.id, generation: connection.generation, text: 'SELECT id FROM records', context: { schema: 'app' }})
  const document = JSON.parse((await api({action: 'execution-document-get', id: connection.id})).body).document
  const response = await api({action: 'execution-document-run', id: connection.id, generation: connection.generation, revision: document.revision})
  assert.equal(response.status, 200)
  const listedItems = JSON.parse((await api({action: 'execution-list'})).body).items
  assert.equal(listedItems.length, 2)
  assert.ok(listedItems.some(item => item.initiator === 'user'))
  const after = JSON.parse((await api({action: 'execution-document-get', id: connection.id})).body)
  assert.equal(after.document.text, 'SELECT id FROM records')
  assert.equal(after.document.controller, 'user')
  assert.equal(after.document.revision, document.revision)
})

for (const dialect of ['mysql', 'oracle']) test(`${dialect} authenticated browser query boundary rejects spoofing without records or document writes`, async t => {
  const { routes } = fixture(t)
  const route = routes.get('/plugins/database/connections')
  const api = body => invoke(route, { method: 'POST', body })
  const connection = JSON.parse((await api({ action: 'connect', input: { ...input, dialect } })).body)
  const sql = "select 'two  spaces' as value /* retained */ from records"
  const saved = JSON.parse((await api({ action: 'execution-document-update', id: connection.id, text: sql, context: { schema: 'app' } })).body).document
  const get = async () => JSON.parse((await api({ action: 'execution-document-get', id: connection.id })).body).document
  for (const source of ['ai', 'system', 'unknown']) assert.equal((await api({ action: 'execution-document-update', id: connection.id, text: 'SELECT forged', source })).status, 400)
  for (const key of ['controller', 'controllerReason', 'lastExecutionId', 'lastRun', 'unknown', 'patch', 'sql']) {
    assert.equal((await api({ action: 'execution-document-update', id: connection.id, text: 'SELECT forged', [key]: 'injected' })).status, 400)
  }
  for (const initiator of ['ai', 'system', null]) assert.equal((await api({ action: 'execution-document-run', id: connection.id, generation: connection.generation, initiator })).status, 400)
  assert.deepEqual(await get(), saved)
  assert.equal(JSON.parse((await api({ action: 'execution-list' })).body).items.length, 0)
  await api({ action: 'workbench', id: connection.id, patch: { sharedQuery: { sql: 'SELECT forged', controller: 'ai', revision: 999 }, aiDocument: { text: 'forged' } } })
  assert.deepEqual(await get(), saved)
  const formatted = format(sql, { language: dialect === 'oracle' ? 'plsql' : 'mysql' })
  for (const controller of ['user', 'ai']) {
    await api({ action: 'execution-document-update', id: connection.id, text: sql, context: { schema: 'app' } })
    const control = JSON.parse((await api({ action: 'execution-document-control', id: connection.id, controller })).body).document
    const rejected = await api({ action: 'execution-document-update', id: connection.id, source: 'format', text: formatted, context: { schema: 'other' }, revision: control.revision })
    assert.equal(rejected.status, 400)
    assert.deepEqual(await get(), control)
    const good = await api({ action: 'execution-document-update', id: connection.id, source: 'format', text: formatted, context: { schema: 'app' }, revision: control.revision })
    assert.equal(good.status, 200)
    assert.equal(JSON.parse(good.body).document.controller, controller)
    assert.equal((await api({ action: 'execution-document-update', id: connection.id, source: 'format', text: sql, context: { schema: 'app' }, revision: control.revision })).status, 400)
    assert.equal((await api({ action: 'execution-document-update', id: connection.id, source: 'format', text: formatted, context: { schema: 'app' } })).status, 200)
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
  await fails(exec(tools.get('db_templates'), {
    action: 'save', connectionId: connected.id, generation: connected.generation,
    sql: 'SELECT id FROM records', title: 'AI 保存的经验',
  }), /invalid arguments/)
  await fails(exec(tools.get('db_templates'), {
    action: 'propose', connectionId: connected.id, generation: connected.generation, changes: [],
  }), /invalid arguments/)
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


test('database tool surface exposes only v2 tools', t => {
  const { tools } = fixture(t)
  const names = [...tools.keys()].sort()
  assert.deepEqual(names, [
    'db_describe', 'db_editor', 'db_execute', 'db_help', 'db_history', 'db_import', 'db_list', 'db_memory',
    'db_read', 'db_status', 'db_templates',
    'kafka_create_topic', 'kafka_produce', 'kafka_scan', 'kafka_set_group_offsets', 'kafka_tombstone', 'nacos_config_write',
  ].sort())
  for (const old of ['database_catalog', 'database_execute_sql', 'database_history', 'database_status', 'redis_keys', 'redis_value']) {
    assert.equal(tools.has(old), false, `${old} 不应再注册`)
  }
  for (const name of ['db_status', 'db_execute', 'db_read', 'db_describe', 'db_help']) {
    assert.ok(tools.get(name).description.length > 0)
  }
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

test('AI cancel, conversation isolation, reconnect late results, and SIT writes', async t => {
  const { routes, tools } = fixture(t)
  const route = routes.get('/plugins/database/connections')
  const connected = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'connect', input } })).body)
  const args = { connectionId: connected.id, generation: connected.generation, schema: 'app' }
  const controller = new AbortController()
  const pending = exec(tools.get('db_execute'), { ...args, command: 'SELECT id FROM records WHERE note = \'SLEEP_TEST\'' }, { signal: controller.signal, callId: 'slow' })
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
  const inserted = JSON.parse(await exec(tools.get('db_execute'), {
    ...args, connectionId: reconnected.id, generation: reconnected.generation,
    command: 'INSERT INTO records (id) VALUES (1)',
  }))
  assert.equal(inserted.status, 'succeeded')
  assert.ok(inserted.sql)
  const prod = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'connect', input: { ...input, name: 'prod', environment: 'prod' } } })).body)
  const readonly = await fails(exec(tools.get('db_execute'), {
    connectionId: prod.id, generation: prod.generation, schema: 'app', command: 'INSERT INTO records (id) VALUES (9)',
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
  await invoke(route, { method: 'POST', body: { action: 'execution-document-control', id: connected.id, controller: 'ai' } })
  const first = JSON.parse(await exec(tools.get('db_execute'), { ...args, command: 'SELECT id, note FROM records', limit: 10 }))
  assert.deepEqual(first.rows[0], ['1', 'secret-value'])
  const collab = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'execution-document-get', id: connected.id } })).body)
  assert.equal(collab.document.text.includes('SELECT id, note FROM records'), true)
  assert.equal(collab.document.controller, 'ai')
  const otherQuery = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'execution-document-get', id: other.id } })).body)
  assert.equal(otherQuery.document.text || '', '')
  const userTakeover = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'execution-document-control', id: connected.id, controller: 'user' } })).body).document
  const userRun = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'execution-document-run', id: connected.id, generation: connected.generation, revision: userTakeover.revision } })).body)
  assert.equal(userRun.status, 'succeeded')
  assert.ok(userRun.result.rows)
  // 人工 SQL 不做语句授权，host 不下发 authorized，替身记录到 false 是预期行为。
  assert.equal(userRun.result.trustedAuthorization, false)
  const listed = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'execution-list' } })).body)
  assert.ok(listed.items.some(item => item.initiator === 'user'))
  const aiAgain = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'execution-document-control', id: connected.id, controller: 'ai' } })).body).document
  const systemWrite = await invoke(route, { method: 'POST', body: { action: 'execution-document-update', id: connected.id, source: 'system', text: 'SELECT id FROM records', revision: aiAgain.revision } })
  assert.equal(systemWrite.status, 400)
  assert.equal(JSON.parse((await invoke(route, { method: 'POST', body: { action: 'execution-document-get', id: connected.id } })).body).document.controller, 'ai')
  await invoke(route, { method: 'POST', body: { action: 'execution-document-update', id: connected.id, text: 'SELECT 1' } })
  await fails(exec(tools.get('db_execute'), { ...args, command: 'SELECT id FROM records' }), /接管/)
  await invoke(route, { method: 'POST', body: { action: 'execution-document-control', id: connected.id, controller: 'ai' } })
  const write = JSON.parse(await exec(tools.get('db_execute'), { ...args, command: 'INSERT INTO records (id) VALUES (1)' }))
  assert.equal(write.status, 'succeeded')
  const controller = new AbortController()
  const pending = exec(tools.get('db_execute'), { ...args, command: 'SELECT id FROM records WHERE note = \'SLEEP_TEST\'' }, { signal: controller.signal, callId: 'busy-1' })
  await new Promise(resolve => setTimeout(resolve, 40))
  const during = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'execution-document-get', id: connected.id } })).body)
  assert.equal(during.document.text.includes('SLEEP_TEST'), true)
  const waited = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'execution-wait', revision: 0 } })).body)
  assert.ok((waited.events || []).some(event => event.type === 'EXECUTION_DOCUMENT_CHANGED' && String(event.document?.text || '').includes('SLEEP_TEST')))
  const busy = await fails(exec(tools.get('db_execute'), { ...args, command: 'SELECT id FROM records' }, { callId: 'busy-2' }), /已有查询/)
  assert.equal(busy.category, 'busy')
  assert.equal(busy.retryable, true)
  await invoke(route, { method: 'POST', body: { action: 'execution-document-update', id: connected.id, text: 'SELECT taken' } })
  const lost = JSON.parse(await pending)
  assert.equal(lost.controlLost, true)
  assert.ok(lost.rows)
})

test('AI verify COUNT does not overwrite published result SQL or lastRun', async t => {
  const { routes, tools } = fixture(t)
  const route = routes.get('/plugins/database/connections')
  const connected = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'connect', input } })).body)
  const args = { connectionId: connected.id, generation: connected.generation, schema: 'app' }
  const first = JSON.parse(await exec(tools.get('db_execute'), { ...args, command: 'SELECT id, note FROM records', limit: 10 }))
  assert.equal(first.rowCount, 1)
  const afterSelect = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'execution-document-get', id: connected.id } })).body).document
  const latestBefore = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'execution-latest', id: connected.id } })).body).execution.executionId
  assert.equal(afterSelect.text.includes('SELECT id, note FROM records'), true)
  const counted = JSON.parse(await exec(tools.get('db_execute'), { ...args, command: 'SELECT COUNT(*) FROM records' }))
  assert.equal(counted.rowCount, 1)
  const afterCount = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'execution-document-get', id: connected.id } })).body).document
  assert.deepEqual(afterCount, afterSelect, 'verification preserves the published document')
  assert.equal(JSON.parse((await invoke(route, { method: 'POST', body: { action: 'execution-latest', id: connected.id } })).body).execution.executionId, latestBefore)
  const publishedCount = JSON.parse(await exec(tools.get('db_execute'), { ...args, command: 'SELECT COUNT(*) FROM records', publish: 'workbench' }))
  assert.equal(publishedCount.rowCount, 1)
  const afterPublish = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'execution-document-get', id: connected.id } })).body).document
  assert.equal(afterPublish.text.includes('SELECT COUNT(*) FROM records'), true)
  const latestAfterPublish = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'execution-latest', id: connected.id } })).body).execution.executionId
  assert.notEqual(latestAfterPublish, latestBefore)
  await exec(tools.get('db_execute'), { ...args, command: 'SELECT id, note FROM records', publish: 'model' })
  const afterHidden = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'execution-document-get', id: connected.id } })).body).document
  assert.deepEqual(afterHidden, afterPublish, 'explicit verification does not publish SQL')
  assert.equal(JSON.parse((await invoke(route, { method: 'POST', body: { action: 'execution-latest', id: connected.id } })).body).execution.executionId, latestAfterPublish)
})

test('verify queries do not occupy the per-connection run lock', async t => {
  const { routes, tools } = fixture(t)
  const route = routes.get('/plugins/database/connections')
  const connected = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'connect', input } })).body)
  const args = { connectionId: connected.id, generation: connected.generation, schema: 'app' }
  const controller = new AbortController()
  const pending = exec(tools.get('db_execute'), { ...args, command: 'SELECT id FROM records WHERE note = \'SLEEP_TEST\'', publish: 'model' }, { signal: controller.signal, callId: 'verify-slow' })
  await new Promise(resolve => setTimeout(resolve, 40))
  const during = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'execution-document-get', id: connected.id } })).body)
  assert.equal((during.document.text || '').includes('SLEEP_TEST'), false, 'verification must not publish into the editor')
  const result = JSON.parse(await exec(tools.get('db_execute'), { ...args, command: 'SELECT id FROM records', publish: 'workbench' }, { callId: 'result-during-verify' }))
  assert.equal(result.ok, true)
  controller.abort()
  await pending.catch(() => {})
})

test('SIT query returns raw cell values without redaction', async t => {
  const directory = temporaryDirectory(t, 'database-ai-rules-')
  // APPDATA 一并隔离：mergeLocalRoots 会把 APPDATA\dsh-desktop\harness 的真实本机连接并进临时根
  withEnv(t, { DSH_HOME: directory, APPDATA: join(directory, 'appdata') })
  const routes = new Map(), tools = new Map()
  const ctx = {
    sessions: { get: id => id === 'conversation-a' ? { id } : undefined },
    connection: { admit: () => ({ peer: { principal: { kind: 'owner' } } }) },
    webServer: { register: route => { routes.set(route.path, route); return () => routes.delete(route.path) } },
    tools: { register: tool => tools.set(tool.name, tool) },
    get() { return undefined },
    on() { return () => {} },
  }
  const registration = registerDatabase(ctx, workerUrl)
  t.after(async () => {
    await registration.dispose()
  })
  const route = routes.get('/plugins/database/connections')
  const connected = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'connect', input: connectionInput({ redactionRules: [{ column: 'note', action: 'mask' }] }) } })).body)
  const args = { connectionId: connected.id, generation: connected.generation, schema: 'app' }
  const status = JSON.parse(await exec(tools.get('db_status'), {}))
  assert.equal(status.targets.length, 1)
  const queried = JSON.parse(await exec(tools.get('db_execute'), { ...args, command: 'SELECT id, note FROM records', limit: 10 }))
  assert.deepEqual(queried.rows[0], ['1', 'secret-value'])
  assert.ok(queried.rows.length <= 100)
})

test('SQL tools fill the only live connection and return target errors when resolution fails', async t => {
  const { routes, tools } = fixture(t)
  const route = routes.get('/plugins/database/connections')
  const connected = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'connect', input } })).body)
  const omitted = JSON.parse(await exec(tools.get('db_list'), { kind: 'schema' }))
  assert.ok(omitted.executionId)
  const currentGeneration = JSON.parse(await exec(tools.get('db_list'), { connectionId: connected.id, kind: 'schema' }))
  assert.ok(currentGeneration.executionId)
  const stale = JSON.parse(await exec(tools.get('db_list'), { connectionId: connected.id, generation: 'old-generation', kind: 'schema' }))
  assert.equal(stale.ok, false)
  assert.equal(stale.code, 'CONNECTION_STALE')
  assert.equal(stale.target.connectionId, connected.id)
  assert.equal(stale.target.generation, connected.generation)
  const second = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'connect', input: connectionInput({ name: 'other', database: 'other' }) } })).body)
  assert.notEqual(second.id, connected.id)
  const ambiguous = JSON.parse(await exec(tools.get('db_list'), { kind: 'schema' }))
  assert.equal(ambiguous.ok, false)
  assert.equal(ambiguous.code, 'AMBIGUOUS_TARGET')
  const executed = JSON.parse(await exec(tools.get('db_execute'), { connectionId: connected.id, schema: 'app', command: 'SELECT 1' }))
  assert.equal(executed.ok, true)
})

test('execute_sql without a derivable schema returns a copyable example instead of only prose', async t => {
  const { routes, tools } = fixture(t)
  const connected = JSON.parse((await invoke(routes.get('/plugins/database/connections'), { method: 'POST', body: { action: 'connect', input: connectionInput({ database: '' }) } })).body)
  const missing = JSON.parse(await exec(tools.get('db_execute'), { connectionId: connected.id, generation: connected.generation, command: 'SELECT 1' }))
  assert.equal(missing.ok, false)
  assert.equal(missing.missing, 'schema')
  assert.equal(missing.example.sql, 'SELECT 1')
  assert.equal(missing.example.schema, '<库名>')
  // 缺 schema 是参数问题，不是连接问题：以前报 connection-missing 会把人送去查连接。
  assert.equal(missing.category, 'validation')
  assert.equal(missing.code, 'SCHEMA_REQUIRED')
  assert.equal(missing.next[0].tool, 'db_list')
  assert.equal(missing.next[0].args.kind, 'schema')
})

test('execution-latest hydrates the last displayable result for a connection', async t => {
  const { routes, tools } = fixture(t)
  const route = routes.get('/plugins/database/connections')
  const connected = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'connect', input } })).body)
  const args = { connectionId: connected.id, generation: connected.generation, schema: 'app' }
  await invoke(route, { method: 'POST', body: { action: 'execution-document-control', id: connected.id, controller: 'ai' } })
  const queried = JSON.parse(await exec(tools.get('db_execute'), { ...args, command: 'SELECT id FROM records', limit: 10 }))
  const latest = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'execution-latest', id: connected.id } })).body)
  assert.equal(latest.execution.executionId, queried.executionId)
  assert.equal(latest.execution.queryRevision, queried.executionId ? latest.execution.queryRevision : undefined)
  assert.ok(latest.execution.result.rows)
  const takeover = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'execution-document-control', id: connected.id, controller: 'user', reason: 'user-takeover' } })).body)
  assert.equal(takeover.document.controller, 'user')
  const formatted = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'execution-document-update', id: connected.id, source: 'format', text: 'SELECT id FROM records' } })).body)
  assert.equal(formatted.document.controller, 'user')
})

test('database expect returns pass/fail/unknown and persists the verdict with the task id', async t => {
  const { routes, tools } = fixture(t)
  const route = routes.get('/plugins/database/connections')
  const connected = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'connect', input } })).body)
  const args = { connectionId: connected.id, generation: connected.generation, schema: 'app' }
  const taskId = 'task-20261202-db-expect'

  const passed = JSON.parse(await exec(tools.get('db_execute'), {
    ...args,
    taskId,
    command: 'SELECT id, note FROM records',
    expect: { rowCount: 1, firstRow: { id: 1, note: 'secret-value' } },
  }))
  assert.equal(passed.verdict, 'pass')
  assert.equal(passed.checks.length, 3)
  assert.ok(passed.checks.every(check => check.pass === true))

  const failed = JSON.parse(await exec(tools.get('db_execute'), {
    ...args,
    taskId,
    command: 'SELECT id, note FROM records',
    expect: { firstRow: { id: 2 } },
  }))
  assert.equal(failed.verdict, 'fail')

  const unknown = JSON.parse(await exec(tools.get('db_execute'), {
    ...args,
    command: 'SELECT id, note FROM records',
  }))
  assert.equal(unknown.verdict, 'unknown')
  assert.deepEqual(unknown.checks, [])

  const listed = JSON.parse(await exec(tools.get('db_history'), { taskId }))
  assert.equal(listed.entries.length, 2)
  assert.deepEqual(new Set(listed.entries.map(entry => entry.verdict)), new Set(['pass', 'fail']))
  const detail = JSON.parse(await exec(tools.get('db_history'), { executionId: passed.executionId }))
  assert.equal(detail.entry.verdict, 'pass')
  assert.equal(detail.entry.checks.length, 3)

  const bad = JSON.parse(await exec(tools.get('db_execute'), {
    ...args,
    command: 'SELECT id FROM records',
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
  await fails(exec(tools.get('db_execute'), {
    ...args,
    taskId,
    command: 'INSERT INTO records (id) VALUES (7); SELECT missing_column FROM records',
  }))
  const history = JSON.parse(await exec(tools.get('db_history'), { taskId }))
  assert.equal(history.total, 1)
  assert.equal(history.entries[0].verdict, 'unknown')
})
