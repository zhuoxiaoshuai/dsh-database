import test from 'node:test'
import assert from 'node:assert/strict'
import { formatKafkaCommand, kafkaPeekStart, parseKafkaCommand } from '../../../../src/host/data-sources/kafka/command.mjs'
import { AssignerProtocol } from 'kafkajs'
import { committedOffset, groupTopicRows, lagBetween, unionTopicNames, visibleGroupIds, summarizePartitions } from '../../../../src/host/data-sources/kafka/group.mjs'
import { describeKafkaGroup, describeKafkaGroupTopic, listKafkaGroupTopics, listKafkaGroups, describeKafkaTopic } from '../../../../src/host/data-sources/kafka/driver.mjs'
import { kafkaGroupSummary, kafkaLagState, kafkaLagStateLabel, kafkaPartitionLagOverZero } from '../../../../src/client/kafka/group-summary.ts'
import { describeKafkaTopicGroups, describeKafkaGroupSummary, describeKafkaCatalog, cachedKafkaInspection } from '../../../../src/host/data-sources/kafka/inspection.mjs'
import { kafkaExplorer } from '../../../../src/host/data-sources/kafka/explorer.ts'
import { limitKafkaResult } from '../../../../src/host/data-sources/kafka/result.mjs'
import { LAGD_PAGE, kafkaBytesSize, kafkaBytesText, lagdEmptyMeta, lagdNextCursor, lagdParsePeek, lagdReplayCommand, lagdSortDedupe, lagdStatusKind, lagdWindow, parseOffset } from '../../../../src/client/kafka/lagd-model.ts'
import { normalizeKafkaConfig } from '../../../../src/host/data-sources/kafka/connection.mjs'
import { kafkaIsEmptyWatermark, kafkaMessageTotals, kafkaInternalTopic, kafkaLeaderText, kafkaPeekCommand, kafkaReplicaFactor, kafkaReplicasText, kafkaTopicSummary } from '../../../../src/client/kafka/describe.ts'
import { cleanupKafkaHostProbe } from '../../../../scripts/kafka-host-probe.mjs'

