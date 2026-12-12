import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { ConnectionCatalogGateway } from '../src/host/connection-catalog-gateway.ts'
import { LaneMetrics } from '../src/host/worker-lane.ts'
import { isValidSourceRuntime } from '../src/host/data-sources/runtime-contract.mjs'
import { mysqlRuntime } from '../src/host/data-sources/mysql/runtime.mjs'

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
