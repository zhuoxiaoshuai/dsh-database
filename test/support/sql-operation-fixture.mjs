import { waitForCondition } from './wait-for.mjs'
import { Worker } from 'node:worker_threads'
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { ConnectionService } from '../../src/host/connection-service.ts'
import { ExecutionStore } from '../../src/host/execution-store.ts'
import { temporaryDirectory } from './temp-dir.mjs'
import { connectionInput } from './connection.mjs'

export async function createSqlOperationFixture(t, dialect = 'mysql', environment = 'sit') {
  const directory = temporaryDirectory(t, 'sql-operation-')
  const marker = join(directory, 'dispatch.jsonl')
  const executions = new ExecutionStore(directory)
  let worker
  const service = new ConnectionService(() => true, directory, undefined, undefined, executions, undefined,
    () => { worker = new Worker(new URL('../fixtures/sql-operation-worker.mjs', import.meta.url), { workerData: { marker } }); return worker })
  t.after(async () => { await service.dispose(); await executions.dispose() })
  const connection = await service.open(connectionInput({ dialect, environment }), false)
  const events = [], emit = executions.emitWorkbench.bind(executions)
  executions.emitWorkbench = (owner, event) => { events.push(event); emit(owner, event) }
  const dispatched = () => existsSync(marker) ? readFileSync(marker, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : []
  return { service, executions, connection, events, dispatched, worker: () => worker,
    release: () => { try { worker.postMessage({ fixtureRelease: true }) } catch { /* old worker */ } } }
}

export const waitForSqlOperation = check => waitForCondition(check, { timeoutMs: 5000, message: 'sql-operation-lifecycle fixture deadline' })

export async function occupySqlOperation(f) {
  const pending = f.service.request(f.connection.id, f.connection.generation, 'maintenance', { kind: 'execute', schema: 'app' }).catch(error => error)
  await waitForSqlOperation(() => f.dispatched().some(item => item.action === 'maintenance'))
  return { pending }
}

export function runSqlOperation(f, kind = 'shared', { sql = 'SELECT id FROM records', initiator = 'ai', signal, revision } = {}) {
  return kind === 'shared' ? f.service.runSharedQuery({ connectionId: f.connection.id, generation: f.connection.generation,
    schema: 'app', sql, revision: revision ?? f.service.getSharedQuery(f.connection.id).revision,
    initiator, callId: 'sql-call', rootCallId: 'sql-root', purpose: 'result' }, signal)
    : f.service.explainPlan(f.connection.id, f.connection.generation,
      { schema: 'app', sql: f.connection.dialect === 'oracle' ? 'EXPLAIN PLAN FOR SELECT id FROM records' : 'EXPLAIN SELECT id FROM records', initiator, callId: 'sql-call', rootCallId: 'sql-root' }, signal)
}
