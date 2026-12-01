import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { cleanupKafkaHostProbe } from '../scripts/kafka-host-probe.mjs'

test('Host probe cleanup is importable without opening Broker connections', () => {
  const source = readFileSync(new URL('../scripts/kafka-host-probe.mjs', import.meta.url), 'utf8')
  assert.match(source, /export async function cleanupKafkaHostProbe/)
  assert.equal(typeof cleanupKafkaHostProbe, 'function')
})

test('Host probe cleans consumer, group, topics and producers even after earlier cleanup failures', async () => {
  const calls = []
  const resource = name => ({ disconnect: async () => { calls.push(name) } })
  const options = {
    service: { dispose: async () => { calls.push('service'); throw new Error('dispose failed') } },
    consumer: resource('consumer'), producer: resource('producer'), admin: {
      ...resource('admin'),
      async deleteGroups({ groupIds }) { calls.push(['groups', groupIds]); throw new Error('group ACL denied') },
      async deleteTopics({ topics }) { calls.push(['topics', topics]) },
    },
    folder: '/not-visited-by-this-pure-cleanup-test', topic: 'probe-topic', testTopic: 'test-topic', groupId: 'probe-group',
    removeFolder: folder => calls.push(['folder', folder]),
  }
  await assert.rejects(cleanupKafkaHostProbe(options), error => error instanceof AggregateError && error.errors.length === 2)
  assert.deepEqual(calls, ['service', 'consumer', ['groups', ['probe-group']], ['topics', ['probe-topic', 'test-topic']],
    'producer', 'admin', ['folder', options.folder]])
})

test('Host probe cleanup reports group deletion failure as nonzero failure', async () => {
  let removed = false
  await assert.rejects(cleanupKafkaHostProbe({
    service: { dispose: async () => {} }, consumer: { disconnect: async () => {} }, producer: { disconnect: async () => {} },
    admin: { async deleteGroups() { throw new Error('group ACL denied') }, async deleteTopics() {}, async disconnect() {} },
    folder: '/unused', groupId: 'probe-group', topic: 'probe-topic', testTopic: 'test-topic', removeFolder: () => { removed = true },
  }), error => error instanceof AggregateError && error.errors.some(item => item.cause?.message === 'group ACL denied'))
  assert.equal(removed, true)
})
