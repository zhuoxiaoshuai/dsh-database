import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { Worker } from 'node:worker_threads'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { ConnectionService } from '../../../src/host/connection-service.ts'
import { ExecutionStore } from '../../../src/host/execution-store.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
import { connectionInput } from '../../support/connection.mjs'
import { waitForRedisMarker, REDIS_TARGET_MARKER_DEADLINE } from '../../support/redis-target-fixture.mjs'

for (const mode of ['missing', 'partial', 'delayed']) test(`Redis marker wait is bounded for ${mode} markers`, { timeout: 2000 }, async t => {
  const directory = temporaryDirectory(t, 'redis-marker-')
  const marker = join(directory, 'dispatch.jsonl')
  if (mode === 'partial') writeFileSync(marker, '{"action":"BLOCK"\n{"action":')
  if (mode === 'delayed') {
    const writing = delay(25).then(() => writeFileSync(marker, '{"action":"PING"}\n'))
    await waitForRedisMarker(marker, { timeoutMs: 1000 })
    await writing
    return
  }
  await assert.rejects(waitForRedisMarker(marker, { timeoutMs: 30 }), error => {
    assert.equal(error.message.startsWith(REDIS_TARGET_MARKER_DEADLINE), true)
    assert.equal(error.diagnostic.marker, marker)
    assert.equal(error.diagnostic.raw, mode === 'partial' ? '{"action":"BLOCK"\n{"action":' : '')
    return true
  })
})

for (const actor of ['ai', 'user']) for (const change of ['takeover', 'text', 'database', 'generation']) test(`real Redis ${actor} document queue rejects stale ${change} before Worker dispatch`, { timeout: 15000 }, async t => {
  const directory = temporaryDirectory(t, 'redis-queue-')
  const marker = join(directory, 'dispatch.jsonl')
  const url = new URL('../../fixtures/redis-queue-worker.mjs', import.meta.url)
  url.searchParams.set('marker', marker)
  const executions = new ExecutionStore(directory)
  let worker
  const service = new ConnectionService(() => true, directory, undefined, undefined, executions, undefined, () => { worker = new Worker(url, { workerData: { marker, blockUntilReleased: true } }); return worker })
  t.after(() => service.dispose())
  const connection = await service.open(connectionInput({ dialect: 'redis', port: 6379, database: '0', redisMode: 'standalone' }), false)
  const { id, generation } = connection
  const document = service.updateExecutionDocument(id, 'PING', actor, service.getExecutionDocument(id).revision, generation)
  const blockers = Array.from({ length: 3 }, () => service.executeRedisCommand(id, generation, { command: 'BLOCK' }))
  await waitForRedisMarker(marker, { count: 3, worker })
  const pending = actor === 'ai'
    ? service.executeRedisCommand(id, generation, { command: 'PING' }, undefined, 'ai', { queryRevision: document.revision })
    : service.runExecutionDocument(id, generation, document.revision)
  const rejected = assert.rejects(pending)
  if (change === 'takeover') service.controlExecutionDocument(id, actor === 'ai' ? 'user' : 'ai', undefined, generation, service.getExecutionDocument(id).revision)
  if (change === 'text') service.updateExecutionDocument(id, 'GET other', 'user', document.revision, generation)
  if (change === 'database') service.patchExecutionDocumentContext(id, '1', generation, document.revision)
  const updating = change === 'generation' ? service.open(connectionInput({ dialect: 'redis', port: 6379, database: '1', redisMode: 'standalone' }), false, id) : undefined
  try { worker.postMessage({ fixtureRelease: true }) } catch { /* old generation terminated */ }
  await Promise.allSettled(blockers)
  await updating
  await rejected
  const dispatched = readFileSync(marker, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.equal(dispatched.filter(item => item.input?.args?.[0] === 'PING').length, 0)
  if (actor === 'user') assert.equal(executions.list('owner').filter(item => item.title === 'Redis PING').length, 1, 'the rejected document keeps a single main record')
})
