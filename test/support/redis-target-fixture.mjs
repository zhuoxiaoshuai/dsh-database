import { waitForCondition } from './wait-for.mjs'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { existsSync, readFileSync } from 'node:fs'
import { Worker } from 'node:worker_threads'
import { join } from 'node:path'
import { ConnectionService } from '../../src/host/connection-service.ts'
import { ExecutionStore } from '../../src/host/execution-store.ts'
import { registerRedisAiTools } from '../../src/host/redis-ai-tools.ts'
import { temporaryDirectory } from './temp-dir.mjs'
import { connectionInput } from './connection.mjs'

export const REDIS_TARGET_MARKER_DEADLINE = 'redis-target marker deadline'

export function markerRecords(marker) {
  const raw = existsSync(marker) ? readFileSync(marker, 'utf8') : ''
  try {
    const records = raw.split('\n').filter(line => line.trim()).map(line => JSON.parse(line))
    return { raw, records }
  } catch (error) {
    error.markerRaw = raw
    throw error
  }
}

export async function waitForRedisMarker(marker, { count = 1, timeoutMs = 5000, worker } = {}) {
  let raw = ''
  try {
    return await waitForCondition(() => {
      try {
        const snapshot = markerRecords(marker)
        raw = snapshot.raw
        return snapshot.records.length >= count
      } catch (error) {
        // A missing or partially appended line is not yet a dispatched record.
        if (error.code === 'ENOENT' || error instanceof SyntaxError) {
          raw = error.markerRaw ?? ''
          return false
        }
        throw error
      }
    }, { timeoutMs, message: REDIS_TARGET_MARKER_DEADLINE })
  } catch (error) {
    if (error.message !== REDIS_TARGET_MARKER_DEADLINE) throw error
    error.diagnostic = { marker, raw, workerThreadId: worker?.threadId }
    error.message += `; marker=${marker}; raw=${JSON.stringify(raw)}; workerThreadId=${worker?.threadId ?? 'unknown'}`
    throw error
  }
}

export const waitForRedis = check => waitForCondition(check, { timeoutMs: 5000, message: 'redis-target fixture deadline' })

export async function createRedisTargetFixture(t, environment = 'sit', workerFactory) {
  const directory = temporaryDirectory(t, 'redis-read-')
  const marker = join(directory, 'dispatch.jsonl')
  const executions = new ExecutionStore(directory)
  let worker
  const service = new ConnectionService(() => true, directory, undefined, undefined, executions, undefined,
    () => { worker = workerFactory ? workerFactory(marker) : new Worker(new URL('../fixtures/redis-queue-worker.mjs', import.meta.url), { workerData: { marker, blockUntilReleased: true } }); return worker })
  t.after(async () => { await service.dispose(); executions.dispose() })
  const connection = await service.open(connectionInput({ dialect: 'redis', database: '4', port: 6379, environment }), false)
  const tools = new Map()
  registerRedisAiTools({ defineTool, tools: { register(tool) { tools.set(tool.name, tool) } } }, service, executions, id => id === 'owner')
  const events = [], emit = executions.emitWorkbench.bind(executions)
  executions.emitWorkbench = (owner, event) => { events.push(event); emit(owner, event) }
  // 工具已合并为 redis_key；测试仍按内部操作名书写，这里统一映射。
  const invoke = (operation, input = {}, signal) => {
    const merged = operation === 'redis_keys' || operation === 'redis_value'
    const name = merged ? 'redis_key' : operation
    const args = merged ? { action: operation === 'redis_value' ? 'read' : 'scan', ...input } : input
    return tools.get(name).execute({ connectionId: connection.id, generation: connection.generation, ...args },
      { agent: { session: { id: 'owner' } }, callId: 'read-call', rootCallId: 'read-root', signal })
  }
  const dispatched = () => existsSync(marker) ? readFileSync(marker, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : []
  return { directory, marker, executions, service, connection, events, invoke, dispatched, releaseBlocks: () => { try { worker.postMessage({ fixtureRelease: true }) } catch { /* old generation terminated */ } } }
}