// ---- kafka-command.test.mjs ----
{
test('Kafka 解析受限读取与单条发布命令', () => {
  assert.deepEqual(parseKafkaCommand(' topics '), { kind: 'topics' });
  assert.deepEqual(parseKafkaCommand('GROUPS'), { kind: 'groups' });
  assert.deepEqual(parseKafkaCommand('DESCRIBE "Orders"'), { kind: 'describe', topic: 'Orders' });
  assert.deepEqual(parseKafkaCommand('GROUP "billing"'), { kind: 'group', groupId: 'billing' });
  assert.deepEqual(parseKafkaCommand('GROUP "billing" TOPIC "Orders"'), { kind: 'group-topic', groupId: 'billing', topic: 'Orders' });
  assert.deepEqual(parseKafkaCommand('peek "Orders" partition 0 from beginning'), { kind: 'peek', topic: 'Orders', partition: 0, from: 'beginning', limit: 20 });
  for (const invalid of ['TOPICS; TOPICS', 'DELETE "Orders"', 'GROUP "billing" RESET', 'PEEK "Orders" PARTITION -1 FROM BEGINNING', 'PEEK "Orders" PARTITION 0 FROM BEGINNING LIMIT 201', 'PEEK "Orders" PARTITION 0 FROM BEGINNING LIMIT 0', 'PEEK "Orders" PARTITION 0 FROM BEGINNING LIMIT 2 LIMIT 3']) {
    assert.throws(() => parseKafkaCommand(invalid), invalid);
  }
});

test('Kafka PRODUCE keeps text compatibility and enforces decoded 64 KiB', () => {
  const operation = { kind: 'produce', topic: 'orders', key: 'case-1', value: 'hello', partition: 0, headers: { trace: 'x' } };
  assert.deepEqual(parseKafkaCommand(formatKafkaCommand(operation)), operation);
  for (const invalid of [
    'PRODUCE {"topic":"orders","value":null}',
    'PRODUCE {"topic":"orders","value":"x","extra":true}',
    'PRODUCE {"topic":"orders","value":"x","partition":-1}',
    'PRODUCE {"topic":"orders","value":"x","headers":{"trace":3}}',
    'PRODUCE {"topic":"orders","value":"' + 'x'.repeat(65537) + '"}',
  ]) assert.throws(() => parseKafkaCommand(invalid), invalid.slice(0, 80));
});

test('Kafka binary and management commands reject malformed or unsafe targets', () => {
  for (const operation of [
    { kind: 'produce', topic: 'orders', value: { base64: '/wA=' }, headers: { trace: [{ base64: 'AA==' }, 'x'] } },
    { kind: 'produce-batch', topic: 'orders', messages: [{ value: 'a' }, { value: { base64: '/wA=' } }] },
    { kind: 'tombstone', topic: 'orders', key: { base64: 'AA==' } },
    { kind: 'create-topic', topic: 'orders', partitions: 1, replicationFactor: 1, cleanupPolicy: 'compact' },
    { kind: 'create-partitions', topic: 'orders', partitions: 12 },
    { kind: 'delete-topic', topic: 'orders' },
    { kind: 'create-acls', topic: 'orders', principal: 'User:app', host: '*', operations: ['read', 'write'], permission: 'allow' },
    { kind: 'set-group-offsets', groupId: 'billing', topic: 'orders', expected: { 0: null }, offsets: { 0: '9007199254740993' } },
    { kind: 'time-offsets', topic: 'orders', timestamp: 1760000000000 },
    { kind: 'scan', topic: 'orders', partitions: [0, 1], offsets: { 0: '0', 1: '1' }, key: { base64: 'AA==' } },
  ]) assert.deepEqual(parseKafkaCommand(formatKafkaCommand(operation)), operation);
  for (const invalid of [
    'PRODUCE {"topic":"orders","value":{"base64":"/w"}}',
    'PRODUCE_BATCH {"topic":"orders","messages":[]}',
    'TOMBSTONE {"topic":"orders","key":""}',
    'CREATE_TOPIC {"topic":"orders","partitions":0,"replicationFactor":1,"cleanupPolicy":"delete"}',
    'CREATE_TOPIC {"topic":"__consumer_offsets","partitions":1,"replicationFactor":1,"cleanupPolicy":"delete"}',
    'CREATE_PARTITIONS {"topic":"orders","partitions":0}',
    'DELETE_TOPIC {"topic":"__consumer_offsets"}',
    'CREATE_ACLS {"topic":"orders","principal":"app","operations":["read"]}',
    'CREATE_ACLS {"topic":"orders","principal":"User:app","operations":[]}',
    'CREATE_ACLS {"topic":"orders","principal":"User:app","operations":["read"],"permission":"maybe"}',
    'SET_GROUP_OFFSETS {"groupId":"g","topic":"orders","expected":{"0":"1"},"offsets":{"1":"2"}}',
    'SCAN {"topic":"orders","partitions":[0,0],"timestamp":1}',
  ]) assert.throws(() => parseKafkaCommand(invalid), invalid);
});

test('Kafka offset 不经过有损 Number，Topic 可安全往返', () => {
  const operation = parseKafkaCommand('PEEK "a\\\"b" PARTITION 4 FROM OFFSET 9007199254740993 LIMIT 2');
  assert.equal(operation.offset, '9007199254740993');
  assert.deepEqual(parseKafkaCommand(formatKafkaCommand(operation)), operation);
  assert.deepEqual(parseKafkaCommand(formatKafkaCommand({ kind: 'group', groupId: 'a"b' })), { kind: 'group', groupId: 'a"b' });
  assert.deepEqual(parseKafkaCommand(formatKafkaCommand({ kind: 'group-topic', groupId: 'g', topic: 'a/b' })), { kind: 'group-topic', groupId: 'g', topic: 'a/b' });
  assert.equal(kafkaPeekStart(operation, '9007199254740990', '9007199254740995'), '9007199254740993');
  assert.equal(kafkaPeekStart({ ...operation, from: 'latest' }, '5', '10'), '8');
  assert.throws(() => parseKafkaCommand('DESCRIBE "bad\\nname"'));
});

test('Kafka lists and group topic lists support ordered search/cursor with canonical round trips', () => {
  for (const operation of [
    { kind: 'topics', search: 'Order "events"', cursor: '100' },
    { kind: 'groups', search: 'billing' },
    { kind: 'group-topics', groupId: 'billing', cursor: '200' },
  ]) assert.deepEqual(parseKafkaCommand(formatKafkaCommand(operation)), operation);
  assert.deepEqual(parseKafkaCommand('TOPICS CURSOR 0'), { kind: 'topics', cursor: '0' });
  for (const text of ['TOPICS CURSOR 1 SEARCH "a"', 'TOPICS SEARCH "a" SEARCH "b"', 'GROUPS CURSOR 01', 'GROUPS CURSOR -1', 'GROUPS CURSOR 1000001', 'GROUP "g" TOPICS SEARCH "x"', 'TOPICS SEARCH "bad\\nname"']) assert.throws(() => parseKafkaCommand(text));
});

test('Kafka internal topics cannot be expanded', () => {
  assert.throws(() => parseKafkaCommand('CREATE_PARTITIONS {"topic":"__consumer_offsets","partitions":12}'), /内部 Topic/)
});
}

