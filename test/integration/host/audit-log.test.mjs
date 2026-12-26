import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAuditLog } from '../../../src/host/audit-log.ts'
import { ConnectionService, validateConnection, connectionFingerprint } from '../../../src/host/connection-service.ts'
import { SavedDatabaseConnections, publicConnection } from '../../../src/host/saved-connections.ts'
import { createConnectionWorkspaceBridge } from '../../../src/client/workspace/connection-workspace-bridge.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
import { connectionInput } from '../../support/connection.mjs'
import { memoryPasswordProtector } from '../../support/memory-password-protector.ts'
import { EventEmitter } from 'node:events'
import { mkdtempSync, existsSync, mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { normalizeLegacyStoredSettings } from '../../../src/host/data-sources/stored-config.ts'
import { hostPortConnectionInput } from '../../../src/client/workspace/connection/connection-form-host-port-input.ts'
import { ConversationWorkbenchStore } from '../../../src/host/conversation-workbench-store.ts'

// ---- audit-log.test.mjs ----
{
/** 固定时间源，避免测试依赖真实时钟。 */
const FIXED_NOW = () => new Date('2026-12-10T00:00:00.000Z')

/** 每个用例独立的临时目录，结束后递归清理。 */
async function tempDirectory(t) {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-audit-log-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  return directory
}

/** 最小合法事件；用 overrides 覆盖单个字段。 */
function event(overrides = {}) {
  return {
    kind: 'write-allowed',
    source: 'sql',
    action: 'UPDATE app.users',
    outcome: 'allowed',
    ...overrides,
  }
}

function lines(text) {
  return text.split('\n').filter(line => line.length > 0)
}

test('should append events in call order when appending three times', async t => {
  const directory = await tempDirectory(t)
  const log = createAuditLog({ directory, now: FIXED_NOW })

  for (const action of ['first', 'second', 'third']) {
    assert.equal(await log.append(event({ action })), true)
  }

  const records = lines(await readFile(join(directory, 'audit.jsonl'), 'utf8'))
    .map(line => JSON.parse(line))
  assert.deepEqual(records.map(record => record.action), ['first', 'second', 'third'])
  // 每条记录都必须固定落 actor，本轮只有 AI 通道。
  assert.deepEqual(records.map(record => record.actor), ['ai', 'ai', 'ai'])
  assert.deepEqual(records.map(record => record.at), [
    '2026-12-10T00:00:00.000Z',
    '2026-12-10T00:00:00.000Z',
    '2026-12-10T00:00:00.000Z',
  ])
})

test('should keep whole lines when twenty appends run concurrently', async t => {
  const directory = await tempDirectory(t)
  const log = createAuditLog({ directory, now: FIXED_NOW })
  const actions = Array.from({ length: 20 }, (_, index) => `concurrent-${index}`)

  const results = await Promise.all(actions.map(action => log.append(event({ action }))))

  assert.deepEqual(results, new Array(20).fill(true))
  const records = lines(await readFile(join(directory, 'audit.jsonl'), 'utf8'))
    .map(line => JSON.parse(line))
  assert.equal(records.length, 20)
  assert.deepEqual(records.map(record => record.action), actions)
})

test('should omit undefined fields and unknown keys when optional values are absent', async t => {
  const directory = await tempDirectory(t)
  const log = createAuditLog({ directory, now: FIXED_NOW })

  // sql/parameters 是白名单外的字段，必须被丢弃；同时验证 undefined 不会写为 null。
  assert.equal(await log.append({
    ...event(),
    sql: 'SELECT secret FROM users',
    parameters: ['secret'],
  }), true)

  const record = JSON.parse(lines(await readFile(join(directory, 'audit.jsonl'), 'utf8'))[0])
  // actor 是必落字段，即使调用方没传也要出现。
  assert.deepEqual(Object.keys(record).sort(), ['action', 'actor', 'at', 'kind', 'outcome', 'source'])
  assert.equal(record.actor, 'ai')
  assert.equal(JSON.stringify(record).includes('secret'), false)
  assert.equal(JSON.stringify(record).includes('null'), false)
})

test('should force actor to ai when the caller omits or forges it', async t => {
  const directory = await tempDirectory(t)
  const log = createAuditLog({ directory, now: FIXED_NOW })

  // 省略 actor：落盘仍固定为 'ai'。
  assert.equal(await log.append(event({ action: 'omitted' })), true)
  // 运行时伪造缺失（null）：兜底同样落 'ai'；类型层面只接受 'ai'，其他值不可达。
  assert.equal(await log.append(event({ action: 'forged', actor: null })), true)

  const records = lines(await readFile(join(directory, 'audit.jsonl'), 'utf8'))
    .map(line => JSON.parse(line))
  assert.deepEqual(records.map(record => record.action), ['omitted', 'forged'])
  assert.deepEqual(records.map(record => record.actor), ['ai', 'ai'])
})

test('should rotate into audit.1 when the current file reaches maxBytes', async t => {
  const directory = await tempDirectory(t)
  const log = createAuditLog({ directory, maxBytes: 100, now: FIXED_NOW })

  assert.equal(await log.append(event({ action: 'rotate-first' })), true)
  assert.equal(await log.append(event({ action: 'rotate-second' })), true)

  const current = lines(await readFile(join(directory, 'audit.jsonl'), 'utf8'))
    .map(line => JSON.parse(line))
  const history = lines(await readFile(join(directory, 'audit.1.jsonl'), 'utf8'))
    .map(line => JSON.parse(line))
  assert.equal(current.length, 1)
  assert.equal(history.length, 1)
  assert.equal(current[0].action, 'rotate-second')
  assert.equal(history[0].action, 'rotate-first')
})

test('should keep at most two history files when keepFiles is 2', async t => {
  const directory = await tempDirectory(t)
  const log = createAuditLog({ directory, maxBytes: 1, keepFiles: 2, now: FIXED_NOW })

  for (let index = 0; index < 6; index += 1) {
    assert.equal(await log.append(event({ action: `retain-${index}` })), true)
  }

  const history = (await readdir(directory)).filter(name => /^audit\.\d+\.jsonl$/.test(name))
  assert.deepEqual(history.sort(), ['audit.1.jsonl', 'audit.2.jsonl'])
  const current = JSON.parse(lines(await readFile(join(directory, 'audit.jsonl'), 'utf8'))[0])
  const oldest = JSON.parse(lines(await readFile(join(directory, 'audit.2.jsonl'), 'utf8'))[0])
  assert.equal(current.action, 'retain-5')
  assert.equal(oldest.action, 'retain-3')
})

test('should return false and report once when the directory is an existing file', async t => {
  const directory = await tempDirectory(t)
  const blocked = join(directory, 'blocked')
  await writeFile(blocked, 'not a directory', 'utf8')
  const errors = []
  const log = createAuditLog({
    directory: blocked,
    now: FIXED_NOW,
    onError: message => errors.push(message),
  })

  assert.equal(await log.append(event()), false)
  assert.equal(await log.append(event()), false)
  assert.equal(errors.length, 1)

  // 修复目录后仍要继续尝试，不能因为曾经失败就永久熔断。
  await rm(blocked, { force: true })
  await mkdir(blocked, { recursive: true })
  assert.equal(await log.append(event({ action: 'recovered' })), true)
  const record = JSON.parse(lines(await readFile(join(blocked, 'audit.jsonl'), 'utf8'))[0])
  assert.equal(record.action, 'recovered')
  assert.equal(errors.length, 1)
})

test('should keep both writers when two instances append to the same directory', async t => {
  const directory = await tempDirectory(t)
  const first = createAuditLog({ directory, now: FIXED_NOW })
  const second = createAuditLog({ directory, now: FIXED_NOW })

  assert.equal(await first.append(event({ action: 'from-first' })), true)
  assert.equal(await second.append(event({ action: 'from-second' })), true)

  const records = lines(await readFile(join(directory, 'audit.jsonl'), 'utf8'))
    .map(line => JSON.parse(line))
  assert.deepEqual(records.map(record => record.action), ['from-first', 'from-second'])
})
}

// ---- connection-operation-isolation.test.mjs ----
{
const other = { ...connectionInput({name:'B'}), id: undefined }

async function fixture(t) {
  const {directory, cleanup} = temporaryDirectory('connection-operation-isolation-')
  t.after(cleanup)
  new SavedDatabaseConnections(directory).save({connections:[
    {id:'a',settings:{...connectionInput({name:'A'}),password:''}},
    {id:'b',settings:{...other,password:''}},
  ]})
  const service = new ConnectionService(() => true, directory, undefined, memoryPasswordProtector)
  t.after(() => service.dispose())
  const [a,b] = service.list()
  service.organizeWorkspace({folders:[{id:'f1',name:'F1'},{id:'f2',name:'F2'}],connections:[{id:'a',folderId:'f1'},{id:'b',folderId:'f2'}]})
  return {service, a, b}
}

test('single connection move changes only that row and rejects stale full-tree payloads', async t => {
  const {service, a, b} = await fixture(t)
  const before = service.snapshot()
  const moved = service.moveConnection({id:a.id, revision:before.structureRevision, beforeId:null, folderId:'f2'})
  const after = service.snapshot()
  assert.deepEqual(after.connections.map(row => row.id), ['b','a'])
  assert.deepEqual(after.folders, before.folders)
  assert.deepEqual(after.connections.find(row => row.id === b.id), before.connections.find(row => row.id === b.id))
  assert.deepEqual(Object.keys(moved).sort(), ['connection','revision','structureRevision'])
  assert.equal(moved.connection.id, a.id)
  assert.equal(moved.connection.folderId, 'f2')
  assert.equal(moved.revision, after.revision)
  assert.equal(moved.structureRevision, after.structureRevision)
  assert.throws(() => service.moveConnection({id:a.id, revision:before.structureRevision, beforeId:b.id, folderId:'f1'}), /已变化|修订/)
  assert.throws(() => service.moveConnection({id:a.id, revision:after.structureRevision, beforeId:a.id, folderId:'f1'}), /自身|锚点/)
  assert.throws(() => service.moveConnection({id:a.id, revision:after.structureRevision, beforeId:null, folderId:'f2', connections:[{id:'b'}]}), /单连接|多余/)
})

test('single connection lifecycle receipts expose only the target row and monotonic revision', async t => {
  const {service, a, b} = await fixture(t)
  const before = service.snapshot()
  await service.stopRecovery(a.id)
  const paused = service.state(a.id)
  assert.deepEqual(Object.keys(paused).sort(), ['connection','revision','structureRevision'])
  assert.equal(paused.connection.id, a.id)
  assert.equal(paused.connection.recoveryPaused, true)
  assert.ok(paused.revision > before.revision)
  assert.equal(paused.structureRevision, before.structureRevision)
  assert.deepEqual(service.snapshot().connections.find(row => row.id === b.id), before.connections.find(row => row.id === b.id))
  service.resumeRecovery(a.id)
  const resumed = service.state(a.id)
  assert.ok(resumed.revision > paused.revision)
  assert.equal(resumed.structureRevision, paused.structureRevision)
  assert.equal(resumed.connection.recoveryPaused, false)
})

test('another connection lifecycle change cannot stale a single node move', async t => {
  const {service, a, b} = await fixture(t)
  const before = service.snapshot()
  await service.stopRecovery(b.id)
  assert.ok(service.snapshot().revision > before.revision)
  assert.equal(service.snapshot().structureRevision, before.structureRevision)
  const moved = service.moveConnection({id:a.id,revision:before.structureRevision,beforeId:null,folderId:'f2'})
  assert.equal(moved.connection.folderId,'f2')
  assert.equal(service.list().find(row=>row.id===b.id).recoveryPaused,true)
})

test('single connection state projects one row without building the whole snapshot', async t => {
  const {service, a} = await fixture(t)
  service.snapshot = () => { throw new Error('full snapshot is forbidden for scoped state') }
  const state = service.state(a.id)
  assert.equal(state.connection.id,a.id)
  assert.equal(typeof state.revision,'number')
  assert.equal(typeof state.structureRevision,'number')
  assert.deepEqual(service.state('missing'),{revision:state.revision,structureRevision:state.structureRevision})
})

test('single connection move validates folder and anchor before writing', async t => {
  const {service, a, b} = await fixture(t)
  const revision = service.snapshot().structureRevision
  assert.throws(() => service.moveConnection({id:a.id,revision,beforeId:null,folderId:'missing'}), /文件夹/)
  assert.throws(() => service.moveConnection({id:a.id,revision,beforeId:'missing',folderId:'f1'}), /锚点|连接/)
  assert.equal(service.snapshot().structureRevision, revision)
  assert.deepEqual(service.snapshot().connections.map(row => [row.id,row.folderId]), [['a','f1'],['b','f2']])
})

test('right workspace bridge omits management and forces the owning connection', async () => {
  const calls = []
  const full = {
    mode:'host', connections:[], tables:()=>[],
    organizeWorkspace:async()=>{throw new Error('forbidden')},
    removeConnection:async()=>{throw new Error('forbidden')},
    execute:async(row,text)=>{calls.push(['execute',row.id,text]);return {columns:[]}},
    catalog:async(row,input)=>{calls.push(['catalog',row.id,input.kind]);return {}},
    templates:async(action,body)=>{calls.push(['templates',action,body.connectionId,body.generation]);return {}},
    sourceRequest:async(row,action,input)=>{calls.push(['sourceRequest',row.id,action,input]);return {}},
    redis:async(row,action,input)=>{calls.push(['redis',row.id,action,input]);return {}},
    executions:async(action,body)=>{
      calls.push(['executions',action,body.id,body.connectionId])
      if (action === 'execution-get' || action === 'execution-cancel') return {connectionId:body.executionId === 'owned' ? 'a' : 'b'}
      if (action === 'execution-wait' || action === 'execution-list') return {revision:4,items:[{connectionId:'a',executionId:'owned'},{connectionId:'b',executionId:'foreign'}],events:[{connectionId:'a',type:'EXECUTION_FINISHED'},{connectionId:'b',type:'EXECUTION_FINISHED'}]}
      return {}
    },
  }
  const scoped = createConnectionWorkspaceBridge(full, {id:'a',generation:'ga',name:'A'})
  for (const key of ['organizeWorkspace','removeConnection','disconnectConnection','updateConnection','activate','importConnections','listWorkspace','connections']) assert.equal(key in scoped, false, key)
  await scoped.execute({id:'b'}, 'SELECT 1', new AbortController().signal)
  await scoped.catalog({id:'b'}, {kind:'schemas'})
  await scoped.templates('template-get', {connectionId:'b',generation:'gb',id:'t1'})
  await scoped.executions('execution-document-run', {id:'b',connectionId:'b',generation:'gb'})
  await scoped.executions('execution-latest', {id:'b'})
  await assert.rejects(scoped.executions('execution-get', {executionId:'foreign'}), /不属于当前连接/)
  await assert.rejects(scoped.executions('execution-cancel', {executionId:'foreign'}), /不属于当前连接/)
  await scoped.executions('execution-cancel', {executionId:'owned'})
  const page = await scoped.executions('execution-wait', {revision:1,connectionId:'b'})
  assert.deepEqual(page.items.map(item => item.executionId), ['owned'])
  assert.deepEqual(page.events.map(event => event.connectionId), ['a'])
  await scoped.sourceRequest({id:'b'}, 'catalog', {kind:'schemas'})
  await scoped.redis({id:'b'}, 'redis-key', {key:'k'})
  await assert.rejects(scoped.sourceRequest({id:'b'}, 'remove', {}), /不支持/)
  await assert.rejects(scoped.redis({id:'b'}, 'update', {}), /不支持/)
  await assert.rejects(scoped.templates('remove', {connectionId:'b'}), /不支持/)
  await assert.rejects(scoped.executions('execution-persistence-retry', {}), /不支持/)
  assert.deepEqual(calls, [
    ['execute','a','SELECT 1'],['catalog','a','schemas'],['templates','knowledge-template-get','a','ga'],
    ['executions','execution-document-run','a','a'],['executions','execution-latest','a','a'],
    ['executions','execution-get','a','a'],['executions','execution-cancel','a','a'],
    ['executions','execution-cancel','a','a'],['executions','execution-wait',undefined,'a'],
    ['sourceRequest','a','catalog',{kind:'schemas'}],['redis','a','redis-key',{key:'k'}],
  ])
})

test('an offline owner cannot inherit a foreign generation through generic transports', async () => {
  const calls = []
  const full = {
    mode:'host', connections:[], tables:()=>[],
    templates:async(action,body)=>{calls.push(['templates',body]);return {}},
    executions:async(action,body)=>{calls.push(['executions',body]);return {}},
  }
  const scoped = createConnectionWorkspaceBridge(full, {id:'a',generation:undefined})
  await scoped.templates('knowledge-get', {connectionId:'b',generation:'gb'})
  await scoped.executions('execution-document-get', {id:'b',connectionId:'b',generation:'gb'})
  assert.equal(calls[0][1].connectionId,'a')
  assert.equal(calls[0][1].generation,undefined)
  assert.equal(calls[1][1].id,'a')
  assert.equal(calls[1][1].connectionId,'a')
  assert.equal(calls[1][1].generation,undefined)
})
}

// ---- connection-protect-lifecycle.test.mjs ----
{
const tick = () => new Promise(resolve => setImmediate(resolve))

function setup(t, protector = memoryPasswordProtector, owners = new Set(['a', 'b'])) {
  const workers = []
  class FixtureWorker extends EventEmitter {
    requests = []; initial; dead = false
    postMessage(message) {
      if (message.cancel) return
      if (message.action === 'shutdown') { queueMicrotask(() => this.emit('message', { requestId: message.requestId, result: { closed: true } })); return }
      if (!message.requestId) { this.initial = structuredClone(message.input); queueMicrotask(() => this.emit('message', { ready: true, result: { version: 'fixture', database: 'app', elapsedMs: 1, resources: [{ id: 'catalog', epoch: 1, state: 'ready' }] } })) }
      else this.requests.push(message)
    }
    async terminate() { if (!this.dead) { this.dead = true; this.emit('exit', 0) } return 0 }
  }
  const service = new ConnectionService(owner => owners.has(owner), temporaryDirectory(t, 'connection-complete-'), undefined, protector, undefined, undefined, () => {
    const worker = new FixtureWorker()
    workers.push(worker)
    return worker
  })
  t.after(() => service.dispose())
  return { service, workers, owners }
}

test('candidate exit while password protection is pending cannot publish an online connection', async t => {
  let release
  const { service, workers } = setup(t, { ...memoryPasswordProtector, protect: async value => { await new Promise(resolve => { release = resolve }); return memoryPasswordProtector.protect(value) } })
  const pending = service.open(connectionInput({ rememberPassword: true }), false)
  const outcome = pending.catch(error => error)
  for (let index = 0; index < 100 && !release; index++) await tick()
  if (!release) throw await outcome
  await workers[0].terminate(); release()
  assert.ok(await outcome instanceof Error)
  assert.equal(service.list().some(row => row.live), false)
})

test('a folder move during password protection is preserved by the pending edit', async t => {
  let release, block = false
  const { service } = setup(t, { ...memoryPasswordProtector, protect: async value => { if (block) await new Promise(resolve => { release = resolve }); return memoryPasswordProtector.protect(value) } })
  const original = await service.open(connectionInput({ rememberPassword: true }), false)
  service.organizeWorkspace({ folders: [{ id: 'f', name: 'Folder' }], connections: [{ id: original.id }] })
  block = true
  const pending = service.update(original.id, connectionInput({ name: 'edited', host: 'other.test', rememberPassword: true }))
  const outcome = pending.catch(error => error)
  for (let index = 0; index < 100 && !release; index++) await tick()
  if (!release) throw await outcome
  const before = service.snapshot()
  service.moveConnection({ id: original.id, revision: before.structureRevision, beforeId: null, folderId: 'f' })
  release()
  const updated = await outcome
  assert.equal(updated.name, 'edited')
  assert.equal(service.list()[0].folderId, 'f')
  assert.equal(service.list()[0].name, 'edited')
})

test('connection snapshots include independent cloned resource states', () => {
  const resources = [{ id: 'catalog', epoch: 2, state: 'degraded', category: 'network' }]
  const result = publicConnection({ id: 'c', settings: connectionInput() }, { id: 'c', live: true, resources, configRevision: 3 })
  assert.deepEqual(result.resources, resources); assert.equal(result.configRevision, 3)
  result.resources[0].state = 'ready'; assert.equal(resources[0].state, 'degraded')
})

test('replacing a saved login preserves folder ownership', async t => {
  const { service } = setup(t)
  const original = await service.open(connectionInput(), false)
  service.organizeWorkspace({ folders: [{ id: 'f', name: 'Folder' }], connections: [{ id: original.id, folderId: 'f' }] })
  await service.update(original.id, connectionInput({ host: 'other.test' }))
  assert.equal(service.list()[0].folderId, 'f')
})

test('same login policy updates stamp current policy and configuration revision on new dispatches', async t => {
  const { service, workers } = setup(t)
  const original = await service.open(connectionInput({ rememberPassword: true }), false)
  const updated = await service.update(original.id, connectionInput({ password: '', useSavedPassword: true, rememberPassword: true, environment: 'uat' }))
  const pending = service.catalog(original.id, original.generation, { kind: 'schemas' })
  await tick()
  const request = workers[0].requests.shift()
  workers[0].emit('message', { requestId: request.requestId, result: { items: [] } })
  await pending
  assert.equal(workers.length, 1); assert.equal(request.policy.environment, 'uat')
  assert.equal(request.policy.configRevision, updated.configRevision)
  assert.ok(updated.configRevision > original.configRevision)
})

test('resource recovery survives removal of the conversation that accepted the login', async t => {
  const { service, workers, owners } = setup(t)
  await service.open(connectionInput({ rememberPassword: true }), false)
  owners.delete('a'); await service.releaseOwner('a')
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 })
  workers[0].emit('message', { resource: { id: 'catalog', epoch: 1, state: 'degraded', category: 'network' } })
  t.mock.timers.tick(service.list()[0].lifecycle.nextRetryAt - Date.now()); await tick()
  const request = workers[0].requests.shift()
  assert.equal(request?.action, 'revive')
  workers[0].emit('message', { requestId: request.requestId, result: { version: 'fixture', database: 'app' } })
  await tick()
})
}

