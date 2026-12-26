import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { emptyExecutionDocument, updateExecutionDocument } from '../../../src/shared/execution-document.ts'
import { produceKafkaMessage, produceKafkaBatch, produceKafkaTombstone, createKafkaTopic, deleteKafkaTopic, createKafkaPartitions, setKafkaGroupOffsets, kafkaTimeOffsets } from '../../../src/host/data-sources/kafka/driver.mjs'
import { EventEmitter } from 'node:events'
import { ConnectionService } from '../../../src/host/connection-service.ts'
import { ExecutionStore } from '../../../src/host/execution-store.ts'
import { hostDeadlineFor } from '../../../src/host/request-timeouts.mjs'
import { temporaryDirectory } from '../../support/temp-dir.mjs'

// ---- kafka-operations.test.mjs ----
{
function producerRuntime(send) {
  return {
    admin: { async fetchTopicMetadata() { return { topics: [{ name: 'dsh-test-demo', partitions: [{ partitionId: 0 }] }] } } },
    kafka: { producer() { return { async connect() {}, send, async disconnect() {} } } },
  }
}

test('Kafka document accepts bounded binary drafts without raising other source limits', () => {
  const text = 'x'.repeat(90_000)
  assert.equal(updateExecutionDocument(emptyExecutionDocument('kafka'), text, 'ai').text.length, text.length)
  assert.throws(() => updateExecutionDocument(emptyExecutionDocument('mysql'), text, 'ai'), /长度上限/)
})

test('binary key, value and repeated headers reach Kafka unchanged', async () => {
  let sent
  const runtime = producerRuntime(async input => { sent = input; return [{ topicName: 'dsh-test-demo', partition: 0, baseOffset: '9', errorCode: 0 }] })
  const result = await produceKafkaMessage(runtime, { kind: 'produce', topic: 'dsh-test-demo', key: { base64: '/w==' },
    value: { base64: 'AAEC' }, headers: { trace: [{ base64: '/wA=' }, 'text'] } })
  assert.deepEqual([...sent.messages[0].key], [255])
  assert.deepEqual([...sent.messages[0].value], [0, 1, 2])
  assert.deepEqual(sent.messages[0].headers.trace.map(part => [...part]), [[255, 0], [...Buffer.from('text')]])
  assert.equal(result.valueBytes, 3)
  assert.ok(!JSON.stringify(result).includes('AAEC'))
})

test('batch stops at first uncertain message and retains earlier acknowledgements', async () => {
  let calls = 0, progress
  const runtime = producerRuntime(async () => {
    calls++
    if (calls === 2) throw new Error('lost ack')
    return [{ topicName: 'dsh-test-demo', partition: 0, baseOffset: '7', errorCode: 0 }]
  })
  const result = await produceKafkaBatch(runtime, { topic: 'dsh-test-demo', messages: [{ value: 'a' }, { value: 'b' }, { value: 'c' }] }, undefined, item => { progress = item })
  assert.equal(calls, 2)
  assert.equal(result.status, 'unknown')
  assert.equal(result.failedIndex, 1)
  assert.equal(result.notSent, 1)
  assert.equal(result.receipts[0].baseOffset, '7')
  assert.equal(progress.receipts.length, 1)
})

test('tombstone sends an actual null value only to a compacted topic', async () => {
  let sent, policy = 'delete'
  const runtime = producerRuntime(async input => { sent = input; return [{ topicName: 'dsh-test-demo', partition: 0, baseOffset: '10', errorCode: 0 }] })
  runtime.admin.describeConfigs = async () => ({ resources: [{ resourceName: 'dsh-test-demo', errorCode: 0,
    configEntries: [{ configName: 'cleanup.policy', configValue: policy, isDefault: false, isSensitive: false }] }] })
  await assert.rejects(produceKafkaTombstone(runtime, { kind: 'tombstone', topic: 'dsh-test-demo', key: 'k' }), error => error.effect === 'none')
  assert.equal(sent, undefined)
  policy = 'compact'
  const receipt = await produceKafkaTombstone(runtime, { kind: 'tombstone', topic: 'dsh-test-demo', key: 'k' })
  assert.equal(sent.messages[0].value, null)
  assert.equal(receipt.kind, 'tombstone')
})

test('topic creation validates before mutating and checks metadata afterwards', async () => {
  const calls = []
  const runtime = { admin: {
    async describeCluster() { return { brokers: [{ nodeId: 1 }] } },
    async createTopics(input) { calls.push(input); return true },
    async fetchTopicMetadata() { return { topics: [{ name: 'dsh-test-demo', partitions: [{ partitionId: 0 }] }] } },
  } }
  const result = await createKafkaTopic(runtime, { topic: 'dsh-test-demo', partitions: 1, replicationFactor: 1, cleanupPolicy: 'compact' })
  assert.deepEqual(calls.map(item => item.validateOnly), [true, undefined])
  assert.equal(result.partitionCount, 1)
  assert.equal(result.acknowledged, true)
})

test('Kafka topic deletion does not turn metadata transport failures into success', async () => {
  let reads = 0
  const runtime = { admin: {
    async fetchTopicMetadata() { if (++reads > 1) throw new Error('network'); return { topics: [{ name: 'orders', partitions: [{}] }] } },
    async deleteTopics() {},
  } }
  await assert.rejects(deleteKafkaTopic(runtime, { topic: 'orders' }), error => error.effect === 'unknown')
})

test('Kafka partition expansion verifies the requested count', async () => {
  let reads = 0
  const runtime = { admin: {
    async fetchTopicMetadata() { return { topics: [{ name: 'orders', partitions: Array(reads++ === 0 ? 2 : 2) }] } },
    async createPartitions() { return true },
  } }
  await assert.rejects(createKafkaPartitions(runtime, { topic: 'orders', partitions: 3 }), error => error.effect === 'unknown')
  reads = 0
  runtime.admin.fetchTopicMetadata = async () => ({ topics: [{ name: 'orders', partitions: Array(reads++ === 0 ? 2 : 3) }] })
  assert.equal((await createKafkaPartitions(runtime, { topic: 'orders', partitions: 3 })).acknowledged, true)
})
}

