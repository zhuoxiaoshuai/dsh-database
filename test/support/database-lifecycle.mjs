import { pathToFileURL } from 'node:url'
import { join } from 'node:path'
import { ConnectionService } from '../../src/host/connection-service.ts'
import { memoryPasswordProtector } from './memory-password-protector.ts'
import { temporaryDirectory } from './temp-dir.mjs'
import { connectionInput } from './connection.mjs'

const workerPath = pathToFileURL(join(process.cwd(), 'test/fixtures/database-worker.mjs'))
const input = connectionInput()

function setup(t, ownerExists = () => true) {
  const directory = temporaryDirectory(t, 'database-lifecycle-')
  const url = new URL(workerPath)
  const service = new ConnectionService(ownerExists, directory, url)
  t.after(async () => { await service.dispose() })
  return { service, directory }
}

function openService(t, url, protector) {
  const directory = temporaryDirectory(t, 'database-lifecycle-')
  const service = new ConnectionService(() => true, directory, url, protector)
  t.after(async () => { await service.dispose() })
  return { service, directory }
}

export { workerPath, input, setup, openService, memoryPasswordProtector }
