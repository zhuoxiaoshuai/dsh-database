import { defineTool } from '@deepseek-ai/dsh-tools'
import test from 'node:test'
import assert from 'node:assert/strict'
import { registerAiTools } from '../../../src/host/ai-tools.ts'
import { hostModules } from '../../../src/host/data-sources/modules.ts'
import { connectionInput } from '../../support/connection.mjs'
import { createSqlOperationFixture, occupySqlOperation, runSqlOperation, waitForSqlOperation } from '../../support/sql-operation-fixture.mjs'

for (const kind of ['shared', 'explain']) test(`${kind} record creation failure releases its SQL run lock without a phantom event`, async t => {
  const f = await createSqlOperationFixture(t)
  const create = f.executions.create.bind(f.executions)
  f.executions.create = () => { throw new Error('fixture record failure') }
  await assert.rejects(runSqlOperation(f, kind), /record failure/)
  assert.equal(f.events.some(e => ['EXECUTION_STARTED', 'EXECUTION_FAILED', 'EXECUTION_FINISHED'].includes(e.type)), false)
  f.executions.create = create
  await runSqlOperation(f, kind)
  assert.equal(f.executions.list('owner').length, 1)
})

for (const kind of ['shared', 'explain']) for (const change of ['takeover', 'text', 'schema', 'generation', 'cancel'])
test(`queued SQL ${kind} rejects ${change} without dispatch and retains its single record`, async t => {
  const f = await createSqlOperationFixture(t)
  const lock = await occupySqlOperation(f)
  const abort = new AbortController()
  const pending = runSqlOperation(f, kind, { signal: abort.signal })
  const rejected = assert.rejects(pending)
  await waitForSqlOperation(() => f.executions.list('owner').length === 1)
  if (kind === 'shared') await waitForSqlOperation(() => f.executions.list('owner')[0].events.some(e => e.kind === 'check-passed'))
  assert.equal(f.executions.list('owner')[0].events.some(e => e.kind === 'dispatched'), false)
  if (change === 'takeover') f.service.controlExecutionDocument(f.connection.id, 'user', 'user-takeover', undefined, f.service.getExecutionDocument(f.connection.id).revision)
  if (change === 'text') f.service.updateSharedQuery(f.connection.id, { sql: 'SELECT 2' }, 'ai', f.service.getExecutionDocument(f.connection.id).revision)
  if (change === 'schema') f.service.updateSharedQuery(f.connection.id, { schema: 'other' }, 'ai', f.service.getExecutionDocument(f.connection.id).revision)
  if (change === 'generation') {
    await f.worker().terminate()
    await lock.pending // The old maintenance lane must settle before accepting replacement.
    await f.service.open(connectionInput(), false, f.connection.id)
  }
  if (change === 'cancel') abort.abort()
  f.release(); await lock.pending; await rejected
  const record = f.executions.list('owner')[0]
  assert.equal(f.executions.list('owner').length, 1)
  assert.ok(['failed', 'cancelled', 'unknown'].includes(record.status))
  assert.equal(record.events.some(e => e.kind === 'dispatched'), false)
  assert.equal(f.dispatched().filter(item => item.action === 'query').length, 0)
  assert.equal(record.callId, 'sql-call'); assert.equal(record.rootCallId, 'sql-root')
  const finished = f.events.filter(e => e.type === 'EXECUTION_FAILED')
  const invalidated = change !== 'cancel'
  assert.equal(finished.length, invalidated ? 0 : 1)
  if (!invalidated) assert.equal(finished[0].status, record.status)
})

for (const kind of ['shared', 'explain']) test(`${kind} postMessage failure is not dispatched and releases the run lock`, async t => {
  const f = await createSqlOperationFixture(t)
  const worker = f.worker(), send = worker.postMessage.bind(worker)
  worker.postMessage = message => { if (message.action === 'query') throw new Error('fixture send failed'); return send(message) }
  await assert.rejects(runSqlOperation(f, kind), /send failed/)
  const record = f.executions.list('owner')[0]
  assert.equal(record.status, 'failed'); assert.equal(record.events.some(e => e.kind === 'dispatched'), false)
  worker.postMessage = send
  await runSqlOperation(f, kind)
  assert.equal(f.executions.list('owner').filter(r => r.status === 'succeeded').length, 1)
})