// ---- kafka-partial-interruption.test.mjs ----
{
for (const interruption of ['abort', 'execution-cancel', 'exit', 'error', 'terminal-error', 'invalid-reply', 'timeout']) test(`Kafka batch preserves confirmed prefix on ${interruption}, without replay or terminal upgrade`, async t => {
  const directory = temporaryDirectory(t, 'kafka-partial-')
  const executions = new ExecutionStore(directory)
  let worker, ready, dispatches = 0, requestId
  const progressReady = new Promise(resolve => { ready = resolve })
  const receipt = { index: 0, partition: 0, baseOffset: '42', acknowledged: true }
  class ControlledWorker extends EventEmitter {
    postMessage(message) {
      if (message.cancel) return
      if (!message.requestId) { queueMicrotask(() => this.emit('message', { ready: true, ok: true, result: { version: 'fixture', health: 'ready', database: '' } })); return }
      dispatches++; requestId = message.requestId
      queueMicrotask(() => { this.emit('message', { requestId, progress: { kind: 'produce-batch', topic: 'demo', receipts: [receipt], failedIndex: 1, notSent: 0, status: 'unknown' } }); ready() })
    }
    async terminate() { this.emit('exit', 0); return 0 }
  }
  const service = new ConnectionService(() => true, directory, undefined, undefined, executions, undefined, () => (worker = new ControlledWorker()))
  t.after(async () => { await service.dispose(); executions.dispose() })
  const connection = await service.open({ dialect: 'kafka', name: 'fixture', brokers: ['127.0.0.1:9092'], tls: false, saslMechanism: 'none', environment: 'sit' }, false)
  if (interruption === 'timeout') t.mock.timers.enable({ apis: ['setTimeout'] })
  const abort = new AbortController()
  const text = 'PRODUCE_BATCH {"topic":"demo","messages":[{"value":"a"},{"value":"b"}]}'
  const document = service.getExecutionDocument(connection.id, connection.generation)
  const updated = service.updateExecutionDocument(connection.id, text, 'user', document.revision, connection.generation)
  const events = [], emit = executions.emitWorkbench.bind(executions)
  executions.emitWorkbench = (owner, event) => { events.push(event); emit(owner, event) }
  const pending = service.executeText({ owner: 'owner', connectionId: connection.id, generation: connection.generation, text, signal: abort.signal, initiator: 'user', queryRevision: updated.revision }).catch(error => error)
  await progressReady
  if (interruption === 'abort') abort.abort()
  if (interruption === 'execution-cancel') executions.cancel(executions.list('owner')[0].executionId, true)
  if (interruption === 'exit') worker.emit('exit', 1)
  if (interruption === 'error') worker.emit('error', new Error('fixture transport closed'))
  if (interruption === 'terminal-error') worker.emit('message', { requestId, error: 'fixture batch failed', effect: 'none' })
  if (interruption === 'invalid-reply') worker.emit('message', { requestId, error: 42 })
  if (interruption === 'timeout') t.mock.timers.tick(hostDeadlineFor('kafka-produce-batch') + 1)
  const error = await pending
  assert.equal(error.executionStatus, 'unknown')
  assert.equal(error.sourceResult.executionStatus, 'unknown')
  assert.deepEqual(error.sourceResult.receipts, [receipt])
  const stored = executions.get(error.executionId, true)
  assert.equal(stored.status, 'unknown')
  assert.equal(stored.resultEnvelope.status, 'unknown')
  assert.deepEqual(stored.resultEnvelope.payload.receipts, [receipt])
  assert.equal(executions.latestDisplay(connection.id, 'owner').executionId, error.executionId)
  if (!['exit', 'error', 'timeout'].includes(interruption)) {
    const finished = events.filter(event => event.type === 'EXECUTION_FINISHED')
    assert.equal(finished.length, 1)
    assert.equal(finished[0].status, 'unknown')
    assert.deepEqual(finished[0].sourceResult.receipts, [receipt])
  }
  assert.equal(events.filter(event => event.type === 'EXECUTION_FINISHED' && event.status === 'succeeded').length, 0)
  worker.emit('message', { requestId, result: { kind: 'produce-batch', topic: 'demo', status: 'succeeded', receipts: [receipt, { index: 1, partition: 0, baseOffset: '43', acknowledged: true }], notSent: 0 } })
  const after = executions.get(error.executionId, true)
  assert.equal(after.status, 'unknown')
  assert.deepEqual(after.resultEnvelope.payload.receipts, [receipt])
  assert.equal(dispatches, 1)
})
}

