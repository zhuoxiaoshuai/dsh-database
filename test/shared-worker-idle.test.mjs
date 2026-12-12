import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { ConnectionRecovery } from '../src/host/connection-recovery.ts'

/** 假共享载体：记录发出的消息、terminate 与 unref/ref 次数。 */
function fakeWorker() {
  const worker = new EventEmitter()
  worker.sent = []
  worker.terminated = 0
  worker.unrefs = 0
  worker.refs = 0
  worker.threadId = 7
  worker.postMessage = value => { worker.sent.push(value) }
  worker.terminate = () => { worker.terminated += 1; worker.threadId = -1; return Promise.resolve(0) }
  worker.unref = () => { worker.unrefs += 1 }
  worker.ref = () => { worker.refs += 1 }
  return worker
}

function recoveryFor(worker, sharedIdleMs) {
  const sharedWorkers = new Map([['redis-worker.mjs', { worker, refs: 1 }]])
  const host = {
    closed: false, inflight: 0, rows: new Map([['c1', { desiredState: 'online', settings: { dialect: 'redis' } }]]), requests: new Map(),
    requestDepth: () => 0, sharedWorkers, maintaining: new Set(),
    readSlots: { active: () => 0 }, catalogSlots: { active: () => 0 },
    laneMetrics: { tracing: false, record() {} },
    record: () => ({ retryAttempts: 0, resourceRetries: new Map(), resourceBackoff: new Map() }),
    clearRetry: () => false, entry: () => undefined, bump() {}, layout: () => ({ workbenches: {} }),
    isChanging: () => false, beginConnection() { throw new Error('unexpected') },
    idleGap: () => undefined, markIdle() {}, busyAdd() {}, busyDone() {},
    quarantineRequest: async () => {}, assertAttempt() {},
  }
  return { recovery: new ConnectionRecovery(host, { sharedIdleMs }), sharedWorkers }
}

test('共享载体末位释放只销毁桶，线程进入空闲保活', async () => {
  const worker = fakeWorker()
  const { recovery, sharedWorkers } = recoveryFor(worker, 60_000)
  await recovery.releaseWorker(worker, 'c1')
  assert.equal(worker.terminated, 0, '末位释放不能立刻销毁线程，否则下一次连接要重付驱动加载')
  assert.deepEqual(worker.sent, [{ requestId: 'release-c1', action: 'shutdown', connectionId: 'c1' }], '必须仍按连接关闭桶，凭据与物理连接不能留着')
  assert.equal(sharedWorkers.get('redis-worker.mjs')?.refs, 0, '空闲载体要保留登记，下一次连接才能 reuse')
  assert.equal(worker.unrefs, 1, '保活期间不阻塞宿主退出')
})

test('空闲保活到期后回收线程并摘除登记', async () => {
  const worker = fakeWorker()
  const { recovery, sharedWorkers } = recoveryFor(worker, 20)
  await recovery.releaseWorker(worker, 'c1')
  await new Promise(resolve => setTimeout(resolve, 60))
  assert.equal(worker.terminated, 1)
  assert.equal(sharedWorkers.has('redis-worker.mjs'), false)
})

test('新连接接手空闲载体时撤销保活并重新计入进程存活', async () => {
  const worker = fakeWorker()
  const { recovery, sharedWorkers } = recoveryFor(worker, 20)
  await recovery.releaseWorker(worker, 'c1')
  sharedWorkers.get('redis-worker.mjs').refs = 1
  recovery.clearSharedIdle(worker)
  assert.equal(worker.refs, 1)
  await new Promise(resolve => setTimeout(resolve, 60))
  assert.equal(worker.terminated, 0, '已接手的载体不能被保活计时器回收')
  assert.equal(sharedWorkers.has('redis-worker.mjs'), true)
})

test('空闲载体线程自行退出后不留在登记里', async () => {
  const worker = fakeWorker()
  const { recovery, sharedWorkers } = recoveryFor(worker, 60_000)
  await recovery.releaseWorker(worker, 'c1')
  worker.threadId = -1
  worker.emit('exit', 0)
  assert.equal(sharedWorkers.has('redis-worker.mjs'), false, '死载体必须摘掉，否则下一次连接会把消息投进已退出的线程')
})
