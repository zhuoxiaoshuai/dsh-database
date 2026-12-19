import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { registerHooks } from 'node:module'
import { Readable } from 'node:stream'
import { ExecutionStore } from '../../../src/host/execution-store.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
import { TextOperationRunner } from '../../../src/host/text-operation-runner.ts'
import { lastRunFromExecutions } from '../../../src/host/connection-service.ts'
import { knowledgeExecutionApi } from '../../../src/host/knowledge-execution-api.ts'
import { connectionApi } from '../../../src/host/connection-api.ts'
import { executeKnowledgeRequest } from '../../../src/client/knowledge-sql-request.ts'
import { emptyExecutionDocument, updateExecutionDocument } from '../../../src/shared/execution-document.ts'
import { executeSql } from '../../../src/host/query.mjs'

const result = (value = 'value') => ({ columns: ['note'], rows: [[value]], truncated: false, elapsedMs: 1 })

test('execution release tombstones late results and clears persisted previews', async t => {
  const store = new ExecutionStore(temporaryDirectory(t, 'execution-tombstone-'))
  const finished = store.create({ conversationId: 'c1', operation: 'query' })
  store.complete(finished.executionId, 'succeeded', 'ok', result('first'))
  const running = store.create({ conversationId: 'c1', operation: 'query' })
  store.releaseConversation('c1')
  store.complete(finished.executionId, 'succeeded', 'late', result('second'))
  store.complete(running.executionId, 'succeeded', 'late', result('third'))
  assert.equal(store.get(finished.executionId, true).resultMissing, true)
  assert.equal(store.get(running.executionId, true).resultMissing, true)
  assert.equal(store.get(finished.executionId).resultPersisted, false)
  assert.equal(store.get(finished.executionId).events.some(event => event.kind === 'late-result'), false)
  const fresh = store.create({ conversationId: 'c1', operation: 'query' })
  store.complete(fresh.executionId, 'succeeded', 'ok', result('fresh'))
  assert.equal(store.get(fresh.executionId, true).result.rows[0][0], 'fresh')
  await store.dispose()
})