// ---- offset-mutation.test.mjs ----
{
test('offset mutation rejects changed old position and uses high for no later timestamp', async () => {
  let current = '4', setInput
  const runtime = { admin: {
    async fetchTopicMetadata() { return { topics: [{ name: 'dsh-test-demo', partitions: [{ partitionId: 0 }] }] } },
    async describeGroups() { return { groups: [{ groupId: 'g', state: 'Empty', members: [] }] } },
    async fetchOffsets() { return [{ topic: 'dsh-test-demo', partitions: [{ partition: 0, offset: current }] }] },
    async fetchTopicOffsets() { return [{ partition: 0, low: '0', high: '10' }] },
    async fetchTopicOffsetsByTimestamp() { return [{ partition: 0, offset: '-1' }] },
    async setOffsets(input) { setInput = input; current = input.partitions[0].offset },
  } }
  await assert.rejects(setKafkaGroupOffsets(runtime, { groupId: 'g', topic: 'dsh-test-demo', expected: { 0: '3' }, offsets: { 0: '5' } }), error => error.effect === 'none')
  assert.equal(setInput, undefined)
  const result = await setKafkaGroupOffsets(runtime, { groupId: 'g', topic: 'dsh-test-demo', expected: { 0: '4' }, timestamp: 1760000000000, partitions: [0] })
  assert.deepEqual(setInput.partitions, [{ partition: 0, offset: '10' }])
  assert.deepEqual(result.after, { 0: '10' })
  const positions = await kafkaTimeOffsets(runtime, { topic: 'dsh-test-demo', timestamp: 1760000000000 })
  assert.equal(positions.partitions[0].noLaterMessage, true)
})

function offsetFixture({ onChange } = {}) {
  const positions = new Map()
  let describes = 0, fetches = 0
  const runtime = { admin: {
    async describeGroups() { describes++; return { groups: [{ groupId: 'g', state: 'Empty', members: [] }] } },
    async fetchOffsets({ topics: [name] }) { fetches++; return [{ topic: name, partitions: [{ partition: 0, offset: positions.get(name) ?? '4' }] }] },
    async fetchTopicOffsets() { return [{ partition: 0, low: '0', high: '10' }] },
    async setOffsets(input) { await onChange?.(input); positions.set(input.topic, input.partitions[0].offset) },
  } }
  return { runtime, counts: () => ({ describes, fetches }) }
}

test('offset mutation rechecks group emptiness after asynchronous target calculation', async () => {
  const fixture = offsetFixture()
  const describe = fixture.runtime.admin.describeGroups
  fixture.runtime.admin.describeGroups = async (...args) => {
    const result = await describe(...args)
    if (fixture.counts().describes === 2) result.groups[0] = { groupId: 'g', state: 'Stable', members: [{}] }
    return result
  }
  let writes = 0
  fixture.runtime.admin.setOffsets = async () => { writes++ }
  await assert.rejects(setKafkaGroupOffsets(fixture.runtime, { groupId: 'g', topic: 'dsh-test-demo', expected: { 0: '4' }, offsets: { 0: '5' } }),
    error => error.effect === 'none')
  assert.equal(writes, 0)
  assert.equal(fixture.counts().describes, 2)
})

test('offset mutation rechecks expected old position immediately before dispatch', async () => {
  const fixture = offsetFixture()
  const fetch = fixture.runtime.admin.fetchOffsets
  fixture.runtime.admin.fetchOffsets = async (...args) => {
    const result = await fetch(...args)
    if (fixture.counts().fetches === 2) result[0].partitions[0].offset = '6'
    return result
  }
  let writes = 0
  fixture.runtime.admin.setOffsets = async () => { writes++ }
  await assert.rejects(setKafkaGroupOffsets(fixture.runtime, { groupId: 'g', topic: 'dsh-test-demo', expected: { 0: '4' }, offsets: { 0: '5' } }),
    /已提交位置已变化/)
  assert.equal(writes, 0)
  assert.equal(fixture.counts().fetches, 2)
})

test('concurrent offset mutations serialize and the second expected check rejects the stale write', async () => {
  let release, entered
  const gate = new Promise(resolve => { release = resolve })
  const started = new Promise(resolve => { entered = resolve })
  const fixture = offsetFixture({ onChange: async () => { entered(); await gate } })
  const first = setKafkaGroupOffsets(fixture.runtime, { groupId: 'g', topic: 'dsh-test-demo', expected: { 0: '4' }, offsets: { 0: '5' } })
  await started
  const second = setKafkaGroupOffsets(fixture.runtime, { groupId: 'g', topic: 'dsh-test-demo', expected: { 0: '4' }, offsets: { 0: '6' } })
  await new Promise(resolve => setImmediate(resolve))
  release()
  assert.equal((await first).acknowledged, true)
  await assert.rejects(second, error => error.effect === 'none')
  assert.deepEqual(fixture.counts(), { describes: 3, fetches: 4 })
})

test('cancelling a queued offset mutation removes it without blocking the next request', async () => {
  let release, entered
  const gate = new Promise(resolve => { release = resolve })
  const started = new Promise(resolve => { entered = resolve })
  const fixture = offsetFixture({ onChange: async () => { entered(); await gate } })
  const first = setKafkaGroupOffsets(fixture.runtime, { groupId: 'g', topic: 'dsh-test-demo', expected: { 0: '4' }, offsets: { 0: '5' } })
  await started
  const controller = new AbortController()
  const cancelled = setKafkaGroupOffsets(fixture.runtime, { groupId: 'g', topic: 'dsh-test-demo', expected: { 0: '5' }, offsets: { 0: '6' } }, controller.signal)
  controller.abort()
  const third = setKafkaGroupOffsets(fixture.runtime, { groupId: 'g', topic: 'dsh-test-demo', expected: { 0: '5' }, offsets: { 0: '7' } })
  release()
  const [firstResult, thirdResult] = await Promise.all([first, third.catch(error => error)])
  assert.equal(firstResult.after['0'], '5')
  if (thirdResult instanceof Error) assert.equal(thirdResult.effect, 'none')
  else assert.equal(thirdResult.after['0'], '7')
  await assert.rejects(cancelled, /取消/)
  assert.deepEqual(fixture.counts(), { describes: 4, fetches: 6 })
})

test('offset mutation cancellation after dispatch waits for native settlement and never retries', async () => {
  let release, entered, writes = 0
  const gate = new Promise(resolve => { release = resolve })
  const started = new Promise(resolve => { entered = resolve })
  const controller = new AbortController()
  const fixture = offsetFixture({ onChange: async () => { writes++; entered(); await gate } })
  let settled = false
  const pending = setKafkaGroupOffsets(fixture.runtime, { groupId: 'g', topic: 'dsh-test-demo', expected: { 0: '4' }, offsets: { 0: '5' } }, controller.signal)
  pending.then(() => { settled = true }, () => { settled = true })
  await started
  controller.abort()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(settled, false)
  release()
  assert.equal((await pending).acknowledged, true)
  assert.equal(writes, 1)
})

test('offset mutation queues isolate unrelated topics and connections', async () => {
  let release, entered
  const gate = new Promise(resolve => { release = resolve })
  const started = new Promise(resolve => { entered = resolve })
  const firstFixture = offsetFixture({ onChange: async input => { if (input.topic === operation.topic) { entered(); await gate } } })
  const otherConnection = offsetFixture()
  const operation = { groupId: 'g', topic: 'dsh-test-demo', expected: { 0: '4' }, offsets: { 0: '5' } }
  const first = setKafkaGroupOffsets(firstFixture.runtime, operation)
  await started
  assert.equal((await setKafkaGroupOffsets(firstFixture.runtime, { ...operation, topic: 'other' })).acknowledged, true)
  assert.equal((await setKafkaGroupOffsets(otherConnection.runtime, operation)).acknowledged, true)
  release()
  assert.equal((await first).acknowledged, true)
})
}