// ---- kafka-group.test.mjs ----
{
test('committed offset keeps 0 and treats -1 as no commit', () => {
  assert.equal(committedOffset('-1'), null)
  assert.equal(committedOffset(-1), null)
  assert.equal(committedOffset('-1n'), null)
  assert.equal(committedOffset('0'), '0')
  assert.equal(committedOffset(0), '0')
  assert.equal(committedOffset('9007199254740993'), '9007199254740993')
  assert.equal(lagBetween('9007199254740993', '0'), '9007199254740993')
  assert.equal(lagBetween('10', '0'), '10')
  assert.equal(lagBetween('10', null), null)
  assert.equal(typeof lagBetween('10', '0'), 'string')
})

test('group topic rows do not infer a consumer or turn a missing commit into zero lag', () => {
  const missing = groupTopicRows({
    committed: [{ partition: 0, offset: '-1' }],
    assignment: [],
    ends: [{ partition: 0, high: '8' }],
  })
  assert.deepEqual(missing, [{ partition: 0, current: null, end: '8', lag: null, consumer: null, earliest: null, status: 'uncommitted', consumerId: null, clientId: null, host: null, committedKnown: true, endKnown: true }])
  const atZero = groupTopicRows({
    committed: [{ partition: 0, offset: '0' }],
    assignment: [],
    ends: [{ partition: 0, high: '9007199254740993' }],
  })
  assert.equal(atZero[0].current, '0')
  assert.equal(atZero[0].lag, '9007199254740993')
  assert.equal(atZero[0].consumer, null)
  const endFailed = groupTopicRows({
    committed: [{ partition: 1, offset: '4' }],
    assignment: [{ partition: 1, consumer: 'app' }],
    ends: null,
  })
  assert.deepEqual(endFailed, [{ partition: 1, current: '4', end: null, lag: null, consumer: 'app', earliest: null, status: 'unreadable', consumerId: null, clientId: null, host: null, committedKnown: true, endKnown: false }])
  assert.deepEqual(unionTopicNames(['orders', 'pay'], ['orders', 'old']), ['old', 'orders', 'pay'])
  assert.deepEqual(visibleGroupIds(['dsh-peek-1', 'app', 'app', '']), ['app'])
})

test('listing a group does not read topic end offsets', async () => {
  const memberAssignment = AssignerProtocol.MemberAssignment.encode({ version: 0, assignment: { orders: [0] }, userData: Buffer.alloc(0) })
  const calls = []
  const runtime = { admin: {
    async listGroups() { return { groups: [{ groupId: 'dsh-peek-temp' }, { groupId: 'app' }, { groupId: 'app' }] } },
    async describeGroups() {
      calls.push('describe')
      return { groups: [{ groupId: 'app', state: 'Stable', protocol: 'range', protocolType: 'consumer', members: [{ memberId: 'm1', clientId: 'app', clientHost: '/1', memberAssignment }] }] }
    },
    async fetchOffsets(input) {
      calls.push(input.topics?.length ? `offsets:${input.topics.join(',')}` : 'offsets:all')
      if (!input.topics?.length) return [{ topic: 'old', partitions: [{ partition: 0, offset: '3' }] }, { topic: 'orders', partitions: [{ partition: 0, offset: '-1' }] }]
      return [{ topic: 'orders', partitions: [{ partition: 0, offset: '0' }] }]
    },
    async fetchTopicOffsets() { calls.push('ends'); throw new Error('end offsets are not available') },
  } }
  const listed = await listKafkaGroups(runtime, {})
  assert.deepEqual(listed.groups, ['app'])
  const described = await describeKafkaGroup(runtime, 'app')
  assert.equal(described.members[0].assignment.orders[0], 0)
  assert.equal(calls.includes('offsets:all') || calls.includes('ends'), false)
  const topics = await listKafkaGroupTopics(runtime, 'app')
  assert.deepEqual(topics.topics, ['old', 'orders'])
  assert.equal(calls.includes('ends'), false)
  const detail = await describeKafkaGroupTopic(runtime, 'app', 'orders')
  assert.equal(calls.includes('ends'), true)
  assert.equal(detail.partitions[0].current, '0')
  assert.equal(detail.partitions[0].end, null)
  assert.equal(detail.partitions[0].lag, null)
  assert.equal(detail.partitions[0].consumer, 'app')
})

test('group Lag distinguishes an ACL-only metric failure from a broken connection', async () => {
  let failure = Object.assign(new Error('fixture failure'), { name: 'KafkaJSProtocolError', type: 'TOPIC_AUTHORIZATION_FAILED' })
  const runtime = { admin: {
    async describeGroups() { return { groups: [{ groupId: 'app', state: 'Empty', members: [] }] } },
    async fetchOffsets() { return [{ topic: 'orders', partitions: [{ partition: 0, offset: '1' }] }] },
    async fetchTopicOffsets() { throw failure },
  } }
  const partial = await describeKafkaGroupTopic(runtime, 'app', 'orders')
  assert.equal(partial.partitions[0].end, null)
  assert.ok(partial.warning)
  failure = Object.assign(new Error('fixture failure'), { name: 'KafkaJSConnectionError' })
  await assert.rejects(describeKafkaGroupTopic(runtime, 'app', 'orders'), error => error === failure)
})

test('消费组标题带分配策略和人数，空策略不占一段', () => {
  assert.equal(kafkaGroupSummary({ state: 'Stable', protocolType: 'consumer', protocol: 'range', members: [{}, {}] }), 'Stable · consumer · range · 2 个成员')
  assert.equal(kafkaGroupSummary({ state: 'Empty', protocolType: 'consumer', protocol: '', members: [] }), 'Empty · consumer · 0 个成员')
  assert.equal(kafkaGroupSummary({ state: '', protocolType: '', protocol: '', members: [] }), '未知状态 · 0 个成员')
})

test('Lag 三态：已知积压优先，零积压只有完整汇总才判定无排队', () => {
  assert.equal(kafkaLagState({ totalLag: '12', knownLag: '12', complete: true }), 'queued')
  assert.equal(kafkaLagState({ totalLag: null, knownLag: '12', complete: false }), 'queued')
  assert.equal(kafkaLagState({ totalLag: '0', knownLag: '0', complete: true }), 'clear')
  assert.equal(kafkaLagState({ totalLag: null, knownLag: '0', complete: false }), 'unknown')
  assert.equal(kafkaLagState({ totalLag: '0', knownLag: '0', complete: false }), 'unknown')
  assert.equal(kafkaLagState({ totalLag: null, knownLag: '非法', complete: true }), 'unknown')
  assert.equal(kafkaLagState(undefined), 'unknown')
  assert.equal(kafkaLagStateLabel('queued'), '有排队')
  assert.equal(kafkaLagStateLabel('clear'), '无排队')
  assert.equal(kafkaLagStateLabel('unknown'), '状态待确认')
})

test('大整数 Lag 不丢精度，分区筛选只认正数', () => {
  assert.equal(kafkaLagState({ totalLag: '9007199254740993000', knownLag: '9007199254740993000', complete: true }), 'queued')
  assert.equal(kafkaPartitionLagOverZero('1'), true)
  assert.equal(kafkaPartitionLagOverZero('0'), false)
  assert.equal(kafkaPartitionLagOverZero(null), false)
  assert.equal(kafkaPartitionLagOverZero('非法'), false)
})
}

