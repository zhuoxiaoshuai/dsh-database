import test from 'node:test'
import { OracleResourceBudget } from '../../../src/host/oracle-resource-budget.ts'
import { HOST_TIMEOUTS } from '../../../src/host/request-timeouts.mjs'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { ConnectionCatalogGateway } from '../../../src/host/connection-catalog-gateway.ts'
import { LaneMetrics } from '../../../src/host/worker-lane.ts'
import { isValidSourceRuntime } from '../../../src/host/data-sources/runtime-contract.mjs'
import { mysqlRuntime } from '../../../src/host/data-sources/mysql/runtime.mjs'
import { nativeDriverError, nativeErrorText } from '../../../src/host/connect-error.mjs'
import { mysqlText, redisText } from '../../../src/shared/connection-text.ts'
import { readFileSync, globSync } from 'node:fs'
import { canManualWrite, canAiWrite, normalizeEnvironment, environmentLabel, environmentOptionLabel, isConnectionReadOnly } from '../../../src/shared/connection-permission.ts'
import { createSessionManager } from '../../../src/host/session-manager.mjs'
import { connectionFailure, recoveryDelay } from '../../../src/host/connection-failure.mjs'
import { runDdlSteps } from '../../../src/host/maintenance.mjs'
import { kafkaTarget, authenticationRequired } from '../../../src/shared/connection-rules.mjs'
import { kafkaFingerprint } from '../../../src/host/data-sources/kafka/connection.mjs'
import { sameLogin } from '../../../src/host/connection-settings.ts'
import { submitConnection } from '../../../src/client/workspace/connection/submit-connection.ts'
import { connectionFailureText, connectionTestSuccess, FAILURE_MAX, shortVersion, singleLineText, VERSION_MAX } from '../../../src/shared/connection-test-text.ts'
import { ConnectionScheduler } from '../../../src/host/connection-scheduler.ts'
import { aiToolFailure } from '../../../src/host/ai-tool-contract.ts'
import { inferConnectionErrorCode } from '../../../src/shared/connection-errors.ts'

