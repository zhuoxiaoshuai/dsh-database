import { defineTool } from '@deepseek-ai/dsh-tools'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { ConnectionService } from '../../src/host/connection-service.ts'
import { ExecutionStore } from '../../src/host/execution-store.ts'
import { registerKafkaAiTools } from '../../src/host/data-sources/kafka/ai-tools.ts'
import { temporaryDirectory } from './temp-dir.mjs'

export const KAFKA_LIFECYCLE_CASES = [
  ['kafka_topics', { action: 'groups', topic: 'orders' }, 'kafka_topic-groups'],
  ['kafka_groups', { action: 'list' }, 'kafka_groups'], ['kafka_groups', { action: 'status', groupId: 'billing' }, 'kafka_group'],
  ['kafka_groups', { action: 'topics', groupId: 'billing' }, 'kafka_group-topics'], ['kafka_groups', { action: 'lag', groupId: 'billing', topic: 'orders' }, 'kafka_group-topic'],
]

export async function createKafkaLifecycleFixture(t, environment = 'sit') {
  const directory = temporaryDirectory(t, 'kafka-lifecycle-'), marker = join(directory, 'dispatch.jsonl')
  const executions = new ExecutionStore(directory), workers = []
  const service = new ConnectionService(() => true, directory, undefined, undefined, executions, undefined, () => {
    const worker = new Worker(new URL('../fixtures/kafka-queue-worker.mjs', import.meta.url), { workerData: { marker } }); workers.push(worker); return worker
  })
  const input = { dialect: 'kafka', name: 'fixture', brokers: ['127.0.0.1:9092'], tls: false, saslMechanism: 'none', environment }
  const connection = await service.open(input, false)
  t.after(async () => { await service.dispose(); executions.dispose() })
  const tools = new Map(), events = [], emit = executions.emitWorkbench.bind(executions)
  executions.emitWorkbench = (owner, event) => { events.push(event); emit(owner, event) }
  registerKafkaAiTools({ defineTool, tools: { register: tool => tools.set(tool.name, tool) } }, service, executions, id => id === 'owner')
  const invoke = (tool, args = {}, signal) => tools.get(tool).execute({ connectionId: connection.id, generation: connection.generation, ...args },
    { agent: { session: { id: 'owner' } }, callId: 'group-call', rootCallId: 'group-root', signal })
  const dispatched = () => existsSync(marker) ? readFileSync(marker, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : []
  return { directory, service, input, connection, executions, events, invoke, dispatched,
    release() { for (const worker of workers) try { worker.postMessage({ fixtureRelease: true }) } catch { /* old worker terminated */ } } }
}

export async function waitForKafka(check) {
  const until = Date.now() + 5000
  while (!check()) { assert.ok(Date.now() < until); await new Promise(done => setTimeout(done, 5)) }
}
