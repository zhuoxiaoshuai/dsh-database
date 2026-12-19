import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeKafkaConfig } from '../../../../src/host/data-sources/kafka/connection.mjs'
import {
  kafkaIsEmptyWatermark, kafkaMessageTotals, kafkaInternalTopic, kafkaLeaderText, kafkaPeekCommand,
  kafkaReplicaFactor, kafkaReplicasText, kafkaTopicSummary,
} from '../../../../src/client/kafka/describe.ts'
import { kafkaExplorer } from '../../../../src/host/data-sources/kafka/explorer.ts'
import { cleanupKafkaHostProbe } from '../../../../scripts/kafka-host-probe.mjs'

test('Kafka missing or unknown environment never silently becomes SIT', () => {
  for (const environment of [undefined, '', 'prod', 'production']) {
    assert.notEqual(normalizeKafkaConfig({ brokers: ['a:9092'], saslMechanism: 'none', environment }).environment, 'sit')
  }
  assert.equal(normalizeKafkaConfig({ brokers: ['a:9092'], saslMechanism: 'none', environment: 'SIT' }).environment, 'sit')
})

test('Topic 总览标签：内部名、无 Leader、空分区、一致副本因子', () => {
  assert.equal(kafkaInternalTopic('__consumer_offsets'), true)
  assert.equal(kafkaInternalTopic('_consumer_offsets'), false)
  assert.equal(kafkaInternalTopic('orders'), false)
  assert.equal(kafkaLeaderText(-1), '无')
  assert.equal(kafkaLeaderText(undefined), '无')
  assert.equal(kafkaLeaderText(0), '0')
  assert.equal(kafkaIsEmptyWatermark('8', '8'), true)
  assert.equal(kafkaIsEmptyWatermark('0', '12'), false)
  assert.equal(kafkaIsEmptyWatermark(undefined, undefined), false)
  assert.equal(kafkaIsEmptyWatermark('', ''), false)
  assert.equal(kafkaReplicasText([1, 2, 3]), '1, 2, 3')
  assert.equal(kafkaReplicasText([]), '无')
  assert.equal(kafkaReplicaFactor([{ partition: 0, replicas: [1, 2] }, { partition: 1, replicas: [2, 1] }]), 2)
  assert.equal(kafkaReplicaFactor([{ partition: 0, replicas: [1] }, { partition: 1, replicas: [1, 2] }]), undefined)
  assert.equal(kafkaReplicaFactor([{ partition: 0, replicas: [1] }, { partition: 1, replicas: [] }]), undefined)
  assert.equal(kafkaTopicSummary('orders', []), '0 个分区')
  assert.equal(kafkaTopicSummary('__consumer_offsets', [{ partition: 0, replicas: [1, 2] }]), '内部 Topic · 1 个分区 · 副本因子 2 · 点击分区创建有界读取草稿。')
  assert.equal(kafkaTopicSummary('orders', [{ partition: 0, replicas: [1] }], false), '1 个分区 · 副本因子 1')
  assert.equal(kafkaPeekCommand('orders', 3), 'PEEK "orders" PARTITION 3 FROM LATEST LIMIT 20')
})

test('Topic metrics retain large End values and distinguish unknown and empty watermarks', () => {
  assert.deepEqual(kafkaMessageTotals([
    { partition: 0, low: '9007199254740993', high: '9007199254740993', replicas: [1, 2], isr: [1] },
    { partition: 1, low: '0', high: '2', replicas: [1, 2], isr: [1, 2] },
    { partition: 2 },
  ]), { total: '9007199254740995', empty: 1, isrBehind: 1 })
  assert.deepEqual(kafkaMessageTotals([{ partition: 0 }]), { total: '-', empty: 0, isrBehind: 0 })
})

test('Kafka topics are leaves and partitions are not tree children', async () => {
  const transport = { request: async (action) => {
    if (action !== 'kafka-topics') throw new Error(action)
    return { topics: ['orders/a:b'], truncated: false }
  } }
  const page = await kafkaExplorer.list(transport, {})
  assert.equal(page.nodes[0].hasChildren, false)
  assert.equal(page.nodes[0].ref, `topic:${encodeURIComponent('orders/a:b')}`)
  await assert.rejects(kafkaExplorer.list(transport, { parent: page.nodes[0].ref }), /没有子节点/)
})

test('Kafka group tree unions topics without asking for end offsets', async () => {
  const calls = []
  const transport = { request: async (action, input) => {
    calls.push(action)
    if (action === 'kafka-groups') return { groups: ['a/b:c'], truncated: false }
    if (action === 'kafka-group' && input.topics === true) return { topics: ['old', 'orders'] }
    if (action === 'kafka-group' && input.topic) return { kind: 'group-topic', groupId: input.groupId, topic: input.topic, partitions: [{ partition: 0, current: '0', end: '2', lag: '2', consumer: null }] }
    if (action === 'kafka-group') return { kind: 'group', groupId: input.groupId, state: 'Empty', protocol: '', protocolType: 'consumer', members: [] }
    throw new Error(action)
  } }
  const groups = await kafkaExplorer.list(transport, { parent: 'folder:groups' })
  assert.equal(groups.nodes[0].hasChildren, true)
  assert.equal(groups.nodes[0].ref, `group:${encodeURIComponent('a/b:c')}`)
  const topics = await kafkaExplorer.list(transport, { parent: groups.nodes[0].ref })
  assert.deepEqual(topics.nodes.map(node => node.title), ['old', 'orders'])
  assert.equal(topics.nodes.every(node => node.hasChildren === false), true)
  const group = await kafkaExplorer.read(transport, { ref: groups.nodes[0].ref })
  assert.equal(group.kind, 'group')
  assert.equal(Object.hasOwn(group, 'partitions'), false)
  const topic = await kafkaExplorer.read(transport, { ref: topics.nodes[1].ref })
  assert.equal(topic.kind, 'group-topic')
  assert.equal(calls.includes('kafka-describe'), false)
})

test('Host probe cleanup is importable without opening Broker connections', () => {
  assert.equal(typeof cleanupKafkaHostProbe, 'function')
})

test('Host probe cleans consumer, group, topics and producers even after earlier cleanup failures', async () => {
  const calls = []
  const resource = name => ({ disconnect: async () => { calls.push(name) } })
  const options = {
    service: { dispose: async () => { calls.push('service'); throw new Error('dispose failed') } },
    consumer: resource('consumer'), producer: resource('producer'), admin: {
      ...resource('admin'),
      async deleteGroups(groupIds) { calls.push(['groups', groupIds]); throw new Error('group ACL denied') },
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
