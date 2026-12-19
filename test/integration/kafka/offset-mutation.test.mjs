import test from 'node:test'
import assert from 'node:assert/strict'
import { setKafkaGroupOffsets, kafkaTimeOffsets } from '../../../src/host/data-sources/kafka/driver.mjs'

test('offset mutation rejects changed old position and uses high for no later timestamp', async () => {
  let current = '4', setInput
  const runtime = { admin: {
    async fetchTopicMetadata() { return { topics: [{ name: 'dsh-test-demo', partitions: [{ partitionId: 0 }] }] } },
    async describeGroups() { return { groups: [{ groupId: 'g', state: 'Empty', members: [] }] } },
    async fetchOffsets() { return [{ topic: 'dsh-test-demo', partitions: [{ partition: 0, offset: current }] }] },
    async fetchTopicOffsets() { return [{ partition: 0, low: '0', high: '10' }] },
    async fetchTopicOffsetsByTimestamp() { return [{ partition: 0, offset: '-1' }] },
    async setOffsets(input) { setInput = input; current = input.partitions[0].offset },
  } }
  await assert.rejects(setKafkaGroupOffsets(runtime, { groupId: 'g', topic: 'dsh-test-demo', expected: { 0: '3' }, offsets: { 0: '5' } }), error => error.effect === 'none')
  assert.equal(setInput, undefined)
  const result = await setKafkaGroupOffsets(runtime, { groupId: 'g', topic: 'dsh-test-demo', expected: { 0: '4' }, timestamp: 1760000000000, partitions: [0] })
  assert.deepEqual(setInput.partitions, [{ partition: 0, offset: '10' }])
  assert.deepEqual(result.after, { 0: '10' })
  const positions = await kafkaTimeOffsets(runtime, { topic: 'dsh-test-demo', timestamp: 1760000000000 })
  assert.equal(positions.partitions[0].noLaterMessage, true)
})

function offsetFixture({ onChange } = {}) {
  const positions = new Map()
  let describes = 0, fetches = 0
  const runtime = { admin: {
    async describeGroups() { describes++; return { groups: [{ groupId: 'g', state: 'Empty', members: [] }] } },
    async fetchOffsets({ topics: [name] }) { fetches++; return [{ topic: name, partitions: [{ partition: 0, offset: positions.get(name) ?? '4' }] }] },
    async fetchTopicOffsets() { return [{ partition: 0, low: '0', high: '10' }] },
    async setOffsets(input) { await onChange?.(input); positions.set(input.topic, input.partitions[0].offset) },
  } }
  return { runtime, counts: () => ({ describes, fetches }) }
}

test('offset mutation rechecks group emptiness after asynchronous target calculation', async () => {
  const fixture = offsetFixture()
  const describe = fixture.runtime.admin.describeGroups
  fixture.runtime.admin.describeGroups = async (...args) => {
    const result = await describe(...args)
    if (fixture.counts().describes === 2) result.groups[0] = { groupId: 'g', state: 'Stable', members: [{}] }
    return result
  }
  let writes = 0
  fixture.runtime.admin.setOffsets = async () => { writes++ }
  await assert.rejects(setKafkaGroupOffsets(fixture.runtime, { groupId: 'g', topic: 'dsh-test-demo', expected: { 0: '4' }, offsets: { 0: '5' } }),
    error => error.effect === 'none')
  assert.equal(writes, 0)
  assert.equal(fixture.counts().describes, 2)
})

test('offset mutation rechecks expected old position immediately before dispatch', async () => {
  const fixture = offsetFixture()
  const fetch = fixture.runtime.admin.fetchOffsets
  fixture.runtime.admin.fetchOffsets = async (...args) => {
    const result = await fetch(...args)
    if (fixture.counts().fetches === 2) result[0].partitions[0].offset = '6'
    return result
  }
  let writes = 0
  fixture.runtime.admin.setOffsets = async () => { writes++ }
  await assert.rejects(setKafkaGroupOffsets(fixture.runtime, { groupId: 'g', topic: 'dsh-test-demo', expected: { 0: '4' }, offsets: { 0: '5' } }),
    /已提交位置已变化/)
  assert.equal(writes, 0)
  assert.equal(fixture.counts().fetches, 2)
})

