import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ConnectionService } from '../../../src/host/connection-service.ts'
import { ExecutionStore } from '../../../src/host/execution-store.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
import { connectionInput } from '../../support/connection.mjs'

async function fixture(t) {
  const directory = temporaryDirectory(t, 'manual-slot-')
  const executions = new ExecutionStore(directory)
  const workerUrl = pathToFileURL(join(process.cwd(), 'test/fixtures/database-worker.mjs'))
  const service = new ConnectionService(() => true, directory, workerUrl, undefined, executions)
  t.after(async () => { await service.dispose(); await executions.dispose() })
  const connection = await service.open(connectionInput(), false)
  return { service, executions, connection }
}

test('SQL AI pressure leaves the reserved manual slot usable', async t => {
  const { service, executions, connection } = await fixture(t)
  const document = service.updateExecutionDocument(connection.id, 'SELECT 1 /* SLEEP_TEST */', 'ai',
    service.getExecutionDocument(connection.id).revision, connection.generation, { schema: 'app' })
  const ai = () => service.runSharedQuery({ connectionId: connection.id, generation: connection.generation,
    schema: 'app', sql: document.text, revision: document.revision, initiator: 'ai', purpose: 'verify' })
  const active = [ai(), ai()]
  const deadline = Date.now() + 1000
  while (executions.list('owner').filter(row => row.events.some(event => event.kind === 'dispatched')).length < 2 && Date.now() < deadline) await new Promise(done => setTimeout(done, 10))
  assert.equal(executions.list('owner').filter(row => row.events.some(event => event.kind === 'dispatched')).length, 2)
  const controller = new AbortController()
  const queued = service.runSharedQuery({ connectionId: connection.id, generation: connection.generation,
    schema: 'app', sql: document.text, revision: document.revision, initiator: 'ai', purpose: 'verify' }, controller.signal)
  const cancelled = assert.rejects(queued)
  const manual = await service.request(connection.id, connection.generation, 'query', { sql: 'SELECT 2', schema: 'app' })
  assert.ok(manual.rows.length)
  assert.equal(executions.list('owner').filter(row => row.status === 'running').length, 2, 'manual query finishes while both AI requests are still dispatched')
  controller.abort(); await cancelled
  await Promise.all(active)
})
