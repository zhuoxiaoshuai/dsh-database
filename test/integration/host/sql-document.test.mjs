import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runOperation, runLocalOperation } from '../../../src/host/operation-runtime.ts'
import { getEventListeners } from 'node:events'
import { ExecutionStore } from '../../../src/host/execution-store.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
import { RESULT_PREVIEW_MAX_ROWS } from '../../../src/shared/limits.ts'
import { MAX_REDACTION_RULES, sanitizeRedactionRules } from '../../../src/shared/redaction.ts'
import { validateConnection } from '../../../src/shared/connection-input.ts'
import { normalizeLegacyStoredSettings } from '../../../src/host/data-sources/stored-config.ts'
import { SavedDatabaseConnections } from '../../../src/host/saved-connections.ts'
import { createRedactionRuleReader } from '../../../src/host/register.ts'
import { connectionInput } from '../../support/connection.mjs'
import { Worker } from 'node:worker_threads'
import { ConnectionService } from '../../../src/host/connection-service.ts'
import http from 'node:http'
import { connectionBridge } from '../../../src/client/connection-bridge.ts'
import { executeDmlOp, saveDmlOperations } from '../../../src/client/execute-dml.ts'
import { createSqlBatch, runSqlBatch } from '../../../src/shared/sql-batch.ts'
import { structureExecuteOutcome } from '../../../src/shared/structure-outcome.ts'