// ---- carrier-termination.test.mjs ----
{
/** 假载体：记录宿主发出的消息与 terminate 次数，不依赖真实线程。 */
function fakeWorker() {
  const worker = new EventEmitter()
  worker.sent = []
  worker.terminated = 0
  worker.threadId = 1
  worker.postMessage = value => { worker.sent.push(value) }
  worker.terminate = () => { worker.terminated += 1; return Promise.resolve(0) }
  return worker
}

function gatewayFor(entry, id = 'c1') {
  const state = {
    closed: false, inflight: 0, cache: new Map(), requests: new Map(), maintenanceReads: new Set(),
    catalogPersist: { get: () => undefined, set: () => {}, drop: () => {} },
    laneMetrics: new LaneMetrics(), dropped: [], quarantined: [],
  }
  const record = { closing: false, retryAttempts: 0, everReady: true, recoveryBlocked: false, epoch: 0, resourceRetries: new Map(), resourceBackoff: new Map() }
  const host = {
    ...state,
    entry: () => entry, record: () => record, isChanging: () => false, sessionValid: () => true,
    idleGap: () => 0, markIdle: () => {}, busyAdd: () => {}, busyDone: () => {},
    getExecutionDocument: () => ({ controller: 'user', revision: 0, context: {} }),
    dropCache: () => {},
    dropEntry: (_id, _entry, reason, cause) => { host.dropped.push({ reason, cause }) },
    quarantineRequest: async (_entry, requestId) => { host.quarantined.push(requestId) },
    acquireRun: () => 'lease', releaseRun: () => {},
    withCatalog: work => work(), withReadonly: work => work(), withMaintenance: work => work(),
    recovery: { markStable: () => {}, clearRevive: () => {}, releaseWorker: async () => {} },
    oracleResourceBudget: { begin: () => undefined },
  }
  return { gateway: new ConnectionCatalogGateway(host), host }
}

const entryFor = (worker, extra = {}) => ({
  worker, touched: Date.now(), busy: 0,
  connection: { id: 'c1', dialect: 'mysql', generation: 'g1', health: 'ready', live: true, database: 'db', settings: { readOnly: true } },
  ...extra,
})

test('should terminate carrier and drop connection when a terminateOnCancel source is cancelled', async () => {
  const worker = fakeWorker()
  const { gateway, host } = gatewayFor(entryFor(worker, { terminateOnCancel: true }))
  const controller = new AbortController()
  const pending = gateway.dispatchRequest(undefined, 'c1', 'g1', 'catalog', { kind: 'schemas' }, controller.signal)
  controller.abort()
  const error = await pending.then(() => undefined, failure => failure)
  assert.equal(error?.code, 'request_cancelled')
  assert.equal(worker.terminated, 1, '取消必须终止无法线程内打断的载体')
  assert.deepEqual(host.dropped.map(row => row.reason), ['closed'], '终止后必须摘除连接，避免请求继续打到已死进程')
  assert.equal(worker.sent.some(message => message.cancel === true), false, '进程终止后不需要协作取消消息')
})

test('should keep cooperative cancel without terminating carrier when source does not declare terminateOnCancel', async () => {
  const worker = fakeWorker()
  const { gateway, host } = gatewayFor(entryFor(worker))
  const controller = new AbortController()
  const pending = gateway.dispatchRequest(undefined, 'c1', 'g1', 'catalog', { kind: 'schemas' }, controller.signal)
  controller.abort()
  const error = await pending.then(() => undefined, failure => failure)
  assert.equal(error?.code, 'request_cancelled')
  assert.equal(worker.terminated, 0, '未声明的方言必须保持协作取消')
  assert.equal(worker.sent.some(message => message.cancel === true), true)
  assert.equal(host.dropped.length, 0)
})

test('should accept boolean terminateOnCancel and reject non boolean when validating runtime shape', () => {
  assert.equal(isValidSourceRuntime({ ...mysqlRuntime, terminateOnCancel: true }), true)
  assert.equal(isValidSourceRuntime({ ...mysqlRuntime, terminateOnCancel: false }), true)
  assert.equal(isValidSourceRuntime({ ...mysqlRuntime, terminateOnCancel: 'yes' }), false)
})

test('catalog keys isolate pages, generations and login targets, preserving stale snapshots across failed refreshes', async () => {
  const worker = fakeWorker(), entry = entryFor(worker)
  const { gateway, host } = gatewayFor(entry)
  const persisted = new Map(), drops = []
  host.catalogPersist = persisted
  host.dropCache = (...args) => { drops.push(args); host.cache.clear() }
  host.withCatalog = (_id, work) => work()
  const read = input => gateway.catalog('c1', entry.connection.generation, input)
  const page = {kind:'schemas', offset:2}
  const first = read({...page, background:true})
  worker.emit('message', {requestId:worker.sent[0].requestId, result:{items:['saved']}})
  ;(await first).items.length = 0
  assert.deepEqual(await read(page), {items:['saved']})
  assert.equal(gateway.cachedCatalog(entry,{...page, offset:3}), undefined)
  entry.connection.generation = 'g2'
  entry.connection.settings.tenant = 'other'
  assert.equal(gateway.cachedCatalog(entry,page), undefined)
  delete entry.connection.settings.tenant
  assert.deepEqual(await read(page), {items:['saved'],stale:true})
  assert.equal(worker.sent.length, 1)
  const refreshed = read({...page, refresh:true})
  assert.deepEqual(drops, [['c1','g2',{...page,refresh:true}]])
  worker.emit('message', {requestId:worker.sent[1].requestId, result:{status:'unavailable'}})
  assert.equal((await refreshed).status, 'unavailable')
  host.cache.clear()
  assert.deepEqual(await read(page), {items:['saved'],stale:true})
  assert.equal(persisted.size, 1)
  assert.equal(worker.sent.length, 2)
})

test('catalog eviction protects smaller connections and honors the recency of a cache hit', async () => {
  const worker = fakeWorker(), entry = entryFor(worker)
  const { gateway, host } = gatewayFor(entry)
  const key = (id,offset) => JSON.stringify([id,'g1',{kind:'schemas',offset}])
  for (let i = 0; i < 64; i++) host.cache.set(key(i ? 'c1' : 'other',i), {time:Date.now(),value:{items:[]}})
  await gateway.dispatch(undefined,'c1','g1','catalog',{kind:'schemas',offset:1})
  const pending = gateway.dispatch(undefined,'c1','g1','catalog',{kind:'schemas',offset:64})
  worker.emit('message', {requestId:worker.sent[0].requestId,result:{items:[]}})
  await pending
  assert.equal(host.cache.size,64)
  assert.ok(host.cache.has(key('other',0)))
  assert.ok(host.cache.has(key('c1',1)))
  assert.ok(!host.cache.has(key('c1',2)))
  assert.ok(host.cache.has(key('c1',64)))
})

function fixture(dialect) {
  const worker = fakeWorker(), entry = entryFor(worker)
  entry.connection.dialect = dialect
  const { gateway, host } = gatewayFor(entry)
  const dispatch = (action, input, signal, hooks) => gateway.dispatch('owner','c1','g1',action,input,signal,undefined,hooks)
  const reply = (body, index = 0) => worker.emit('message', { requestId: worker.sent[index].requestId, ...body })
  return { worker, entry, gateway, host, dispatch, reply }
}

test('reject late receipts for a new entry, generation, session or resource before publishing catalog data', async () => {
  for (const target of ['entry','generation','session','resource']) {
    const { dispatch, worker, entry, reply, host, gateway } = fixture('mysql')
    const result = dispatch('catalog',{kind:'schemas'})
    if (target === 'entry') host.entry = () => ({ ...entry })
    if (target === 'generation') entry.connection.generation = 'g2'
    if (target === 'session') host.sessionValid = () => false
    if (target === 'resource') entry.resourceEpochs = new Map([['catalog',3]])
    reply({result:{items:['stale']}, resources:[{id:'catalog',epoch:2}]})
    await assert.rejects(result, {code:target === 'resource' ? 'resource_epoch' : 'connection_stale'})
    assert.equal(host.cache.size,0)
    assert.equal(host.requests.size,0)
    assert.equal(host.inflight,0)
    assert.deepEqual(worker.eventNames(),[])
    assert.equal(gateway.laneMetrics()[0].failed,1)
  }
})

test('SQL errors preserve driver facts, prefer final steps and fall back to the acknowledged batch', async () => {
  const { dispatch, reply, worker, gateway } = fixture('mysql')
  const events = []
  const pending = dispatch('query',{sql:'select 1',lane:'manual'},undefined,{
    beforeDispatch: () => events.push(worker.sent.length),
    onDispatched: () => events.push(worker.sent.length),
  })
  assert.deepEqual(events,[0,1])
  assert.equal(worker.sent[0].lane,'manual')
  assert.deepEqual(worker.sent[0].policy,{environment:undefined,configRevision:1,readOnly:true})
  const batch = [{rows:[[1]]}], steps = [{status:'succeeded'},{status:'failed'}]
  reply({sqlProgress:{steps:[steps[0]],batch}})
  reply({error:'driver',stage:'execution',steps,errno:1054,sqlState:'42S22',vendorCode:1054,statementsComplete:false})
  await assert.rejects(pending, {message:'driver',connectionId:'c1',generation:'g1',effect:'unknown',phase:'receipt',
    steps,batch,errno:1054,sqlState:'42S22',vendorCode:1054,statementsComplete:false})
  const [metric] = gateway.laneMetrics()
  assert.deepEqual([metric.channel,metric.count,metric.failed,metric.maxInflight,metric.maxDepth], ['heavy',1,1,1,1])
  assert.deepEqual(worker.eventNames(),[])
})

test('malformed receipt quarantines the original request and sends only a cancellation', async () => {
  const { dispatch, reply, host, worker } = fixture('mysql')
  const pending = dispatch('query',{sql:'select 1'})
  reply({resources:[{id:'x',epoch:-1}]})
  await assert.rejects(pending, error => error.code === 'PROTOCOL_INVALID' && error.cleanup instanceof Promise)
  const { requestId } = worker.sent[0]
  assert.deepEqual(host.quarantined,[requestId])
  assert.deepEqual(worker.sent.slice(1),[{cancel:true,requestId,connectionId:'c1'}])
  assert.deepEqual(worker.eventNames(),[])
})

test('maintenance exit retains accepted DDL steps only for the original connection', async () => {
  for (const replaced of [false,true]) {
    const { dispatch, reply, worker, host, entry } = fixture('mysql')
    const pending = dispatch('maintenance',{kind:'execute'})
    const steps = [{state:'success'},{state:'pending'}]
    reply({progress:{steps}})
    if (replaced) host.entry = () => ({...entry})
    worker.emit('exit',1)
    if (replaced) await assert.rejects(pending,/重新连接并核验/)
    else {
      const result = await pending
      assert.equal(result.status,'unknown')
      assert.deepEqual(result.steps,steps)
    }
    assert.equal(host.dropped.length,replaced ? 0 : 1)
    assert.deepEqual(worker.eventNames(),[])
  }
})

test('Kafka producer exit preserves the partial receipt without replay', async () => {
  const { dispatch, reply, worker } = fixture('kafka')
  const pending = dispatch('kafka-produce-batch',{})
  const progress = {kind:'produce-batch',status:'partial',sent:2}
  reply({progress})
  worker.emit('exit',1)
  await assert.rejects(pending,{effect:'unknown',phase:'receipt',sourceResult:{...progress,status:'unknown'}})
  assert.equal(worker.sent.length,1)
  assert.deepEqual(worker.eventNames(),[])
})

test('shared Redis reads cancel independently, while key mutations retain cleanup and uncertainty', async () => {
  const { dispatch, reply, host, worker } = fixture('redis')
  const read = new AbortController(), write = new AbortController()
  const first = dispatch('redis-key',{key:'a'},read.signal)
  const second = dispatch('redis-scan',{})
  read.abort()
  await assert.rejects(first,{code:'request_cancelled',effect:'none',phase:'check'})
  assert.deepEqual(host.quarantined,[])
  reply({result:{keys:['late']}})
  reply({result:{keys:['current']}},1)
  assert.deepEqual(await second,{keys:['current']})
  const mutation = dispatch('redis-key',{key:'a',operation:'delete'},write.signal)
  write.abort()
  await assert.rejects(mutation,{message:/Redis .*结果未知/,effect:'unknown',phase:'receipt'})
  assert.deepEqual(host.quarantined,[worker.sent[3].requestId])
  assert.equal(worker.terminated,0)
  assert.deepEqual(worker.eventNames(),[])
})

test('SQLite hard deadline drops the carrier before termination and never sends cooperative cancel', async t => {
  t.mock.timers.enable({apis:['Date','setTimeout'],now:1000})
  const { entry, host, dispatch, worker } = fixture('sqlite')
  entry.terminateOnCancel = true
  worker.terminate = () => { assert.deepEqual(host.dropped,[{reason:'closed',cause:'cancel-terminated'}]); worker.terminated++ }
  const pending = dispatch('catalog',{kind:'schemas'})
  assert.equal(worker.sent[0].deadline,1000+HOST_TIMEOUTS.catalog)
  t.mock.timers.tick(HOST_TIMEOUTS.catalog)
  await assert.rejects(pending,{stage:'execution',connectionId:'c1',generation:'g1',effect:'none',phase:'check'})
  assert.equal(worker.sent.length,1)
  assert.equal(worker.terminated,1)
  assert.deepEqual(worker.eventNames(),[])
})

test('Oracle pending reads reserve slots, error batches retain groups and completed reservations close', async () => {
  const { dispatch, worker, host, reply } = fixture('oracle')
  host.oracleResourceBudget = new OracleResourceBudget()
  const reads = Array.from({length:5}, () => dispatch('query',{sql:'select 1'}))
  assert.deepEqual(worker.sent.map(message => message.retainValues), [true,true,true,true,false])
  reply({error:'partial',batch:[{cellStates:[{group:'saved',ref:'ref'}]}]})
  await assert.rejects(reads[0],/partial/)
  const sixth = dispatch('query',{sql:'select 1'})
  assert.equal(worker.sent[5].retainValues,false)
  for (let i=1; i<=5; i++) reply({result:{}},i)
  await Promise.all([...reads.slice(1),sixth])
  const final = dispatch('query',{sql:'select 1'})
  assert.equal(worker.sent[6].retainValues,true)
  reply({result:{}},6)
  await final
  assert.equal(host.inflight,0)
  assert.deepEqual(worker.eventNames(),[])
})
}

