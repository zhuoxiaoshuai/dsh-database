import test from 'node:test'
import assert from 'node:assert/strict'
import { createKafkaLifecycleFixture, waitForKafka, KAFKA_LIFECYCLE_CASES } from '../../support/kafka-lifecycle-fixture.mjs'

for (const [tool, args, operation] of KAFKA_LIFECYCLE_CASES) for (const change of ['takeover', 'text', 'generation', 'cancel']) test(`queued ${tool} rejects ${change} with no dispatch or duplicate lifecycle`, async t => {
  const f = await createKafkaLifecycleFixture(t)
  const blockers = Array.from({ length: 3 }, () => f.service.executeText({ owner: 'owner', connectionId: f.connection.id, generation: f.connection.generation, text: 'DESCRIBE "BLOCK"' }).catch(error => error))
  await waitForKafka(() => f.dispatched().length === 3)
  const abort = new AbortController()
  const pending = f.invoke(tool, args, abort.signal)
  const rejected = assert.rejects(pending)
  await waitForKafka(() => f.executions.list('owner').some(record => record.operation === operation))
  if (change === 'takeover') f.service.controlExecutionDocument(f.connection.id, 'user', undefined, f.connection.generation, f.service.getExecutionDocument(f.connection.id).revision)
  if (change === 'text') f.service.updateExecutionDocument(f.connection.id, 'TOPICS', 'ai', f.service.getExecutionDocument(f.connection.id).revision, f.connection.generation)
  const updating = change === 'generation' ? f.service.open(f.input, false, f.connection.id) : undefined
  if (change === 'cancel') abort.abort()
  f.release(); await Promise.allSettled(blockers); await updating; await rejected
  const records = f.executions.list('owner').filter(record => record.operation === operation)
  assert.equal(records.length, 1); assert.ok(['failed', 'cancelled', 'unknown'].includes(records[0].status))
  assert.equal(records[0].events.filter(event => event.kind === 'dispatched').length, 0)
  assert.equal(f.dispatched().length, 3)
})
