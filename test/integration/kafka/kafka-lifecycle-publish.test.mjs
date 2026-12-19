import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createKafkaLifecycleFixture, waitForKafka } from '../../support/kafka-lifecycle-fixture.mjs'

test('Kafka publish uses one SIT lifecycle, while UAT rejects AI and manual sends before Worker dispatch', async t => {
  const sit = await createKafkaLifecycleFixture(t, 'sit')
  const result = JSON.parse(await sit.invoke('kafka_produce', { topic: 'demo', key: 'case-1', value: 'hello' }))
  assert.equal(result.executionStatus, 'succeeded')
  assert.equal(result.baseOffset, '42')
  const record = sit.executions.get(result.executionId)
  assert.equal(record.operation, 'kafka_produce')
  const restored = sit.executions.latestDisplay(sit.connection.id, 'owner')
  assert.equal(restored.executionId, record.executionId)
  assert.equal(restored.resultEnvelope.sourceId, 'kafka')
  assert.equal(restored.resultEnvelope.payload.baseOffset, '42')
  assert.equal(record.events.filter(event => event.kind === 'dispatched').length, 1)
  assert.equal(sit.events.filter(event => event.type === 'EXECUTION_FINISHED' && event.executionId === result.executionId).length, 1)
  assert.equal(sit.dispatched().filter(item => item.action === 'kafka-produce').length, 1)
  assert.ok(!readFileSync(join(sit.directory, 'ai-executions.json'), 'utf8').includes('hello'))

  const uat = await createKafkaLifecycleFixture(t, 'uat')
  await assert.rejects(uat.invoke('kafka_produce', { topic: 'demo', value: 'hello' }), /SIT/)
  await assert.rejects(uat.service.executeText({ owner: 'owner', connectionId: uat.connection.id, generation: uat.connection.generation, text: 'PRODUCE {"topic":"demo","value":"hello"}' }), /SIT/)
  assert.equal(uat.dispatched().length, 0)
})

test('Kafka send cancelled after dispatch remains unknown and is not replayed', async t => {
  const f = await createKafkaLifecycleFixture(t, 'sit')
  const abort = new AbortController()
  const pending = f.service.executeText({ owner: 'owner', connectionId: f.connection.id, generation: f.connection.generation, text: 'PRODUCE {"topic":"demo","value":"HANG_RECEIPT"}', signal: abort.signal })
  await waitForKafka(() => f.dispatched().some(item => item.action === 'kafka-produce'))
  abort.abort()
  await assert.rejects(pending, /核对目标 Topic/)
  const record = f.executions.list('owner').find(item => item.operation === 'kafka_produce')
  assert.equal(record.status, 'unknown')
  assert.equal(f.dispatched().filter(item => item.action === 'kafka-produce').length, 1)
})

test('Kafka unknown batch keeps confirmed receipts with the one authoritative execution', async t => {
  const f = await createKafkaLifecycleFixture(t)
  await assert.rejects(f.service.executeText({ owner: 'owner', connectionId: f.connection.id, generation: f.connection.generation, text: 'PRODUCE_BATCH {"topic":"demo","messages":[{"value":"a"},{"value":"b"}]}' }), error => {
    assert.equal(error.executionStatus, 'unknown')
    assert.equal(error.sourceResult.receipts[0].baseOffset, '42')
    assert.equal(error.sourceResult.executionStatus, 'unknown')
    return true
  })
  assert.equal(f.dispatched().filter(item => item.action === 'kafka-produce-batch').length, 1)
  const records = f.executions.list('owner').filter(item => item.operation === 'kafka_produce-batch')
  assert.equal(records.length, 1); assert.equal(records[0].status, 'unknown')
})