for (const kind of ['shared', 'explain']) test(`${kind} history cancellation preserves its terminal status in the emitted event`, async t => {
  const f = await createSqlOperationFixture(t)
  const originalSend = f.worker().postMessage.bind(f.worker())
  if (kind === 'explain') {
    f.worker().postMessage = message => originalSend(message.action === 'query'
      ? { ...message, input: { ...message.input, sql: message.input.sql + ' /* FIXTURE_BLOCK */' } } : message)
  }
  const pending = runSqlOperation(f, kind, { sql: 'SELECT id FROM records /* FIXTURE_BLOCK */' })
  const rejected = assert.rejects(pending)
  await waitForSqlOperation(() => f.dispatched().some(item => item.action === 'query'))
  const record = f.executions.list('owner')[0]
  assert.equal(record.events.filter(e => e.kind === 'dispatched').length, 1)
  f.executions.cancel(record.executionId, true)
  f.release(); await rejected
  const ended = f.executions.get(record.executionId)
  assert.equal(ended.status, 'unknown')
  assert.equal(f.events.find(e => e.type === 'EXECUTION_FAILED').status, ended.status)
  assert.equal(f.executions.list('owner').length, 1)
  f.worker().postMessage = originalSend
  await runSqlOperation(f, kind)
})

for (const change of ['takeover', 'text', 'schema', 'generation', 'cancel']) test(`SQL module async authorization rejects ${change} before dispatch with one record`, async t => {
  const f = await createSqlOperationFixture(t), execution = hostModules.get('mysql').execution, original = execution.authorize
  let release, entered = false
  const gate = new Promise(resolve => { release = resolve })
  execution.authorize = async (...args) => { entered = true; await gate; return original(...args) }
  t.after(() => { execution.authorize = original; release() })
  const abort = new AbortController(), pending = runSqlOperation(f, 'shared', { signal: abort.signal })
  const rejected = assert.rejects(pending)
  await waitForSqlOperation(() => entered)
  assert.equal(f.executions.list('owner').length, 1)
  if (change === 'takeover') f.service.controlExecutionDocument(f.connection.id, 'user', 'user-takeover', undefined, f.service.getExecutionDocument(f.connection.id).revision)
  if (change === 'text') f.service.updateSharedQuery(f.connection.id, { sql: 'SELECT 2' }, 'ai', f.service.getExecutionDocument(f.connection.id).revision)
  if (change === 'schema') f.service.updateSharedQuery(f.connection.id, { schema: 'other' }, 'ai', f.service.getExecutionDocument(f.connection.id).revision)
  if (change === 'generation') await f.worker().terminate()
  if (change === 'cancel') abort.abort()
  release(); await rejected
  assert.equal(f.dispatched().filter(item => item.action === 'query').length, 0)
  assert.equal(f.executions.list('owner').length, 1)
  assert.equal(f.executions.list('owner')[0].events.some(event => event.kind === 'dispatched'), false)
})

for (const selector of ['FIXTURE_ERROR', 'FIXTURE_TIMEOUT', 'FIXTURE_EXIT']) test(`SQL ${selector} ends once and cleans external abort forwarding`, async t => {
  const f = await createSqlOperationFixture(t)
  const external = new AbortController()
  let added = 0, removed = 0
  const add = external.signal.addEventListener.bind(external.signal), remove = external.signal.removeEventListener.bind(external.signal)
  external.signal.addEventListener = (...args) => { added++; return add(...args) }
  external.signal.removeEventListener = (...args) => { removed++; return remove(...args) }
  await assert.rejects(runSqlOperation(f, 'shared', { sql: `SELECT id FROM records /* ${selector} */`, signal: external.signal }))
  assert.equal(added, removed)
  const record = f.executions.list('owner')[0]
  assert.equal(f.executions.list('owner').length, 1)
  assert.equal(record.events.filter(e => e.kind === 'dispatched').length, 1)
  const failure = f.events.find(e => e.type === 'EXECUTION_FAILED')
  if (selector === 'FIXTURE_EXIT') assert.equal(failure, undefined, 'retired generations cannot publish a current result')
  else assert.equal(failure.status, record.status)
})