// ---- connect-error.test.mjs ----
{
test('access denied returns the driver message exactly', () => {
  const message = "Access denied for user 'reader'@'10.0.0.8' (using password: YES)"
  const text = nativeErrorText({ code: 'ER_ACCESS_DENIED_ERROR', message })
  assert.equal(text, message)
})

test('handshake text keeps passwords and connection details', () => {
  const message = "Unknown system variable 'server_uuid' password=hunter2"
  assert.equal(nativeErrorText({ code: 'ER_UNKNOWN', message }), message)
  assert.equal(nativeErrorText({ message: 'failed password=secret' }), 'failed password=secret')
  assert.equal(nativeErrorText({ code: 'ECONNREFUSED', message: 'connect ECONNREFUSED 127.0.0.1:3306' }), 'connect ECONNREFUSED 127.0.0.1:3306')
  assert.equal(nativeErrorText({ code: 'EACCES', message: 'connect EACCES' }), 'connect EACCES')
  assert.equal(nativeErrorText({ code: 'NJS-500', message: 'ORA-12541: TNS:no listener' }), 'ORA-12541: TNS:no listener')
  assert.equal(nativeErrorText({}), '')
})

test('database errors return one native field and do not invent ORA codes', () => {
  const oracle = 'ORA-00923: FROM keyword not found where expected'
  assert.equal(nativeErrorText({ message: oracle, errorNum: 923, offset: 10 }), oracle)
  assert.equal(nativeErrorText({ message: '', errorNum: 923, offset: 10 }), '')
  assert.equal(/ORA-/.test(nativeErrorText({ message: '', errorNum: 923 })), false)

  const mysqlMessage = 'ER_PARSE_ERROR: You have an error in your SQL syntax'
  const mysql = nativeErrorText({
    code: 'ER_PARSE_ERROR',
    errno: 1064,
    sqlState: '42000',
    sqlMessage: "You have an error in your SQL syntax; check the manual that corresponds to your MySQL server version for the right syntax to use near 'FORM records' at line 1",
    message: mysqlMessage,
  })
  assert.equal(mysql, mysqlMessage)

  const sqlMessage = "You have an error in your SQL syntax; check the manual that corresponds to your MySQL server version for the right syntax to use near 'FORM records' at line 1"
  assert.equal(nativeErrorText({
    code: 'ER_PARSE_ERROR',
    errno: 1064,
    sqlState: '42000',
    sqlMessage,
    message: '',
  }), sqlMessage)
  assert.equal(nativeErrorText({ message: '数据库拒绝查询：already wrapped' }), '数据库拒绝查询：already wrapped')
  assert.equal(nativeErrorText({ code: 'NJS-500', message: '' }), 'NJS-500')
})

test('description strings and internal whitespace stay unchanged', () => {
  const description = 'connectString=(DESCRIPTION=(ADDRESS=(PROTOCOL=TCP)(HOST=db)(PORT=1521))(CONNECT_DATA=(SERVICE_NAME=ORCL)))'
  assert.equal(nativeErrorText(description), description)
  const spaced = 'keep   double space\nand the newline'
  assert.equal(nativeErrorText(spaced), spaced)
  assert.equal(nativeErrorText({ message: spaced }), spaced)
  assert.equal(nativeErrorText({ message: '', sqlMessage: '', code: '', cause: { message: 'from cause' } }), 'from cause')
})

test('native driver errors copy driver fields in order and skip empty fields', () => {
  const next = nativeDriverError({ code: 'ER_PARSE_ERROR', errno: 1064, sqlState: '42000', errorNum: 923, fatal: true, message: 'syntax error' })
  assert.ok(next instanceof Error)
  assert.equal(next.message, 'syntax error')
  assert.equal(next.code, 'ER_PARSE_ERROR')
  assert.equal(next.errno, 1064)
  assert.equal(next.sqlState, '42000')
  assert.equal(next.errorNum, 923)
  assert.equal(next.fatal, true)
  assert.deepEqual(Object.keys(next), ['code', 'errno', 'sqlState', 'errorNum', 'fatal'])
  const partial = nativeDriverError({ code: 'NJS-500', errno: null, sqlState: undefined, message: 'ORA-12541: TNS:no listener' })
  assert.equal(partial.message, 'ORA-12541: TNS:no listener')
  assert.deepEqual(Object.keys(partial), ['code'])
})

test('connection-string parse failures never echo plaintext userinfo', () => {
  // Node 的 URL 解析错误把原始连接串放在 error.input，message 只有 "Invalid URL"；
  // 回执只能取 message，绝不能把 user:pass@host 带给 UI 或模型。
  let caught
  try { new URL('mysql://reader:s3cret@db:bad/name') } catch (error) { caught = error }
  assert.ok(caught instanceof Error)
  assert.equal(String(caught.input).includes('s3cret'), true, 'Node 错误对象确实持有明文连接串')
  const text = nativeErrorText(caught)
  assert.equal(text.includes('s3cret'), false)
  assert.equal(text.includes('reader:'), false)

  // 显式携带原始串的包装错误同理：只取 message，不搬运 input 等附加字段。
  const wrapped = Object.assign(new Error('Invalid URL'), { input: 'redis://user:pass@host:6379/0' })
  assert.equal(nativeErrorText(wrapped), 'Invalid URL')
  assert.deepEqual(Object.keys(nativeDriverError(wrapped)), [])
  assert.equal(nativeDriverError(wrapped).message, 'Invalid URL')

  // 连接串导入入口把解析错误统一换成固定中文文案，同样不回显 userinfo。
  for (const parse of [
    () => mysqlText.parse('mysql://user:pass@host:bad/name'),
    () => redisText.parse('rediss://user:pass@host:bad/0'),
  ]) {
    assert.throws(parse, error => {
      assert.equal(error.message.includes('pass'), false)
      assert.equal(error.message.includes('user:'), false)
      return true
    })
  }
})

test('native driver errors fall back to the empty description text', () => {
  assert.equal(nativeDriverError({ message: '' }).message, '数据库没有返回错误说明。')
  assert.equal(nativeDriverError({}).message, '数据库没有返回错误说明。')
  assert.equal(nativeDriverError(null).message, '数据库没有返回错误说明。')
  assert.equal(nativeDriverError({ code: 'ECONNREFUSED', message: '' }).message, 'ECONNREFUSED')
  assert.equal(nativeDriverError({ sqlMessage: "You have an error in your SQL syntax" }).message, 'You have an error in your SQL syntax')
})
}

