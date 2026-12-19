import test from 'node:test'
import assert from 'node:assert/strict'
import { LaneMetrics, resultBytes, workerChannel, SAMPLE_LIMIT } from '../../../src/host/worker-lane.ts'

test('should classify read-only catalog, stats, browse, probe and preview as light when routed', () => {
  for (const kind of ['schemas', 'tables', 'schema', 'indexes', 'table', 'columns']) assert.equal(workerChannel('catalog', { kind }), 'light')
  assert.equal(workerChannel('table-stats', {}), 'light')
  assert.equal(workerChannel('browse', {}), 'light')
  assert.equal(workerChannel('redis-key-suggest', {}), 'light')
  assert.equal(workerChannel('redis-scan', {}), 'light')
  assert.equal(workerChannel('redis-metadata', {}), 'light')
  assert.equal(workerChannel('redis-key', {}), 'light')
  assert.equal(workerChannel('redis-key', { operation: 'read' }), 'light')
  assert.equal(workerChannel('nacos-request', { operation: 'nacos-preview' }), 'light')
  assert.equal(workerChannel('revive', {}), 'light')
  assert.equal(workerChannel('connect', {}), 'light')
  assert.equal(workerChannel('connectTest', {}), 'light')
  for (const kind of ['preview', 'ddl-preview', 'capability', 'enable', 'reject']) assert.equal(workerChannel('maintenance', { kind }), 'light')
  assert.equal(workerChannel('unknown-action', {}), 'light')
})

test('should classify user sql, maintenance commit and every write action as heavy when routed', () => {
  assert.equal(workerChannel('query', {}), 'heavy')
  assert.equal(workerChannel('manual-query', {}), 'heavy')
  assert.equal(workerChannel('oracle-value', {}), 'heavy')
  assert.equal(workerChannel('maintenance', { kind: 'execute' }), 'heavy')
  assert.equal(workerChannel('redis-command', {}), 'heavy')
  for (const operation of ['rename', 'delete', 'persist', 'expire']) assert.equal(workerChannel('redis-key', { operation }), 'heavy')
  assert.equal(workerChannel('nacos-write', {}), 'heavy')
  assert.equal(workerChannel('nacos-instance-write', {}), 'heavy')
  for (const action of ['kafka-produce', 'kafka-produce-batch', 'kafka-tombstone', 'kafka-create-topic',
    'kafka-create-partitions', 'kafka-delete-topic', 'kafka-create-acls', 'kafka-set-group-offsets']) {
    assert.equal(workerChannel(action, {}), 'heavy')
  }
})

test('should aggregate count, p50, p95, max, failures, queue and concurrency per action when recording', () => {
  const metrics = new LaneMetrics()
  for (const [index, duration] of [10, 20, 30, 40].entries()) {
    metrics.record({ action: 'catalog', channel: 'light', ms: duration, failed: index === 3, queueMs: duration / 10, inflight: index + 1, depth: index === 3 ? 6 : 1 })
  }
  metrics.record({ action: 'maintenance', channel: 'heavy', ms: 500, failed: true, code: 'ER_LOCK_WAIT_TIMEOUT', queueMs: 120 })
  const rows = metrics.snapshot()
  assert.deepEqual(rows.map(row => `${row.channel}:${row.action}:${row.count}:${row.failed}`), ['heavy:maintenance:1:1', 'light:catalog:4:1'])
  const [maintenance, catalog] = rows
  assert.equal(catalog.p50Ms, 20)
  assert.equal(catalog.p95Ms, 40)
  assert.equal(catalog.maxMs, 40)
  assert.equal(catalog.p50QueueMs, 2)
  assert.equal(catalog.maxQueueMs, 4)
  assert.equal(catalog.maxInflight, 4)
  assert.equal(catalog.maxDepth, 6)
  assert.equal(catalog.sampled, 4)
  assert.equal(catalog.truncated, false)
  assert.equal(maintenance.p50Ms, 500)
  assert.equal(maintenance.lastCode, 'ER_LOCK_WAIT_TIMEOUT')
  assert.equal(maintenance.maxQueueMs, 120)
})

test('should expose sample truncation when more than the limit is recorded', () => {
  const metrics = new LaneMetrics()
  for (let index = 0; index < SAMPLE_LIMIT + 2; index += 1) metrics.record({ action: 'table-stats', channel: 'light', ms: index })
  const [row] = metrics.snapshot()
  assert.equal(row.count, SAMPLE_LIMIT + 2)
  assert.equal(row.sampled, SAMPLE_LIMIT)
  assert.equal(row.truncated, true)
})

test('should emit one trace line with attribution, queue split and concurrency when tracing', () => {
  const lines = []
  const tracing = new LaneMetrics({ trace: line => lines.push(line) })
  tracing.record({ action: 'query', channel: 'heavy', ms: 12.34, queueMs: 2.5, bytes: 2048, idleMs: 87.6, connection: 'conn-1', worker: 7, inflight: 3, depth: 2 })
  assert.equal(lines.length, 1)
  assert.match(lines[0], /action=query channel=heavy connection=conn-1 worker=7 ms=12\.3 queue=2\.5 exec=9\.8 outcome=ok code=- bytes=2048 idle=88 inflight=3 depth=2 count=1/)
  const silent = new LaneMetrics()
  silent.record({ action: 'query', channel: 'heavy', ms: 12.34 })
  assert.equal(silent.tracing, false)
  const [row] = silent.snapshot()
  assert.equal(row.count, 1)
  assert.equal(row.sampled, 1)
  assert.equal('lastBytes' in row, false)
  assert.equal('lastCode' in row, false)
})

test('should keep the largest idle gap and last connection per action without inventing absent fields', () => {
  const metrics = new LaneMetrics()
  metrics.record({ action: 'catalog', channel: 'light', ms: 5, idleMs: 120.2, connection: 'conn-a', worker: 1 })
  metrics.record({ action: 'catalog', channel: 'light', ms: 6, idleMs: 980.7, connection: 'conn-b', worker: 2 })
  metrics.record({ action: 'table-stats', channel: 'light', ms: 7 })
  const [catalog, stats] = metrics.snapshot()
  assert.equal(catalog.maxIdleMs, 981)
  assert.equal(catalog.lastConnection, 'conn-b')
  assert.deepEqual(catalog.workers, [1, 2])
  assert.equal('maxIdleMs' in stats, false)
  assert.equal('lastConnection' in stats, false)
  assert.deepEqual(stats.workers, [])
})

test('should skip byte accounting when tracing is disabled', () => {
  assert.equal(resultBytes(false, { rows: 500 }), undefined)
  assert.equal(resultBytes(true, { rows: 500 }), Buffer.byteLength(JSON.stringify({ rows: 500 })))
  const circular = {}
  circular.self = circular
  assert.equal(resultBytes(true, circular), undefined)
})