test('native partial receipts survive JSON, recovery and valid long-document identity', async t => {
// Audit evidence only. Real document/execution/transport logic, controlled driver;
// no network, business database, product file, or existing workspace data is used.
const root = temporaryDirectory(t, 'receipt-root-causes-')
const store = new ExecutionStore(root)
const owner = 'root-cause-audit'
const connection = { id: 'fixture', name: 'fixture', dialect: 'oracle', database: 'APP', environment: 'sit', live: true, generation: 'g' }
const fullText = 'SELECT 1 /*' + 'x'.repeat(70000) + '*/'
let document = updateExecutionDocument(emptyExecutionDocument('oracle', { schema: 'APP' }), fullText, 'user', 1)
let behavior = 'success', dispatches = 0
const sent = []
globalThis.__rootCauseAuditSql = sent
const hook = registerHooks({ resolve(specifier, context, next) {
  if (specifier !== 'oracledb') return next(specifier, context)
  const source = `export default { DB_TYPE_NUMBER: 2, getConnection: async () => ({close:async()=>{},execute:async(sql)=>{
    if(sql.startsWith('ALTER SESSION'))return {};
    globalThis.__rootCauseAuditSql.push(sql);
    if(sql==='UPDATE a SET n=1')return {rowsAffected:1};
    throw Object.assign(new Error('controlled interruption'),{code:'NJS-500'});
  }}) }`
  return { url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true }
} })
const runner = new TextOperationRunner({
  executions: store, valid: value => value === undefined || value === owner,
  connection: id => id === connection.id ? connection : undefined,
  document: () => document, acquireRun: () => 'lease', releaseRun: () => {},
  async send(_owner, _id, _generation, prepared, signal, hooks) {
    hooks?.beforeDispatch?.(); hooks?.onDispatched?.(); dispatches++
    if (behavior === 'success') return { columns: ['x'], rows: [['1']], elapsedMs: 1, truncated: false }
    return executeSql(prepared.input, { dialect: 'oracle', username: 'fixture' }, signal)
  },
})

class CaptureResponse extends EventEmitter {
  destroyed = false
  writableEnded = false
  headersSent = false
  frames = []
  writeHead(status) { this.headersSent = true; this.status = status }
  write(chunk) { this.frames.push(JSON.parse(String(chunk))); return true }
  end(body) { this.writableEnded = true; if (body) this.body = JSON.parse(body) }
}

const output = {}
const originalFetch = globalThis.fetch
try {
  // Human edits are explicitly unlimited. Execute a small selection from that
  // valid full document, through the actual runner and record creation path.
  assert.equal(document.text.length, fullText.length)
  const reply = await runner.run({owner,connectionId:connection.id,generation:connection.generation,text:'SELECT 1',initiator:'user',callId:'document-run',queryRevision:document.revision,context:document.context,options:{sql:{sourceKind:'sql',entry:'shared-query'}}})
  const record = store.get( reply.executionId, true)
  const matched = lastRunFromExecutions(store.list(owner), { connectionId: connection.id, generation: connection.generation,
    revision: document.revision, text: document.text, schema: 'APP', controller: 'user' }, id => store.get( id, true)?.result)
  assert.equal(record.status, 'succeeded')
  assert.equal(record.documentText.length, fullText.length)
  assert.equal(record.identity.documentText.length, fullText.length)
  assert.equal(matched.lastExecutionId, reply.executionId)
  const reloaded = new ExecutionStore(root)
  try {
    const restored = reloaded.get( reply.executionId, true)
    assert.equal(restored.identity.documentText, document.text)
    assert.equal(lastRunFromExecutions(reloaded.list(owner), { connectionId: connection.id, generation: connection.generation,
      revision: document.revision, text: document.text, schema: 'APP', controller: 'user' }, id => reloaded.get( id, true)?.result).lastExecutionId, reply.executionId)
  } finally { await reloaded.dispose() }
  output.documentIdentity = { humanDocumentLength: document.text.length, executedSelection: record.identity.executedSql,
    recordDocumentLength: record.documentText.length, identityDocumentLength: record.identity.documentText.length,
    executionStatus: record.status, lastRunMatched: !!matched }

  behavior = 'partial'
  const transport = []
  for (const dropTerminal of [false, true]) {
    const before = dispatches
    let captured, recoveredRecord
    globalThis.fetch = async (_url, init) => {
      const response = new CaptureResponse()
      await knowledgeExecutionApi({ executeText: (...args) => runner.run(...args) }, store, JSON.parse(init.body), response)
      captured = response.frames
      return new Response(captured.filter(frame => !dropTerminal || frame.type === 'accepted').map(frame => JSON.stringify(frame) + '\n').join(''),
        { status: 200, headers: { 'Content-Type': 'application/x-ndjson' } })
    }
    const request = async body => {
      assert.equal(body.action, 'execution-get')
      recoveredRecord = store.get( body.executionId, true)
      return recoveredRecord
    }
    let caught
    try {
      await executeKnowledgeRequest('http://in-memory.invalid', request, connection,
        'UPDATE a SET n=1; UPDATE b SET n=2', { signal: new AbortController().signal, stopSignal: new AbortController().signal })
    } catch (error) { caught = error }
    const terminal = captured.find(frame => frame.type === 'error')
    const saved = store.get( terminal.executionId, true)
    assert.equal(terminal.batch[0].affectedRows, 1)
    assert.equal(saved.status, 'unknown')
    assert.equal(saved.result.batch[0].affectedRows, 1)
    assert.equal(dispatches - before, 1)
    assert.ok(caught)
    assert.equal(caught.batch?.[0]?.affectedRows, 1)
    transport.push({ dropTerminal, dispatches: dispatches - before, terminalBatchAffectedRows: terminal.batch.map(item => item.affectedRows),
      storedStatus: saved.status, storedHasPartialResult: !!saved.result, recoveryRead: !!recoveredRecord,
      clientBatchAffectedRows: caught.batch?.map(item => item.affectedRows) ?? [], clientEffect: caught.effect })
  }
  output.partialReceipt = { controlledDriverSql: sent, scenarios: transport }

  // The ordinary JSON API has its own independent steps-gated projection.
  // Use the real manual entry in the runner and capture the error before the
  // actual API serializes it; no HTTP server or socket is needed.
  let serviceError
  const req = Readable.from([Buffer.from(JSON.stringify({ action: 'manual-query', id: connection.id,
    generation: connection.generation, input: { sql: 'UPDATE a SET n=1; UPDATE b SET n=2', schema: 'APP' } }))])
  req.method = 'POST'; req.headers = { 'content-type': 'application/json' }
  const response = new CaptureResponse(), before = dispatches
  await connectionApi({ async request(id, generation, action, input, signal) {
    try { return await runner.run({connectionId:id,generation,text:input.sql,signal,initiator:'user',context:{schema:input.schema},options:{sql:{sourceKind:'sql',entry:action,input}}}) }
    catch (error) { serviceError = error; throw error }
  } }, store, owner, req, response)
  assert.equal(serviceError.batch[0].affectedRows, 1)
  assert.equal(response.body.batch[0].affectedRows, 1)
  assert.equal(dispatches - before, 1)
  output.genericHttp = { dispatches: dispatches - before, serviceBatchAffectedRows: serviceError.batch.map(item => item.affectedRows),
    serviceHasSteps: Array.isArray(serviceError.steps), httpHasBatch: Array.isArray(response.body.batch), httpEffect: response.body.effect }
} finally {
  globalThis.fetch = originalFetch
  hook.deregister()
  delete globalThis.__rootCauseAuditSql
  await store.dispose()
}

})
