import { localWorkbenchHandler } from '../src/host/local-workbench-http.ts'
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { randomBytes } from 'node:crypto'
import { ConnectionService } from '../src/host/connection-service.ts'
import { connectionApi } from '../src/host/connection-api.ts'
import { ExecutionStore } from '../src/host/execution-store.ts'
export async function startPreview(port = 0) {
  const workerUrl = new URL('../src/host/connection-worker.mjs', import.meta.url)
  const storageDirectory = await mkdtemp(resolve(tmpdir(), 'dsh-database-preview-'))
  const executions = new ExecutionStore(storageDirectory)
  const service = new ConnectionService(() => true, storageDirectory, workerUrl, undefined, executions), token = randomBytes(32).toString('hex')
  const routes = { '/': ['index.html', 'text/html'], '/preview.js': ['preview.js', 'text/javascript'], '/preview.css': ['preview.css', 'text/css'] }
  const server = createServer(localWorkbenchHandler({
    endpoint: () => ({host:`127.0.0.1:${server.address().port}`,cookie:`db_preview_${server.address().port}`}),
    token, assets: resolve('lib/preview'), routes,
    api: (req,res) => connectionApi(service,executions,'local-preview',req,res),
  }))
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve) })
  server.on('close', () => { void service.dispose().finally(() => executions.dispose()).finally(() => rm(storageDirectory, { recursive: true, force: true })) })
  return { server, url: `http://127.0.0.1:${server.address().port}/` }
}
if (process.argv[1] && resolve(process.argv[1]) === resolve('scripts/preview.mjs')) {
  const { server, url } = await startPreview(Number(process.env.PORT || 0))
  console.log(`Database UI preview: ${url}`)
  process.on('SIGINT', () => server.close())
}