// ---- connection-read-model.test.mjs ----
{
const startWaitInput = { dialect: 'mysql', name: 'bench', host: '127.0.0.1', port: 1, database: 'db', username: 'u', password: 'p', environment: 'dev' }

/** P1 行为锁：连接视图不得再为 lastRun 拉全量执行记录；快照保留 sharedQuery.sql 兼容投影。 */
test('list/state/getSharedQuery never scan the whole execution store', async t => {
  const root = temporaryDirectory(t, 'read-model-')
  let allCount = 0
  const executions = {
    all() { allCount += 1; return [] },
    recordsByConnection() { return new Map() },
    recordsFor() { return [] },
    get() { return undefined },
    dispose() {},
    storageDegraded: false,
  }
  const service = new ConnectionService(() => true, root, undefined, undefined, executions)
  t.after(() => service.dispose())

  const created = service.importConnections([
    connectionInput({ password: '', name: 'a' }),
    connectionInput({ password: '', name: 'b', host: 'b.test' }),
  ]).created
  assert.equal(created.length, 2)

  service.list()
  assert.equal(allCount, 0, 'list() 仍调用 executions.all()')
  service.state(created[0].id)
  assert.equal(allCount, 0, 'state(id) 仍调用 executions.all()')
  service.getSharedQuery(created[0].id)
  assert.equal(allCount, 0, 'getSharedQuery(id) 仍调用 executions.all()')

  service.activate(created[0].id)
  const refs = service.refs()
  assert.equal(refs.length, 2)
  assert.equal(refs.every(item => item.family === 'sql'), true)
  assert.equal(refs.filter(item => item.lastActive).length, 1)
})

test('list omits sharedQuery.sql while snapshot keeps it for old clients', async t => {
  const root = temporaryDirectory(t, 'read-model-compat-')
  const service = new ConnectionService(() => true, root)
  t.after(() => service.dispose())
  const created = service.importConnections([connectionInput({ password: '', name: 'a' })]).created[0]

  const document = service.getExecutionDocument(created.id)
  service.updateExecutionDocument(created.id, 'select 1', 'user', document.revision)
  const view = service.list()[0]
  const snapshot = service.snapshot().connections[0]
  assert.equal(view.workbench?.sharedQuery?.sql, '', 'list() 不应再带 sharedQuery.sql')
  assert.equal(snapshot.workbench?.sharedQuery?.sql, 'select 1', 'snapshot() 必须保留旧客户端兼容投影')

  const compact = service.snapshot(false).connections[0]
  assert.equal(compact.workbench?.sharedQuery?.sql, '', 'snapshot(false) 应可显式瘦身')
  assert.equal(service.getSharedQuery(created.id).sql, 'select 1', 'getSharedQuery 不受快照瘦身影响')
})

test('connection-start with a wait window reports the definite failure inline', async () => {
  const service = new ConnectionService(() => true, mkdtempSync(join(tmpdir(), 'dsh-start-wait-')))
  try {
    const started = await service.startConnectionWait({ ...startWaitInput }, 'op-wait', undefined, 8000)
    assert.equal(typeof started.connectionId, 'string')
    assert.equal(started.operationId, 'op-wait')
    assert.equal(started.connection, undefined)
    assert.match(started.failure ?? '', /ECONNREFUSED|连接失败|无法连接/)
  } finally { await service.dispose() }
})

test('connection-start without a wait window returns revision metadata with acceptance', async () => {
  const service = new ConnectionService(() => true, mkdtempSync(join(tmpdir(), 'dsh-start-wait-')))
  try {
    const receipt = await service.startConnectionWait({ ...startWaitInput }, 'op-nowait', undefined, 0)
    assert.deepEqual(Object.keys(receipt).sort(), ['connectionId', 'operationId', 'revision', 'structureRevision'])
    assert.equal(receipt.connectionId, service.list()[0].id)
    assert.ok(Number.isSafeInteger(receipt.revision))
    assert.ok(Number.isSafeInteger(receipt.structureRevision))
  } finally { await service.dispose() }
})
}

