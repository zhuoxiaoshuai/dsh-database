import test from 'node:test'
import { OracleResourceBudget } from '../../../src/host/oracle-resource-budget.ts'
import { HOST_TIMEOUTS } from '../../../src/host/request-timeouts.mjs'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { ConnectionCatalogGateway } from '../../../src/host/connection-catalog-gateway.ts'
import { LaneMetrics } from '../../../src/host/worker-lane.ts'
import { isValidSourceRuntime } from '../../../src/host/data-sources/runtime-contract.mjs'
import { mysqlRuntime } from '../../../src/host/data-sources/mysql/runtime.mjs'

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
    idleGap: () => 0, markIdle: () => {}, busyAdd: () => {}, busyDone: () => {}, hasEntry: () => true,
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