// ---- operation-runtime.test.mjs ----
{
const binding = { owner: 'owner', connectionId: 'connection', generation: 'g1', connectionName: 'Redis', sourceId: 'redis', environment: 'sit' }
const metadata = { operation: 'redis_execute', title: 'Redis SET', initiator: 'ai', callId: 'call', rootCallId: 'root', type: 'tool' }
const interruption = (_error, state) => state.dispatched ? 'unknown' : state.aborted ? 'cancelled' : 'failed'

for (const mode of ['success', 'failure', 'cancel', 'store-cancel', 'unknown']) test(`local lifecycle ${mode} has no dispatch and releases every resource`, async t => {
  const store = new ExecutionStore(temporaryDirectory(t, 'local-runtime-'))
  t.after(() => store.dispose())
  const external = new AbortController()
  let releases = 0, completions = 0
  const release = store.releaseAbort.bind(store), complete = store.complete.bind(store)
  store.releaseAbort = (...args) => { releases++; release(...args) }
  store.complete = (...args) => { completions++; complete(...args) }
  const promise = runLocalOperation(store, { owner: 'owner' }, { ...metadata, operation: 'database_templates' }, async (signal, context) => {
    assert.equal(context.markDispatched, undefined)
    context.markChecked(); context.markChecked(); context.markRunning(); context.markRunning()
    context.annotate({ sql: 'SELECT 1', draft: { kind: 'query', sql: 'SELECT 1' }, controller: 'forged' })
    if (mode === 'store-cancel') store.cancel(context.executionId, false)
    if (mode === 'unknown') complete(context.executionId, 'unknown', 'prior outcome')
    if (mode === 'cancel') { external.abort(); assert.equal(signal.aborted, true); throw new Error('cancelled') }
    if (mode === 'failure') throw new Error('failed')
    return { value: { saved: true }, message: 'saved', conclusion: 'saved' }
  }, external.signal)
  if (mode === 'failure' || mode === 'cancel') await assert.rejects(promise)
  else assert.deepEqual(await promise, { saved: true })
  const [record] = store.list('owner')
  assert.equal(store.list('owner').length, 1)
  assert.equal(record.status, ({success: 'succeeded', failure: 'failed', cancel: 'cancelled', 'store-cancel': 'cancelled', unknown: 'unknown'})[mode])
  assert.equal(record.connectionId, undefined); assert.equal(record.generation, undefined); assert.equal(record.dialect, undefined)
  assert.equal(record.type, 'tool'); assert.equal(record.historyVisible, false)
  assert.equal(record.events.filter(e => e.kind === 'dispatched').length, 0)
  assert.equal(record.events.filter(e => e.kind === 'check-passed').length, 1)
  assert.equal(record.controller, undefined); assert.equal(record.sql, 'SELECT 1')
  assert.equal(releases, 1); assert.equal(completions, 1)
  assert.equal(getEventListeners(external.signal, 'abort').length, 0)
})

test('local cancellation before invocation and between record creation and work never performs work', async t => {
  const store = new ExecutionStore(temporaryDirectory(t, 'local-pre-cancel-'))
  t.after(() => store.dispose())
  const external = new AbortController(); external.abort()
  let calls = 0
  const work = async () => { calls++; return { value: true } }
  await assert.rejects(runLocalOperation(store, { owner: 'owner' }, metadata, work, external.signal), /取消/)
  assert.equal(store.list('owner').length, 0)
  const attach = store.attachAbort.bind(store)
  store.attachAbort = (id, controller) => { attach(id, controller); controller.abort() }
  await assert.rejects(runLocalOperation(store, { owner: 'owner' }, metadata, work), /取消/)
  assert.equal(calls, 0); assert.equal(store.list('owner')[0].status, 'cancelled')
})

test('record creation failure releases the external cancellation listener without invoking work', async t => {
  const store = new ExecutionStore(temporaryDirectory(t, 'local-create-failure-'))
  t.after(() => store.dispose())
  const external = new AbortController()
  store.create = () => { throw new Error('storage unavailable') }
  await assert.rejects(runLocalOperation(store, {owner: 'owner'}, metadata, async () => {
    assert.fail('work cannot start without a record')
  }, external.signal), /storage unavailable/)
  assert.equal(getEventListeners(external.signal, 'abort').length, 0)
})

for (const outcome of ['success', 'error', 'cancel']) test(`default read lifecycle ${outcome} releases listeners and keeps safe failure summaries`, async t => {
  const directory = temporaryDirectory(t, 'operation-read-')
  const store = new ExecutionStore(directory)
  t.after(() => store.dispose())
  const external = new AbortController()
  let added = 0, removed = 0, released = 0
  const add = external.signal.addEventListener.bind(external.signal), remove = external.signal.removeEventListener.bind(external.signal)
  external.signal.addEventListener = (...args) => { added++; return add(...args) }
  external.signal.removeEventListener = (...args) => { removed++; return remove(...args) }
  const release = store.releaseAbort.bind(store)
  store.releaseAbort = (...args) => { released++; release(...args) }
  const original = new Error('private-key SECRET_PAYLOAD')
  const promise = runOperation(store, binding, { ...metadata, operation: 'redis_value' }, async (_signal, mark) => {
    if (outcome === 'success') { mark(); mark(); return { keys: [] } }
    if (outcome === 'cancel') { mark(); external.abort() }
    throw original
  }, () => '读取完成。', external.signal, undefined, { summarizeFailure: (_error, state, status) => {
    assert.equal(state.dispatched, outcome === 'cancel')
    return status === 'cancelled' ? '读取已取消。' : '读取失败。'
  } })
  if (outcome === 'success') assert.equal((await promise).executionStatus, 'succeeded')
  else await assert.rejects(promise, error => error === original)
  const [record] = store.list('owner')
  assert.equal(record.status, outcome === 'success' ? 'succeeded' : outcome === 'cancel' ? 'cancelled' : 'failed')
  assert.equal(record.events.filter(e => e.kind === 'dispatched').length, outcome === 'error' ? 0 : 1)
  assert.equal(added, removed); assert.equal(released, 1)
  const saved = readFileSync(join(directory, 'ai-executions.json'), 'utf8')
  assert.ok(!saved.includes('private-key') && !saved.includes('SECRET_PAYLOAD'))
})

for (const dispatched of [false, true]) test(`operation interruption before/after dispatch (${dispatched}) cleans listeners and records once`, async t => {
  const store = new ExecutionStore(temporaryDirectory(t, 'operation-interruption-'))
  t.after(() => store.dispose())
  const external = new AbortController()
  let added = 0, removed = 0, released = 0
  const add = external.signal.addEventListener.bind(external.signal), remove = external.signal.removeEventListener.bind(external.signal)
  external.signal.addEventListener = (...args) => { added++; return add(...args) }
  external.signal.removeEventListener = (...args) => { removed++; return remove(...args) }
  const release = store.releaseAbort.bind(store)
  store.releaseAbort = (...args) => { released++; release(...args) }
  const events = []
  await assert.rejects(runOperation(store, binding, metadata, async (signal, mark) => {
    if (dispatched) { mark(); mark() }
    external.abort()
    assert.equal(signal.aborted, true)
    throw new Error('interrupted')
  }, () => 'done', external.signal, undefined, { classifyInterruption: interruption, onFinished: (...args) => events.push(args) }))
  const records = store.list('owner')
  assert.equal(records.length, 1)
  assert.equal(records[0].status, dispatched ? 'unknown' : 'cancelled')
  assert.equal(records[0].events.filter(event => event.kind === 'dispatched').length, dispatched ? 1 : 0)
  assert.equal(records[0].type, 'tool'); assert.equal(records[0].rootCallId, 'root')
  assert.equal(events.length, 1); assert.equal(events[0][1], records[0].status)
  assert.equal(added, removed); assert.equal(released, 1)
})

for (const terminal of ['unknown', 'cancelled']) test(`late successful result preserves stored ${terminal} in output and event`, async t => {
  const store = new ExecutionStore(temporaryDirectory(t, 'operation-late-'))
  t.after(() => store.dispose())
  const finished = []
  const result = await runOperation(store, binding, metadata, async (_signal, mark) => {
    mark()
    const record = store.list('owner')[0]
    store.complete(record.executionId, terminal, 'earlier outcome')
    return { result: { type: 'string', value: 'OK' } }
  }, () => 'success', undefined, undefined, { completedResultIsDefinitive: true, onFinished: (_id, status) => finished.push(status) })
  assert.equal(result.executionStatus, terminal)
  assert.deepEqual(finished, [terminal])
  assert.equal(store.list('owner')[0].status, terminal)
})

test('definite completion can win an external abort race while pre-dispatch failure remains failed', async t => {
  const store = new ExecutionStore(temporaryDirectory(t, 'operation-race-'))
  t.after(() => store.dispose())
  const abort = new AbortController()
  const result = await runOperation(store, binding, metadata, async (_signal, mark) => { mark(); abort.abort(); return { failed: false } },
    () => 'confirmed', abort.signal, () => 'succeeded', { classifyInterruption: interruption, completedResultIsDefinitive: true })
  assert.equal(result.executionStatus, 'succeeded')
  await assert.rejects(runOperation(store, binding, metadata, async () => { throw new Error('revision changed') }, () => '', undefined, undefined, { classifyInterruption: interruption }))
  assert.equal(store.list('owner').filter(record => record.status === 'failed').length, 1)
})

test('a bounded partial result ends one execution with its provider status and call correlation', async () => {
  const created = [], completed = []
  const executions = {
    create(input) { created.push(input); return { executionId: 'once' } },
    attachAbort() {}, event() {}, transition() {},
    complete(...args) { completed.push(args) },
  }
  const binding = { owner: 'owner', connectionId: 'connection', generation: 'g1', connectionName: 'Kafka', sourceId: 'kafka', environment: 'sit' }
  const result = await runOperation(executions, binding, { operation: 'kafka_peek', title: '读取', initiator: 'ai', callId: 'call', rootCallId: 'root' },
    async () => ({ kind: 'peek', reason: 'deadline', messages: [{ offset: '1' }] }),
    value => `已读取 ${value.messages.length} 条，未完成。`, undefined, value => value.reason === 'deadline' ? 'failed' : 'succeeded')
  assert.equal(created.length, 1)
  assert.equal(created[0].rootCallId, 'root')
  assert.equal(result.executionId, 'once')
  assert.equal(result.executionStatus, 'failed')
  assert.deepEqual(completed, [['once', 'failed', '已读取 1 条，未完成。']])
})
test('SQL completion preserves explicit history metadata and bounded preview with deferred checks', async t => {
  const store = new ExecutionStore(temporaryDirectory(t, 'operation-sql-'))
  t.after(() => store.dispose())
  const sql = 'SELECT id FROM records'
  const previewRows = RESULT_PREVIEW_MAX_ROWS * 2
  const result = { columns: ['id'], rows: Array.from({ length: previewRows }, (_, i) => [String(i)]), elapsedMs: 2, truncated: false }
  const output = await runOperation(store, { ...binding, sourceId: 'mysql' }, {
    ...metadata, type: 'query', historyVisible: false, schema: 'app', tables: ['records'], sql, executedSql: sql,
    draft: { kind: 'query', sql, schema: 'app' }, reason: 'existing reason', queryRevision: 3,
  }, async (_signal, mark, context) => {
    assert.ok(context.executionId)
    assert.equal(store.list('owner')[0].events.some(e => e.kind === 'check-passed'), false)
    context.markChecked(); context.markChecked(); mark()
    return { result }
  }, () => 'unused', undefined, undefined, { deferCheckPassed: true,
    projectCompletion: value => ({ message: 'complete', result: value.result, conclusion: 'SQL conclusion' }) })
  const record = store.get(output.executionId, true)
  assert.equal(record.historyVisible, false)
  assert.equal(record.schema, 'app'); assert.equal(record.sql, sql); assert.equal(record.executedSql, sql)
  assert.deepEqual(record.tables, ['records']); assert.equal(record.reason, 'existing reason')
  assert.equal(record.queryRevision, 3); assert.equal(record.conclusion, 'SQL conclusion')
  assert.equal(record.resultMeta.rowCount, previewRows); assert.equal(record.result.rows.length, RESULT_PREVIEW_MAX_ROWS)
  assert.equal(record.events.filter(e => e.kind === 'check-passed').length, 1)
  assert.equal(record.events.filter(e => e.kind === 'dispatched').length, 1)
})

test('deferred authorization rejection retains one record without passed or dispatched events', async t => {
  const store = new ExecutionStore(temporaryDirectory(t, 'operation-sql-rejected-'))
  t.after(() => store.dispose())
  await assert.rejects(runOperation(store, binding, metadata, async () => { throw new Error('denied') }, () => '',
    undefined, undefined, { deferCheckPassed: true }), /denied/)
  const records = store.list('owner')
  assert.equal(records.length, 1); assert.equal(records[0].status, 'failed')
  assert.equal(records[0].events.some(e => ['check-passed', 'dispatched'].includes(e.kind)), false)
})

test('late lifecycle markers cannot reactivate a terminal record or change its failure message', async t => {
  const store = new ExecutionStore(temporaryDirectory(t, 'operation-terminal-mark-'))
  t.after(() => store.dispose())
  let finished
  await assert.rejects(runOperation(store, binding, metadata, async (_signal, mark, context) => {
    store.complete(context.executionId, 'unknown', 'earlier outcome')
    context.markChecked(); mark()
    throw new Error('late error')
  }, () => '', undefined, undefined, { deferCheckPassed: true, onFinished: (...args) => { finished = args } }), /late error/)
  const record = store.list('owner')[0]
  assert.equal(record.status, 'unknown')
  assert.equal(record.events.some(e => ['check-passed', 'dispatched'].includes(e.kind)), false)
  assert.equal(finished[1], 'unknown'); assert.equal(finished[3], 'earlier outcome')
})
}