// ---- connection.test.mjs ----
{
const input = { name: '', dialect: 'mysql', host: 'localhost', port: 3306, database: '', oracleMode: 'service', username: 'dev', password: ' p@ss ', environment: 'dev' }
test('MySQL database/name optional, password whitespace preserved, Oracle target required and descriptors rejected', () => {
  assert.equal(validateConnection(input).name, 'MySQL · localhost:3306')
  assert.equal(validateConnection(input).environment, 'sit')
  assert.equal(validateConnection(input).password, ' p@ss ')
  assert.equal(validateConnection({ ...input, host: '[::1]' }).host, '[::1]')
  for (const patch of [{ port: 0 }, { port: 1.5 }, { host: 'db)(INJECT=x)' }, { host: '[::1](INJECT)' }, { host: '[localhost]' }, { username: '' }, { dialect: 'oracle' }, { dialect: 'oracle', database: 'x)(SID=y)' }, { password: 'x'.repeat(4097) }]) assert.throws(() => validateConnection({ ...input, ...patch }))
  assert.equal(validateConnection({ ...input, dialect: 'oracle', database: 'ORCL', oracleMode: 'sid' }).oracleMode, 'sid')
})
test('readOnly lock is kept only when explicitly enabled, absent by default', () => {
  // 存量连接没有该字段：缺省必须保持不存在，序列化结果与升级前一致。
  assert.equal('readOnly' in validateConnection(input), false)
  assert.equal(validateConnection({ ...input, readOnly: true }).readOnly, true)
  assert.equal('readOnly' in validateConnection({ ...input, readOnly: 'yes' }), false)
})
test('connection form backfills readOnly when editing and defaults to off', () => {
  const editing = {
    id: 'c1', name: '只读库', dialect: 'mysql', environment: 'uat', version: '',
    settings: { name: '只读库', dialect: 'mysql', host: 'db.test', port: 3306, database: 'app', oracleMode: 'service', username: 'dev', environment: 'uat', readOnly: true },
    hasPassword: true,
  }
  assert.equal(hostPortConnectionInput('mysql', 3306, '', { passwordStorage: true, editing }).readOnly, true)
  assert.equal(hostPortConnectionInput('mysql', 3306, '', { passwordStorage: true, editing: { ...editing, settings: { ...editing.settings, readOnly: false } } }).readOnly, false)
  assert.equal('readOnly' in hostPortConnectionInput('mysql', 3306, '', { passwordStorage: true }), false)
})
test('new connections default to unset so AI stays read-only until SIT is picked', () => {
  // 默认落最保守档：与 UAT/PVT 同为 AI 只读，AI 写入必须由用户显式选 SIT。
  assert.equal(hostPortConnectionInput('mysql', 3306, '', { passwordStorage: true }).environment, 'unset')
  assert.equal(hostPortConnectionInput('postgresql', 5432, '', { passwordStorage: false }).environment, 'unset')
})
test('stored settings retain readOnly so the edit form can backfill it', () => {
  assert.equal(normalizeLegacyStoredSettings({ ...input, password: '', readOnly: true }).readOnly, true)
  assert.equal('readOnly' in normalizeLegacyStoredSettings({ ...input, password: '' }), false)
})
test('passwordOptional allows empty password; live validate still requires one', () => {
  const draft = validateConnection({ ...input, password: '' }, { passwordOptional: true })
  assert.equal(draft.password, '')
  assert.throws(() => validateConnection({ ...input, password: '' }), /请输入密码/)
})
test('connectionFingerprint ignores empty mysql database and lowercases host', () => {
  const base = { dialect: 'mysql', host: 'DB.test', port: 3306, database: '', username: 'reader' }
  assert.equal(connectionFingerprint(base), connectionFingerprint({ ...base, host: 'db.test' }))
  assert.notEqual(connectionFingerprint(base), connectionFingerprint({ ...base, database: 'app' }))
  assert.equal(
    connectionFingerprint({ dialect: 'oracle', host: 'db.test', port: 1521, database: 'ORCL', username: 'scott', oracleMode: 'service' }),
    connectionFingerprint({ dialect: 'oracle', host: 'db.test', port: 1521, database: 'ORCL', username: 'scott', oracleMode: 'service' }),
  )
  assert.notEqual(
    connectionFingerprint({ dialect: 'oracle', host: 'db.test', port: 1521, database: 'ORCL', username: 'scott', oracleMode: 'service' }),
    connectionFingerprint({ dialect: 'oracle', host: 'db.test', port: 1521, database: 'ORCL', username: 'scott', oracleMode: 'sid' }),
  )
})
test('workbench reads do not require a conversation and disposed services cannot start connections', async t => {
  const { directory, cleanup } = temporaryDirectory('connection-disposed-')
  t.after(cleanup)
  const service = new ConnectionService(owner => owner === 'a', directory)
  try {
    // 会话不再是工作台读写门禁。
    assert.deepEqual(service.list(), [])
    await service.dispose()
    await assert.rejects(service.open(input, false))
  } finally { await service.dispose() }
})
}

