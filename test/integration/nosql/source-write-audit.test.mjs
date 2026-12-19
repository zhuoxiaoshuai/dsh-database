import { defineTool } from '@deepseek-ai/dsh-tools'
import test from 'node:test'
import assert from 'node:assert/strict'
import { registerRedisAiTools } from '../../../src/host/redis-ai-tools.ts'
import { registerKafkaAiTools } from '../../../src/host/data-sources/kafka/ai-tools.ts'
import { registerNacosAiTools } from '../../../src/host/data-sources/nacos/ai-tools.ts'

/** 收集审计事件的假 sink；append 恒成功。 */
function createSink() {
  const events = []
  return { events, sink: { append: async event => { events.push(event); return true } } }
}

/** 假 ctx：工具注册表 + 可选审计 sink + 关闭审批（writeApproval 返回 undefined）。 */
function createContext(sink) {
  const tools = new Map()
  return {
    tools,
    ctx: {
      defineTool,
      tools: { register(tool) { tools.set(tool.name, tool) } },
      writeApproval: () => undefined,
      ...(sink ? { audit: sink } : {}),
    },
  }
}

function redisFixture({ sink, fail = false } = {}) {
  const { tools, ctx } = createContext(sink)
  const connection = { id: 'r1', dialect: 'redis', generation: 'g1', live: true, name: 'redis-one', environment: 'sit' }
  let document = { sourceId: 'redis', text: '', revision: 0, controller: 'ai' }
  const nativeError = new Error('redis boom')
  const service = {
    list: () => [connection],
    getExecutionDocument: () => document,
    updateExecutionDocument: (_id, text) => {
      document = { ...document, text, revision: document.revision + 1 }
      return document
    },
    executeText: async () => {
      if (fail) throw nativeError
      return { value: 'ok', executionId: 'execution-1' }
    },
    executeRedisReadTool: async () => ({ keys: [] }),
  }
  registerRedisAiTools(ctx, service, {}, id => id === 'owner')
  const execution = { callId: 'call-1', rootCallId: 'root-1', agent: { session: { id: 'owner' } }, signal: new AbortController().signal }
  return { tools, execution, connection, nativeError }
}

function kafkaFixture({ sink, fail = false } = {}) {
  const { tools, ctx } = createContext(sink)
  const connection = { id: 'k1', dialect: 'kafka', generation: 'g1', live: true, name: 'kafka-one', environment: 'sit' }
  let document = { sourceId: 'kafka', text: '', revision: 0, controller: 'ai' }
  const nativeError = new Error('kafka boom')
  const service = {
    list: () => [connection],
    getExecutionDocument: () => document,
    updateExecutionDocument: (_id, text) => {
      document = { ...document, text, revision: document.revision + 1 }
      return document
    },
    executeText: async () => {
      if (fail) throw nativeError
      return { kind: 'produce', executionId: 'execution-1' }
    },
  }
  registerKafkaAiTools(ctx, service, {}, id => id === 'owner')
  const execution = { callId: 'call-1', rootCallId: 'root-1', agent: { session: { id: 'owner' } }, signal: new AbortController().signal }
  return { tools, execution, nativeError }
}

function nacosFixture({ sink, fail = false } = {}) {
  const { tools, ctx } = createContext(sink)
  const connection = { id: 'n1', dialect: 'nacos', generation: 'g1', live: true, name: 'nacos-one', environment: 'sit' }
  const calls = []
  const nativeError = new Error('nacos boom')
  const service = {
    list: () => [connection],
    sourceNative: async request => {
      calls.push(request)
      if (fail) throw nativeError
      return { ok: true }
    },
  }
  registerNacosAiTools(ctx, service, {}, id => id === 'owner')
  const execution = { callId: 'call-1', rootCallId: 'root-1', agent: { session: { id: 'owner' } }, signal: new AbortController().signal }
  return { tools, execution, calls, nativeError }
}

test('should append an allowed event when redis execute succeeds', async () => {
  const { events, sink } = createSink()
  const state = redisFixture({ sink })
  const reply = JSON.parse(await state.tools.get('redis_execute').execute(
    { connectionId: 'r1', generation: 'g1', command: 'SET demo supersecret' }, state.execution))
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
  await assert.rejects(
    state.tools.get('redis_execute').execute({ connectionId: 'r1', generation: 'g1', command: 'DEL demo' }, state.execution),
    state.nativeError,
  )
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
  const reply = JSON.parse(await state.tools.get('redis_key').execute(
    { connectionId: 'r1', generation: 'g1', action: 'scan' }, state.execution))
  assert.deepEqual(reply, { keys: [] })
  assert.equal(events.length, 0)
})

