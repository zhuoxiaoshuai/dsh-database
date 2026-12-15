import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { pathToFileURL } from 'node:url'
import { registerDatabase, tryRegisterDatabase, WindowTokenStore } from '../src/host/register.ts'
import { connectionApi } from '../src/host/connection-api.ts'
import { connectionInput, temporaryDirectory } from './helpers.mjs'

const workerUrl = pathToFileURL(join(process.cwd(), 'test/fixtures/database-worker.mjs'))

function fixture(t, admission = { peer: { principal: { kind: 'owner' } } }) {
  const oldHome = process.env.DSH_HOME
  const oldAppdata = process.env.APPDATA
  const directory = temporaryDirectory(t, 'database-host-')
  // APPDATA 一并隔离：mergeLocalRoots 会把 APPDATA\dsh-desktop\harness 的真实本机连接并进临时根
  process.env.DSH_HOME = directory
  process.env.APPDATA = join(directory, 'appdata')
  const routes = new Map(), tools = new Map(), listeners = new Map(), admissions = []
  const ctx = {
    sessions: { get: id => id === 'conversation-a' ? { id } : undefined },
    // 官方 PeerAdmission；只有系统浏览器匿名路由在 handler 内调用 admit。
    connection: { admit: request => { admissions.push(request); return admission } },
    // cordis 的无 inject 校验取值口：宿主代码统一用 ctx.get('connection')。
    get(name) { return ctx[name] },
    webServer: { register: route => { routes.set(route.path, route); return () => routes.delete(route.path) } },
    tools: { register: tool => tools.set(tool.name, tool) },
    on(name, listener) { listeners.set(name, listener); return () => listeners.delete(name) },
  }
  const registration = registerDatabase(ctx, workerUrl)
  t.after(async () => {
    await registration.dispose()
    if (oldHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = oldHome
    if (oldAppdata === undefined) delete process.env.APPDATA
    else process.env.APPDATA = oldAppdata
  })
  return { routes, tools, listeners, admissions, registration }
}

function invoke(route, { method = 'GET', owner = 'conversation-a', url, headers, body, peer } = {}) {
  const payload = body ? Buffer.from(JSON.stringify(body)) : undefined
  return new Promise(resolve => {
    const response = {
      status: 200, headers: {}, body: '', destroyed: false, writableEnded: false,
      setHeader(name, value) { this.headers[name] = value },
      writeHead(status, headers = {}) { this.status = status; Object.assign(this.headers, headers) },
      end(text = '') { this.body += String(text); this.writableEnded = true; resolve(this) },
      once() {}, off() {},
    }
    const request = {
      method,
      url: url ?? `/plugins/database/connections?conversationId=${owner}`,
      headers: headers ?? (body ? { 'content-type': 'application/json' } : {}),
      socket: { destroyed: false },
      async *[Symbol.asyncIterator]() { if (payload) yield payload },
    }
    route.handler(request, response, peer)
  })
}

const connectInput = connectionInput()

test('same-origin API relies on required Host admission and does not re-authenticate or accept window tokens', async t => {
  const { routes, admissions } = fixture(t, { rejection: 401 })
  const route = routes.get('/plugins/database/connections')
  assert.equal(route.auth, undefined)
  const response = await invoke(route, { url: '/plugins/database/connections?db_window=not-a-host-peer', peer: { principal: { kind: 'owner' } } })
  assert.equal(response.status, 200)
  assert.equal(admissions.length, 0)
})

test('required connection handler receives the authenticated Peer from WebServer', async t => {
  const { routes } = fixture(t)
  const route = routes.get('/plugins/database/connections')
  const original = route.handler
  const peer = { principal: { kind: 'owner' } }
  let received
  route.handler = (req, res, admittedPeer) => { received = admittedPeer; original(req, res, admittedPeer) }
  assert.equal((await invoke(route, { peer })).status, 200)
  assert.equal(received, peer)
})

test('only genuine system-browser routes declare anonymous auth; host routes stay required', t => {
  const { routes } = fixture(t)
  for (const path of ['/plugins/database/window/connections', '/plugins/database/window', '/plugins/database/window/preview.js', '/plugins/database/window/preview.css', '/plugins/database/window/return']) {
    assert.equal(routes.get(path)?.auth, 'anonymous', path)
  }
  for (const path of ['/plugins/database/connections', '/plugins/database/window-return', '/plugins/database/window-open', '/plugins/database/status']) {
    assert.equal(routes.get(path)?.auth, undefined, path)
  }
})

test('anonymous window admission rejection propagates as-is', async t => {
  const { routes, admissions } = fixture(t, { rejection: 403 })
  const response = await invoke(routes.get('/plugins/database/window/connections'))
  assert.equal(response.status, 403)
  assert.equal(admissions.length, 1)
  assert.equal(admissions[0].method, 'GET')
  assert.match(admissions[0].url, /^http:\/\/x\//)
})

test('delegated window token issued by window-open grants anonymous routes end to end', async t => {
  // admit 拒（无 DSH cookie 凭据）→ windowAuth 落到委托 token 分支 → 真签发 token 放行
  const { routes } = fixture(t, { rejection: 401 })
  const peer = { id: 'peer-a', principal: { kind: 'owner' } }
  const open = await invoke(routes.get('/plugins/database/window-open'), {
    method: 'POST',
    url: '/plugins/database/window-open?urlOnly=1&conversationId=conversation-a',
    headers: { host: '127.0.0.1:3080' }, peer,
  })
  assert.equal(open.status, 200)
  const { url } = JSON.parse(open.body)
  const token = new URL(url).searchParams.get('db_window')
  assert.ok(token)
  const granted = await invoke(routes.get('/plugins/database/window/connections'), {
    url: `/plugins/database/window/connections?conversationId=conversation-a&db_window=${token}`,
  })
  assert.equal(granted.status, 200)
  assert.deepEqual(JSON.parse(granted.body).connections, [])
  const session = /(?:^|;\s*)db_window=([^;]+)/.exec(granted.headers['Set-Cookie'] || '')?.[1]
  assert.ok(session)
  assert.notEqual(session, token)
  const replay = await invoke(routes.get('/plugins/database/window/connections'), {
    url: `/plugins/database/window/connections?conversationId=conversation-a&db_window=${token}`,
  })
  assert.equal(replay.status, 401)
  const returned = await invoke(routes.get('/plugins/database/window/return'), {
    method: 'POST', url: '/plugins/database/window/return?conversationId=conversation-a',
    headers: { cookie: `db_window=${session}` },
  })
  assert.equal(returned.status, 204)
  const restored = await invoke(routes.get('/plugins/database/window-return'), { peer })
  assert.equal(restored.status, 200)
  assert.deepEqual(JSON.parse(restored.body), { conversationId: 'conversation-a' })
})

test('window token issuance has a hard cap and returns a client error at overflow', async t => {
  const { routes } = fixture(t)
  const route = routes.get('/plugins/database/window-open')
  const peer = { id: 'peer-a', principal: { kind: 'owner' } }
  for (let index = 0; index < 128; index++) {
    const issued = await invoke(route, { method: 'POST', url: '/plugins/database/window-open?urlOnly=1', headers: { host: '127.0.0.1:3080' }, peer })
    assert.equal(issued.status, 200)
  }
  const overflow = await invoke(route, { method: 'POST', url: '/plugins/database/window-open?urlOnly=1', headers: { host: '127.0.0.1:3080' }, peer })
  assert.equal(overflow.status, 429)
  assert.match(JSON.parse(overflow.body).error, /上限/)
})

test('window-open admits the caller through connection.admit when WebServer passes no peer', async t => {
  // dsh 0.2.2-rc.5 的 handler 只有 (req, res)：没有 peer 时不得再无条件 401。
  const { routes, admissions } = fixture(t, { peer: { id: 'peer-admit', principal: { kind: 'owner' } } })
  const open = await invoke(routes.get('/plugins/database/window-open'), {
    method: 'POST',
    url: '/plugins/database/window-open?urlOnly=1&conversationId=conversation-a',
    headers: { host: '127.0.0.1:3080' },
  })
  assert.equal(open.status, 200)
  assert.ok(new URL(JSON.parse(open.body).url).searchParams.get('db_window'))
  assert.equal(admissions.length, 1)
  assert.equal(admissions[0].headers.host, '127.0.0.1:3080')
})

test('window-open rejects with 401 when admit has no peer and WebServer passes no peer', async t => {
  const { routes } = fixture(t, { rejection: 403 })
  const response = await invoke(routes.get('/plugins/database/window-open'), {
    method: 'POST', url: '/plugins/database/window-open?urlOnly=1', headers: { host: '127.0.0.1:3080' },
  })
  assert.equal(response.status, 401)
  assert.match(JSON.parse(response.body).error, /DSH 认证/)
})

test('window session slides on every authenticated request', () => {
  let now = 0
  const store = new WindowTokenStore({ now: () => now, handoffTtlMs: 1000, sessionTtlMs: 1000 })
  const { token } = store.issue('peer-a', 'conversation-a')
  const session = store.consumeHandoff(token)?.sessionToken
  assert.ok(session)
  // 900ms 认证顺延到 1900ms；此后 1500ms 通过证明第一次滑动，2000ms 通过证明第二次滑动。
  now = 900
  assert.equal(store.authenticateSession(session)?.conversationId, 'conversation-a')
  now = 1500
  assert.equal(store.authenticateSession(session)?.conversationId, 'conversation-a')
  now = 2000
  assert.equal(store.authenticateSession(session)?.conversationId, 'conversation-a')
  now = 3100
  assert.equal(store.authenticateSession(session), undefined)
})

test('window return long polling caps waiters and releases them on disconnect', async t => {
  const { routes } = fixture(t)
  const route = routes.get('/plugins/database/window-return')
  const responses = Array.from({ length: 65 }, () => {
    const res = new EventEmitter()
    res.status = 0
    res.destroyed = false
    res.writableEnded = false
    res.writeHead = status => { res.status = status }
    res.end = () => { res.writableEnded = true }
    return res
  })
  for (const response of responses) route.handler({ method: 'GET', url: '/plugins/database/window-return', headers: {} }, response)
  assert.equal(responses.at(-1).status, 503)
  for (const response of responses.slice(0, -1)) { response.destroyed = true; response.emit('close') }
  await new Promise(resolve => setImmediate(resolve))
})

test('database host validates explicit conversation ownership and AI status exposes no business data', async t => {
  const { routes, tools } = fixture(t)
  const route = routes.get('/plugins/database/connections')
  const valid = await invoke(route)
  assert.equal(valid.status, 200)
  const snapshot = JSON.parse(valid.body)
  assert.deepEqual(snapshot.connections, [])
  assert.equal(snapshot.openIds, undefined)
  assert.equal(typeof snapshot.passwordStorage, 'boolean')
  assert.equal(snapshot.passwordStorage, process.platform === 'win32')
  const missing = await invoke(route, { owner: 'missing' })
  assert.equal(missing.status, 404)
  assert.match(JSON.parse(missing.body).error, /对话已失效/)
  // 空 conversationId 仍表示无执行历史归属；显式传入的 id 必须属于活会话。
  const anonymous = await invoke(route, { owner: '' })
  assert.equal(anonymous.status, 200)
  const tooLong = await invoke(route, { owner: 'x'.repeat(161) })
  assert.equal(tooLong.status, 404)
  const status = JSON.parse(await tools.get('database_status').execute({}, { agent: { session: { id: 'conversation-a' } } }))
  assert.equal(status.stage, 'ready')
  // 源码直跑拿不到构建期注入的版本号，回落 'dev'；打包产物才会是真实版本
  assert.equal(status.pluginVersion, 'dev')
  assert.equal(status.templates.published, 0)
  assert.ok(Array.isArray(status.connections))
  assert.equal(status.note, undefined)
  assert.match(status.help, /action=read/)
  assert.equal(JSON.stringify(status).includes('password'), false)
  assert.equal(tools.has('database_list_connections'), false)
  assert.equal(tools.has('database_query_readonly'), false)
  assert.ok(tools.has('database_catalog'))
  assert.ok(tools.has('database_execute_sql'))
  assert.ok(tools.has('database_templates'))
  assert.ok(tools.has('database_import_connections'))
})

test('AI import connections skips duplicates and does not accept passwords', async t => {
  const { routes, tools } = fixture(t)
  const rejected = JSON.parse(await tools.get('database_import_connections').execute({
    connections: [{ name: 'x', dialect: 'mysql', host: 'db.test', port: 3306, username: 'reader', password: 'should-ignore' }],
  }, { agent: { session: { id: 'conversation-a' } } }))
  assert.equal(rejected.ok, false)
  assert.equal(rejected.category, 'validation')
  assert.match(rejected.message, /password/)
  const imported = JSON.parse(await tools.get('database_import_connections').execute({
    connections: [
      { name: 'from-navicat', dialect: 'mysql', host: 'db.test', port: 3306, username: 'reader' },
      { name: 'from-navicat-2', dialect: 'mysql', host: 'db.test', port: 3306, username: 'reader' },
    ],
  }, { agent: { session: { id: 'conversation-a' } } }))
  assert.equal(imported.created.length, 1)
  assert.equal(imported.skipped.length, 1)
  assert.equal(imported.skipped[0].reason, 'duplicate')
  assert.equal(imported.skipped[0].field, 'connection')
  assert.equal(imported.skipped[0].code, 'invalid')
  assert.equal(typeof imported.skipped[0].expected, 'string')
  assert.equal(imported.created[0].hasPassword, false)
  const snapshot = JSON.parse((await invoke(routes.get('/plugins/database/connections'))).body)
  assert.equal(snapshot.connections.length, 1)
  assert.equal(snapshot.connections[0].hasPassword, false)
  assert.equal(snapshot.connections[0].live, false)
  const records = JSON.parse((await invoke(routes.get('/plugins/database/connections'), {
    method: 'POST', body: { action: 'execution-list' },
  })).body).items
  assert.equal(records.length, 1)
  assert.equal(records[0].executionId, imported.executionId)
  assert.equal(records[0].type, 'tool')
  assert.equal(records[0].historyVisible, false)
  assert.equal(records[0].connectionId, undefined)
  assert.equal(records[0].events.some(event => event.kind === 'dispatched'), false)
})

test('AI import always registers connections as unset and refuses a caller-supplied environment', async t => {
  const { tools } = fixture(t)
  const imported = JSON.parse(await tools.get('database_import_connections').execute({
    connections: [{ name: 'kafka-default', dialect: 'kafka', brokers: ['kafka.test:9092'] }],
  }, { agent: { session: { id: 'conversation-a' } } }))
  assert.equal(imported.created[0].environment, 'unset')
  const rejected = JSON.parse(await tools.get('database_import_connections').execute({
    connections: [{ name: 'kafka-uat', dialect: 'kafka', brokers: ['kafka-uat.test:9092'], environment: 'uat' }],
  }, { agent: { session: { id: 'conversation-a' } } }))
  assert.equal(rejected.created.length, 0)
  assert.equal(rejected.errors[0].field, 'environment')
})

test('workbench action persists visibleSchemas across snapshot reload', async t => {
  const { routes } = fixture(t)
  const route = routes.get('/plugins/database/connections')
  const connected = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'connect', input: connectInput } })).body)
  assert.ok(connected.id)
  const saved = JSON.parse((await invoke(route, {
    method: 'POST',
    body: { action: 'workbench', id: connected.id, workbench: { visibleSchemas: ['app', 'hr'] } },
  })).body)
  assert.deepEqual(saved.workbench.visibleSchemas, ['app', 'hr'])
  const snapshot = JSON.parse((await invoke(route)).body)
  assert.deepEqual(snapshot.connections.find(item => item.id === connected.id)?.workbench?.visibleSchemas, ['app', 'hr'])
})

