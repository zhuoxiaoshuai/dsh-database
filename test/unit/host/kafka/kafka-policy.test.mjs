import test from 'node:test'
import assert from 'node:assert/strict'
import { EditorState } from '@codemirror/state'
import { CompletionContext } from '@codemirror/autocomplete'
import { createKafkaCompletionSource, kafkaCompletionSlot } from '../../../../src/client/kafka/completion.ts'
import { mergeKafkaNames } from '../../../../src/client/kafka/name-cache.ts'
import { kafkaJsonPreview, kafkaExportText } from '../../../../src/client/kafka/message-view.ts'
import { kafkaKnowledgePolicy } from '../../../../src/host/data-sources/kafka/knowledge-policy.ts'
import { produceKafkaMessage, peekKafkaPartition, describeKafkaTopic, setKafkaGroupOffsets } from '../../../../src/host/data-sources/kafka/driver.mjs'
import { kafkaExecution } from '../../../../src/host/data-sources/kafka/execution.ts'
import { encodeKafkaBytes, encodeKafkaMessage, appendKafkaMessage, limitKafkaResult, kafkaNamePage, kafkaResultBytes, kafkaFailureHealth } from '../../../../src/host/data-sources/kafka/result.mjs'
import { withKafkaReadScope } from '../../../../src/host/data-sources/kafka/operation-scope.mjs'
import { EventEmitter } from 'node:events'
import { createSourceRuntime, sourceAdapter } from '../../../../src/host/source-runtime.mjs'

// ---- kafka-policy.test.mjs ----
{
const source = createKafkaCompletionSource(() => ({ topics: ['orders', 'order "quoted"', 'a\\b'], groups: ['billing'] }))
const complete = (text, pos = text.length) => source(new CompletionContext(EditorState.create({ doc: text }), pos, true))

test('Kafka completion follows JSON tokens and exact parameter positions', () => {
  for (const [text, labels] of [
    ['', ['TOPICS', 'TOPIC_GROUPS', 'DESCRIBE', 'PEEK', 'GROUPS', 'GROUP', 'PRODUCE', 'PRODUCE_BATCH', 'TOMBSTONE', 'CREATE_TOPIC', 'CREATE_PARTITIONS', 'CREATE_ACLS', 'DELETE_TOPIC', 'SET_GROUP_OFFSETS', 'TOPIC_CONFIG', 'TIME_OFFSETS', 'SCAN']],
    ['PEEK "with spaces" ', ['PARTITION']], ['PEEK "x" PARTITION ', []],
    ['PEEK "x" PARTITION 0 ', ['FROM']], ['PEEK "x" PARTITION 0 FROM ', ['BEGINNING', 'LATEST', 'OFFSET']],
    ['PEEK "x" PARTITION 0 FROM OFFSET ', []], ['PEEK "x" PARTITION 0 FROM OFFSET 1 ', ['LIMIT']],
    ['GROUP "billing" ', ['TOPIC', 'TOPICS']], ['GROUP "billing" TOPICS ', ['CURSOR']],
    ['TOPICS SEARCH "order events" ', ['CURSOR']], ['TOPICS CURSOR ', []],
  ]) assert.deepEqual((complete(text)?.options || []).map(item => item.label), labels, text)
  for (const item of complete('').options) assert.match(item.detail, /[\u4e00-\u9fff]/u)
})

test('Kafka name candidates replace only the current parameter, with safe JSON escaping', () => {
  assert.equal(complete('GROUP ')?.options[0].apply, '"billing"')
  const text = 'PEEK "ordzz" PARTITION 0 FROM LATEST'
  const result = complete(text, text.indexOf('zz'))
  assert.equal(result.from, 5); assert.equal(result.to, 12)
  const quoted = result.options.find(item => item.label === 'order "quoted"')
  const applied = text.slice(0, result.from) + quoted.apply + text.slice(result.to)
  assert.equal(applied, 'PEEK "order \\"quoted\\"" PARTITION 0 FROM LATEST'.replaceAll('\\\\', '\\'))
  assert.ok(complete('DESCRIBE "ord')?.options.length)
  assert.equal(complete('DESCRIBE "bad\\'), null)
  assert.equal(kafkaCompletionSlot('UNKNOWN "x" ', 12)?.names, undefined)
})

test('Kafka name cache is bounded, deduplicated and excludes temporary groups', () => {
  const empty = { topics: [], groups: [] }
  const cached = mergeKafkaNames(empty, { topics: ['orders', 'orders'], groups: ['billing', 'dsh-peek-private'] })
  assert.deepEqual(cached, { topics: ['orders'], groups: ['billing'] })
  assert.equal(mergeKafkaNames(cached, { topics: ['orders'] }), cached)
  assert.equal(mergeKafkaNames(empty, { topics: Array.from({ length: 6000 }, (_, i) => String(i)) }).topics.length, 5000)
  const limited = mergeKafkaNames(empty, { topics: Array.from({ length: 5000 }, (_, i) => `${i}${'名'.repeat(100)}`), groups: ['billing'] })
  assert.ok(new TextEncoder().encode([...limited.topics, ...limited.groups].join('')).length <= 1048576)
})

test('Kafka JSON is only a display of complete text; export retains limited original bytes', () => {
  const value = { kind: 'text', text: '{"a":1}', length: 7 }
  assert.equal(kafkaJsonPreview(value), '{\n  "a": 1\n}')
  const exact = kafkaJsonPreview({ kind: 'text', text: '{"id":9007199254740993,"a":1,"a":2}', length: 37 })
  assert.ok(exact.includes('9007199254740993'))
  assert.equal((exact.match(/"a"/g) || []).length, 2, 'JSON view preserves original tokens, including duplicate keys')
  assert.equal(kafkaJsonPreview({ ...value, truncated: true }), undefined)
  assert.equal(kafkaJsonPreview({ kind: 'binary', base64: '/w==', length: 1 }), undefined)
  const result = { messages: [{ value: { kind: 'binary', base64: '/w==', length: 50000, truncated: true } }], complete: false, reason: 'bytes' }
  assert.deepEqual(JSON.parse(kafkaExportText(result)).result, result)
})

test('Kafka management writes are never classified as readonly experience', () => {
  for (const command of [
    'CREATE_PARTITIONS {"topic":"orders","partitions":12}',
    'DELETE_TOPIC {"topic":"orders"}',
    'CREATE_ACLS {"topic":"orders","principal":"User:app","operations":["read"]}',
  ]) assert.throws(() => kafkaKnowledgePolicy.analyze(command), /写操作/)
})
}

