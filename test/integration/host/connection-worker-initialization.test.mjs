import test from 'node:test'
import assert from 'node:assert/strict'
import { connectionWorkerEntry, connectionWorkerInputs, spawnHostWorker } from '../../support/worker-harness.mjs'

for (const source of ['mysql', 'oracle', 'oceanbase-oracle', 'nacos', 'kafka']) for (const testOnly of [false, true]) test(`published ${source} Worker ${testOnly ? 'test' : 'normal'} initializes its actual source before ready`, async t => {
  const fixture = spawnHostWorker(t, { entry: connectionWorkerEntry(source), input: connectionWorkerInputs[source], testOnly })
  const ready = await fixture.ready
  assert.equal(ready.ready, true, ready.error)
  assert.equal(typeof ready.result.version, 'string')
  if (!testOnly) {
    assert.ok(ready.result.resources.some(resource => resource.state === 'ready'))
    assert.equal(ready.result.runtimeProtocol, 2)
  }
})