// ---- connection-permission.test.mjs ----
{
test('normalizeEnvironment maps legacy values and keeps missing environments unset', () => {
  assert.equal(normalizeEnvironment('dev'), 'sit')
  assert.equal(normalizeEnvironment('test'), 'sit')
  assert.equal(normalizeEnvironment('staging'), 'uat')
  assert.equal(normalizeEnvironment('sit'), 'sit')
  assert.equal(normalizeEnvironment('uat'), 'uat')
  assert.equal(normalizeEnvironment('pvt'), 'pvt')
  // 生产环境已取消：存量 prod 不再归入 PVT，降级为未设置（只读）。
  assert.equal(normalizeEnvironment('prod'), 'unset')
  // 缺失环境不再静默回落 UAT：保持未设置，界面提示用户显式选择。
  assert.equal(normalizeEnvironment(''), 'unset')
  assert.equal(normalizeEnvironment(undefined), 'unset')
  assert.equal(normalizeEnvironment('unknown'), 'unset')
})

test('manual writes are allowed on sit and uat only', () => {
  assert.equal(canManualWrite('sit'), true)
  assert.equal(canManualWrite('dev'), true)
  assert.equal(canManualWrite('uat'), true)
  assert.equal(canManualWrite('staging'), true)
  assert.equal(canManualWrite('pvt'), false)
  assert.equal(canManualWrite('prod'), false)
  assert.equal(canManualWrite('unset'), false)
  assert.equal(canManualWrite(''), false)
})

test('AI writes are allowed on sit only', () => {
  assert.equal(canAiWrite('sit'), true)
  assert.equal(canAiWrite('dev'), true)
  assert.equal(canAiWrite('uat'), false)
  assert.equal(canAiWrite('staging'), false)
  assert.equal(canAiWrite('pvt'), false)
  assert.equal(canAiWrite('prod'), false)
  assert.equal(canAiWrite('unset'), false)
  assert.equal(canAiWrite(''), false)
})

test('environment labels never promise a capability the gates deny', () => {
  // 守卫「文案说能写、闸门不让写」这一类矛盾：权限矩阵与文案必须同源，任何环境都不得例外。
  const matrix = {
    sit: { manual: true, ai: true },
    uat: { manual: true, ai: false },
    pvt: { manual: false, ai: false },
    unset: { manual: false, ai: false },
  }
  for (const [env, expected] of Object.entries(matrix)) {
    assert.equal(canManualWrite(env), expected.manual, `${env} 人工写入权限与矩阵不符`)
    assert.equal(canAiWrite(env), expected.ai, `${env} AI 写入权限与矩阵不符`)
  }
  assert.match(environmentLabel.sit, /AI 与人工均可读写/)
  assert.match(environmentLabel.uat, /AI 只读，人工可读写/)
  // PVT/unset 的人工 SQL 通道没有环境闸门（按账号权限），只有网格与结构维护被 canManualWrite 挡住；
  // 文案必须如实区分这两者，不能笼统写「人工只读」。
  assert.match(environmentLabel.pvt, /AI 只读；人工 SQL 按账号权限，网格与结构维护只读/)
  assert.match(environmentLabel.unset, /AI 只读；人工 SQL 按账号权限，网格与结构维护只读/)
})

test('readOnly lock defaults to false and preserves existing write rules', () => {
  // 缺省（undefined/false）必须与升级前的环境分级完全一致，存量连接不受影响。
  for (const env of ['sit', 'dev', 'uat', 'staging', 'pvt', 'prod', 'unset', '']) {
    assert.equal(canManualWrite(env, undefined), canManualWrite(env), `${env} 缺省人工写入判定漂移`)
    assert.equal(canManualWrite(env, false), canManualWrite(env), `${env} readOnly=false 人工写入判定漂移`)
    assert.equal(canAiWrite(env, undefined), canAiWrite(env), `${env} 缺省 AI 写入判定漂移`)
    assert.equal(canAiWrite(env, false), canAiWrite(env), `${env} readOnly=false AI 写入判定漂移`)
  }
})

test('readOnly lock denies manual and AI writes even on sit and uat', () => {
  assert.equal(canManualWrite('sit', true), false)
  assert.equal(canManualWrite('uat', true), false)
  assert.equal(canManualWrite('pvt', true), false)
  assert.equal(canAiWrite('sit', true), false)
  assert.equal(canAiWrite('uat', true), false)
})

test('isConnectionReadOnly treats a missing setting as unlocked', () => {
  assert.equal(isConnectionReadOnly(undefined), false)
  assert.equal(isConnectionReadOnly({}), false)
  assert.equal(isConnectionReadOnly({ readOnly: false }), false)
  assert.equal(isConnectionReadOnly({ readOnly: true }), true)
})

test('readOnly lock leaves environment labels and normalization untouched', () => {
  // 只读锁只影响写通道；读路径依赖的环境标签与归一化必须与升级前逐字一致。
  assert.deepEqual(environmentLabel, {
    sit: 'SIT · AI 与人工均可读写',
    uat: 'UAT · AI 只读，人工可读写',
    pvt: 'PVT · AI 只读；人工 SQL 按账号权限，网格与结构维护只读',
    unset: '未设置 · AI 只读；人工 SQL 按账号权限，网格与结构维护只读',
  })
  assert.equal(normalizeEnvironment('dev'), 'sit')
  assert.equal(normalizeEnvironment('prod'), 'unset')
})

test('environment select options render the shared labels instead of literals', () => {
  // 标签一旦在别处硬编码就会与闸门漂移：连接表单曾硬编码第二份，
  // 在 PVT 已改为人工只读后仍显示「人工 SQL 可写」。
  // 只看 <option value="sit|uat|pvt|unset">：写入确认弹窗里的「SIT · 连接名」是目标串，不是标签。
  assert.deepEqual(environmentOptionLabel, {
    sit: 'SIT · 可编辑',
    uat: 'UAT · 人工可写',
    pvt: 'PVT · 只读',
    unset: '未设置 · 只读',
  })
  assert.equal(environmentOptionLabel.sit, 'SIT · 可编辑')
  assert.equal(environmentOptionLabel.uat, 'UAT · 人工可写')
  assert.equal(environmentOptionLabel.pvt, 'PVT · 只读')
  assert.equal(environmentOptionLabel.unset, '未设置 · 只读')
  const root = new URL('../../../', import.meta.url)
  const offenders = []
  for (const file of globSync('src/**/*.{ts,tsx}', { cwd: root })) {
    const text = readFileSync(new URL(file, root), 'utf8')
    for (const match of text.matchAll(/<option value="(?:sit|uat|pvt|unset)"[^>]*>([^<]*)</g)) {
      if (!match[1].includes('{')) offenders.push(`${file}: ${match[1].trim()}`)
    }
  }
  assert.deepEqual(offenders, [], `环境选项文案被硬编码：${offenders.join(', ')}`)
})
}