// ---- kafka-produce.test.mjs ----
{
const command = 'PRODUCE {"topic":"demo","key":"case-1","value":"hello","partition":0,"headers":{"trace-id":"t1"}}'

test('Kafka publish is one acknowledged send to an existing topic, without payload in the receipt', async () => {
  const calls = []
  const runtime = {
    admin: { async fetchTopicMetadata(input) { calls.push(['metadata', input]); return { topics: [{ name: 'demo', partitions: [{ partitionId: 0 }] }] } } },
    kafka: { producer(options) { calls.push(['producer', options]); return {
      async connect() { calls.push(['connect']) },
      async send(input) { calls.push(['send', input]); return [{ topicName: 'demo', partition: 0, errorCode: 0, baseOffset: '42' }] },
      async disconnect() { calls.push(['disconnect']) },
    } } },
  }
  const operation = kafkaExecution.prepareText(command)
  assert.equal(operation.action, 'kafka-produce')
  kafkaExecution.authorize(operation, 'ai', { environment: 'sit' })
  const result = await produceKafkaMessage(runtime, JSON.parse(command.slice(8)))
  assert.deepEqual(result, { kind: 'produce', topic: 'demo', partition: 0, baseOffset: '42', valueBytes: 5, acknowledged: true, elapsedMs: 0 })
  assert.equal(calls[1][1].allowAutoTopicCreation, false)
  assert.equal(calls[1][1].retry.retries, 0)
  assert.equal(calls[3][1].acks, -1)
  assert.deepEqual(calls.map(row => row[0]), ['metadata', 'producer', 'connect', 'send', 'disconnect'])
  assert.ok(!JSON.stringify(result).includes('hello'))
  for (const environment of ['uat', 'pvt']) assert.throws(() => kafkaExecution.authorize(operation, 'ai', { environment }), /SIT/)
  assert.throws(() => kafkaKnowledgePolicy.analyze(command), /不能保存为经验/)
})

test('readOnly lock refuses Kafka writes and keeps Kafka reads usable', () => {
  const binding = { environment: 'sit', settings: { readOnly: true } }
  const produce = kafkaExecution.prepareText(command)
  assert.throws(() => kafkaExecution.authorize(produce, 'ai', binding),
    error => /只读锁/.test(error.message) && error.effect === 'none' && error.code === 'POLICY_DENIED')
  const topics = kafkaExecution.prepareText('TOPICS')
  assert.equal(kafkaExecution.authorize(topics, 'ai', binding).queue, 'ai')
})

test('Kafka publish checks target before sending and treats lost send receipt as unknown', async () => {
  let created = 0
  const absent = { admin: { async fetchTopicMetadata() { return { topics: [] } } }, kafka: { producer() { created++; throw new Error('must not create') } } }
  await assert.rejects(produceKafkaMessage(absent, { topic: 'missing', value: 'x' }), error => error.effect === 'none')
  assert.equal(created, 0)
  const runtime = { admin: { async fetchTopicMetadata() { return { topics: [{ name: 'demo', partitions: [{ partitionId: 0 }] }] } } },
    kafka: { producer() { return { async connect() {}, async send() { throw new Error('lost ack') }, async disconnect() {} } } } }
  await assert.rejects(produceKafkaMessage(runtime, { topic: 'demo', value: 'x' }), error => error.effect === 'unknown')
  const abort = new AbortController(); abort.abort()
  await assert.rejects(produceKafkaMessage(runtime, { topic: 'demo', value: 'x' }, abort.signal), error => error.effect === 'none')
})

test('Kafka 值区分 null、空字节与二进制', () => {
  assert.deepEqual(encodeKafkaBytes(null), { kind: 'null', length: 0 })
  assert.deepEqual(encodeKafkaBytes(Buffer.alloc(0)), { kind: 'text', length: 0, truncated: false, text: '' })
  assert.deepEqual(encodeKafkaBytes(Buffer.from([0xff, 0x00])), { kind: 'binary', length: 2, truncated: false, base64: '/wA=' })
  assert.equal(encodeKafkaMessage({ offset: '5', headers: { x: Buffer.from('a') } }).headers.x.text, 'a')
  assert.deepEqual(encodeKafkaMessage({ offset: '5', headers: { x: [Buffer.from('a'), Buffer.from('b')] } }).headers.x.map(item => item.text), ['a', 'b'])
})

test('Kafka 结果有总字节界限，历史不保存消息正文', () => {
  const result = { messages: [], bytes: 1024 * 1024 - 8192 }
  assert.equal(appendKafkaMessage(result, { offset: '1', value: Buffer.from('secret') }), false)
  const summary = kafkaExecution.prepareText('PEEK "orders" PARTITION 0 FROM BEGINNING').summarize({ messages: [{ value: 'secret' }], complete: true })
  assert.equal(JSON.stringify(summary).includes('secret'), false)
})

test('Kafka metadata is byte bounded and explicitly truncated, list cursors advance only past delivered names', () => {
  const large = { kind: 'group', members: Array.from({ length: 100 }, (_, i) => ({ memberId: String(i), assignment: { big: 'a'.repeat(20000) } })) }
  const bounded = limitKafkaResult(large)
  assert.ok(kafkaResultBytes(bounded) < 1024 * 1024)
  assert.equal(bounded.resultTruncated, true)
  assert.equal(large.members.length, 100)
  const page = kafkaNamePage(Array.from({ length: 250 }, (_, i) => `name-${i}`), '100', 'topics', { kind: 'topics' })
  assert.equal(page.topics.length, 100); assert.equal(page.nextCursor, '200')
  for (const cursor of ['-1', '1.5', '01', '1e2', 'Infinity']) assert.throws(() => kafkaNamePage(['x'], cursor, 'topics'))
  assert.equal(kafkaFailureHealth({ name: 'KafkaJSConnectionError' }), 'degraded')
  assert.equal(kafkaFailureHealth({ name: 'KafkaJSProtocolError', type: 'TOPIC_AUTHORIZATION_FAILED' }), undefined)
})
}

