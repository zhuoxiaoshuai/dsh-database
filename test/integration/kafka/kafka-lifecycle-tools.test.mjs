import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createKafkaLifecycleFixture, KAFKA_LIFECYCLE_CASES } from '../../support/kafka-lifecycle-fixture.mjs'

for (const environment of ['sit', 'uat', 'pvt']) test(`Kafka group tools in ${environment} use one tool record and one truthful document event`, async t => {
  const f = await createKafkaLifecycleFixture(t, environment)
  for (const [tool, args] of KAFKA_LIFECYCLE_CASES) {
    const reply = JSON.parse(await f.invoke(tool, args))
    const record = f.executions.get(reply.executionId)
    assert.equal(record.callId, 'group-call'); assert.equal(record.rootCallId, 'group-root'); assert.equal(record.type, 'tool')
    assert.equal(record.status, 'succeeded'); assert.equal(record.events.filter(event => event.kind === 'dispatched').length, 1)
    const event = f.events.filter(event => event.type === 'EXECUTION_FINISHED' && event.executionId === reply.executionId)
    assert.equal(event.length, 1); assert.equal(event[0].status, record.status)
    assert.equal(event[0].generation, f.connection.generation)
  }
  assert.equal(f.executions.list('owner').length, 5)
  assert.ok(!readFileSync(join(f.directory, 'ai-executions.json'), 'utf8').includes('PRIVATE_PAYLOAD'))
})