// ---- conversation-workbench-store.test.mjs ----
{
function makeStore(t) {
  const root = temporaryDirectory(t, 'conv-wb-')
  return { store: new ConversationWorkbenchStore(root), root }
}

const sharedQuery = overrides => ({ sql: 'SELECT 1', controller: 'user', revision: 3, ...overrides })

test('save writes one workspace layout and resets session-scoped fields on disk', t => {
  const { store, root } = makeStore(t)
  const layout = {
    workbenches: { 'conn-1': { sharedQuery: sharedQuery() } },
  }
  store.save(layout, new Set(['conn-1']))
  const disk = JSON.parse(readFileSync(join(root, 'workspace-workbench.json'), 'utf8'))
  assert.equal(disk.workbenches['conn-1'].sharedQuery.controller, 'ai')
  assert.equal(disk.workbenches['conn-1'].sharedQuery.sql, 'SELECT 1')
  assert.equal(disk.workbenches['conn-1'].sharedQuery.revision, 3)
  assert.equal(disk.openIds, undefined)
  assert.equal(disk.lastActiveId, undefined)
  // 内存缓存：真实状态保留
  const live = store.load().workbenches['conn-1'].sharedQuery
  assert.equal(live.controller, 'user')
})

test('load migrates a legacy conversation snapshot and resets its session-scoped fields', t => {
  const { store, root } = makeStore(t)
  const directory = join(root, 'conversation-workbenches')
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, 'legacy.json'), JSON.stringify({
    version: 1,
    openIds: ['conn-1'],
    workbenches: { 'conn-1': { sharedQuery: sharedQuery({ controller: 'user' }) } },
  }))
  const loaded = store.load().workbenches['conn-1'].sharedQuery
  assert.equal(loaded.controller, 'ai')
  assert.ok(existsSync(join(root, 'workspace-workbench.json')))
  // 旧文件原地保留
  assert.ok(existsSync(join(directory, 'legacy.json')))
})