test('workbench schema-only patch does not drop visibleSchemas', async t => {
  const { routes } = fixture(t)
  const route = routes.get('/plugins/database/connections')
  const connected = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'connect', input: connectInput } })).body)
  await invoke(route, { method: 'POST', body: { action: 'workbench', id: connected.id, workbench: { visibleSchemas: ['app', 'hr'] } } })
  const saved = JSON.parse((await invoke(route, {
    method: 'POST',
    body: { action: 'workbench', id: connected.id, workbench: { schema: 'app' } },
  })).body)
  assert.deepEqual(saved.workbench.visibleSchemas, ['app', 'hr'])
  assert.equal(saved.workbench.schema, 'app')
})

test('database API prefers structured connection codes over message inference', async t => {
  const { routes } = fixture(t)
  const route = routes.get('/plugins/database/connections')
  const connected = JSON.parse((await invoke(route, { method: 'POST', body: { action: 'connect', input: connectInput } })).body)
  const response = await invoke(route, {
    method: 'POST',
    body: {
      action: 'manual-query',
      id: connected.id,
      generation: connected.generation,
      input: { schema: 'app', sql: 'SELECT STRUCTURED_BUSY' },
    },
  })
  assert.equal(response.status, 400)
  assert.deepEqual(JSON.parse(response.body), { error: '文案不包含分类关键字', code: 'connection_busy' })
})

