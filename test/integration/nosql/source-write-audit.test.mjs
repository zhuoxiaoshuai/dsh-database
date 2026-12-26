import test from 'node:test'
import assert from 'node:assert/strict'
import { runRedisAiOperation } from '../../../src/host/data-sources/redis/ai-actions.ts'
import { runKafkaAiOperation } from '../../../src/host/data-sources/kafka/ai-actions.ts'
import { runNacosAiOperation } from '../../../src/host/data-sources/nacos/ai-actions.ts'

/** 收集审计事件的假 sink；append 恒成功。 */
function createSink() {
  const events = []
  return { events, sink: { append: async event => { events.push(event); return true } } }
}

const execution = { callId: 'call-1', rootCallId: 'root-1', agent: { session: { id: 'owner' } }, signal: new AbortController().signal }
const document = () => ({ sourceId: 'source', text: '', revision: 0, controller: 'ai' })

function redisFixture({ sink, fail = false } = {}) {
  const connection = { id: 'r1', dialect: 'redis', generation: 'g1', live: true, name: 'redis-one', environment: 'sit' }
  let doc = document()
  const nativeError = new Error('redis boom')
  const service = {
    refs: () => [connection],
    getExecutionDocument: () => doc,
    updateExecutionDocument: (_id, text) => {
      doc = { ...doc, text, revision: doc.revision + 1 }
      return doc
    },
    executeText: async () => {
      if (fail) throw nativeError
      return { value: 'ok', executionId: 'execution-1' }
    },
    executeRedisReadTool: async () => ({ keys: [] }),
  }
  const run = (args = { command: 'SET demo supersecret' }) => runRedisAiOperation({
    ctx: { ...(sink ? { audit: sink } : {}) },
    service,
    execution,
    session: 'owner',
    connection,
    operation: 'redis_execute',
    args,
  })
  const read = () => runRedisAiOperation({
    ctx: { ...(sink ? { audit: sink } : {}) },
    service,
    execution,
    session: 'owner',
    connection,
    operation: 'redis_keys',
    args: { action: 'scan' },
  })
  return { run, read, nativeError }
}

function kafkaFixture({ sink, fail = false } = {}) {
  const connection = { id: 'k1', dialect: 'kafka', generation: 'g1', live: true, name: 'kafka-one', environment: 'sit' }
  let doc = document()
  const nativeError = new Error('kafka boom')
  const service = {
    getExecutionDocument: () => doc,
    updateExecutionDocument: (_id, text) => {
      doc = { ...doc, text, revision: doc.revision + 1 }
      return doc
    },
    executeText: async () => {
      if (fail) throw nativeError
      return { kind: 'produce', executionId: 'execution-1' }
    },
  }
  const run = (operation = { kind: 'produce', topic: 'orders', key: 'case-1', value: 'top-secret-value' }) => runKafkaAiOperation({
    ctx: { ...(sink ? { audit: sink } : {}) },
    service,
    execution,
    session: 'owner',
    connection,
    operation,
  })
  return { run, nativeError }
}

function nacosFixture({ sink, fail = false } = {}) {
  const connection = { id: 'n1', dialect: 'nacos', generation: 'g1', live: true, name: 'nacos-one', environment: 'sit' }
  const calls = []
  const nativeError = new Error('nacos boom')
  const service = {
    sourceNative: async request => {
      calls.push(request)
      if (fail) throw nativeError
      return { ok: true }
    },
  }
  const run = args => runNacosAiOperation({
    ctx: { ...(sink ? { audit: sink } : {}) },
    service,
    execution,
    session: 'owner',
    connection,
    operation: 'nacos-write',
    args,
  })
  return { run, calls, nativeError }
}

test('should append an allowed event when redis execute succeeds', async () => {
  const { events, sink } = createSink()
  const state = redisFixture({ sink })
  const reply = await state.run()
  assert.equal(reply.executionId, 'execution-1')
  assert.equal(events.length, 1)
  assert.deepEqual(events[0], {
    kind: 'write-allowed',
    source: 'redis',
    action: '执行 Redis 命令',
    outcome: 'allowed',
    connectionId: 'r1',
    connectionName: 'redis-one',
    environment: 'sit',
    sessionId: 'owner',
    statementKind: 'SET',
  })
  assert.doesNotMatch(JSON.stringify(events[0]), /SET demo supersecret/)
})

test('should append an error event when redis execute fails', async () => {
  const { events, sink } = createSink()
  const state = redisFixture({ sink, fail: true })
  await assert.rejects(state.run({ command: 'DEL demo' }), state.nativeError)
  assert.equal(events.length, 1)
  assert.equal(events[0].kind, 'write-error')
  assert.equal(events[0].source, 'redis')
  assert.equal(events[0].outcome, 'failed')
  assert.equal(events[0].errorCode, 'redis-execute-failed')
  assert.equal(events[0].statementKind, 'DEL')
})