// ---- kafka-inspection.test.mjs ----
{
const assignment = topics => AssignerProtocol.MemberAssignment.encode({ version: 0, assignment: topics, userData: Buffer.alloc(0) })
const member = (topics, host = '/10.10.1.11') => ({ memberId: 'consumer-1', clientId: 'worker', clientHost: host, memberAssignment: assignment(topics) })
function fixture() {
  const groups = {
    active: { members: [member({ orders: [0] }), { ...member({ orders: [1], pay: [0] }, '/10.20.1.12'), memberId: 'consumer-2' }] },
    fresh: { members: [member({ orders: [0] })] },
    old: { members: [] },
    unrelated: { members: [member({ pay: [0] })] },
  }
  const commits = { active: { orders: ['90', '80'], pay: ['10'] }, old: { orders: ['50', '50'] } }
  return { groups, commits, admin: {
    async listTopics() { return ['orders', 'pay'] },
    async listGroups() { return { groups: [...Object.keys(groups), 'dsh-peek-hidden'].map(groupId => ({ groupId })) } },
    async describeGroups(ids) { return { groups: ids.map(groupId => ({ groupId, state: groups[groupId].members.length ? 'Stable' : 'Empty', ...groups[groupId] })) } },
    async fetchOffsets({ groupId, topics }) {
      const names = topics.length ? topics : Object.keys(commits[groupId] || {})
      return names.map(topic => ({ topic, partitions: (commits[groupId]?.[topic] || []).map((offset, partition) => ({ partition, offset })) }))
    },
    async fetchTopicOffsets(topic) { return (topic === 'orders' ? [0, 1] : [0]).map(partition => ({ partition, low: '0', high: '100' })) },
    async fetchTopicMetadata({ topics }) { return { topics: topics.map(name => ({ name, partitions: [{ partitionId: 0, leader: 1, replicas: [1, 2], isr: [1], offlineReplicas: [] }] })) } },
  } }
}

test('Topic reverse association includes fresh assignments and offline commits but not unrelated or temporary groups', async () => {
  const result = await describeKafkaTopicGroups(fixture(), 'orders')
  assert.equal(result.complete, true)
  assert.deepEqual(result.associations.map(row => [row.groupId, row.assigned, row.committed]), [
    ['active', true, true], ['fresh', true, false], ['old', false, true],
  ])
})

test('Topic reverse scan preserves matches and incompleteness on malformed assignments and per-group ACL failures', async () => {
  const runtime = fixture()
  runtime.groups.fresh.members[0].memberAssignment = Buffer.from('broken')
  const fetch = runtime.admin.fetchOffsets
  runtime.admin.fetchOffsets = input => input.groupId === 'old' ? Promise.reject(new Error('ACL denied')) : fetch(input)
  const result = await describeKafkaTopicGroups(runtime, 'orders')
  assert.equal(result.complete, false); assert.equal(result.failed, 2)
  assert.deepEqual(result.associations.map(row => row.groupId), ['active'])
  const group = await describeKafkaGroup(runtime, 'fresh')
  assert.equal(group.members[0].assignmentKnown, false); assert.equal(group.complete, false)
})

test('Topic reverse scan empty match page keeps candidate cursor and never exceeds four concurrent candidates', async () => {
  const runtime = fixture(); let running = 0, maximum = 0
  runtime.admin.listGroups = async () => ({ groups: Array.from({ length: 101 }, (_, i) => ({ groupId: `g${String(i).padStart(3, '0')}` })) })
  runtime.admin.describeGroups = async ids => { running++; maximum = Math.max(maximum, running); await new Promise(resolve => setTimeout(resolve, 1)); running--; return { groups: ids.map(groupId => ({ groupId, members: [] })) } }
  runtime.admin.fetchOffsets = async ({ groupId }) => groupId === 'g100' ? [{ topic: 'orders', partitions: [{ partition: 0, offset: '0' }] }] : []
  const first = await describeKafkaTopicGroups(runtime, 'orders')
  assert.equal(first.associations.length, 0); assert.equal(first.nextCursor, '100'); assert.equal(first.complete, false); assert.ok(maximum <= 4)
  const last = await describeKafkaTopicGroups(runtime, 'orders', { cursor: first.nextCursor })
  assert.equal(last.complete, true); assert.equal(last.associations[0].groupId, 'g100')
})

test('deadline cursor does not skip stalled candidates; late completion starts no next Admin call', async () => {
  const runtime = fixture(); let resolveFirst, offsets = 0
  const describe = runtime.admin.describeGroups
  runtime.admin.describeGroups = ids => ids[0] === 'active' ? new Promise(resolve => { resolveFirst = resolve }) : describe(ids)
  const fetch = runtime.admin.fetchOffsets
  runtime.admin.fetchOffsets = input => { offsets++; return fetch(input) }
  const result = await describeKafkaTopicGroups(runtime, 'orders', {}, undefined, 15)
  assert.equal(result.complete, false); assert.equal(result.nextCursor, '0')
  const before = offsets
  resolveFirst({ groups: [{ groupId: 'active', members: [] }] })
  await new Promise(resolve => setTimeout(resolve, 5)); assert.equal(offsets, before)
})

test('reverse query rejects cancellation and broken connections instead of claiming empty associations', async () => {
  const runtime = fixture(), controller = new AbortController(); controller.abort()
  await assert.rejects(describeKafkaTopicGroups(runtime, 'orders', {}, controller.signal), /取消/)
  runtime.admin.describeGroups = async () => { throw Object.assign(new Error('offline'), { name: 'KafkaJSConnectionError' }) }
  await assert.rejects(describeKafkaTopicGroups(runtime, 'orders'), /offline/)
})

test('consumption preserves each assigned host and summarizes independent Topics without adding offsets', async () => {
  const runtime = fixture()
  const detail = await describeKafkaGroupTopic(runtime, 'active', 'orders')
  assert.deepEqual(detail.partitions.map(row => [row.consumerId, row.clientId, row.host, row.lag]), [
    ['consumer-1', 'worker', '/10.10.1.11', '10'], ['consumer-2', 'worker', '/10.20.1.12', '20'],
  ])
  const summary = await describeKafkaGroupSummary(runtime, 'active')
  assert.equal(summary.totalLag, '120'); assert.equal(summary.topics[0].totalLag, '30'); assert.equal(summary.topicCount, 2)
  assert.equal(summary.topics[0].assignedPartitions, 2)
  const fresh = await describeKafkaGroupSummary(runtime, 'fresh')
  assert.equal(fresh.totalLag, null); assert.equal(fresh.uncommittedPartitions, 2)
})

test('range anomalies, missing commits and unreadable offsets never become healthy zero Lag', () => {
  const ends = [0, 1, 2, 3, 4].map(partition => ({ partition, low: '80', high: '100' }))
  const rows = groupTopicRows({ ends, committed: [
    { partition: 0, offset: '120' }, { partition: 1, offset: '10' }, { partition: 2, offset: '-1' },
    { partition: 3, offset: '100' }, { partition: 4, offset: '99', unreadable: true },
  ] })
  assert.deepEqual(rows.map(row => row.status), ['beyond-end', 'before-earliest', 'uncommitted', 'normal', 'unreadable'])
  assert.deepEqual(rows.map(row => row.lag), [null, null, null, '0', null])
  const summary = summarizePartitions(rows)
  assert.equal(summary.totalLag, null); assert.equal(summary.knownLag, '0'); assert.equal(summary.abnormalPartitions, 3)
  assert.equal(summarizePartitions(groupTopicRows({ ends: [{ partition: 0, low: '0', high: '9007199254740993' }], committed: [{ partition: 0, offset: '0' }] })).totalLag, '9007199254740993')
})

test('failed topic metrics produce an explicitly incomplete group summary', async () => {
  const runtime = fixture(), fetch = runtime.admin.fetchTopicOffsets
  runtime.admin.fetchTopicOffsets = topic => topic === 'pay' ? Promise.reject(new Error('ACL')) : fetch(topic)
  const result = await describeKafkaGroupSummary(runtime, 'active')
  assert.equal(result.totalLag, null); assert.equal(result.knownLag, '30'); assert.equal(result.complete, false)
})

test('any unknown partition Lag makes group-topic detail incomplete while retaining known Lag', async () => {
  for (const status of ['uncommitted', 'before-earliest', 'beyond-end', 'unreadable']) {
    const runtime = fixture()
    runtime.commits.active.orders = status === 'uncommitted' ? ['10', '-1']
      : status === 'before-earliest' ? ['10', '-1'] : status === 'beyond-end' ? ['10', '120'] : ['10', '80']
    if (status === 'unreadable') {
      const original = runtime.admin.fetchOffsets
      runtime.admin.fetchOffsets = input => input.groupId === 'active'
        ? original(input).then(rows => rows.map(row => row.topic === 'orders'
          ? { ...row, partitions: row.partitions.map((part, index) => index === 1 ? { ...part, errorCode: 2 } : part) } : row))
        : original(input)
    }
    const originalEnds = runtime.admin.fetchTopicOffsets
    runtime.admin.fetchTopicOffsets = topic => originalEnds(topic).then(rows => rows.map(row => row.partition === 1 && status === 'before-earliest'
      ? { ...row, low: '20' } : row))
    const detail = await describeKafkaGroupTopic(runtime, 'active', 'orders')
    assert.deepEqual(detail.partitions.map(row => row.lag), ['90', null], status)
    assert.equal(detail.complete, false, status)
    assert.equal(detail.cleanupWarning, undefined)
  }
})

test('partial Offset ACL does not hide known assignments, hosts or historical associations', async () => {
  const runtime = fixture(), original = runtime.admin.fetchOffsets
  runtime.admin.fetchOffsets = input => input.groupId === 'active' ? Promise.reject(new Error('Offset ACL')) : original(input)
  const reverse = await describeKafkaTopicGroups(runtime, 'orders')
  assert.equal(reverse.associations.find(item=>item.groupId==='active').assigned,true)
  assert.equal(reverse.associations.find(item=>item.groupId==='active').complete,false)
  const detail = await describeKafkaGroupTopic(runtime, 'active', 'orders')
  assert.equal(detail.complete,false)
  assert.ok(detail.partitions.every(row=>row.host && row.end==='100' && row.status==='unreadable' && row.lag===null))
  const summary = await describeKafkaGroupSummary(runtime, 'active')
  assert.equal(summary.totalLag,null); assert.equal(summary.topics.length,2)
  const describe = runtime.admin.describeGroups
  runtime.admin.describeGroups = ids => ids[0]==='old' ? Promise.reject(new Error('Describe ACL')) : describe(ids)
  const historical = await describeKafkaTopicGroups(runtime, 'orders')
  assert.equal(historical.associations.find(item=>item.groupId==='old').committed,true)
  assert.equal(historical.associations.find(item=>item.groupId==='old').complete,false)
})

test('targeted OffsetFetch failure falls back to full fetch and keeps committed offsets', async () => {
  const runtime = fixture(), original = runtime.admin.fetchOffsets
  const calls = []
  runtime.admin.fetchOffsets = input => {
    calls.push((input.topics || []).length)
    return (input.topics || []).length ? Promise.reject(new Error('unsupported topic filter')) : original(input)
  }
  const detail = await describeKafkaGroupTopic(runtime, 'active', 'orders')
  assert.deepEqual(calls, [1, 0], 'falls back once to the unfiltered offset fetch')
  assert.equal(detail.committedReadable, true)
  assert.equal(detail.endsReadable, true)
  assert.deepEqual(detail.partitions.map(row => [row.current, row.lag, row.status]), [['90', '10', 'normal'], ['80', '20', 'normal']])
})

test('group-topic keeps known committed offsets when partition ends cannot be read', async () => {
  const runtime = fixture()
  runtime.admin.fetchTopicOffsets = async () => { throw new Error('ACL denied') }
  const detail = await describeKafkaGroupTopic(runtime, 'active', 'orders')
  assert.equal(detail.committedReadable, true)
  assert.equal(detail.endsReadable, false)
  assert.deepEqual(detail.partitions.map(row => [row.current, row.end, row.lag, row.status, row.committedKnown, row.endKnown]), [
    ['90', null, null, 'unreadable', true, false], ['80', null, null, 'unreadable', true, false],
  ])
  assert.match(detail.warning || '', /末尾位置/)
  assert.equal(detail.complete, false)
})

test('topic-groups scan returns per-partition lag and consumer hosts without extra group-topic calls', async () => {
  const runtime = fixture()
  const result = await describeKafkaTopicGroups(runtime, 'orders')
  const active = result.associations.find(item => item.groupId === 'active')
  assert.equal(result.complete, true)
  assert.ok(active?.consumption, 'association carries its consumption summary')
  assert.equal(active.consumption.knownLag, '30')
  assert.deepEqual(result.partitionConsumption['0'], { lag: '60', hosts: ['/10.10.1.11'] })
  assert.deepEqual(result.partitionConsumption['1'], { lag: '70', hosts: ['/10.20.1.12'] })
})

test('topic-groups reports ends failure explicitly instead of a false ready empty result', async () => {
  const runtime = fixture()
  runtime.admin.fetchTopicOffsets = async () => { throw new Error('ACL denied') }
  const result = await describeKafkaTopicGroups(runtime, 'orders')
  assert.equal(result.complete, false)
  assert.match(result.warning || '', /末尾位置/)
  assert.equal(result.associations.find(item => item.groupId === 'active')?.consumption?.totalLag, null)
})

test('topic-groups retries a transient leader election error while reading partition end offsets', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const runtime = fixture()
  const ranges = runtime.admin.fetchTopicOffsets
  let calls = 0
  runtime.admin.fetchTopicOffsets = async topic => {
    calls += 1
    if (calls === 1) throw Object.assign(new Error('There is no leader for this topic-partition as we are in the middle of a leadership election'), {
      name: 'KafkaJSProtocolError', type: 'LEADER_NOT_AVAILABLE', code: 5, retriable: true,
    })
    return ranges(topic)
  }
  const pending = describeKafkaTopicGroups(runtime, 'orders')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls, 1)
  t.mock.timers.tick(100)
  const result = await pending
  assert.equal(calls, 2)
  assert.equal(result.complete, true)
  assert.equal(result.warning, undefined)
  assert.equal(result.associations.find(item => item.groupId === 'active')?.consumption?.knownLag, '30')
})