// ---- redaction-rules.test.mjs ----
{
const input = connectionInput()
const validRule = { schema: ' app ', table: ' orders ', column: ' amount ', action: 'mask' }
const validStored = {
  schema: 'app',
  table: 'orders',
  column: 'amount',
  action: 'mask',
}

test('should treat missing or empty rules as no rules', () => {
  for (const value of [undefined, null, []]) {
    assert.deepEqual(sanitizeRedactionRules(value), { ok: true, rules: [] })
  }
  assert.equal('redactionRules' in validateConnection(input), false)
})

test('should trim rule fields and keep the declared action', () => {
  assert.deepEqual(sanitizeRedactionRules([validRule]), { ok: true, rules: [validStored] })
  assert.deepEqual(sanitizeRedactionRules([{ column: ' note ', action: 'allow' }]), {
    ok: true,
    rules: [{ column: 'note', action: 'allow' }],
  })
})

test('should reject invalid column', () => {
  for (const rule of [{ action: 'mask' }, { column: '', action: 'mask' }, { column: '   ', action: 'omit' }]) {
    const result = sanitizeRedactionRules([rule])
    assert.equal(result.ok, false)
    assert.match(result.error, /column|列/)
  }
})

test('should reject unknown action', () => {
  for (const action of ['deny', 'MASK', '', 1, undefined]) {
    const result = sanitizeRedactionRules([{ column: 'amount', action }])
    assert.equal(result.ok, false)
    assert.match(result.error, /action|动作/)
  }
})

test('should reject blank schema or table when provided', () => {
  for (const patch of [{ schema: '' }, { schema: '  ' }, { table: '' }, { table: '  ' }]) {
    const result = sanitizeRedactionRules([{ column: 'amount', action: 'mask', ...patch }])
    assert.equal(result.ok, false)
    assert.match(result.error, /schema|table|Schema|表/)
  }
})

test('should reject non-array and non-object rule entries', () => {
  assert.equal(sanitizeRedactionRules('mask').ok, false)
  assert.equal(sanitizeRedactionRules({ column: 'amount', action: 'mask' }).ok, false)
  assert.equal(sanitizeRedactionRules([null]).ok, false)
})

test('should reject more rules than the limit', () => {
  const rules = Array.from({ length: MAX_REDACTION_RULES + 1 }, () => ({ column: 'amount', action: 'mask' }))
  const result = sanitizeRedactionRules(rules)
  assert.equal(result.ok, false)
  assert.match(result.error, new RegExp(String(MAX_REDACTION_RULES)))
  assert.equal(sanitizeRedactionRules(rules.slice(0, MAX_REDACTION_RULES)).ok, true)
})

test('should reject invalid rules through the connection save validation', () => {
  assert.throws(
    () => validateConnection({ ...input, redactionRules: [{ column: '', action: 'mask' }] }),
    error => error instanceof Error && /column|列/.test(error.message),
  )
  assert.throws(
    () => validateConnection({ ...input, redactionRules: [{ column: 'amount', action: 'deny' }] }),
    error => error instanceof Error && /action|动作/.test(error.message),
  )
})

test('should keep valid rules through save validation and stored normalization', () => {
  const saved = validateConnection({ ...input, redactionRules: [validRule] })
  assert.deepEqual(saved.redactionRules, [validStored])
  const stored = normalizeLegacyStoredSettings({ ...input, password: '', redactionRules: [validStored] })
  assert.deepEqual(stored.redactionRules, [validStored])
  assert.equal(stored.password, undefined)
})

test('should degrade damaged stored rules without dropping the legacy record', () => {
  const stored = normalizeLegacyStoredSettings({
    ...input,
    password: '',
    redactionRules: [{ column: '', action: 'deny' }],
  })
  assert.equal(stored.redactionRules, undefined)
  assert.equal(stored.host, input.host)
  assert.equal(stored.database, input.database)
})

test('should persist and reload rules roundtrip', t => {
  const { directory, cleanup } = temporaryDirectory('redaction-rules-')
  t.after(cleanup)
  const settings = validateConnection({ ...input, redactionRules: [validRule] })
  new SavedDatabaseConnections(directory).save({ connections: [{ id: 'connection-1', settings }] })
  const reloaded = new SavedDatabaseConnections(directory).load()
  assert.deepEqual(reloaded.connections[0].settings.redactionRules, [validStored])
})

test('should keep old persisted records without rules readable', t => {
  const { directory, cleanup } = temporaryDirectory('redaction-rules-legacy-')
  t.after(cleanup)
  const settings = validateConnection(input)
  new SavedDatabaseConnections(directory).save({ connections: [{ id: 'connection-1', settings }] })
  const reloaded = new SavedDatabaseConnections(directory).load()
  assert.equal(reloaded.connections[0].settings.redactionRules, undefined)
  assert.equal(reloaded.connections[0].settings.host, input.host)
})

test('should reject invalid rules when the store writes directly', t => {
  const { directory, cleanup } = temporaryDirectory('redaction-rules-reject-')
  t.after(cleanup)
  assert.throws(
    () => new SavedDatabaseConnections(directory).save({
      connections: [{ id: 'connection-1', settings: { ...input, redactionRules: [{ column: '', action: 'mask' }] } }],
    }),
    error => error instanceof Error && /列名|column/.test(error.message),
  )
})

test('should apply kafka connection rules through its save validation', async () => {
  const { kafkaModule } = await import('../../../src/host/data-sources/kafka/module.ts')
  const kafkaInput = {
    name: 'kafka-fixture', dialect: 'kafka', brokers: ['broker.test:9092'], tls: false,
    saslMechanism: 'none', username: '', password: '', environment: 'sit',
    redactionRules: [{ column: ' value ', action: 'omit' }],
  }
  assert.deepEqual(kafkaModule.connection.validate(kafkaInput).redactionRules, [{ column: 'value', action: 'omit' }])
  assert.throws(
    () => kafkaModule.connection.validate({ ...kafkaInput, redactionRules: [{ column: '', action: 'omit' }] }),
    error => error instanceof Error && /column|列/.test(error.message),
  )
})

test('should read connection rules fresh on every call and scope them to their connection', () => {
  const connections = [
    { id: 'connection-1', settings: { redactionRules: [{ column: 'amount', action: 'mask' }] } },
    { id: 'connection-2' },
    { id: 'connection-3', settings: { redactionRules: [{ connectionId: 'other', column: 'note', action: 'omit' }] } },
  ]
  const read = createRedactionRuleReader({ list: () => connections })
  assert.deepEqual(read(), [
    { connectionId: 'connection-1', column: 'amount', action: 'mask' },
    { connectionId: 'other', column: 'note', action: 'omit' },
  ])

  // 保存后的变化在下一次读取时必须体现，且规则字段不被冻结。
  connections[0].settings.redactionRules = [{ table: 'orders', column: 'amount', action: 'allow' }]
  assert.deepEqual(read(), [
    { connectionId: 'connection-1', table: 'orders', column: 'amount', action: 'allow' },
    { connectionId: 'other', column: 'note', action: 'omit' },
  ])

  // 旧连接缺少 settings 或 rules 时不产生规则，行为与升级前一致。
  assert.deepEqual(createRedactionRuleReader({ list: () => [{ id: 'legacy' }] })(), [])
})
}

