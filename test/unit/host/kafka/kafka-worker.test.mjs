import test from 'node:test'
import assert from 'node:assert/strict'
import { peekKafkaPartition } from '../../../../src/host/data-sources/kafka/driver.mjs'
import { withKafkaReadScope } from '../../../../src/host/data-sources/kafka/operation-scope.mjs'
import { describeKafkaTopic, setKafkaGroupOffsets } from '../../../../src/host/data-sources/kafka/driver.mjs'
import { EventEmitter } from 'node:events'
import { createSourceRuntime, sourceAdapter } from '../../../../src/host/source-runtime.mjs'

test('Kafka PEEK seeks before collecting messages and never commits a group offset', async () => {
  let onMessage, seeked = false, stopped = 0, disconnected = 0, committed = 0, deleted = []
  const consumer = {
    async connect() {}, async subscribe() {},
    async run({ autoCommit, eachMessage }) { assert.equal(autoCommit, false); onMessage = eachMessage },
    seek({ offset }) {
      assert.equal(offset, '0'); seeked = true
      queueMicrotask(async () => {
        await onMessage({ topic: 'demo', partition: 0, message: { offset: '0', timestamp: '1', key: null, value: Buffer.from('one'), headers: {} } })
        await onMessage({ topic: 'demo', partition: 0, message: { offset: '1', timestamp: '2', key: Buffer.alloc(0), value: Buffer.from('two'), headers: {} } })
      })
    },
    async stop() { stopped += 1 }, async disconnect() { disconnected += 1 },
    async commitOffsets() { committed += 1 },
    async commitOffsetsIfNecessary() { committed += 1 },
  }
  const runtime = { admin: { async fetchTopicOffsets() { return [{ partition: 0, low: '0', high: '2' }] },
    async deleteGroups({ groupIds }) { deleted.push(...groupIds) } },
    kafka: { consumer: () => consumer } }
  const result = await peekKafkaPartition(runtime, { kind: 'peek', topic: 'demo', partition: 0, from: 'beginning', limit: 20 })
  assert.equal(seeked, true)
  assert.equal(result.complete, true)
  assert.deepEqual(result.messages.map(item => item.value.text), ['one', 'two'])
  assert.deepEqual([stopped, disconnected, committed], [1, 1, 0])
  assert.equal(deleted.length, 1)
  assert.match(deleted[0], /^dsh-peek-/)
  assert.equal(result.cleanupWarning, undefined)
})

function peekRuntime(consumer, deleteGroups = async () => {}) {
  return { admin: { async fetchTopicOffsets() { return [{ partition: 0, low: '0', high: '1' }] }, deleteGroups },
    kafka: { consumer: () => consumer } }
}

function collectingConsumer() {
  let receive
  return {
    async connect() {}, async subscribe() {},
    async run({ eachMessage }) { receive = eachMessage },
    seek() { queueMicrotask(() => receive({ topic: 'demo', partition: 0,
      message: { offset: '0', value: Buffer.from('one') } })) },
    async stop() {}, async disconnect() {},
  }
}

test('Kafka PEEK deletes its temporary group after stop and disconnect', async () => {
  const calls = []
  const result = await peekKafkaPartition(peekRuntime({ ...collectingConsumer(),
    async stop() { calls.push('stop') }, async disconnect() { calls.push('disconnect') } },
  async ({ groupIds }) => { calls.push('delete'); assert.match(groupIds[0], /^dsh-peek-/) }),
  { kind: 'peek', topic: 'demo', partition: 0, from: 'beginning', limit: 2 })
  assert.deepEqual(calls, ['stop', 'disconnect', 'delete'])
  assert.equal(result.complete, true)
  assert.equal(result.cleanupWarning, undefined)
})

test('Kafka PEEK retains a cleanup warning when temporary group deletion fails', async () => {
  const result = await peekKafkaPartition(peekRuntime(collectingConsumer(), async () => { throw new Error('DELETE ACL denied') }),
    { kind: 'peek', topic: 'demo', partition: 0, from: 'beginning', limit: 2 })
  assert.equal(result.complete, true)
  assert.match(result.cleanupWarning, /临时消费组 .* 删除失败/)
})

test('Kafka PEEK deletes the temporary group when consumer startup fails', async () => {
  let deleted
  const consumer = { ...collectingConsumer(), async connect() { throw new Error('connect failed') } }
  await assert.rejects(peekKafkaPartition(peekRuntime(consumer, async ({ groupIds }) => { deleted = groupIds }),
    { kind: 'peek', topic: 'demo', partition: 0, from: 'beginning', limit: 2 }), /connect failed/)
  assert.equal(deleted.length, 1)
  assert.match(deleted[0], /^dsh-peek-/)
})