// ---- connection-rules.test.mjs ----
{
test('catalog transport failure ends the request once; recovery never replays business work', async () => {
  let created = 0, runs = 0, probes = 0
  const sessions = createSessionManager({ dialect: 'mysql',
    createCatalog: async () => ({ id: ++created }), destroy: async () => {},
    probe: async () => { probes++; return { identity: 'reader' } },
  })
  await sessions.ensureCatalog()
  await assert.rejects(sessions.withCatalog(async () => {
    runs++; throw Object.assign(new Error('lost'), { code: 'ECONNRESET' })
  }), /lost/)
  assert.equal(runs, 1)
  assert.equal(created, 1)
  await sessions.recoverCatalog()
  assert.equal(created, 2)
  await sessions.recoverCatalog()
  assert.equal(probes, 2, 'a healthy physical session must not be initialized again')
  await sessions.close()
})

test('OceanBase permission failures preserve the usable catalog session', async () => {
  let destroyed = 0
  const sessions = createSessionManager({ dialect: 'oceanbase-oracle',
    createCatalog: async () => ({}), probe: async () => ({ identity: 'reader' }),
    destroy: async () => { destroyed++ },
  })
  await sessions.ensureCatalog()
  await assert.rejects(sessions.withCatalog(async () => {
    throw Object.assign(new Error('ORA-01031: insufficient privileges'), { vendorCode: 1031, category: 'permission' })
  }))
  assert.equal(sessions.health, 'ready')
  assert.equal(destroyed, 0)
  await sessions.close()
})

test('ordinary errors mentioning connection are not evidence of network failure', () => {
  assert.equal(connectionFailure(new Error('Connection metadata object not found')), 'operation')
  assert.equal(connectionFailure(Object.assign(new Error('lost'), { code: 'ECONNRESET' })), 'network')
  assert.equal(connectionFailure({ sqlState: '08006' }), 'network')
})

test('DDL cancellation preserves an acknowledged step and never dispatches the next statement', async () => {
  const controller = new AbortController(), sent = []
  const result = await runDdlSteps({ signal: controller.signal, steps: [{ sql: 'DDL A', state: 'pending' }, { sql: 'DDL B', state: 'pending' }],
    execute: async sql => { sent.push(sql); controller.abort() }, read: async () => { throw new Error('cancelled read must not start') }, dependencies: async () => {} })
  assert.deepEqual(sent, ['DDL A'])
  assert.equal(result.status, 'partial')
  assert.equal(result.steps[0].state, 'success')
  assert.equal(result.steps[1].state, 'pending')
})

test('Kafka target normalization preserves Host fingerprints and credential boundaries', () => {
  const a = { dialect: 'kafka', brokers: ['B:09092', 'a:9092', 'b:9092'], tls: true, saslMechanism: 'plain', username: ' user ' }
  const b = { ...a, brokers: ['a:9092', 'b:9092'], username: 'user' }
  assert.deepEqual(kafkaTarget(a), kafkaTarget(b)); assert.equal(kafkaFingerprint(a), 'kafka\0a:9092\0b:9092\0true\0plain\0user\0')
  const saved = { ...b, caDigest: 'a'.repeat(64) }
  assert.equal(sameLogin(saved, b), true)
  assert.equal(sameLogin(saved, { ...b, tls: false }), false)
  assert.equal(sameLogin(saved, { ...b, username: 'other' }), false)
  assert.equal(sameLogin(saved, { ...b, caPem: '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----' }), false)
})

test('authentication requirements match all six source families', () => {
  for (const dialect of ['mysql', 'oracle', 'oceanbase-oracle']) assert.deepEqual(authenticationRequired({ dialect }), { username: true, password: true })
  for (const dialect of ['sqlite', 'redis', 'nacos', 'kafka']) assert.deepEqual(authenticationRequired({ dialect }), { username: false, password: false })
  assert.equal(authenticationRequired({ dialect: 'kafka', saslMechanism: 'plain' }).password, true)
})

test('unknown dialects are not forced to carry credentials', () => {
  assert.deepEqual(authenticationRequired({ dialect: 'not-a-dialect' }), { username: false, password: false })
})

test('legacy submission adapter preserves create, update and failures', async () => {
  const input = { dialect: 'mysql' }, calls = [], bridge = { connect: async body => { calls.push(body); return { id: 'new' } }, updateConnection: async (id, body) => ({ id, body }) }
  assert.equal((await submitConnection(bridge, input)).id, 'new'); assert.equal(calls[0], input)
  assert.deepEqual(await submitConnection(bridge, input, 'old'), { id: 'old', body: input })
  await assert.rejects(submitConnection({ connect: async () => { throw new Error('failed') } }, input), /failed/)
})

/** 各驱动真实回传形态（2026-12-12 抓取）：测试连接结果必须压成同一形状。 */
const drivers = [
  ['mysql', '8.0.36-0ubuntu0.22.04.1', '8.0.36'],
  ['mysql-tidb', '5.7.25-TiDB-v7.5.0', '7.5.0'],
  ['postgresql', 'PostgreSQL 16.2 on x86_64-pc-linux-gnu, compiled by gcc (GCC) 12.2.0, 64-bit', '16.2'],
  ['oracle', 'Oracle Database 19c Enterprise Edition Release 19.0.0.0.0 - Production', '19.0.0.0.0'],
  ['oceanbase-oracle', 'Oracle Database 19c Enterprise Edition Release 19.0.0.0.0 - Production', '19.0.0.0.0'],
  ['oceanbase-mysql', '5.7.25-OceanBase_CE-v4.2.1.4', '4.2.1.4'],
  ['sqlserver', 'Microsoft SQL Server 2022 (RTM-CU12) (KB5033663) - 16.0.4085.2 (X64)\r\n\tDec  4 2023 14:19:16\r\n\tCopyright (C) 2020 Microsoft Corporation\r\n\tStandard Edition (64-bit) on Linux', '16.0.4085.2'],
  ['sqlite', '3.45.1', '3.45.1'],
  ['redis', 'Redis 7.2.4', '7.2.4'],
  ['kafka', 'Kafka', 'Kafka'],
  ['nacos', '2.4.3 API', '2.4.3'],
]

test('every driver version collapses to a short numeric version', () => {
  for (const [name, raw, expected] of drivers) {
    assert.equal(shortVersion(raw), expected, `${name}: ${raw}`)
    assert.ok(shortVersion(raw).length <= VERSION_MAX, `${name}: 版本不超过 ${VERSION_MAX} 字符`)
  }
})

test('success line keeps the fixed three-part shape and never grows with driver text', () => {
  for (const [name, raw] of drivers) {
    const line = connectionTestSuccess(raw, 12)
    assert.equal(line, `连接成功 · ${shortVersion(raw)} · 12 ms`, name)
    assert.ok(line.length <= 40, `${name}: 成功文案 ≤ 40 字符（实际 ${line.length}）`)
    assert.equal(line.includes('\n'), false, `${name}: 不含换行`)
  }
  assert.equal(connectionTestSuccess('', 3), '连接成功 · 已连接 · 3 ms')
  assert.equal(connectionTestSuccess('8.0.36', Number.NaN), '连接成功 · 8.0.36 · 0 ms')
  assert.equal(connectionTestSuccess('8.0.36', -4), '连接成功 · 8.0.36 · 0 ms')
})

test('failure text keeps only the first line and clips long driver errors', () => {
  const sqlserver = new Error('Failed to connect to 10.0.0.8:1433 in 15000ms\r\nError: connect ECONNREFUSED 10.0.0.8:1433\r\n    at TCPConnectWrap.afterConnect')
  assert.equal(connectionFailureText(sqlserver), 'Failed to connect to 10.0.0.8:1433 in 15000ms')
  assert.equal(connectionFailureText('ORA-12541: TNS:no listener'), 'ORA-12541: TNS:no listener')
  assert.equal(connectionFailureText(new Error('')), '连接失败，请检查连接信息。')
  assert.equal(connectionFailureText(undefined), '连接失败，请检查连接信息。')
  const long = 'x'.repeat(FAILURE_MAX + 30)
  assert.equal(connectionFailureText(long).length, FAILURE_MAX + 1)
  assert.ok(connectionFailureText(long).endsWith('…'))
  assert.equal(connectionFailureText(long).includes('\n'), false)
})

test('long failure keeps user@host when identity would be clipped', () => {
  const error = new Error(`Access denied ${'x'.repeat(150)} for user 'app_ro'@'10.20.3.18'`)
  const line = connectionFailureText(error)
  assert.ok(line.includes("'app_ro'@'10.20.3.18'"), `应保留定位段（实际：${line}）`)
  assert.ok(line.endsWith("'app_ro'@'10.20.3.18'"), `定位段压到尾部、前部省略（实际：${line}）`)
  assert.ok(line.includes('…'), '截断处保留省略号')
  assert.ok(line.length <= FAILURE_MAX, `整行不超过 ${FAILURE_MAX}（实际 ${line.length}）`)
  assert.ok(line.length <= 48, `压短到单行结果区可完整显示（实际 ${line.length}）`)
  assert.equal(line.startsWith('Access denied'), true)
  // 身份段本来就在截断点之前时，维持普通首段截断。
  const early = new Error(`Access denied for user 'app'@'10.0.0.9' ${'y'.repeat(150)}`)
  assert.equal(connectionFailureText(early), `${early.message.slice(0, FAILURE_MAX)}…`)
})

test('status line helper shares the same clipping for tree labels', () => {
  assert.equal(singleLineText('  连接超时\n第二行  '), '连接超时')
  assert.equal(singleLineText('a'.repeat(10), 4), 'aaaa…')
})
}