// ---- sql-document.test.mjs ----
{
async function fixture(t) {
  const directory = temporaryDirectory(t, 'sql-document-')
  const marker = join(directory, 'sent.jsonl')
  const store = new ExecutionStore(directory)
  let worker
  const service = new ConnectionService(() => true, directory, undefined, undefined, store, undefined, () => {
    worker = new Worker(new URL('../../fixtures/sql-operation-worker.mjs', import.meta.url), { workerData: { marker } })
    return worker
  })
  t.after(async () => { await service.dispose(); await store.dispose() })
  const connection = await service.open(connectionInput(), false)
  return { service, store, connection }
}

test('selected SQL leaves the full document intact and records both texts', async t => {
  const { service, store, connection } = await fixture(t)
  const before = service.getExecutionDocument(connection.id)
  const document = service.updateExecutionDocument(connection.id, 'SELECT id FROM records; SELECT 2', 'user', before.revision)
  const result = await service.runExecutionDocument(connection.id, connection.generation, document.revision, undefined, 'SELECT id FROM records')
  assert.deepEqual(service.getExecutionDocument(connection.id), document)
  const record = store.get(result.executionId)
  assert.equal(record.documentText, document.text)
  assert.equal(record.executedSql, 'SELECT id FROM records')
  await assert.rejects(service.runExecutionDocument(connection.id, connection.generation, document.revision, undefined, 'DELETE FROM records'), /不属于/)
})
}