test('topic detail and list carry ISR health while list never queries consumption', async () => {
  const runtime = fixture()
  runtime.admin.listGroups = async () => { throw new Error('must not scan groups') }
  const detail = await describeKafkaTopic(runtime, 'orders')
  assert.deepEqual(detail.partitions[0].isr, [1]); assert.equal(detail.partitions[0].health, '副本未同步')
  const list = await describeKafkaCatalog(runtime, 'topics', {}, undefined)
  assert.equal(list.metadata.orders.health, '异常'); assert.equal(list.metadata.orders.replicationFactor, '2')
  runtime.admin.fetchTopicOffsets = async () => { throw new Error('ACL') }
  const partial = await describeKafkaTopic(runtime, 'orders')
  assert.equal(partial.complete, false); assert.equal(partial.partitions[0].health, '副本未同步'); assert.equal(partial.partitions[0].high, '')
  runtime.admin.fetchTopicOffsets = async () => { throw Object.assign(new Error('offline'), { name:'KafkaJSConnectionError' }) }
  await assert.rejects(describeKafkaTopic(runtime, 'orders'), /offline/)
})

test('Kafka catalog metadata preserves prototype-like Topic and Group names as own properties', async () => {
  const names = ['__proto__', 'constructor', 'toString', 'ordinary']
  for (const kind of ['topics', 'groups']) {
    const runtime = fixture()
    runtime.admin.listTopics = async () => names
    runtime.admin.listGroups = async () => ({ groups: names.map(groupId => ({ groupId })) })
    runtime.admin.describeGroups = async ids => ({ groups: ids.map(groupId => ({ groupId, state: 'Stable', members: [] })) })
    const result = await describeKafkaCatalog(runtime, kind, {})
    assert.deepEqual(Object.keys(result.metadata), names)
    assert.deepEqual(Object.hasOwn(result.metadata, '__proto__'), true)
    for (const name of names) {
      assert.equal(Object.hasOwn(result.metadata, name), true)
      assert.equal(typeof result.metadata[name], 'object')
    }
    assert.deepEqual(Object.entries(JSON.parse(JSON.stringify(result.metadata))), Object.entries(result.metadata))
  }
})

