import test, { describe } from 'node:test'
import assert from 'node:assert/strict'
import { Worker } from 'node:worker_threads'
import { DEFAULT_QUERY_PAGE_SIZE } from '../../../src/shared/limits.ts'
import { connectionWorkerEntry, connectionWorkerInputs, spawnHostWorker } from '../../support/worker-harness.mjs'

const loader = new URL('../../fixtures/connection-native-loader.mjs', import.meta.url).href

describe('connection worker browse', { concurrency: 5 }, () => {
test('published Oracle maintenance factory applies all required session settings once', async t => {
  const worker = new Worker(new URL('../../fixtures/connection-driver-runner.mjs', import.meta.url), { execArgv: ['--import', loader] })
  const statements = []
  t.after(() => worker.terminate())
  await new Promise((resolve, reject) => {
    worker.on('message', message => {
      if (message.fixtureEvent?.sql) statements.push(message.fixtureEvent.sql)
      if (message.done) resolve()
    })
    worker.once('error', reject)
  })
  assert.equal(statements.length, 1)
  for (const setting of ['NLS_DATE_FORMAT', 'NLS_NUMERIC_CHARACTERS', 'TIME_ZONE', 'ERROR_ON_OVERLAP_TIME']) assert.equal(statements.filter(sql => sql.includes(setting)).length, 1)
})

for (const source of ['mysql', 'oracle', 'oceanbase-oracle']) test(`published ${source} browse uses the same physical execution session for two pages`, async t => {
  const fixture = spawnHostWorker(t, { entry: connectionWorkerEntry(source), input: connectionWorkerInputs[source] })
  assert.equal((await fixture.ready).ready, true)
  const driver = source === 'oceanbase-oracle' ? 'jdbc' : source
  const schema = source === 'mysql' ? 'app' : source === 'oracle' ? 'READER' : 'APP'
  const opens = () => fixture.messages.filter(message => message.fixtureEvent?.kind === 'open' && message.fixtureEvent?.driver === driver).length
  assert.equal(opens(), 1)
  for (const page of [0, 1]) {
    const requestId = 'page-' + page
    fixture.worker.postMessage({ requestId, action: 'browse', input: { schema, table: 'DEMO', page, filterSql: 'VALUE > 0', sort: { column: 'VALUE', direction: 'ASC' } } })
    const reply = await fixture.wait(message => message.requestId === requestId && (message.result || message.error))
    assert.equal(reply.error, undefined)
    assert.deepEqual(reply.result.rows, [['9007199254740993']])
    assert.match(reply.result.generatedSql, new RegExp('OFFSET ' + page * DEFAULT_QUERY_PAGE_SIZE))
    assert.equal(opens(), 2)
    assert.ok(reply.result.timings.acquireMs >= 0)
  }
})

test('a blocked catalog owner does not block browse and cancelling its waiter leaves the owner alone', async t => {
  const fixture = spawnHostWorker(t, { entry: connectionWorkerEntry('mysql'), input: connectionWorkerInputs.mysql, workerData: { blockCatalog: true } })
  assert.equal((await fixture.ready).ready, true)
  const request = (requestId, action, input) => fixture.worker.postMessage({ requestId, action, input })
  const catalogReads = () => fixture.messages.filter(message => message.fixtureEvent?.sql === 'SHOW DATABASES').length
  request('catalog-owner', 'catalog', { kind: 'schemas' })
  await fixture.wait(() => catalogReads() === 1)
  request('catalog-waiter', 'catalog', { kind: 'schemas' })
  fixture.worker.postMessage({ requestId: 'catalog-waiter', cancel: true })
  const waiting = await fixture.wait(message => message.requestId === 'catalog-waiter' && message.error)
  assert.equal(waiting.cancelled, true)
  assert.equal(catalogReads(), 1)
  assert.equal(fixture.messages.some(message => message.fixtureEvent?.kind === 'close'), false)
  request('browse', 'browse', { schema: 'app', table: 'DEMO', filterSql: '' })
  const browse = await fixture.wait(message => message.requestId === 'browse' && message.result)
  assert.deepEqual(browse.result.rows, [['9007199254740993']])
  fixture.worker.postMessage({ requestId: 'catalog-owner', cancel: true })
  fixture.worker.postMessage({ fixtureCatalogRelease: true })
  const owner = await fixture.wait(message => message.requestId === 'catalog-owner' && message.error)
  assert.equal(owner.cancelled, true)
  assert.ok(fixture.messages.some(message => message.resource?.id === 'catalog' && message.resource.state === 'retired'))
  assert.ok(!fixture.messages.some(message => message.resource?.id === 'catalog' && message.resource.state === 'degraded'))
})
})