// ---- transport-receipt.test.mjs ----
{
// 行为覆盖用例。

const connection = { id: 'c', generation: 'g', dialect: 'mysql', database: 'original', live: true }
const base = { mode: 'host', connections: [], tables: () => [], execute: async () => ({}) }
const bridge = () => connectionBridge('session', base)
const run = (client, steps = createSqlBatch(['INSERT INTO demo VALUES (1)']), signal = new AbortController().signal) => runSqlBatch({ steps, signal, execute: (sql, signal) => client.executeManual(connection, sql, signal) })

const structureSteps = () => [
  { sql: 'ALTER TABLE demo ADD a INT', kind: 'addColumn', state: 'success' },
  { sql: 'ALTER TABLE demo ADD b INT', kind: 'addColumn', state: 'failed', error: '数据库拒绝此步骤' },
  { sql: 'ALTER TABLE demo ADD c INT', kind: 'addColumn', state: 'not-run' },
]

for (const [scenario, status, steps] of [
  ['a later step fails', 'partial', structureSteps],
  ['the first step fails', 'partial', () => structureSteps().slice(1)],
  ['cancellation interrupts between steps', 'partial', () => structureSteps().map((step, index) => index === 1 ? { sql: step.sql, kind: step.kind, state: 'pending' } : step)],
  ['all steps finish', 'success', () => structureSteps().slice(0, 1)],
  ['one step has an unknown outcome', 'unknown', () => structureSteps().map(step => step.state === 'failed' ? { ...step, state: 'unknown' } : step)],
]) test(`maintenance HTTP receipt: ${scenario} → preserves status and step facts`, async t => {
  const receipt = { status, steps: steps(), message: '核对每步结果' }
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(receipt))

  const result = await bridge().maintenance(connection, { kind: 'execute', id: 'ddl-plan', confirmed: true })

  assert.deepEqual(structureExecuteOutcome(result), receipt)
  assert.equal(fetch.mock.callCount(), 1)
})