test('inspection cache isolates runtimes, honors refresh, expires and does not cache incomplete or failed results', async () => {
  const first = {}, second = {}; let calls = 0
  const action = async () => ({ complete: true, serial: ++calls })
  assert.equal((await cachedKafkaInspection(first, 'a', false, undefined, action)).serial, 1)
  assert.equal((await cachedKafkaInspection(first, 'a', false, undefined, action)).serial, 1)
  assert.equal((await cachedKafkaInspection(second, 'a', false, undefined, action)).serial, 2)
  assert.equal((await cachedKafkaInspection(first, 'a', true, undefined, action)).serial, 3)
  const now = Date.now; Date.now = () => now() + 16000
  try { assert.equal((await cachedKafkaInspection(first, 'a', false, undefined, action)).serial, 4) } finally { Date.now = now }
  const partial = async () => ({ complete: false, serial: ++calls })
  await cachedKafkaInspection(first, 'partial', false, undefined, partial)
  assert.equal((await cachedKafkaInspection(first, 'partial', false, undefined, partial)).serial, 6)
  await assert.rejects(cachedKafkaInspection(first, 'fail', false, undefined, async () => { throw new Error('ACL') }), /ACL/)
  assert.equal((await cachedKafkaInspection(first, 'fail', false, undefined, action)).serial, 7)
})