// ---- connection-scheduler.test.mjs ----
{
test('global query reservations are atomic and preserve two manual slots', async () => {
  const scheduler = new ConnectionScheduler(3, 16, 2, 14)
  const permits = await Promise.all(Array.from({length:14}, (_, i) => scheduler.acquire(String(i), 'background')))
  let started = false
  const waiting = scheduler.acquire('ai-waiting', 'background').then(p => {started = true; return p})
  const manual = await Promise.all([scheduler.acquire('manual-a'), scheduler.acquire('manual-b')])
  await Promise.resolve()
  assert.equal(started, false)
  manual[0].release()
  await Promise.resolve()
  assert.equal(started, false)
  permits[0].release(); permits[1].release()
  ;(await waiting).release()
  for (const p of [...permits, ...manual]) p.release()
  scheduler.close()
})

test('connection opening reserves two slots for human work', async () => {
  const scheduler = new ConnectionScheduler(1, 6, 1, 4)
  const recoveries = await Promise.all(Array.from({length:4}, (_, i) => scheduler.acquire(String(i), 'background')))
  let fifthStarted = false
  const fifth = scheduler.acquire('fifth', 'background').then(p => {fifthStarted = true; return p})
  const manual = await Promise.all([scheduler.acquire('new-login'), scheduler.acquire('test-login')])
  assert.equal(fifthStarted, false)
  recoveries.forEach(p => p.release())
  ;(await fifth).release()
  manual.forEach(p => p.release())
  scheduler.close()
})

test('queued reads rotate connections and cancellation releases no occupied slot', async () => {
  const scheduler = new ConnectionScheduler(1, 1, 1, 1)
  const first = await scheduler.acquire('a')
  const order = []
  const a = scheduler.acquire('a').then(p => {order.push('a'); return p})
  const b = scheduler.acquire('b').then(p => {order.push('b'); return p})
  const controller = new AbortController()
  const cancelled = scheduler.acquire('c', 'manual', controller.signal)
  controller.abort()
  await assert.rejects(cancelled, /取消/)
  first.release()
  ;(await b).release()
  ;(await a).release()
  assert.deepEqual(order, ['b','a'])
  assert.equal(scheduler.active('c'), 0)
  scheduler.close()
})

test('recovery backoff stays at sixty seconds and jitter is bounded', () => {
  const expected = [500,1000,2000,5000,15000,30000,60000,60000,60000]
  assert.deepEqual(expected.map((_, i) => recoveryDelay(i, () => .5)), expected)
  expected.forEach((delay, i) => {assert.equal(recoveryDelay(i, () => 0), delay * .8); assert.equal(recoveryDelay(i, () => 1), delay * 1.2)})
})

test('structured transport failures do not conflate object ACLs with authentication', () => {
  assert.equal(connectionFailure({name:'KafkaJSTopicAuthorizationFailed'}), 'permission')
  assert.equal(connectionFailure({code:'authentication'}), 'authentication')
  assert.equal(connectionFailure({code:'ECONNRESET', category:'database'}), 'network')
  assert.equal(connectionFailure({code:'CERT_HAS_EXPIRED'}), 'configuration')
  assert.equal(connectionFailure({code:'ORA-00942',message:'object does not exist'}), 'operation')
  assert.equal(connectionFailure({name:'KafkaJSNumberOfRetriesExceeded',cause:{name:'KafkaJSConnectionError'}}), 'network')
  assert.equal(connectionFailure({code:'remote',message:'Nacos 请求失败（HTTP 503）。'}), 'operation')
})

test('queue expiry reports a distinct undispatched stage and leaves the permit with its owner', async () => {
  for (const kind of ['catalog','data']) {
    const scheduler = new ConnectionScheduler(1, 2, 1, 1, 5, undefined, false, kind)
    const permit = await scheduler.acquire('first')
    await assert.rejects(scheduler.acquire('first'), error =>
      error.stage === kind + '-queue' && error.effect === 'none' && error.phase === 'check' && error.queueMs >= 0)
    assert.equal(scheduler.active('first'), 1)
    const independent = await scheduler.acquire('second')
    independent.release()
    permit.release()
    scheduler.close()
  }
})

// —— A2 拆码：排队连坐不再是 connection_stale ——

test('should reject queued claims with queue_drained instead of connection_stale when the connection changes', async () => {
  const scheduler = new ConnectionScheduler(1, 2, 1, 1)
  const permit = await scheduler.acquire('a')
  const waiting = scheduler.acquire('a')
  scheduler.cancel('a')
  await assert.rejects(waiting, error => error.code === 'queue_drained' && /排队请求已中断/.test(error.message))
  permit.release()
  scheduler.close()
})

test('should classify split codes as retryable without flipping connection state', () => {
  // Arrange/Act/Assert：三种拆码事件的 AI 工具信封必须归类正确。
  for (const [message, expectedCategory, expectedRetryable] of [
    ['资源已变化，已丢弃迟到结果。', 'retryable', true],
    ['排队请求已中断，请重试。', 'retryable', true],
    ['连接载体已断开，请重试。', 'connection-changed', false],
  ]) {
    const envelope = JSON.parse(aiToolFailure('database_query', Object.assign(new Error(message), { code: inferConnectionErrorCode(message) })))
    assert.equal(envelope.category, expectedCategory, message)
    assert.equal(envelope.retryable, expectedRetryable, message)
    if (expectedRetryable) assert.equal(envelope.next[0].tool, 'database_query', message)
  }
})
}
