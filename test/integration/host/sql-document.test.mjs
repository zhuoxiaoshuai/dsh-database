import test from 'node:test'
import assert from 'node:assert/strict'
import { Worker } from 'node:worker_threads'
import { join } from 'node:path'
import { ConnectionService } from '../../../src/host/connection-service.ts'
import { ExecutionStore } from '../../../src/host/execution-store.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
import { connectionInput } from '../../support/connection.mjs'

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
