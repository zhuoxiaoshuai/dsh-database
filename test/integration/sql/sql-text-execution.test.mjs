import { waitForCondition } from '../../support/wait-for.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { prepareTextOperation, authorizeTextOperation } from '../../../src/host/text-execution.ts'
import { TextOperationRunner } from '../../../src/host/text-operation-runner.ts'
import { createSqlTextExecution, describeSqlWriteRisk } from '../../../src/host/data-sources/sql-execution.ts'
import { ConnectionService } from '../../../src/host/connection-service.ts'
import { ExecutionStore } from '../../../src/host/execution-store.ts'
import { connectionApi } from '../../../src/host/connection-api.ts'
import { Worker } from 'node:worker_threads'
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { EventEmitter } from 'node:events'
import { authorizeStatement } from '../../../src/host/query-policy.mjs'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
import { connectionInput } from '../../support/connection.mjs'
async function serviceFixture(t, dialect = 'mysql') {
  const directory = temporaryDirectory(t, 'sql-text-'), marker = join(directory, 'dispatch.jsonl'), executions = new ExecutionStore(directory)
  let worker
  const service = new ConnectionService(() => true, directory, undefined, undefined, executions, undefined, () => {
    worker = new Worker(new URL('../../fixtures/sql-operation-worker.mjs', import.meta.url), { workerData: { marker } }); return worker
  })
  t.after(async () => { await service.dispose(); await executions.dispose() })
  const connection = await service.open(connectionInput({ dialect }), false)
  const sent = () => existsSync(marker) ? readFileSync(marker, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : []
  const api = async body => {
    const req = Readable.from([Buffer.from(JSON.stringify(body))]); req.method = 'POST'; req.headers = { 'content-type': 'application/json' }
    const res = new EventEmitter(); res.destroyed = false; res.writeHead = status => { res.status = status }
    res.end = body => { res.writableEnded = true; res.body = JSON.parse(body) }
    await connectionApi(service, executions, 'owner', req, res); return res
  }
  return { service, executions, connection, sent, api, release: () => worker.postMessage({ fixtureRelease: true }) }
}
const waitFor = check => waitForCondition(check, { timeoutMs: 5000, message: 'sql-text-execution fixture deadline' })

test('file exports obey AI environment permissions and human write routing', async () => {
  const execution = createSqlTextExecution('mysql'), options = { sourceKind: 'sql', entry: 'shared-query' }
  for (const sql of ["SELECT * INTO OUTFILE '/tmp/x' FROM records", "SELECT * FROM records INTO DUMPFILE '/tmp/x'", "SELECT 1 /*!50000 INTO OUTFILE '/tmp/x' */"]) {
    for (const environment of ['sit', 'uat', 'pvt']) {
      const binding = { dialect: 'mysql', environment }
      const ai = execution.prepareText(sql, { schema: 'app' }, options)
      if (environment === 'sit') { const authorized=await execution.authorize(ai, 'ai', binding, options); assert.equal(authorized.authorized.kind,'write') }
      else await assert.rejects(execution.authorize(ai, 'ai', binding, options), /只读/)
      assert.equal(ai.authorized, undefined)
      const draft = execution.prepareText(sql, { schema: 'app' }, options)
      const human = await execution.authorize(draft, 'user', binding, options)
      assert.equal(human.authorized, undefined)
      assert.equal(human.action, 'manual-query')
      assert.equal(human.input.lane, 'manual')
      assert.equal(human.classifyInterruption(new Error('response lost'), { dispatched: true }), 'unknown')
    }
  }
})

test('standard text waits for asynchronous preparation and authorization', async () => {
  const events = []
  const execution = { async prepareText() { await Promise.resolve(); events.push('prepare'); return { stage:'prepared',sourceKind:'redis',action:'read',record:'none' } },
    async authorize(_prepared, actor) { await Promise.resolve(); assert.equal(actor, 'user'); events.push('authorize'); return {..._prepared,stage:'authorized',queue:'ai'} } }
  const prepared = await prepareTextOperation(execution, 'read', {})
  const authorized=await authorizeTextOperation(execution, prepared, 'user', { live: true, generation: 'g' })
  assert.equal(authorized.queue, 'ai'); assert.equal(prepared.stage,'prepared')
  assert.deepEqual(events, ['prepare', 'authorize'])
})

test('cancel during async preparation or authorization prevents subsequent transport', async () => {
  for (const phase of ['prepare', 'authorize']) {
    const abort = new AbortController()
    const execution = { async prepareText() { if (phase === 'prepare') abort.abort(); return {stage:'prepared',sourceKind:'redis',record:'none'} },
      async authorize() { abort.abort() } }
    const work = async () => { const prepared = await prepareTextOperation(execution, '', {}, undefined, abort.signal);
      await authorizeTextOperation(execution, prepared, 'user', { live: true, generation: 'g' }, undefined, abort.signal) }
    await assert.rejects(work(), /取消/)
  }
})

for (const dialect of ['mysql', 'oracle']) test(`${dialect} module preserves each entry, context defaults and delegated batch authorization`, async () => {
  const execution = createSqlTextExecution(dialect), binding = { dialect, database: 'original-default', environment: 'pvt' }
  // Oracle 的 database 是 Service Name；缺省目标只能落到登录用户（这里未给出，所以为空），不能下发 ALTER SESSION。
  assert.deepEqual(execution.normalizeContext(undefined, binding), { schema: dialect === 'oracle' ? '' : 'original-default' })
  assert.deepEqual(execution.normalizeContext({ schema: '' }, binding), { schema: '' })
  for (const context of [{ database: 'x' }, { schema: 2 }, [], null]) assert.throws(() => execution.normalizeContext(context, binding), /目标/)
  for (const entry of ['default', 'query', 'manual-query', 'explain']) {
    const prepared = await prepareTextOperation(execution, 'SELECT id FROM records', { schema: 'app' }, { sourceKind: 'sql', entry })
    const authorized=await authorizeTextOperation(execution, prepared, entry === 'explain' ? 'ai' : 'user', binding, { sourceKind: 'sql', entry })
    assert.equal(authorized.authorized?.kind, entry === 'explain' ? 'select' : undefined)
    assert.equal(authorized.queue, entry === 'explain' ? 'ai' : 'manual')
    assert.equal(prepared.record, entry === 'explain' ? 'operation' : 'none')
  }
  assert.throws(() => execution.prepareText('SELECT 1', {}, { sourceKind: 'sql', entry: 'forged' }), /入口/)
  const prepared = execution.prepareText('SELECT 1', {}, { sourceKind: 'sql', entry: 'manual-query' })
  await assert.rejects(execution.authorize(prepared, 'ai', binding, { sourceKind: 'sql', entry: 'manual-query' }), /人工/)
  await assert.rejects(execution.authorize(prepared, 'user', binding, { sourceKind: 'sql', entry: 'query' }), /授权/)
})

for (const dialect of ['mysql', 'oracle']) for (const environment of ['sit', 'uat', 'pvt']) test(`${dialect} shared module retains real SQL parser and ${environment} write boundary`, async () => {
  const execution = createSqlTextExecution(dialect), options = { sourceKind: 'sql', entry: 'shared-query' }, binding = { dialect, environment }
  const prepared = execution.prepareText('UPDATE records SET id=2', { schema: 'app' }, options)
  if (environment === 'sit') {
    const authorized=await execution.authorize(prepared, 'ai', binding, options)
    assert.equal(authorized.authorized.kind, 'write'); assert.deepEqual(authorized.authorized.targets, [{ schema: 'app', name: dialect === 'oracle' ? 'RECORDS' : 'records' }])
  } else await assert.rejects(execution.authorize(prepared, 'ai', binding, options), /只读/)
  assert.equal(prepared.authorized,undefined); assert.equal(prepared.record,'operation')
  const dropped = await execution.authorize(execution.prepareText('DROP TABLE records', { schema: 'app' }, options), 'user', binding, options)
  assert.equal(dropped.authorized, undefined)
  assert.equal(dropped.input.sql, 'DROP TABLE records')
})

for (const dialect of ['mysql', 'oracle']) test(`${dialect} actual authenticated old/new queries preserve payloads and zero records`, async t => {
  const f = await serviceFixture(t, dialect), target = { id: f.connection.id, generation: f.connection.generation }
  for (const action of ['query', 'manual-query']) {
    const input = { sql: 'SELECT 1', schema: 'app', limit: 7, params: ['bound'], lane: 'manual', authorized: { kind: 'write' }, recordPolicy: 'owned' }
    const response = await f.api({ action, ...target, input })
    assert.equal(response.status, 200); assert.equal(response.body.executionStatus, undefined); assert.equal(response.body.executionId, undefined)
    const sent = f.sent().at(-1); assert.equal(sent.action, 'manual-query'); assert.deepEqual(sent.input, { ...input, connectionId: f.connection.id }); assert.equal(sent.authorized, undefined)
  }
  const response = await f.api({ action: 'source-execute', ...target, initiator: 'ai', input: { text: 'SELECT 2', context: { schema: 'app' }, entry: 'shared-query', recordPolicy: 'owned' } })
  assert.equal(response.status, 200); assert.deepEqual(response.body.rows, [['1']])
  assert.equal(response.body.executionId, undefined); assert.equal(response.body.executionStatus, undefined)
  assert.equal(f.sent().at(-1).action, 'manual-query'); assert.equal(f.sent().at(-1).authorized, undefined)
  assert.equal(f.sent().at(-1).input.schema, 'app')
  assert.equal((await f.api({ action: 'source-execute', ...target, input: { text: 'SELECT 1', context: { database: 'forged' } } })).status, 400)
  assert.equal(f.executions.list('owner').length, 0)
})

test('ordinary SQL and source-execute share human capacity without a second queue', async t => {
  const f = await serviceFixture(t)
  const blocked = [1, 2].map(i => f.service.request(f.connection.id, f.connection.generation, 'query', { sql: `SELECT ${i} /* FIXTURE_BLOCK */`, schema: 'app' }).catch(error => error))
  await waitFor(() => f.sent().length === 2)
  assert.ok((await f.service.request(f.connection.id, f.connection.generation, 'query', { sql: 'SELECT 3', schema: 'app' })).rows)
  const manual = await f.service.executeText({ owner: 'owner', connectionId: f.connection.id, generation: f.connection.generation, text: 'SELECT 4', initiator: 'user', context: { schema: 'app' } })
  assert.deepEqual(manual.rows, [['1']]); assert.equal(f.sent().length, 4)
  assert.equal(f.executions.list('owner').length, 0)
  f.release(); await Promise.all(blocked)
})

for (const dialect of ['mysql', 'oracle']) test(`${dialect} real SQL executor authorizes a mixed batch before execution`, async () => {
  const authorized = await authorizeStatement(dialect, 'SELECT id FROM records; DROP TABLE records', 'app')
  assert.equal(authorized.kind, 'write')
  assert.deepEqual(authorized.targets, [])
})

test('SQL write risk reasons reuse the statement classifier and flag missing WHERE', () => {
  assert.match(describeSqlWriteRisk('DROP TABLE records', 'mysql').join(' '), /DROP/)
  assert.match(describeSqlWriteRisk('TRUNCATE TABLE records', 'mysql').join(' '), /TRUNCATE/)
  assert.match(describeSqlWriteRisk('UPDATE records SET id=2', 'mysql').join(' '), /WHERE/)
  assert.doesNotMatch(describeSqlWriteRisk('DELETE FROM records WHERE id = 1', 'mysql').join(' '), /WHERE/)
})

test('SQL write approval receives connection, environment, target, full SQL, params and risk', async () => {
  const seen = []
  const execution = createSqlTextExecution('mysql'), options = { sourceKind: 'sql', entry: 'shared-query' }
  const binding = { dialect: 'mysql', environment: 'sit', name: '订单库' }
  const prepared = execution.prepareText('DELETE FROM records', { schema: 'app' }, options)
  await execution.authorize(prepared, 'ai', binding, { ...options, confirmWrite: async intent => { seen.push(intent) } })
  assert.equal(seen.length, 1)
  assert.equal(seen[0].sql, 'DELETE FROM records')
  assert.deepEqual(seen[0].params, [])
  assert.equal(seen[0].connection, '订单库')
  assert.equal(seen[0].environment, 'sit')
  assert.equal(seen[0].schema, 'app')
  assert.ok(seen[0].risk.some(text => /DELETE/.test(text)))
  assert.ok(seen[0].risk.some(text => /WHERE/.test(text)))
})

test('beforeDispatch context recheck compares content and ignores key order', async () => {
  const connection = { dialect: 'mysql', generation: 'g', database: 'app', environment: 'pvt' }
  const start = { sourceId: 'mysql', text: 'SELECT 1', context: { schema: 'app', database: '1' }, revision: 1, controller: 'user' }
  const run = now => { let reads = 0
    return new TextOperationRunner({ valid: () => true, connection: () => connection, document: () => (reads++ ? now : start), acquireRun: () => 'lease', releaseRun: () => {},
      send: async (_owner, _id, _generation, _prepared, _signal, hooks) => { hooks.beforeDispatch(); return { ok: true } } })
      .run({owner:'owner',connectionId:'connection',generation:'g',text:'SELECT 1',initiator:'user',queryRevision:1,context:{schema:'app'},options:{sql:{sourceKind:'sql',entry:'manual-query'}}}) }
  assert.deepEqual(await run({ ...start, context: { database: '1', schema: 'app' } }), { ok: true }, '同样内容、不同 key 顺序照常发出')
  for (const now of [{ ...start, context: { database: '2', schema: 'app' } }, { ...start, context: { schema: 'app' } }, { ...start, context: { schema: 'app', database: '1', owner: 'other' } },
    { ...start, text: 'SELECT 2' }, { ...start, revision: 2 }, { ...start, controller: 'ai' }]) await assert.rejects(run(now), /已被修改、接管或切换目标/)
})

for (const mode of ['EXIT', 'TIMEOUT', 'cancel']) test(`Worker dispatch remains single after ${mode}`, async t => {
  const f = await serviceFixture(t), abort = new AbortController()
  const sql = `SELECT 1 /* FIXTURE_${mode === 'cancel' ? 'BLOCK' : mode} */`
  const pending = f.service.request(f.connection.id, f.connection.generation, 'query', { sql, schema: 'app' }, abort.signal)
  const rejected = assert.rejects(pending)
  if (mode === 'cancel') {
    await waitFor(() => f.sent().some(row => row.input?.sql === sql))
    abort.abort()
  }
  await rejected
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(f.sent().filter(row => row.input?.sql === sql).length, 1, 'resource recovery cannot replay a business request')
})