for (const [scenario, receipt] of [
  ['the response has no receipt', {}],
  ['partial receipt lacks steps', { status: 'partial' }],
  ['partial receipt has no step facts', { status: 'partial', steps: [] }],
  ['partial receipt uses non-DDL step shape', { status: 'partial', steps: [{ index: 0, sql: 'ALTER TABLE demo ADD a INT', status: 'succeeded' }] }],
  ['partial receipt has an invalid state', { status: 'partial', steps: [{ ...structureSteps()[0], state: 'made-up' }] }],
  ['partial receipt has invalid error detail', { status: 'partial', steps: [{ ...structureSteps()[1], error: {} }] }],
]) test(`maintenance HTTP receipt: ${scenario} → leaves the result unknown`, async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(receipt))

  await assert.rejects(
    bridge().maintenance(connection, { kind: 'execute', id: 'ddl-plan', confirmed: true }),
    { effect: 'unknown', requestPhase: 'response' },
  )
  assert.equal(fetch.mock.callCount(), 1)
})

test('grid maintenance: DDL-style partial receipt for DML → freezes the write without replay', async t => {
  const requests = []
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const { input } = JSON.parse(options.body)
    requests.push(input.kind)
    if (input.kind === 'preview') return Response.json({ id: 'dml-plan' })
    if (input.kind === 'reject') return Response.json({ rejected: true })
    return Response.json({ status: 'partial', steps: structureSteps() })
  })
  const client = bridge()
  const operations = [{ kind: 'update', values: { a: '2' }, original: { id: '1', a: '1' } }]
  const save = () => saveDmlOperations(operations, op => executeDmlOp(client, connection, 'app', 'demo', op), assert.fail)

  await assert.rejects(save(), error => error.effect === 'unknown' && error.unknownWrite?.previewId === 'dml-plan')
  await assert.rejects(save(), { effect: 'unknown' })
  assert.deepEqual(requests, ['preview', 'execute', 'reject'])
})