test('Kafka PEEK still deletes its temporary group after cancellation', async () => {
  const controller = new AbortController()
  let deleted
  const consumer = { ...collectingConsumer(), seek() { queueMicrotask(() => controller.abort()) } }
  const result = await peekKafkaPartition(peekRuntime(consumer, async ({ groupIds }) => { deleted = groupIds }),
    { kind: 'peek', topic: 'demo', partition: 0, from: 'beginning', limit: 2 }, controller.signal)
  assert.equal(result.complete, false)
  assert.equal(result.reason, 'cancelled')
  assert.equal(deleted.length, 1)
})

test('Kafka PEEK bounds a stalled temporary group deletion', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let settled
  const pending = peekKafkaPartition(peekRuntime(collectingConsumer(), () => new Promise(() => {})),
    { kind: 'peek', topic: 'demo', partition: 0, from: 'beginning', limit: 2 })
  pending.then(value => { settled = value }, () => { settled = 'rejected' })
  await new Promise(resolve => setImmediate(resolve))
  t.mock.timers.tick(1000)
  const result = await pending
  assert.notEqual(settled, 'rejected')
  assert.equal(result.complete, true)
  assert.match(result.cleanupWarning, /临时消费组 .* 删除失败/)
})

test('Worker retains native offset capacity after cancellation and releases a removed queued request', async () => {
  let release, entered, writes = 0
  const gate = new Promise(resolve => { release = resolve })
  const started = new Promise(resolve => { entered = resolve })
  const positions = new Map()
  const runtime = { admin: {
    async describeGroups() { return { groups: [{ groupId: 'g', state: 'Empty', members: [] }] } },
    async fetchOffsets({ topics: [topic] }) { return [{ topic, partitions: [{ partition: 0, offset: positions.get(topic) ?? '4' }] }] },
    async fetchTopicOffsets() { return [{ partition: 0, low: '0', high: '10' }] },
    async setOffsets(input) { writes++; entered(); await gate; positions.set(input.topic, input.partitions[0].offset) },
  } }
  const port = new EventEmitter(), messages = []
  port.postMessage = message => messages.push(message)
  const source = createSourceRuntime({ port,
    adapter: sourceAdapter((request, { signal }) => setKafkaGroupOffsets(runtime, request.input, signal), {
      initialize: async () => {}, close: async () => {}, cancel: async () => {},
    }), resourceFor: request => `producer:${request.requestId}` })
  await source.start()
  const request = (requestId, offset) => ({ requestId, action: 'kafka-set-group-offsets',
    input: { groupId: 'g', topic: 'dsh-test-demo', expected: { 0: requestId === 'first' ? '4' : '5' }, offsets: { 0: offset } } })
  port.emit('message', request('first', '5'))
  await started
  port.emit('message', request('second', '6'))
  port.emit('message', { requestId: 'first', cancel: true })
  port.emit('message', { requestId: 'second', cancel: true })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(messages.some(message => message.requestId === 'first'), false)
  release()
  for (let i = 0; i < 100 && !(messages.some(message => message.requestId === 'first' && message.acknowledged)
    && messages.some(message => message.requestId === 'second' && message.cleanup)); i++) await new Promise(resolve => setImmediate(resolve))
  const receipt = messages.find(message => message.requestId === 'first' && message.acknowledged)
  assert.ok(receipt, JSON.stringify(messages))
  assert.equal(receipt.acknowledged, true)
  assert.deepEqual(messages.filter(message => message.cleanup).map(item => [item.requestId, item.cleanup.status]), [['second', 'released']])
  assert.equal(writes, 1)
  await source.close()
})

test('Kafka PEEK rejects an already cancelled request before accessing the broker', async () => {
  const controller = new AbortController(); controller.abort()
  let accessed = false
  await assert.rejects(peekKafkaPartition({ admin: { async fetchTopicOffsets() { accessed = true } } },
    { kind: 'peek', topic: 'demo', partition: 0, from: 'beginning', limit: 20 }, controller.signal), /取消/)
  assert.equal(accessed, false)
})

test('Kafka PEEK deadline also bounds a stalled consumer connect', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let stopped = 0, disconnected = 0
  const runtime = { admin: { async fetchTopicOffsets() { return [{ partition: 0, low: '0', high: '1' }] }, async deleteGroups() {} },
    kafka: { consumer: () => ({ connect: () => new Promise(() => {}),
      async stop() { stopped += 1 }, async disconnect() { disconnected += 1 } }) } }
  const pending = peekKafkaPartition(runtime, { kind: 'peek', topic: 'demo', partition: 0, from: 'beginning', limit: 1 }, undefined, 15)
  let settled
  pending.then(() => { settled = 'resolved' }, () => { settled = 'rejected' })
  t.mock.timers.tick(14)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(settled, undefined, '未到截止时间时不能提前结束')
  t.mock.timers.tick(1)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(settled, 'rejected', '到达截止时间后必须结束')
  await assert.rejects(pending, error => error.recycleWorker === true)
  assert.deepEqual([stopped, disconnected], [1, 1])
})