test('should append an allowed event when a kafka write succeeds', async () => {
  const { events, sink } = createSink()
  const state = kafkaFixture({ sink })
  await state.tools.get('kafka_produce').execute(
    { connectionId: 'k1', generation: 'g1', topic: 'orders', key: 'case-1', value: 'top-secret-value' }, state.execution)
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
  await assert.rejects(
    state.tools.get('kafka_produce').execute({ connectionId: 'k1', generation: 'g1', topic: 'orders', value: 'x' }, state.execution),
    state.nativeError,
  )
  assert.equal(events.length, 1)
  assert.equal(events[0].kind, 'write-error')
  assert.equal(events[0].errorCode, 'kafka-write-failed')
  assert.equal(events[0].target, 'orders')
})

test('should not audit kafka reads', async () => {
  const { events, sink } = createSink()
  const state = kafkaFixture({ sink })
  await state.tools.get('kafka_topics').execute({ connectionId: 'k1', generation: 'g1', action: 'list' }, state.execution)
  assert.equal(events.length, 0)
})

test('should append an allowed event when nacos publish succeeds', async () => {
  const { events, sink } = createSink()
  const state = nacosFixture({ sink })
  await state.tools.get('nacos_config_write').execute({
    connectionId: 'n1', generation: 'g1', action: 'publish', namespaceId: 'public', group: 'DEFAULT_GROUP',
    dataId: 'app.yaml', kind: 'update', previewToken: 'token', expectedMd5: 'md5',
    edits: [{ oldText: 'a', newText: 'b' }], content: 'password: hunter2',
  }, state.execution)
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
  await state.tools.get('nacos_config_write').execute({
    connectionId: 'n1', generation: 'g1', action: 'preview', namespaceId: 'public', group: 'DEFAULT_GROUP',
    dataId: 'app.yaml', kind: 'update', content: 'secret: value',
  }, state.execution)
  assert.equal(state.calls.length, 1)
  assert.equal(events.length, 0)
})

test('should append an error event when nacos write fails', async () => {
  const { events, sink } = createSink()
  const state = nacosFixture({ sink, fail: true })
  await assert.rejects(
    state.tools.get('nacos_config_write').execute({
      connectionId: 'n1', generation: 'g1', action: 'delete', namespaceId: 'public', group: 'DEFAULT_GROUP',
      dataId: 'app.yaml', kind: 'delete', previewToken: 'token', expectedMd5: 'md5',
    }, state.execution),
    state.nativeError,
  )
  assert.equal(events.length, 1)
  assert.equal(events[0].kind, 'write-error')
  assert.equal(events[0].source, 'nacos')
  assert.equal(events[0].outcome, 'failed')
  assert.equal(events[0].errorCode, 'nacos-write-failed')
})

test('should not audit a redis execute when no sink is provided', async () => {
  const state = redisFixture({})
  const reply = JSON.parse(await state.tools.get('redis_execute').execute(
    { connectionId: 'r1', generation: 'g1', command: 'SET a b' }, state.execution))
  assert.equal(reply.executionId, 'execution-1')
})

test('should never include command text or config body in audit events', async () => {
  const redis = createSink()
  const redisState = redisFixture({ sink: redis.sink })
  await redisState.tools.get('redis_execute').execute(
    { connectionId: 'r1', generation: 'g1', command: 'SET private-key private-value' }, redisState.execution)

  const kafka = createSink()
  const kafkaState = kafkaFixture({ sink: kafka.sink })
  await kafkaState.tools.get('kafka_produce').execute(
    { connectionId: 'k1', generation: 'g1', topic: 'orders', key: 'private-key', value: 'kafka-private-value' }, kafkaState.execution)

  const nacos = createSink()
  const nacosState = nacosFixture({ sink: nacos.sink })
  await nacosState.tools.get('nacos_config_write').execute({
    connectionId: 'n1', generation: 'g1', action: 'publish', namespaceId: 'public', group: 'DEFAULT_GROUP',
    dataId: 'app.yaml', kind: 'create', previewToken: 'token', content: 'nacos-private-body',
  }, nacosState.execution)

  const serialized = JSON.stringify([...redis.events, ...kafka.events, ...nacos.events])
  for (const secret of ['private-value', 'SET private-key', 'kafka-private-value', 'nacos-private-body']) {
    assert.equal(serialized.includes(secret), false, `审计事件不得包含 ${secret}`)
  }
})