test('database registration failure is isolated and still disposable', async () => {
  const registration = tryRegisterDatabase({
    sessions: { get: () => ({}) },
    connection: { admit: () => ({ peer: {} }) },
    webServer: { register() { throw new Error('webServer unavailable') } },
    tools: { register() {} },
    on() { return () => {} },
  }, workerUrl)
  await registration.dispose()
  assert.equal(registration.available, false)
  assert.match(registration.error, /webServer unavailable/)
})

test('storage snapshot and wait expose actual optional status; retry cannot accept executable payload', async t => {
  const { routes } = fixture(t), route = routes.get('/plugins/database/connections')
  const snapshot = JSON.parse((await invoke(route)).body)
  assert.deepEqual(snapshot.storage.workspace, { degraded: false })
  assert.equal(typeof snapshot.storage.executionHistory.degraded, 'boolean')
  const rejected = await invoke(route, { method: 'POST', body: { action: 'execution-persistence-retry', records: [] } })
  assert.equal(rejected.status, 400)
  const retry = await invoke(route, { method: 'POST', body: { action: 'execution-persistence-retry' } })
  assert.equal(retry.status, 200); assert.equal(JSON.parse(retry.body).saved, true)
  const wait = await invoke(route, { method: 'POST', body: { action: 'execution-wait', revision: -1 } })
  assert.equal(JSON.parse(wait.body).storage.executionHistory.degraded, false)
})