test('Kafka PEEK deadline includes stalled metadata lookup', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let consumerCreated = false
  const pending = peekKafkaPartition({ admin: { fetchTopicOffsets: () => new Promise(() => {}) },
    kafka: { consumer() { consumerCreated = true } } },
  { kind: 'peek', topic: 'demo', partition: 0, from: 'beginning', limit: 1 }, undefined, 15)
  let settled
  pending.then(() => { settled = 'resolved' }, () => { settled = 'rejected' })
  t.mock.timers.tick(14)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(settled, undefined, '未到截止时间时不能提前结束')
  t.mock.timers.tick(1)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(settled, 'rejected', '到达截止时间后必须结束')
  await assert.rejects(pending, /截止时间/)
  assert.equal(consumerCreated, false)
})

test('Kafka PEEK disables consumer restart and retains bounded partial data after a crash', async () => {
  let onMessage, onCrash, restart, disconnected = 0
  const consumer = {
    events: { CRASH: 'crash' },
    on(_event, callback) { onCrash = callback; return () => { onCrash = undefined } },
    async connect() {}, async subscribe() {},
    async run({ eachMessage, autoCommit }) { assert.equal(autoCommit, false); onMessage = eachMessage },
    seek() {
      queueMicrotask(async () => {
        await onMessage({ topic: 'demo', partition: 0, message: { offset: '0', value: Buffer.from('one') } })
        onCrash({ payload: { error: new Error('disconnected') } })
      })
    },
    async stop() {}, async disconnect() { disconnected += 1 },
  }
  const runtime = { admin: { async fetchTopicOffsets() { return [{ partition: 0, low: '0', high: '5' }] }, async deleteGroups() {} },
    kafka: { consumer(options) { restart = options.retry.restartOnFailure; return consumer } } }
  const result = await peekKafkaPartition(runtime, { kind: 'peek', topic: 'demo', partition: 0, from: 'beginning', limit: 20 })
  assert.equal(await restart(), false)
  assert.equal(result.reason, 'error')
  assert.equal(result.complete, false)
  assert.deepEqual(result.messages.map(item => item.value.text), ['one'])
  assert.equal(disconnected, 1)
  assert.equal(onCrash, undefined)
})

test('Kafka metadata cancellation discards a late response without starting another Admin call', async () => {
  let resolve, next = 0
  const abort = new AbortController()
  const pending = describeKafkaTopic({ admin: {
    fetchTopicMetadata: () => new Promise(done => { resolve = done }),
    fetchTopicOffsets: async () => { next += 1; return [] },
  } }, 'demo', abort.signal)
  abort.abort()
  await assert.rejects(pending, /取消/)
  resolve({ topics: [{ name: 'demo', partitions: [] }] })
  await new Promise(done => setImmediate(done))
  assert.equal(next, 0)
  await assert.rejects(withKafkaReadScope(undefined, read => read(() => new Promise(() => {})), 10), /截止时间/)
})

test('Kafka PEEK filters pre-seek, other partitions and duplicates; crossing initial high completes the fixed range', async () => {
  let receive
  const message = offset => ({ topic: 'demo', partition: 0, message: { offset, value: Buffer.from(offset) } })
  const consumer = {
    async connect() {}, async subscribe() {},
    async run({ eachMessage }) { receive = eachMessage; await receive(message('0')) },
    seek() { queueMicrotask(async () => {
      await receive({ ...message('0'), partition: 1 })
      await receive(message('0')); await receive(message('0')); await receive(message('5'))
    }) }, async stop() {}, async disconnect() {},
  }
  const result = await peekKafkaPartition({ admin: { async fetchTopicOffsets() { return [{ partition: 0, low: '0', high: '4' }] }, async deleteGroups() {} }, kafka: { consumer: () => consumer } },
    { kind: 'peek', topic: 'demo', partition: 0, from: 'beginning', limit: 20 })
  assert.deepEqual(result.messages.map(item => item.offset), ['0'])
  assert.equal(result.reason, 'high'); assert.equal(result.high, '4')
})

test('Kafka PEEK with only filtered or missing records reports deadline instead of guessing completion', async () => {
  const consumer = { async connect() {}, async subscribe() {}, async run() {}, seek() {}, async stop() {}, async disconnect() {} }
  const result = await peekKafkaPartition({ admin: { async fetchTopicOffsets() { return [{ partition: 0, low: '0', high: '4' }] }, async deleteGroups() {} }, kafka: { consumer: () => consumer } },
    { kind: 'peek', topic: 'demo', partition: 0, from: 'beginning', limit: 20 }, undefined, 15)
  assert.equal(result.reason, 'deadline'); assert.equal(result.complete, false)
})
