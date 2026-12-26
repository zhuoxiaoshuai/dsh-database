import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { connectionApi } from '../../../src/host/connection-api.ts'
import { createSqlOperationFixture, occupySqlOperation, runSqlOperation, waitForSqlOperation } from '../../support/sql-operation-fixture.mjs'

for (const dialect of ['mysql', 'oracle']) test(`${dialect} browser spoofing is rejected before actual Worker dispatch or record creation`, async t => {
  const f = await createSqlOperationFixture(t, dialect)
  const api = async body => {
    const req = Readable.from([Buffer.from(JSON.stringify(body))])
    req.method = 'POST'; req.headers = { 'content-type': 'application/json' }
    const response = { destroyed: false, writeHead(status) { this.status = status }, end(body) { this.body = JSON.parse(body) } }
    await connectionApi(f.service, f.executions, 'owner', req, response)
    return response
  }
  const before = f.service.getExecutionDocument(f.connection.id)
  const docFields = { id: f.connection.id, generation: f.connection.generation, revision: before.revision, text: 'SELECT forged' }
  for (const source of ['ai', 'system', '', null]) {
    assert.equal((await api({ action: 'execution-document-update', ...docFields, source })).status, 400)
  }
  for (const field of ['controller', 'controllerReason', 'lastExecutionId', 'lastRun', 'other', 'patch', 'sql']) {
    assert.equal((await api({ action: 'execution-document-update', ...docFields, [field]: 'forged' })).status, 400)
  }
  for (const initiator of ['ai', 'system', null]) {
    assert.equal((await api({ action: 'execution-document-run', id: f.connection.id, generation: f.connection.generation, revision: before.revision, initiator })).status, 400)
  }
  assert.deepEqual(f.service.getExecutionDocument(f.connection.id), before)
  assert.equal(f.executions.list('owner').length, 0)
  assert.equal(f.dispatched().length, 0)
})

test('trusted system document updates remain available behind the browser boundary, including offline editing', async t => {
  const f = await createSqlOperationFixture(t)
  const updated = f.service.updateSharedQuery(f.connection.id, { sql: 'SELECT 1', schema: 'app' }, 'system', f.service.getExecutionDocument(f.connection.id).revision)
  assert.equal(updated.controller, 'ai')
  assert.equal(updated.sql, 'SELECT 1')
  const lastRun = { executionId: 'trusted-result', sql: 'SELECT 1', schema: 'app' }
  const next = f.service.updateSharedQuery(f.connection.id, { lastExecutionId: 'trusted-result', lastRun }, 'system', f.service.getExecutionDocument(f.connection.id).revision)
  assert.equal(next.lastExecutionId, undefined, 'result ownership must be derived from actual execution records')
  assert.throws(() => f.service.updateExecutionDocumentFromBrowser(f.connection.id, { source: 'system', text: 'SELECT 2' }))
  assert.throws(() => f.service.updateExecutionDocumentFromBrowser(f.connection.id, { text: 'SELECT 2', lastExecutionId: 'forged' }))
  assert.equal(f.service.getExecutionDocument(f.connection.id).text, 'SELECT 1')
  await f.service.disconnect(f.connection.id)
  const offline = f.service.updateExecutionDocumentFromBrowser(f.connection.id, { text: 'SELECT 3', revision: next.revision })
  assert.equal(offline.text, 'SELECT 3')
  assert.equal(f.executions.list('owner').length, 0)
})

test('request lifecycle hooks run after the existing queue and only after a successful send', async t => {
  const f = await createSqlOperationFixture(t)
  const lock = await occupySqlOperation(f)
  let checked = 0, sent = 0
  const pending = f.service.request(f.connection.id, f.connection.generation, 'query', { sql: 'SELECT 1', schema: 'app' }, undefined, undefined,
    { beforeDispatch: () => checked++, onDispatched: () => sent++ })
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(checked, 0); assert.equal(sent, 0)
  f.release(); await lock.pending; await pending
  assert.equal(checked, 1); assert.equal(sent, 1)
  await assert.rejects(f.service.request(f.connection.id, f.connection.generation, 'query', { sql: 'SELECT 1', schema: 'app' }, undefined, undefined,
    { beforeDispatch: () => { throw new Error('target changed') }, onDispatched: () => sent++ }), /target changed/)
  assert.equal(sent, 1)
})

for (const dialect of ['mysql', 'oracle']) test(`${dialect} shared/explain keep fields, preview, visibility, selection and one event`, async t => {
  const f = await createSqlOperationFixture(t, dialect)
  f.service.updateSharedQuery(f.connection.id, { sql: 'SELECT id FROM records; SELECT 2', schema: 'app' }, 'user', f.service.getExecutionDocument(f.connection.id).revision)
  const query = f.service.getSharedQuery(f.connection.id)
  const selected = await runSqlOperation(f, 'shared', { initiator: 'user', sql: 'SELECT id FROM records', revision: query.revision })
  assert.equal(selected.status, 'succeeded'); assert.equal(selected.result.rows[0][0], '1')
  assert.ok(selected.model.rows); assert.equal(selected.executionStatus, undefined)
  const plan = await runSqlOperation(f, 'explain', { initiator: 'user' })
  assert.deepEqual(plan.columns, ['id']); assert.equal(plan.executionStatus, undefined)
  const records = f.executions.list('owner')
  assert.equal(records.length, 2)
  assert.ok(records.every(r => r.status === 'succeeded' && r.historyVisible === false && r.schema === 'app'
    && r.callId === 'sql-call' && r.rootCallId === 'sql-root' && r.events.filter(e => e.kind === 'dispatched').length === 1))
  assert.deepEqual(f.executions.get(selected.executionId, true).result.rows, [['1']])
  assert.equal(records.find(r => r.executionId === plan.executionId).type, 'explain')
  assert.equal(f.events.filter(e => e.type === 'EXECUTION_FINISHED').length, 2)
  assert.equal(f.service.getSharedQuery(f.connection.id).sql, query.sql, 'selection execution must retain the complete document')
  await assert.rejects(runSqlOperation(f, 'shared', { initiator: 'user', revision: query.revision - 1 }), /已变化/)
})

for (const dialect of ['mysql', 'oracle']) for (const environment of ['sit', 'uat', 'pvt']) test(`${dialect} SQL shared ${environment} retains its write policy and ordinary manual path`, async t => {
  const f = await createSqlOperationFixture(t, dialect, environment)
  if (environment === 'sit') assert.equal((await runSqlOperation(f, 'shared', { sql: 'UPDATE records SET id = 2' })).status, 'succeeded')
  else {
    await assert.rejects(runSqlOperation(f, 'shared', { sql: 'UPDATE records SET id = 2' }), /只读/)
    assert.equal(f.dispatched().filter(item => item.action === 'query').length, 0)
    assert.equal(f.executions.list('owner')[0].status, 'failed')
  }
  const count = f.executions.list('owner').length
  await f.service.request(f.connection.id, f.connection.generation, 'manual-query', { schema: 'app', sql: 'UPDATE records SET id = 2' })
  assert.equal(f.executions.list('owner').length, count)
})
