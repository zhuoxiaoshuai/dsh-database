import test from 'node:test'
import assert from 'node:assert/strict'
import { authorizeStatement, authorizeSelect } from '../src/host/query-policy.mjs'
import { parseRedisCommandArgs } from '../src/shared/redis-command.ts'
import { parseKafkaCommand } from '../src/shared/kafka-command.mjs'
import { formatKafkaShell } from '../src/shared/kafka-shell.mjs'
import { normalizeKafkaConfig } from '../src/host/data-sources/kafka/connection.mjs'
import { kafkaKnowledgePolicy } from '../src/host/data-sources/kafka/knowledge-policy.ts'
import { createKafkaPartitions, deleteKafkaTopic } from '../src/host/data-sources/kafka/driver.mjs'
import { getRedisDataSource } from '../src/host/data-sources/redis-registry.mjs'
import { appendManualRow, MANUAL_READ_MAX_BYTES } from '../src/host/data-sources/result-budget.mjs'

test('MySQL policy rejects MariaDB executable comments and server file reads', async () => {
  for (const sql of [
    "SELECT * FROM records /*M! INTO OUTFILE '/tmp/x' */",
    "SELECT LOAD_FILE('/etc/passwd') FROM dual",
  ]) {
    const result = await authorizeStatement('mysql', sql, 'app')
    assert.equal(result.kind, 'write', sql)
    if (!sql.includes("'LOAD_FILE")) await assert.rejects(authorizeSelect('mysql', sql, 'app'), /SELECT/)
  }
  assert.equal((await authorizeStatement('mysql', "SELECT 'LOAD_FILE(x)' FROM dual", 'app')).kind, 'select')
})

test('Redis command parser preserves UTF-8 text mixed with hexadecimal bytes', () => {
  const parsed = parseRedisCommandArgs(String.raw`SET k "中\x00"`)
  assert.deepEqual(parsed[2].bytes, true)
  assert.deepEqual([...Buffer.from(parsed[2].value, 'latin1')], [0xe4, 0xb8, 0xad, 0x00])
  assert.deepEqual(parseRedisCommandArgs(String.raw`SET k "\\x41"`)[2].bytes, false)
})

test('Kafka management writes are never classified as readonly experience', () => {
  for (const command of [
    'CREATE_PARTITIONS {"topic":"orders","partitions":12}',
    'DELETE_TOPIC {"topic":"orders"}',
    'CREATE_ACLS {"topic":"orders","principal":"User:app","operations":["read"]}',
  ]) assert.throws(() => kafkaKnowledgePolicy.analyze(command), /写操作/)
})

test('Kafka internal topics cannot be expanded', () => {
  assert.throws(() => parseKafkaCommand('CREATE_PARTITIONS {"topic":"__consumer_offsets","partitions":12}'), /内部 Topic/)
})

test('Kafka missing or unknown environment never silently becomes SIT', () => {
  for (const environment of [undefined, '', 'prod', 'production']) {
    assert.notEqual(normalizeKafkaConfig({ brokers: ['a:9092'], saslMechanism: 'none', environment }).environment, 'sit')
  }
  assert.equal(normalizeKafkaConfig({ brokers: ['a:9092'], saslMechanism: 'none', environment: 'SIT' }).environment, 'sit')
})

test('Kafka batch shell export treats message lines as data, never shell syntax', () => {
  const result = formatKafkaShell({ kind: 'produce-batch', topic: 'orders', messages: [
    { value: 'safe' }, { value: 'KAFKA_MESSAGES\nprintf INJECTED' },
  ] }, { brokers: ['a:9092'] })
  assert.doesNotMatch(result.script, /<<'KAFKA_MESSAGES'/)
  assert.match(result.script, /printf INJECTED/)
  assert.doesNotMatch(result.script, /^printf INJECTED$/m)
})

test('Kafka batch shell export does not invent keys for unkeyed messages', () => {
  const result = formatKafkaShell({ kind: 'produce-batch', topic: 'orders', messages: [
    { key: 'k', value: 'keyed' }, { value: 'unkeyed' },
  ] }, { brokers: ['a:9092'] })
  assert.match(result.script, /printf '%s\\t%s\\n' 'k' 'keyed'/)
  assert.match(result.script, /printf '%s\\n' 'unkeyed'/)
  assert.doesNotMatch(result.script, /printf '%s\\t%s\\n' '' 'unkeyed'/)
})

test('Kafka partition expansion verifies the requested count', async () => {
  let reads = 0
  const runtime = { admin: {
    async fetchTopicMetadata() { return { topics: [{ name: 'orders', partitions: Array(reads++ === 0 ? 2 : 2) }] } },
    async createPartitions() { return true },
  } }
  await assert.rejects(createKafkaPartitions(runtime, { topic: 'orders', partitions: 3 }), error => error.effect === 'unknown')
  reads = 0
  runtime.admin.fetchTopicMetadata = async () => ({ topics: [{ name: 'orders', partitions: Array(reads++ === 0 ? 2 : 3) }] })
  assert.equal((await createKafkaPartitions(runtime, { topic: 'orders', partitions: 3 })).acknowledged, true)
})

test('Kafka topic deletion does not turn metadata transport failures into success', async () => {
  let reads = 0
  const runtime = { admin: {
    async fetchTopicMetadata() { if (++reads > 1) throw new Error('network'); return { topics: [{ name: 'orders', partitions: [{}] }] } },
    async deleteTopics() {},
  } }
  await assert.rejects(deleteKafkaTopic(runtime, { topic: 'orders' }), error => error.effect === 'unknown')
})

test('manual result budget stops before retaining an oversized row', () => {
  const rows = []
  const next = appendManualRow(rows, 0, Infinity, ['x'.repeat(MANUAL_READ_MAX_BYTES)])
  assert.equal(next.truncated, true)
  assert.deepEqual(rows, [])
})

test('Redis structured renames and TTL updates use one atomic command', async () => {
  const driver = getRedisDataSource('redis').driver
  const calls = []
  const client = { async sendCommand(args) { calls.push(args); return 1 } }
  await driver.key(client, { key: 'k', operation: 'hset', field: 'new', value: 'v', previous: 'old', seconds: 60 })
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], 'EVAL')
  assert.match(calls[0][1], /HSET/)
  assert.match(calls[0][1], /HDEL/)
  assert.match(calls[0][1], /HEXPIRE/)
})