test('concurrent offset mutations serialize and the second expected check rejects the stale write', async () => {
  let release, entered
  const gate = new Promise(resolve => { release = resolve })
  const started = new Promise(resolve => { entered = resolve })
  const fixture = offsetFixture({ onChange: async () => { entered(); await gate } })
  const first = setKafkaGroupOffsets(fixture.runtime, { groupId: 'g', topic: 'dsh-test-demo', expected: { 0: '4' }, offsets: { 0: '5' } })
  await started
  const second = setKafkaGroupOffsets(fixture.runtime, { groupId: 'g', topic: 'dsh-test-demo', expected: { 0: '4' }, offsets: { 0: '6' } })
  await new Promise(resolve => setImmediate(resolve))
  release()
  assert.equal((await first).acknowledged, true)
  await assert.rejects(second, error => error.effect === 'none')
  assert.deepEqual(fixture.counts(), { describes: 3, fetches: 4 })
})

test('cancelling a queued offset mutation removes it without blocking the next request', async () => {
  let release, entered
  const gate = new Promise(resolve => { release = resolve })
  const started = new Promise(resolve => { entered = resolve })
  const fixture = offsetFixture({ onChange: async () => { entered(); await gate } })
  const first = setKafkaGroupOffsets(fixture.runtime, { groupId: 'g', topic: 'dsh-test-demo', expected: { 0: '4' }, offsets: { 0: '5' } })
  await started
  const controller = new AbortController()
  const cancelled = setKafkaGroupOffsets(fixture.runtime, { groupId: 'g', topic: 'dsh-test-demo', expected: { 0: '5' }, offsets: { 0: '6' } }, controller.signal)
  controller.abort()
  const third = setKafkaGroupOffsets(fixture.runtime, { groupId: 'g', topic: 'dsh-test-demo', expected: { 0: '5' }, offsets: { 0: '7' } })
  release()
  const [firstResult, thirdResult] = await Promise.all([first, third.catch(error => error)])
  assert.equal(firstResult.after['0'], '5')
  if (thirdResult instanceof Error) assert.equal(thirdResult.effect, 'none')
  else assert.equal(thirdResult.after['0'], '7')
  await assert.rejects(cancelled, /取消/)
  assert.deepEqual(fixture.counts(), { describes: 4, fetches: 6 })
})

test('offset mutation cancellation after dispatch waits for native settlement and never retries', async () => {
  let release, entered, writes = 0
  const gate = new Promise(resolve => { release = resolve })
  const started = new Promise(resolve => { entered = resolve })
  const controller = new AbortController()
  const fixture = offsetFixture({ onChange: async () => { writes++; entered(); await gate } })
  let settled = false
  const pending = setKafkaGroupOffsets(fixture.runtime, { groupId: 'g', topic: 'dsh-test-demo', expected: { 0: '4' }, offsets: { 0: '5' } }, controller.signal)
  pending.then(() => { settled = true }, () => { settled = true })
  await started
  controller.abort()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(settled, false)
  release()
  assert.equal((await pending).acknowledged, true)
  assert.equal(writes, 1)
})

test('offset mutation queues isolate unrelated topics and connections', async () => {
  let release, entered
  const gate = new Promise(resolve => { release = resolve })
  const started = new Promise(resolve => { entered = resolve })
  const firstFixture = offsetFixture({ onChange: async input => { if (input.topic === operation.topic) { entered(); await gate } } })
  const otherConnection = offsetFixture()
  const operation = { groupId: 'g', topic: 'dsh-test-demo', expected: { 0: '4' }, offsets: { 0: '5' } }
  const first = setKafkaGroupOffsets(firstFixture.runtime, operation)
  await started
  assert.equal((await setKafkaGroupOffsets(firstFixture.runtime, { ...operation, topic: 'other' })).acknowledged, true)
  assert.equal((await setKafkaGroupOffsets(otherConnection.runtime, operation)).acknowledged, true)
  release()
  assert.equal((await first).acknowledged, true)
})
