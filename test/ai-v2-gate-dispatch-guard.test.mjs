/**
 * 门禁五 · 派发前方案复核贯穿全部入口（F7-02 / G01–G10，永久门禁）。
 *
 * 与 `ai-v2-gate-async` 的分工：那边证明「等待期间变化后不再派发」，
 * 这里证明 Redis 命令、Redis 读取、SQL 目录读取、表结构第二段请求也走同一条复核。
 *
 * 验收口径是**Worker 实际收到的业务请求数**（fixture 的 marker 文件），
 * 不是 AI 工具入口调用次数：入口返回成功与否不能证明命令没发出去。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { waitForCondition } from './helpers/wait-for.mjs'
import { OWNER, createSurface } from './helpers/ai-tool-harness.mjs'
import { connectionInput, temporaryDirectory } from './helpers.mjs'
import { ConnectionService } from '../src/host/connection-service.ts'
import { ExecutionStore } from '../src/host/execution-store.ts'
import { registerV2CandidateTools } from '../src/host/ai-tools-v2.ts'

function deferred() {
  let resolve
  const promise = new Promise(ok => { resolve = ok })
  return { promise, resolve }
}

const WORKERS = {
  text: new URL('./fixtures/sql-operation-worker.mjs', import.meta.url),
  catalog: new URL('./fixtures/sql-catalog-worker.mjs', import.meta.url),
  redis: new URL('./fixtures/redis-queue-worker.mjs', import.meta.url),
  kafka: new URL('./fixtures/kafka-queue-worker.mjs', import.meta.url),
}

const CONNECTIONS = {
  text: () => connectionInput({ dialect: 'mysql' }),
  catalog: () => connectionInput({ dialect: 'mysql' }),
  redis: () => connectionInput({ dialect: 'redis', database: '4', port: 6379, environment: 'sit' }),
  kafka: () => ({ dialect: 'kafka', name: 'fixture', brokers: ['127.0.0.1:9092'], tls: false, saslMechanism: 'none', environment: 'sit' }),
}

const FAMILY = { text: 'sql', catalog: 'sql', redis: 'redis', kafka: 'kafka' }

/** 真实链路：真实 ConnectionService + 真实 Worker，方案是唯一替身。 */
async function chain(t, kind) {
  const directory = temporaryDirectory(t, `f7-gate-${kind}-`)
  const marker = join(directory, 'dispatch.jsonl')
  const store = new ExecutionStore(directory)
  const workers = []
  const service = new ConnectionService(() => true, directory, undefined, undefined, store, undefined, () => {
    const worker = new Worker(WORKERS[kind], { workerData: { marker } })
    workers.push(worker)
    return worker
  })
  t.after(async () => {
    await service.dispose()
    await store.dispose()
    for (const worker of workers) try { worker.terminate() } catch { /* 已退出 */ }
  })
  const connection = await service.open(CONNECTIONS[kind](), false)
  const document = service.getExecutionDocument(connection.id, connection.generation)
  service.controlExecutionDocument(connection.id, 'ai', undefined, connection.generation, document.revision)
  const plan = {
    sessionId: OWNER,
    revision: 3,
    targets: [{ id: connection.id, name: connection.name, family: FAMILY[kind], ...(kind === 'text' ? { schema: 'app' } : {}) }],
    limits: { readRows: 200 },
  }
  const surface = createSurface({ service, executions: store, extras: [registerV2CandidateTools], plans: { [OWNER]: plan } })
  /** Worker 实际收到的业务请求（fixture 只在收到真实业务请求时写 marker）。 */
  const workerCalls = () => existsSync(marker)
    ? readFileSync(marker, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
    : []
  const release = () => { for (const worker of workers) try { worker.postMessage({ fixtureRelease: true }) } catch { /* 旧代次已退出 */ } }
  return { service, surface, connection, plan, workerCalls, release, marker }
}

/** 在真实服务的入口处挂起：验证的是「放行之后 Worker 有没有收到」，不是入口调用次数。 */
function holdMethod(target, name) {
  const entered = deferred()
  const gate = deferred()
  const previous = target[name].bind(target)
  let calls = 0
  target[name] = async (...args) => { calls += 1; entered.resolve(); await gate.promise; return previous(...args) }
  return { entered, gate, calls: () => calls, restore: () => { target[name] = previous } }
}

const waitFor = check => waitForCondition(check, { timeoutMs: 5000, message: 'worker marker deadline' })

/* ------------------------------------------------------------------ *
 * G01 / G02 Redis 命令：审批通过后排队期间换版 / 目标移除
 * ------------------------------------------------------------------ */

test('should keep the worker untouched when the plan changes while a Redis command waits for dispatch', async t => {
  // Arrange
  const { service, surface, plan, connection, workerCalls } = await chain(t, 'redis')
  const hold = holdMethod(service, 'executeText')

  // Act
  const pending = surface.invoke('db_execute', { kind: 'redis', command: 'SET a b', connectionId: connection.id })
  await hold.entered.promise
  plan.revision += 1
  hold.gate.resolve()
  const receipt = await pending

  // Assert
  assert.equal(receipt.ok, false, JSON.stringify(receipt))
  assert.equal(receipt.code, 'PLAN_CHANGED', JSON.stringify(receipt))
  assert.equal(workerCalls().length, 0, '排队期间换版后 Worker 必须零派发')
})

test('should keep the worker untouched when the plan drops the target while a Redis command waits', async t => {
  // Arrange
  const { service, surface, plan, connection, workerCalls } = await chain(t, 'redis')
  const hold = holdMethod(service, 'executeText')

  // Act
  const pending = surface.invoke('db_execute', { kind: 'redis', command: 'SET a c', connectionId: connection.id })
  await hold.entered.promise
  plan.revision += 1
  plan.targets = []
  hold.gate.resolve()
  const receipt = await pending

  // Assert
  assert.equal(receipt.ok, false, JSON.stringify(receipt))
  assert.equal(receipt.code, 'PLAN_CHANGED', JSON.stringify(receipt))
  assert.equal(workerCalls().length, 0, '目标移除后 Worker 必须零派发')
})

/* ------------------------------------------------------------------ *
 * G03 / G04 / G05 Kafka 命令
 * ------------------------------------------------------------------ */

test('should keep the worker untouched when the plan changes while a Kafka publish waits', async t => {
  // Arrange
  const { service, surface, plan, connection, workerCalls } = await chain(t, 'kafka')
  const hold = holdMethod(service, 'executeText')

  // Act
  const pending = surface.invoke('kafka_produce', { topic: 'demo', value: 'hello', connectionId: connection.id })
  await hold.entered.promise
  plan.revision += 1
  hold.gate.resolve()
  const receipt = await pending

  // Assert
  assert.equal(receipt.ok, false, JSON.stringify(receipt))
  assert.equal(receipt.code, 'PLAN_CHANGED', JSON.stringify(receipt))
  assert.equal(workerCalls().length, 0, '换版后 Kafka 单条发送必须零派发')
})

test('should keep the worker untouched when the plan changes while a Kafka batch waits', async t => {
  // Arrange
  const { service, surface, plan, connection, workerCalls } = await chain(t, 'kafka')
  const hold = holdMethod(service, 'executeText')

  // Act
  const pending = surface.invoke('kafka_produce', { topic: 'demo', messages: [{ value: 'a' }, { value: 'b' }], connectionId: connection.id })
  await hold.entered.promise
  plan.revision += 1
  hold.gate.resolve()
  const receipt = await pending

  // Assert
  assert.equal(receipt.ok, false, JSON.stringify(receipt))
  assert.equal(receipt.code, 'PLAN_CHANGED', JSON.stringify(receipt))
  assert.equal(workerCalls().length, 0, '换版后 Kafka 批量发送必须零派发')
})

test('should keep the worker untouched when the plan is cancelled while an offset change waits', async t => {
  // Arrange
  const { service, surface, plan, connection, workerCalls } = await chain(t, 'kafka')
  const hold = holdMethod(service, 'executeText')

  // Act
  const pending = surface.invoke('kafka_set_group_offsets', {
    groupId: 'billing', topic: 'demo', expected: { 0: null }, offsets: { 0: '10' }, connectionId: connection.id,
  })
  await hold.entered.promise
  plan.revision += 1
  plan.targets = []
  hold.gate.resolve()
  const receipt = await pending

  // Assert
  assert.equal(receipt.ok, false, JSON.stringify(receipt))
  assert.equal(receipt.code, 'PLAN_CHANGED', JSON.stringify(receipt))
  assert.equal(workerCalls().length, 0, '方案取消后位点调整必须零派发')
})

/* ------------------------------------------------------------------ *
 * G06 Redis 结构化读取
 * ------------------------------------------------------------------ */

test('should keep the worker untouched when the plan changes while a Redis key read waits', async t => {
  // Arrange
  const { service, surface, plan, connection, workerCalls } = await chain(t, 'redis')
  const hold = holdMethod(service, 'executeRedisReadTool')

  // Act
  const pending = surface.invoke('db_read', { kind: 'key', name: 'fixture:key', connectionId: connection.id })
  await hold.entered.promise
  plan.revision += 1
  hold.gate.resolve()
  const receipt = await pending

  // Assert
  assert.equal(receipt.ok, false, JSON.stringify(receipt))
  assert.equal(receipt.code, 'PLAN_CHANGED', JSON.stringify(receipt))
  assert.equal(workerCalls().length, 0, '换版后 Redis 读取必须零派发')
})

/* ------------------------------------------------------------------ *
 * G07 SQL 目录读取
 * ------------------------------------------------------------------ */

test('should keep the worker untouched when the plan changes while a catalog read waits', async t => {
  // Arrange
  const { service, surface, plan, connection, workerCalls } = await chain(t, 'catalog')
  const hold = holdMethod(service, 'executeCatalogTool')

  // Act
  const pending = surface.invoke('db_list', { kind: 'table', schema: 'app', connectionId: connection.id })
  await hold.entered.promise
  plan.revision += 1
  hold.gate.resolve()
  const receipt = await pending

  // Assert
  assert.equal(receipt.ok, false, JSON.stringify(receipt))
  assert.equal(receipt.code, 'PLAN_CHANGED', JSON.stringify(receipt))
  assert.equal(workerCalls().length, 0, '换版后目录读取必须零派发')
})

/* ------------------------------------------------------------------ *
 * G08 表结构第二段请求（列 → 索引）
 * ------------------------------------------------------------------ */

test('should not send the index request when the plan changes after the columns were read', async t => {
  // Arrange：worker 收到第一段（table/列）后挂住，等它被记录再从外部换版。
  const { service, surface, plan, connection, workerCalls, release } = await chain(t, 'catalog')

  // Act
  const pending = surface.invoke('db_describe', { kind: 'table', name: 'BLOCK', schema: 'app', detail: 'full', connectionId: connection.id })
  await waitFor(() => workerCalls().length >= 1)
  plan.revision += 1
  release()
  const receipt = await pending

  // Assert：第一段已经发出（无法撤回），第二段必须被复核拦下。
  assert.equal(receipt.ok, false, JSON.stringify(receipt))
  assert.equal(receipt.code, 'PLAN_CHANGED', JSON.stringify(receipt))
  const calls = workerCalls()
  assert.equal(calls.length, 1, `换版后不得再发第二段请求：${JSON.stringify(calls.map(call => call.input?.kind))}`)
  assert.equal(calls[0].input?.kind, 'table', '第一段只能是列读取')
})

/* ------------------------------------------------------------------ *
 * G09 / G10 正常路径
 * ------------------------------------------------------------------ */

test('should dispatch exactly once when the plan stays the same', async t => {
  // Arrange
  const { service, surface, connection, workerCalls } = await chain(t, 'redis')

  // Act
  const receipt = await surface.invoke('db_execute', { kind: 'redis', command: 'SET a b', connectionId: connection.id })

  // Assert
  assert.notEqual(receipt.ok, false, JSON.stringify(receipt))
  assert.equal(workerCalls().length, 1, '方案未变化时必须正常派发一次')
})

test('should behave as before without a workset plan', async t => {
  // Arrange：没有任何方案（v1 行为）。
  const directory = temporaryDirectory(t, 'f7-gate-noplan-')
  const marker = join(directory, 'dispatch.jsonl')
  const store = new ExecutionStore(directory)
  const workers = []
  const service = new ConnectionService(() => true, directory, undefined, undefined, store, undefined, () => {
    const worker = new Worker(WORKERS.redis, { workerData: { marker } })
    workers.push(worker)
    return worker
  })
  t.after(async () => {
    await service.dispose()
    await store.dispose()
    for (const worker of workers) try { worker.terminate() } catch { /* 已退出 */ }
  })
  const connection = await service.open(connectionInput({ dialect: 'redis', database: '4', port: 6379, environment: 'sit' }), false)
  const surface = createSurface({ service, executions: store, extras: [registerV2CandidateTools] })

  // Act
  const receipt = await surface.invoke('db_execute', { kind: 'redis', command: 'SET a b', connectionId: connection.id })

  // Assert
  assert.notEqual(receipt.ok, false, JSON.stringify(receipt))
  const calls = existsSync(marker) ? readFileSync(marker, 'utf8').trim().split('\n').filter(Boolean) : []
  assert.equal(calls.length, 1, '无方案时保持原行为：正常派发一次')
})
