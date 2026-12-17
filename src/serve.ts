import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDirectRun } from './host/is-direct-run.ts'
import { defaultAssetsDir } from './host/assets.ts'
export { defaultAssetsDir }
import { localWorkbenchHandler } from './host/local-workbench-http.ts'
import { ConnectionService } from './host/connection-service.ts'
import { connectionApi } from './host/connection-api.ts'
import { ExecutionStore } from './host/execution-store.ts'

export const STANDALONE_PORT = 17890
export const STANDALONE_OWNER = 'local'

const STATIC_FILES = {
  '/': ['index.html', 'text/html'],
  '/preview.js': ['preview.js', 'text/javascript'],
  '/preview.css': ['preview.css', 'text/css'],
} as const

export function standaloneRoot(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  const override = env.DSH_DATABASE_HOME?.trim()
  if (override) return override
  return join(home, '.dsh-database')
}

export function standalonePort(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.PORT?.trim()
  if (!raw) return STANDALONE_PORT
  const port = Number(raw)
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`PORT 无效：${raw}`)
  return port
}

export function defaultWorkerUrl(): URL {
  const bundled = fileURLToPath(new URL('./connection-worker.mjs', import.meta.url))
  if (existsSync(bundled)) return new URL('./connection-worker.mjs', import.meta.url)
  return new URL('./host/connection-worker.mjs', import.meta.url)
}

export interface StandaloneOptions {
  port?: number
  root?: string
  env?: NodeJS.ProcessEnv
  workerUrl?: URL
  assetsDir?: string
}

export interface StandaloneServer {
  server: Server
  url: string
  root: string
  port: number
  close(): Promise<void>
}

export async function startStandalone(options: StandaloneOptions = {}): Promise<StandaloneServer> {
  const env = options.env ?? process.env
  const root = options.root ?? standaloneRoot(env)
  const port = options.port ?? standalonePort(env)
  const workerUrl = options.workerUrl ?? defaultWorkerUrl()
  const assetsDir = options.assetsDir ?? defaultAssetsDir()
  const executions = new ExecutionStore(root)
  const service = new ConnectionService({ sessionValid: () => true, storageDirectory: root, workerUrl, executions, warmOptions: { enabled: true }, credentialWarmDelayMs: 1200 })
  const token = randomBytes(32).toString('hex')
  const server: Server = createServer(localWorkbenchHandler({
    endpoint: () => { const address = server.address(); const actualPort = address && typeof address !== 'string' ? address.port : port
      return { host: `127.0.0.1:${actualPort}`, cookie: `db_standalone_${actualPort}` } },
    token, assets: assetsDir, routes: STATIC_FILES,
    api: (req, res) => connectionApi(service, executions, STANDALONE_OWNER, req, res),
  }))
  try {
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => reject(error)
      server.once('error', onError)
      server.listen(port, '127.0.0.1', () => {
        server.off('error', onError)
        resolve()
      })
    })
  } catch (error) {
    await service.dispose()
    throw error
  }
  const address = server.address()
  if (!address || typeof address === 'string') {
    await service.dispose()
    throw new Error('监听失败。')
  }
  const url = `http://127.0.0.1:${address.port}/`
  let closing: Promise<void> | undefined
  return {
    server,
    url,
    root,
    port: address.port,
    close() {
      return closing ??= Promise.all([
        new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
        service.dispose().finally(() => server.closeAllConnections()),
      ]).then(() => {})
    },
  }
}

if (isDirectRun(import.meta.url)) {
  const started = await startStandalone()
  console.log(`访问地址：${started.url}`)
  const shutdown = () => { void started.close().finally(() => process.exit(0)) }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}