test('actual HTTP consumed write with dropped response is unknown and cannot send twice', async () => {
  let sends = 0
  const server = http.createServer((request) => {
    request.resume()
    request.on('end', () => { sends++; request.socket.destroy() })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const nativeFetch = globalThis.fetch
  globalThis.fetch = (path, options) => nativeFetch(`http://127.0.0.1:${server.address().port}${path}`, options)
  try {
    const result = await run(bridge())
    assert.equal(sends, 1); assert.equal(result[0].status, 'unknown')
    await assert.rejects(run(bridge(), result), /不能重复提交/)
    // A progress reset cannot erase an already observed uncertain write.
    await assert.rejects(run(bridge(), result.map(step => ({ ...step, status: 'pending' }))), /不能重复提交/)
    assert.equal(sends, 1)
  } finally { globalThis.fetch = nativeFetch; await new Promise(resolve => server.close(resolve)) }
})

test('pre-fetch cancellation confirms zero requests', async () => {
  const nativeFetch = globalThis.fetch; let sends = 0
  globalThis.fetch = async () => { sends++; throw new Error('should never run') }
  const controller = new AbortController(); controller.abort()
  try {
    await assert.rejects(bridge().executeManual(connection, 'INSERT 1', controller.signal), error => error.effect === 'none' && error.requestPhase === 'before-fetch' && !error.trustedReceipt)
    assert.equal(sends, 0)
  } finally { globalThis.fetch = nativeFetch }
})

for (const [name, response] of [
  ['truncated JSON', () => new Response('{"rows":', { status: 200 })],
  ['invalid successful JSON', () => new Response('{}', { status: 200 })],
  ['untrusted HTTP error', () => new Response('{"error":"gateway failure"}', { status: 502 })],
]) test(name + ' cannot imply rollback or allow replay', async () => {
  const nativeFetch = globalThis.fetch; let sends = 0
  globalThis.fetch = async () => { sends++; return response() }
  try {
    const result = await run(bridge(), createSqlBatch(['INSERT 1', 'UPDATE demo SET n=2']))
    assert.deepEqual(result.map(step => step.status), ['unknown', 'unknown'])
    await assert.rejects(run(bridge(), result), /不能重复提交/)
    assert.equal(sends, 1)
  } finally { globalThis.fetch = nativeFetch }
})

test('cancel after fetch was called cannot imply no dispatch', async () => {
  const nativeFetch = globalThis.fetch; let sends = 0
  const controller = new AbortController()
  globalThis.fetch = async () => { sends++; controller.abort(); throw new DOMException('aborted', 'AbortError') }
  try { const result = await run(bridge(), undefined, controller.signal); assert.equal(result[0].status, 'unknown'); assert.equal(sends, 1) }
  finally { globalThis.fetch = nativeFetch }
})

test('credible rejection is retryable, missing steps preserve confirmed success and uncertain remainder', async () => {
  const nativeFetch = globalThis.fetch
  try {
    globalThis.fetch = async () => new Response(JSON.stringify({ error: 'denied before dispatch', effect: 'none', phase: 'check' }), { status: 400 })
    assert.equal((await run(bridge()))[0].status, 'failed')
    globalThis.fetch = async () => new Response(JSON.stringify({ error: 'database rejected', effect: 'none', phase: 'execute' }), { status: 400 })
    assert.equal((await run(bridge()))[0].status, 'failed')
    globalThis.fetch = async () => new Response(JSON.stringify({ error: 'receipt lost', effect: 'unknown', phase: 'receipt', steps: [{ index: 0, sql: 'INSERT 1', status: 'succeeded', affectedRows: 1 }] }), { status: 400 })
    const result = await run(bridge(), createSqlBatch(['INSERT 1', 'INSERT 2', 'INSERT 3']))
    assert.deepEqual(result.map(step => step.status), ['ok', 'unknown', 'unknown'])
    assert.equal(result[0].result.affectedRows, 1)
  } finally { globalThis.fetch = nativeFetch }
})

test('malformed step facts do not authenticate a response', async () => {
  const nativeFetch = globalThis.fetch
  globalThis.fetch = async () => new Response(JSON.stringify({ error: 'pretend rejection', effect: 'none', phase: 'check', steps: [{ index: 0, sql: 'INSERT 1', status: 'made-up' }] }), { status: 400 })
  try { assert.equal((await run(bridge()))[0].status, 'unknown') }
  finally { globalThis.fetch = nativeFetch }
})

test('nested live identity survives credible HTTP failure', async () => {
  const nativeFetch = globalThis.fetch
  const identity = { conversationId: 'session', connectionId: 'c', generation: 'g', sourceId: 'mysql', context: { schema: 'original' }, queryRevision: 3, documentText: 'INSERT 1', executedSql: 'INSERT 1', initiator: 'user' }
  globalThis.fetch = async () => new Response(JSON.stringify({ error: 'rejected', effect: 'none', phase: 'execute', identity }), { status: 400 })
  try { await assert.rejects(bridge().executeManual(connection, 'INSERT 1', new AbortController().signal), error => { assert.deepEqual(error.identity, identity); return error.trustedReceipt }) }
  finally { globalThis.fetch = nativeFetch }
})

test('source lifecycle marker without payload is not a successful execution response', async () => {
  const nativeFetch = globalThis.fetch
  globalThis.fetch = async () => new Response(JSON.stringify({ executionId: 'e', executionStatus: 'succeeded' }))
  try { await assert.rejects(bridge().executions('execution-document-run', { id: 'c', generation: 'g', revision: 1 }), error => error.effect === 'unknown' && /缺少有效执行回执/.test(error.message)) }
  finally { globalThis.fetch = nativeFetch }
})


test('legacy expanded successful writes keep replay prohibition after status reset', async () => {
  const empty = { columns: [], rows: [], elapsedMs: 0, truncated: false }
  const result = await runSqlBatch({ steps: createSqlBatch(['INSERT 1; INSERT 2']), signal: new AbortController().signal,
    execute: async () => ({ ...empty, batch: [{ ...empty, sql: 'INSERT 1' }, { ...empty, sql: 'INSERT 2' }] }) })
  await assert.rejects(runSqlBatch({ steps: result.map(step => ({ ...step, status: 'pending' })), signal: new AbortController().signal, execute: async () => { throw new Error('must not send') } }), /不能重复提交/)
})

test('bridge transport messages stay factual while receipt classification is preserved', async () => {
  const nativeFetch = globalThis.fetch
  try {
    globalThis.fetch = async () => { throw new TypeError('network') }
    const result = await run(bridge())
    assert.equal(result[0].status, 'unknown')
    assert.equal(result[0].error, '请求失败：未收到服务端响应。')
    assert.doesNotMatch(result[0].error, /结果未知|请核验|不能重试/)

    globalThis.fetch = async () => new Response('{"rows":', { status: 200 })
    const malformed = await run(bridge())
    assert.equal(malformed[0].status, 'unknown')
    assert.equal(malformed[0].error, '请求失败：响应不是有效 JSON。')

    globalThis.fetch = async () => new Response(JSON.stringify({ error: 'proxy failed' }), { status: 502 })
    await assert.rejects(bridge().executeManual(connection, 'INSERT 1', new AbortController().signal),
      error => error.message === 'proxy failed' && error.effect === 'unknown' && error.requestPhase === 'response' && error.trustedReceipt === false)
  } finally { globalThis.fetch = nativeFetch }
})

test('trusted database error is surfaced verbatim with its receipt fields unchanged', async () => {
  const nativeFetch = globalThis.fetch
  const databaseError = "Duplicate entry '1' for key 'PRIMARY'"
  globalThis.fetch = async () => new Response(JSON.stringify({
    error: databaseError, effect: 'none', phase: 'execute', category: 'database-rejection', databaseCode: 'ER_DUP_ENTRY',
    steps: [{ index: 0, sql: 'INSERT 1', status: 'failed', message: databaseError, scope: 'statement' }],
  }), { status: 400 })
  try {
    await assert.rejects(bridge().executeManual(connection, 'INSERT 1', new AbortController().signal),
      error => error.message === databaseError && error.effect === 'none' && error.phase === 'execute'
        && error.trustedReceipt === true && error.databaseCode === 'ER_DUP_ENTRY'
        && error.steps?.[0]?.message === databaseError && error.steps?.[0]?.scope === 'statement')
    const result = await run(bridge())
    assert.equal(result[0].status, 'failed')
    assert.equal(result[0].error, databaseError)
    assert.equal(result[0].scope, 'statement')
  } finally { globalThis.fetch = nativeFetch }
})
}