test('shared filter command advances revision; mixed legacy patch rejects before either domain writes', async t => {
  const {routes}=fixture(t), route=routes.get('/plugins/database/connections')
  const connected=JSON.parse((await invoke(route,{method:'POST',body:{action:'connect',input:connectInput}})).body)
  const before=JSON.parse((await invoke(route)).body)
  const saved=await invoke(route,{method:'POST',body:{action:'connection-visible-schemas',id:connected.id,visibleSchemas:['app']}})
  assert.equal(saved.status,200)
  const receipt=JSON.parse(saved.body)
  assert.deepEqual(Object.keys(receipt).sort(), ['connection','revision','structureRevision','workbench'])
  assert.equal(receipt.connection.id,connected.id)
  assert.equal('connections' in receipt || 'folders' in receipt,false)
  assert.equal(receipt.structureRevision,before.structureRevision)
  const filtered=JSON.parse((await invoke(route)).body)
  assert.ok(filtered.revision>before.revision)
  assert.equal(filtered.structureRevision,before.structureRevision)
  const rejected=await invoke(route,{method:'POST',body:{action:'workbench',id:connected.id,workbench:{visibleSchemas:['ghost'],schema:'other'}}})
  assert.equal(rejected.status,400)
  assert.match(JSON.parse(rejected.body).error,/分别/)
  const after=JSON.parse((await invoke(route)).body)
  assert.equal(after.revision,filtered.revision)
  assert.deepEqual(after.connections[0].workbench,filtered.connections[0].workbench)
  await invoke(route,{method:'POST',body:{action:'connection-visible-schemas',id:connected.id,visibleSchemas:[]}})
  assert.equal(JSON.parse((await invoke(route)).body).connections[0].workbench?.visibleSchemas,undefined)
})