// ---- kafka-worker.test.mjs ----
{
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

const leaderError = () => Object.assign(new Error('There is no leader for this topic-partition as we are in the middle of a leadership election'), {
  name: 'KafkaJSProtocolError', type: 'LEADER_NOT_AVAILABLE', code: 5, retriable: true,
})

test('Kafka topic detail retries a transient leader election metadata error', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let calls = 0
  const runtime = { admin: {
    async fetchTopicMetadata() {
      calls += 1
      if (calls < 3) throw leaderError()
      return { topics: [{ name: 'orders', partitions: [{ partitionId: 0, leader: 1, replicas: [1], isr: [1], offlineReplicas: [] }] }] }
    },
    async fetchTopicOffsets() { return [{ partition: 0, low: '0', high: '8' }] },
  } }
  const pending = describeKafkaTopic(runtime, 'orders')
  let detail, failure
  const settled = pending.then(value => { detail = value }, error => { failure = error })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls, 1)
  t.mock.timers.tick(100)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls, 2)
  t.mock.timers.tick(250)
  await settled
  if (failure) throw failure
  assert.equal(calls, 3)
  assert.deepEqual(detail.partitions.map(item => [item.partition, item.low, item.high]), [[0, '0', '8']])
})

test('Kafka topic detail turns a persistent leader election failure into a bounded Chinese message', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let calls = 0
  const runtime = { admin: {
    async fetchTopicMetadata() { calls += 1; throw leaderError() },
    async fetchTopicOffsets() { return [] },
  } }
  const outcome = describeKafkaTopic(runtime, 'orders').then(() => null, error => error)
  for (const delay of [100, 250, 500, 1000]) {
    await new Promise(resolve => setImmediate(resolve))
    t.mock.timers.tick(delay)
  }
  const error = await outcome
  assert.equal(calls, 5)
  assert.match(error.message, /选举 Leader/)
  assert.doesNotMatch(error.message, /there is no leader/i)
  assert.equal(error.type, 'LEADER_NOT_AVAILABLE')
})

test('Kafka metadata retry stops on cancellation without another Admin call', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const controller = new AbortController()
  let calls = 0
  const runtime = { admin: {
    async fetchTopicMetadata() { calls += 1; throw leaderError() },
    async fetchTopicOffsets() { return [] },
  } }
  const outcome = describeKafkaTopic(runtime, 'orders', controller.signal).then(() => null, error => error)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls, 1)
  controller.abort()
  const error = await outcome
  assert.match(error.message, /取消/)
  t.mock.timers.tick(1000)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls, 1)
})
}