test('TOPIC_GROUPS command and Explorer preserve safe targets, cursors and refresh', async () => {
  const operation = { kind: 'topic-groups', topic: 'a/b:c', cursor: '100' }
  assert.deepEqual(parseKafkaCommand(formatKafkaCommand(operation)), operation)
  assert.throws(() => parseKafkaCommand('TOPIC_GROUPS "a" CURSOR -1'))
  const calls = [], transport = { async request(action, input) { calls.push([action, input]); return {} } }
  await kafkaExplorer.read(transport, { ref: `topic-groups:${encodeURIComponent(operation.topic)}`, cursor: '100', refresh: true })
  assert.deepEqual(calls[0], ['kafka-topic-groups', { topic: 'a/b:c', cursor: '100', refresh: true }])
  await kafkaExplorer.read(transport, { ref: 'group-summary:app', refresh: true })
  assert.deepEqual(calls[1], ['kafka-group', { groupId: 'app', summary: true, refresh: true }])
})

test('size truncation invalidates aggregate completeness and never leaves a definitive total', () => {
  const result = limitKafkaResult({ kind: 'group-summary', complete: true, totalLag: '0', topics: Array.from({length:100}, (_, i) => ({topic: `${i}${'x'.repeat(20000)}`})) })
  assert.equal(result.resultTruncated, true); assert.equal(result.complete, false); assert.equal(result.totalLag, null)
})

test('cache refuses truncated results and evicts by both entry count and total bytes', async () => {
  const runtime = {}, partialRuntime = {}; let calls = 0
  const oversized = async () => ({ kind: 'group-summary', complete: true, totalLag: '0', topics: Array.from({length:100}, (_, i) => ({topic:`${i}${'x'.repeat(20000)}`})) })
  const read = async () => { calls++; return oversized() }
  await cachedKafkaInspection(partialRuntime, 'large', false, undefined, read)
  await cachedKafkaInspection(partialRuntime, 'large', false, undefined, read)
  assert.equal(calls, 2)
  for (let i = 0; i < 101; i++) await cachedKafkaInspection(runtime, String(i), false, undefined, async () => ({complete:true, serial:i}))
  const evicted = await cachedKafkaInspection(runtime, '0', false, undefined, async () => ({complete:true, serial:'reloaded'}))
  assert.equal(evicted.serial, 'reloaded')
  const byteRuntime = {}
  for (let i = 0; i < 10; i++) await cachedKafkaInspection(byteRuntime, String(i), false, undefined, async () => ({complete:true, message:'x'.repeat(950000)}))
  const bytesEvicted = await cachedKafkaInspection(byteRuntime, '0', false, undefined, async () => ({complete:true, serial:'reloaded'}))
  assert.equal(bytesEvicted.serial, 'reloaded')
})
}

