import { Worker } from 'node:worker_threads'
import { join } from 'node:path'
import { temporaryDirectory } from './temp-dir.mjs'
import { connectionInput } from './connection.mjs'
import { buildObFixtureWorker } from './ob-jdbc-fixture.mjs'
import { ConnectionService } from '../../src/host/connection-service.ts'
import { ExecutionStore } from '../../src/host/execution-store.ts'

const input = (extra = {}) => connectionInput({ dialect: 'oceanbase-oracle', host: 'localhost', port: 2881, tenant: 'test', database: 'APP', username: 'APP', ...extra })

async function fixture(t) {
  const dir = temporaryDirectory(t, 'ob-workflow-')
  const workerFile = join(dir, 'worker.mjs')
  await buildObFixtureWorker(workerFile)
  const executions = new ExecutionStore(dir)
  const service = new ConnectionService(() => true, dir, undefined, undefined, executions, undefined, () => new Worker(workerFile))
  t.after(async () => { await service.dispose(); await executions.dispose() })
  const c = await service.open(input(), false)
  const request = (action, body, signal) => service.request(c.id, c.generation, action, body, signal)
  return { service, c, request, executions, dir }
}

export { input, fixture }
