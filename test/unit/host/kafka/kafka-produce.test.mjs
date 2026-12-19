import test from 'node:test'
import assert from 'node:assert/strict'
import { produceKafkaMessage } from '../../../../src/host/data-sources/kafka/driver.mjs'
import { kafkaExecution } from '../../../../src/host/data-sources/kafka/execution.ts'
import { kafkaKnowledgePolicy } from '../../../../src/host/data-sources/kafka/knowledge-policy.ts'
import { encodeKafkaBytes, encodeKafkaMessage, appendKafkaMessage, limitKafkaResult, kafkaNamePage, kafkaResultBytes, kafkaFailureHealth } from '../../../../src/host/data-sources/kafka/result.mjs'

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