test('should not audit a redis read when reading keys', async () => {
  const { events, sink } = createSink()
  const state = redisFixture({ sink })
  const reply = await state.read()
  assert.deepEqual(reply, { keys: [] })
  assert.equal(events.length, 0)
})

test('should append an allowed event when a kafka write succeeds', async () => {
  const { events, sink } = createSink()
  const state = kafkaFixture({ sink })
  await state.run()
  assert.equal(events.length, 1)
  assert.deepEqual(events[0], {
    kind: 'write-allowed',
    source: 'kafka',
    action: '执行 Kafka 写操作（produce）',
    outcome: 'allowed',
    connectionId: 'k1',
    connectionName: 'kafka-one',
    environment: 'sit',
    statementKind: 'produce',
    sessionId: 'owner',
    target: 'orders',
  })
  assert.doesNotMatch(JSON.stringify(events[0]), /top-secret-value/)
})

test('should append an error event when a kafka write fails', async () => {
  const { events, sink } = createSink()
  const state = kafkaFixture({ sink, fail: true })
  await assert.rejects(state.run({ kind: 'produce', topic: 'orders', value: 'x' }), state.nativeError)
  assert.equal(events.length, 1)
  assert.equal(events[0].kind, 'write-error')
  assert.equal(events[0].errorCode, 'kafka-write-failed')
  assert.equal(events[0].target, 'orders')
})

test('should not audit kafka reads', async () => {
  const { events, sink } = createSink()
  const state = kafkaFixture({ sink })
  await state.run({ kind: 'topics' })
  assert.equal(events.length, 0)
})

test('should append an allowed event when nacos publish succeeds', async () => {
  const { events, sink } = createSink()
  const state = nacosFixture({ sink })
  await state.run({
    action: 'publish', namespaceId: 'public', group: 'DEFAULT_GROUP',
    dataId: 'app.yaml', kind: 'update', previewToken: 'token', expectedMd5: 'md5',
    edits: [{ oldText: 'a', newText: 'b' }], content: 'password: hunter2',
  })
  assert.equal(state.calls.length, 1)
  assert.equal(events.length, 1)
  assert.deepEqual(events[0], {
    kind: 'write-allowed',
    source: 'nacos',
    action: '写入 Nacos 配置（update）',
    outcome: 'allowed',
    connectionId: 'n1',
    connectionName: 'nacos-one',
    environment: 'sit',
    statementKind: 'update',
    target: 'app.yaml / DEFAULT_GROUP / public',
  })
  assert.doesNotMatch(JSON.stringify(events[0]), /hunter2/)
})

test('should not audit nacos preview', async () => {
  const { events, sink } = createSink()
  const state = nacosFixture({ sink })
  await state.run({
    action: 'preview', namespaceId: 'public', group: 'DEFAULT_GROUP',
    dataId: 'app.yaml', kind: 'preview', content: 'secret: value',
  })
  assert.equal(state.calls.length, 1)
  assert.equal(events.length, 0)
})

test('should append an error event when nacos write fails', async () => {
  const { events, sink } = createSink()
  const state = nacosFixture({ sink, fail: true })
  await assert.rejects(state.run({
    action: 'delete', namespaceId: 'public', group: 'DEFAULT_GROUP',
    dataId: 'app.yaml', kind: 'delete', previewToken: 'token', expectedMd5: 'md5',
  }), state.nativeError)
  assert.equal(events.length, 1)
  assert.equal(events[0].kind, 'write-error')
  assert.equal(events[0].source, 'nacos')
  assert.equal(events[0].outcome, 'failed')
  assert.equal(events[0].errorCode, 'nacos-write-failed')
})

test('should not audit a redis execute when no sink is provided', async () => {
  const state = redisFixture({})
  const reply = await state.run({ command: 'SET a b' })
  assert.equal(reply.executionId, 'execution-1')
})

test('should never include command text or config body in audit events', async () => {
  const redis = createSink()
  await redisFixture({ sink: redis.sink }).run({ command: 'SET private-key private-value' })

  const kafka = createSink()
  await kafkaFixture({ sink: kafka.sink }).run({ kind: 'produce', topic: 'orders', key: 'private-key', value: 'kafka-private-value' })

  const nacos = createSink()
  await nacosFixture({ sink: nacos.sink }).run({
    action: 'publish', namespaceId: 'public', group: 'DEFAULT_GROUP',
    dataId: 'app.yaml', kind: 'create', previewToken: 'token', content: 'nacos-private-body',
  })

  const serialized = JSON.stringify([...redis.events, ...kafka.events, ...nacos.events])
  for (const secret of ['private-value', 'SET private-key', 'kafka-private-value', 'nacos-private-body']) {
    assert.equal(serialized.includes(secret), false, `审计事件不得包含 ${secret}`)
  }
})