test('single connection APIs return scoped receipts for state, rename, recovery, disconnect, cancel and remove', async t => {
  const {routes} = fixture(t), route = routes.get('/plugins/database/connections')
  const post = body => invoke(route,{method:'POST',body})
  const a = JSON.parse((await post({action:'connect',input:connectInput})).body)
  const b = JSON.parse((await post({action:'connect',input:{...connectInput,name:'other'}})).body)
  const before = JSON.parse((await invoke(route)).body)
  const unrelated = before.connections.find(row=>row.id===b.id)
  const state = JSON.parse((await post({action:'connection-state',id:a.id})).body)
  assert.deepEqual(Object.keys(state).sort(), ['connection','revision','structureRevision'])
  assert.equal(state.connection.id,a.id)
  assert.equal('connections' in state || 'folders' in state,false)

  const renamed = await post({action:'connection-start',id:a.id,operationId:'rename-a',wait:3000,input:{...connectInput,name:'renamed'}})
  assert.equal(renamed.status,202)
  const renameReceipt = JSON.parse(renamed.body)
  assert.equal(renameReceipt.connection.name,'renamed')
  assert.equal(renameReceipt.structureRevision,before.structureRevision)
  assert.ok(renameReceipt.revision>=before.revision)
  assert.deepEqual(JSON.parse((await invoke(route)).body).connections.find(row=>row.id===b.id),unrelated)

  for (const [action,flag] of [['connection-stop-recovery','paused'],['connection-resume-recovery','paused']]) {
    const response = await post({action,id:a.id})
    assert.equal(response.status,200)
    const receipt = JSON.parse(response.body)
    assert.deepEqual(Object.keys(receipt).sort(), ['connection','revision','structureRevision',flag].sort())
    assert.equal(receipt.connection.id,a.id)
    assert.equal(receipt.structureRevision,before.structureRevision)
  }

  const disconnected = JSON.parse((await post({action:'disconnect',id:a.id})).body)
  assert.deepEqual(Object.keys(disconnected).sort(), ['connection','disconnected','revision','structureRevision'])
  assert.equal(disconnected.connection.live,false)
  assert.equal(disconnected.structureRevision,before.structureRevision)
  assert.deepEqual(JSON.parse((await invoke(route)).body).connections.find(row=>row.id===b.id),unrelated)

  const pending = await post({action:'connection-start',operationId:'cancel-me',wait:0,input:{...connectInput,name:'cancel-me'}})
  assert.equal(pending.status,202)
  const cancelled = JSON.parse((await post({action:'connection-cancel',id:JSON.parse(pending.body).connectionId,operationId:'cancel-me'})).body)
  assert.deepEqual(Object.keys(cancelled).sort(), ['cancelled','connection','revision','structureRevision'])
  assert.equal(cancelled.connection.id,JSON.parse(pending.body).connectionId)

  const removed = JSON.parse((await post({action:'remove',id:b.id})).body)
  assert.deepEqual(Object.keys(removed).sort(), ['removed','revision','structureRevision'])
  assert.equal(removed.connection,undefined)
  assert.ok(removed.structureRevision>before.structureRevision)
  assert.equal(JSON.parse((await invoke(route)).body).connections.some(row=>row.id===b.id),false)
})