test('migration picks the newest legacy file and never overwrites an existing workspace layout', t => {
  const { store, root } = makeStore(t)
  const directory = join(root, 'conversation-workbenches')
  mkdirSync(directory, { recursive: true })
  const older = join(directory, 'older.json')
  const newer = join(directory, 'newer.json')
  writeFileSync(older, JSON.stringify({ version: 1, workbenches: { old: { sharedQuery: sharedQuery({ sql: 'SELECT OLD' }) } } }))
  writeFileSync(newer, JSON.stringify({ version: 1, workbenches: { fresh: { sharedQuery: sharedQuery({ sql: 'SELECT NEW' }) } } }))
  const past = new Date(Date.now() - 60_000)
  utimesSync(older, past, past)
  assert.equal(store.load().workbenches.fresh.sharedQuery.sql, 'SELECT NEW')

  // 已存在的工作区文件是唯一真相：再次 load 不覆盖它
  writeFileSync(join(root, 'workspace-workbench.json'), JSON.stringify({ version: 2, workbenches: { kept: { sharedQuery: sharedQuery({ sql: 'SELECT KEPT' }) } } }))
  assert.deepEqual(Object.keys(new ConversationWorkbenchStore(root).load().workbenches), ['kept'])
})

test('Redis AI document keeps ordinary text but never writes known credentials', t => {
  const { store, root } = makeStore(t)
  const base = { sourceId: 'redis', context: { database: '0' }, controller: 'user', revision: 2 }
  const layout = { workbenches: { 'conn-1': { aiDocument: { ...base, text: 'AUTH user secret' } } } }
  store.save(layout, new Set(['conn-1']))
  const path = join(root, 'workspace-workbench.json')
  const disk = JSON.parse(readFileSync(path, 'utf8'))
  assert.equal(disk.workbenches['conn-1'].aiDocument.text, '')
  assert.equal(disk.workbenches['conn-1'].aiDocument.controller, 'user')
  assert.equal(store.load().workbenches['conn-1'].aiDocument.text, 'AUTH user secret')
  layout.workbenches['conn-1'].aiDocument.text = 'GET customer:1'
  store.save(layout, new Set(['conn-1']))
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).workbenches['conn-1'].aiDocument.text, 'GET customer:1')
})

test('migration skips invalid newer candidates and falls back to the older valid draft', t => {
  const root = temporaryDirectory(t, 'conversation-migration-')
  const directory = join(root, 'conversation-workbenches')
  mkdirSync(directory)
  const valid = join(directory, 'valid.json')
  const invalid = join(directory, 'invalid.json')
  writeFileSync(valid, JSON.stringify({ version: 2, workbenches: { c1: { schema: 'valid' } } }))
  writeFileSync(invalid, JSON.stringify({ version: 99, workbenches: { c2: { schema: 'invalid' } } }))
  const now = Date.now() / 1000
  utimesSync(valid, now - 20, now - 20)
  utimesSync(invalid, now, now)
  const store = new ConversationWorkbenchStore(root)
  assert.equal(store.load().workbenches.c1.schema, 'valid')
  assert.equal(store.load().workbenches.c2, undefined)
  assert.equal(readdirSync(root).includes('workspace-workbench.json'), true)
  assert.equal(JSON.parse(readFileSync(join(root, 'workspace-workbench.json'), 'utf8')).workbenches.c1.schema, 'valid')
})
}