// ---- kafka-lagd-model.test.mjs ----
{
test('parseOffset keeps BigInt precision and rejects invalid values', () => {
  assert.equal(parseOffset('9007199254740993'), 9007199254740993n)
  assert.equal(parseOffset(' 0 '), 0n)
  for (const bad of ['', '-1', '01', '1.5', null, undefined]) assert.equal(parseOffset(bad), null)
})

test('lag window is ascending [current,end), history is descending [earliest,current)', () => {
  const current = 57n, earliest = 0n, end = 73n
  const first = lagdWindow('lag', current, earliest, end)
  assert.deepEqual(first, { fromOffset: '57', limit: 16, total: 16, remaining: 16 })
  assert.equal(lagdWindow('lag', current, earliest, end, 73n), null)
  assert.deepEqual(lagdWindow('lag', 57n, 0n, 100n), { fromOffset: '57', limit: LAGD_PAGE, total: 43, remaining: 43 })
  assert.deepEqual(lagdWindow('history', 57n, 0n, 73n), { fromOffset: '37', limit: 20, total: 57, remaining: 57 })
  const next = lagdWindow('history', 57n, 0n, 73n, 37n)
  assert.deepEqual(next, { fromOffset: '17', limit: 20, total: 57, remaining: 37 })
  assert.equal(lagdWindow('history', 57n, 0n, 73n, 0n), null)
  assert.equal(lagdWindow('lag', 5n, 0n, 5n), null)
})

test('zero lag and zero history produce null windows', () => {
  assert.equal(lagdWindow('lag', 10n, 0n, 10n), null)
  assert.equal(lagdWindow('history', 0n, 0n, 10n), null)
})

test('BigInt offsets beyond 2^53 survive window math and cursor advance', () => {
  const base = 9007199254740993n
  const win = lagdWindow('lag', base, 0n, base + 45n)
  assert.equal(win?.fromOffset, '9007199254740993')
  assert.equal(win?.limit, 20)
  assert.equal(lagdNextCursor('lag', base, [{ offset: '9007199254741012' }]), 9007199254741013n)
})

test('sortDedupe orders by tab direction and removes duplicate offsets', () => {
  const rows = [{ offset: '5' }, { offset: '2' }, { offset: '5' }, { offset: '9007199254740993' }]
  assert.deepEqual(lagdSortDedupe('lag', rows).map(r => r.offset), ['2', '5', '9007199254740993'])
  assert.deepEqual(lagdSortDedupe('history', rows).map(r => r.offset), ['9007199254740993', '5', '2'])
})

test('non-normal partition and invalid ranges yield null meta / non-normal status', () => {
  assert.equal(lagdStatusKind('normal'), 'normal')
  assert.equal(lagdStatusKind('Empty'), 'non-normal')
  assert.equal(lagdEmptyMeta({ partition: 1, current: '5', end: '9', earliest: '0', status: 'Offline' }), null)
  assert.equal(lagdEmptyMeta({ partition: 1, current: '9', end: '9', earliest: '0', status: 'normal' })?.hasLag, false)
  assert.equal(lagdEmptyMeta({ partition: 1, current: '9', end: '10', earliest: '0', status: 'normal' })?.hasHistory, true)
})

test('parsePeek accepts raw result and wrappers, rejects failed envelope', () => {
  const raw = lagdParsePeek({ messages: [{ offset: '1' }] })
  assert.deepEqual(raw.messages, [{ offset: '1' }])
  assert.equal(raw.complete, true)
  assert.equal(raw.reason, undefined)
  const wrapped = lagdParsePeek({ executionStatus: 'succeeded', payload: { kind: 'peek', messages: [{ offset: '2' }], complete: false, reason: 'limit' } })
  assert.equal(wrapped.messages[0].offset, '2')
  assert.equal(wrapped.complete, false)
  assert.equal(wrapped.reason, 'limit')
  assert.throws(() => lagdParsePeek({ executionStatus: 'failed', error: { message: 'Broker 断开' } }), /Broker 断开/)
  assert.throws(() => lagdParsePeek(null), /读取结果为空/)
})

test('bytes helpers and replay command skip truncated or null values', () => {
  assert.equal(kafkaBytesText({ kind: 'text', text: 'hello' }), 'hello')
  assert.equal(kafkaBytesText({ kind: 'binary', base64: 'AQID' }), 'base64:AQID')
  assert.equal(kafkaBytesSize({ kind: 'text', text: 'abc' }), 3)
  assert.equal(lagdReplayCommand('orders', 0, { offset: '7', value: { kind: 'text', text: '{}' } }), 'PRODUCE {"topic":"orders","value":"{}","replayFrom":{"topic":"orders","partition":0,"offset":"7"}}')
  assert.equal(lagdReplayCommand('orders', 0, { offset: '7', value: { kind: 'text', text: '{}', truncated: true } }), undefined)
  assert.equal(lagdReplayCommand('orders', 0, { offset: '7', value: { kind: 'null' } }), undefined)
})
}

// ---- kafka-metadata.test.mjs ----
{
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
}