test('cancelled reads close the response without a 400 when the client switches objects', async () => {
  let destroyed = false, ended = false, status = 0
  const response = {
    destroyed: false, writableEnded: false,
    writeHead(value) { status = value },
    end() { ended = true },
    once() {}, off() {}, destroy() { destroyed = true },
  }
  const request = {
    method: 'POST',
    url: '/plugins/database/connections?conversationId=conversation-a',
    headers: { 'content-type': 'application/json' },
    async *[Symbol.asyncIterator]() {
      yield Buffer.from(JSON.stringify({ action: 'catalog', id: 'kafka-a', input: {} }))
    },
  }
  const service = { request: async () => { throw new Error('Kafka 读取已取消。') } }
  await connectionApi(service, {}, 'conversation-a', request, response)
  assert.equal(status, 0)
  assert.equal(ended, false)
  assert.equal(destroyed, true)
})

test('database workset tools are taken from the database registration', t => {
  const { tools, registration } = fixture(t)
  assert.ok(registration.worksetTools.includes('database_execute_sql'))
  assert.ok(!registration.worksetTools.includes('database_status'))
  assert.deepEqual(registration.worksetTools, [...tools.values()]
    .filter(tool => Object.hasOwn(tool.parameters.properties ?? {}, 'connectionId'))
    .map(tool => tool.name))
})