test('late successful SQL receipt cannot replace an unknown record or publish a successful grid', async t => {
  const f = await createSqlOperationFixture(t)
  const pending = runSqlOperation(f, 'shared', { sql: 'SELECT id FROM records /* FIXTURE_BLOCK */' })
  const rejected = assert.rejects(pending, /earlier unknown/)
  await waitForSqlOperation(() => f.dispatched().some(item => item.action === 'query'))
  const record = f.executions.list('owner')[0]
  f.executions.complete(record.executionId, 'unknown', 'earlier unknown')
  f.release(); await rejected
  const ended = f.executions.get(record.executionId, true)
  assert.equal(ended.status, 'unknown'); assert.equal(ended.result, undefined)
  assert.equal(f.events.some(e => e.type === 'EXECUTION_FINISHED'), false)
  assert.equal(f.events.find(e => e.type === 'EXECUTION_FAILED').status, 'unknown')
  const lastRun = f.service.getSharedQuery(f.connection.id).lastRun
  assert.deepEqual(lastRun.columns, []); assert.equal(lastRun.rowCount, 0); assert.equal(lastRun.message, 'earlier unknown')
})

test('a dispatched result can finish its record without updating a later SQL draft', async t => {
  const f = await createSqlOperationFixture(t)
  const pending = runSqlOperation(f, 'shared', { sql: 'SELECT id FROM records /* FIXTURE_BLOCK */' })
  await waitForSqlOperation(() => f.dispatched().some(item => item.action === 'query'))
  f.service.updateSharedQuery(f.connection.id, { sql: 'SELECT 99', schema: 'other' }, 'user', f.service.getExecutionDocument(f.connection.id).revision)
  f.release()
  const outcome = await pending
  assert.equal(outcome.controlLost, true); assert.equal(outcome.status, 'succeeded')
  const query = f.service.getSharedQuery(f.connection.id)
  assert.equal(query.sql, 'SELECT 99'); assert.equal(query.schema, 'other'); assert.equal(query.lastRun, undefined)
})

for (const change of ['takeover', 'text', 'schema', 'cancel']) test(`actual SQL tool queued ${change} uses one lifecycle and keeps call IDs`, async t => {
  const f = await createSqlOperationFixture(t)
  const tools = new Map()
  registerAiTools({ defineTool, tools: { register(tool) { tools.set(tool.name, tool) } } }, f.service, f.executions, id => id === 'owner')
  const lock = await occupySqlOperation(f), external = new AbortController()
  const pending = tools.get('database_execute_sql').execute({ connectionId: f.connection.id, generation: f.connection.generation,
    schema: 'app', sql: 'SELECT id FROM records', purpose: 'result' },
    { agent: { session: { id: 'owner' } }, callId: 'real-call', rootCallId: 'real-root', signal: external.signal })
  const rejected = assert.rejects(pending)
  await waitForSqlOperation(() => f.executions.list('owner').some(r => r.events.some(e => e.kind === 'check-passed')))
  if (change === 'takeover') f.service.controlExecutionDocument(f.connection.id, 'user', 'user-takeover', undefined, f.service.getExecutionDocument(f.connection.id).revision)
  if (change === 'text') f.service.updateSharedQuery(f.connection.id, { sql: 'SELECT 99' }, 'ai', f.service.getExecutionDocument(f.connection.id).revision)
  if (change === 'schema') f.service.updateSharedQuery(f.connection.id, { schema: 'other' }, 'ai', f.service.getExecutionDocument(f.connection.id).revision)
  if (change === 'cancel') external.abort()
  f.release(); await lock.pending; await rejected
  const records = f.executions.list('owner')
  assert.equal(records.length, 1); assert.equal(records[0].callId, 'real-call'); assert.equal(records[0].rootCallId, 'real-root')
  assert.equal(records[0].events.some(e => e.kind === 'dispatched'), false)
  assert.equal(f.dispatched().some(item => item.action === 'query'), false)
})
