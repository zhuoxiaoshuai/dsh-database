import test from 'node:test'
import assert from 'node:assert/strict'
import { Worker } from 'node:worker_threads'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ConnectionService } from '../../../src/host/connection-service.ts'
import { ExecutionStore } from '../../../src/host/execution-store.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
import { connectionInput } from '../../support/connection.mjs'
import { waitForRedisMarker } from '../../support/redis-target-fixture.mjs'

for (const failure of ['HANG', 'TIMEOUT', 'EXIT']) test(`Redis dispatched ${failure} is unknown, sent once and never replayed`, { timeout: 20000 }, async t => {
  const directory = temporaryDirectory(t, 'redis-interruption-')
  const marker = join(directory, 'dispatch.jsonl')
  const executions = new ExecutionStore(directory)
  let worker
  const service = new ConnectionService(() => true, directory, undefined, undefined, executions, undefined,
    () => { worker = new Worker(new URL('../../fixtures/redis-queue-worker.mjs', import.meta.url), { workerData: { marker } }); return worker })
  t.after(() => service.dispose())
  const connection = await service.open(connectionInput({ dialect: 'redis', database: '0', port: 6379 }), false)
  const controller = new AbortController()
  const events = []
  const emit = executions.emitWorkbench.bind(executions)
  executions.emitWorkbench = (owner, event) => { events.push(event); emit(owner, event) }
  const document = service.updateExecutionDocument(connection.id, failure, 'user', service.getExecutionDocument(connection.id).revision, connection.generation)
  const pending = service.executeText({ owner: 'owner', connectionId: connection.id, generation: connection.generation, text: failure, signal: controller.signal, initiator: 'user', queryRevision: document.revision, context: document.context })
  const rejected = assert.rejects(pending)
  await waitForRedisMarker(marker, { worker })
  if (failure === 'HANG') controller.abort()
  await rejected
  assert.equal(executions.list('owner')[0].status, 'unknown')
  const finished = events.filter(event => event.type === 'EXECUTION_FINISHED')
  if (failure === 'EXIT') assert.equal(finished.length, 0, 'retired worker cannot install a current result; its history remains unknown')
  else {
    assert.equal(finished.length, 1)
    assert.equal(finished[0].status, 'unknown')
    assert.equal(finished[0].sourceResult.executionStatus, 'unknown')
  }
  assert.equal(readFileSync(marker, 'utf8').trim().split('\n').length, 1)
})
