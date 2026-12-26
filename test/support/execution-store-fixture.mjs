import { temporaryDirectory } from './temp-dir.mjs'
import { ExecutionStore } from '../../src/host/execution-store.ts'

function store(t) {
  const { directory, cleanup } = temporaryDirectory('ai-exec-')
  const executions = new ExecutionStore(directory)
  t.after(async () => { await executions.dispose(); cleanup() })
  return { executions, directory }
}

export { store }
