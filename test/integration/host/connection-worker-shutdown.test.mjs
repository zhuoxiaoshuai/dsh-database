import test from 'node:test'
import assert from 'node:assert/strict'
import { connectionWorkerEntry, connectionWorkerInputs, spawnHostWorker } from '../../support/worker-harness.mjs'

for (const source of ['mysql', 'oracle', 'oceanbase-oracle', 'redis', 'nacos', 'kafka']) test(`published ${source} Worker confirms cooperative physical shutdown`, async t => {
  const fixture = spawnHostWorker(t, { entry: connectionWorkerEntry(source), input: connectionWorkerInputs[source] })
  await fixture.ready
  fixture.worker.postMessage({ requestId: 'shutdown', action: 'shutdown' })
  const closed = await fixture.wait(message => message.requestId === 'shutdown')
  assert.equal(closed.result.closed, true)
})