import { test } from 'node:test'
import assert from 'node:assert/strict'
import { formatKafkaShell, kafkaClientProperties, kafkaSecure, kafkaShellProfile, shellQuote } from '../../../../src/shared/kafka-shell.mjs'

const profile = { brokers: ['broker1.example:9092', 'broker2.example:9092'] }

test('shellQuote 对单引号做 POSIX 转义', () => {
  assert.equal(shellQuote('plain'), "'plain'")
  assert.equal(shellQuote("it's"), "'it'\\''s'")
})

test('PEEK 映射为 kafka-console-consumer.sh 的按分区有界读取', () => {
  const { script, notes } = formatKafkaShell({ kind: 'peek', topic: 'orders', partition: 3, from: 'offset', offset: '1024', limit: 20 }, profile)
  // 一条命令直出：Broker 内联，不再有 shebang / KAFKA_HOME / BOOTSTRAP 脚本骨架
  assert.match(script, /^kafka-console-consumer\.sh --bootstrap-server 'broker1\.example:9092,broker2\.example:9092'/)
  assert.doesNotMatch(script, /#!|KAFKA_HOME|BOOTSTRAP=|set -euo pipefail/)
  assert.match(script, /--partition 3/)
  assert.match(script, /--offset 1024/)
  assert.match(script, /--max-messages 20/)
  assert.ok(notes.some(note => note.includes('--timeout-ms')))
})

test('PEEK 的 LATEST / BEGINNING 分别映射 offset 关键字', () => {
  assert.match(formatKafkaShell({ kind: 'peek', topic: 't', partition: 0, from: 'latest', limit: 5 }, profile).script, /--offset latest/)
  assert.match(formatKafkaShell({ kind: 'peek', topic: 't', partition: 0, from: 'beginning', limit: 5 }, profile).script, /--offset earliest/)
})

test('读命令映射到对应官方工具', () => {
  assert.match(formatKafkaShell({ kind: 'describe', topic: 'orders' }, profile).script, /kafka-topics\.sh.*--describe --topic 'orders'/)
  assert.match(formatKafkaShell({ kind: 'topics' }, profile).script, /--list/)
  assert.match(formatKafkaShell({ kind: 'topics', search: 'ord' }, profile).script, /\| grep -F 'ord'/)
  assert.match(formatKafkaShell({ kind: 'topic-config', topic: 'orders' }, profile).script, /kafka-configs\.sh.*--entity-type topics --entity-name 'orders'/)
  assert.match(formatKafkaShell({ kind: 'groups' }, profile).script, /kafka-consumer-groups\.sh.*--list/)
  assert.match(formatKafkaShell({ kind: 'group', groupId: 'billing' }, profile).script, /--members --verbose/)
  assert.match(formatKafkaShell({ kind: 'group-topic', groupId: 'billing', topic: 'orders' }, profile).script, /\$2==topic/)
  assert.match(formatKafkaShell({ kind: 'time-offsets', topic: 'orders', timestamp: 1760000000000 }, profile).script, /kafka-get-offsets\.sh/)
})

test('创建类命令映射到 kafka-topics.sh / kafka-acls.sh', () => {
  assert.match(formatKafkaShell({ kind: 'create-topic', topic: 'orders', partitions: 3, replicationFactor: 2, cleanupPolicy: 'compact' }, profile).script,
    /--create --topic 'orders' --partitions 3 --replication-factor 2 --config cleanup\.policy=compact/)
  assert.match(formatKafkaShell({ kind: 'create-partitions', topic: 'orders', partitions: 12 }, profile).script, /--alter --topic 'orders' --partitions 12/)
  assert.match(formatKafkaShell({ kind: 'delete-topic', topic: 'orders' }, profile).script, /--delete --topic 'orders'/)
  const acl = formatKafkaShell({ kind: 'create-acls', topic: 'orders', principal: 'User:app', operations: ['read', 'write'], permission: 'allow' }, profile)
  assert.match(acl.script, /kafka-acls\.sh.*--add --allow-principal 'User:app'/)
  assert.match(acl.script, /--operation Read --operation Write --topic 'orders'/)
  const deny = formatKafkaShell({ kind: 'create-acls', topic: 'orders', principal: 'User:bad', operations: ['read'], permission: 'deny', host: '10.0.0.9' }, profile)
  assert.match(deny.script, /--deny-principal 'User:bad' --deny-host '10\.0\.0\.9'/)
})

test('发布命令走 console-producer，并标注无法表达的能力', () => {
  const single = formatKafkaShell({ kind: 'produce', topic: 'orders', value: 'hello' }, profile)
  assert.match(single.script, /printf '%s' 'hello' \| .*kafka-console-producer\.sh/)
  const withKey = formatKafkaShell({ kind: 'produce', topic: 'orders', key: 'k1', value: 'v1' }, profile)
  assert.match(withKey.script, /--property parse\.key=true/)
  const banned = formatKafkaShell({ kind: 'produce', topic: 'orders', value: 'x', partition: 2, headers: { a: 'b' } }, profile)
  assert.ok(banned.notes.some(note => note.includes('Headers')))
  assert.ok(banned.notes.some(note => note.includes('分区')))
  const binary = formatKafkaShell({ kind: 'produce', topic: 'orders', value: { base64: 'AA==' } }, profile)
  assert.ok(binary.notes.some(note => note.includes('二进制')))
})

test('二进制生产消息标记 unsupported 且不生成命令体', () => {
  const binary = { base64: 'AA==' }
  const cases = [
    { kind: 'produce', topic: 'orders', key: binary, value: 'value' },
    { kind: 'produce', topic: 'orders', key: 'key', value: binary },
    { kind: 'produce-batch', topic: 'orders', messages: [{ value: 'safe' }, { value: binary }] },
    { kind: 'produce', topic: 'orders', value: binary, headers: { trace: 'abc' }, partition: 2 },
    { kind: 'produce-batch', topic: 'orders', messages: [
      { key: 'safe', value: 'safe' },
      { key: binary, value: 'safe', headers: { trace: 'abc' }, partition: 3 },
    ] },
  ]
  for (const operation of cases) {
    const result = formatKafkaShell(operation, profile)
    assert.ok(result.unsupported, JSON.stringify(operation))
    assert.equal(result.script, `# ${result.unsupported}\n`)
    assert.doesNotMatch(result.script, /kafka-console-producer|printf|\[object Object\]/)
  }
})

test('批次发布使用安全的 printf 数据管道，Tombstone 与 SCAN 明确标注无等价命令', () => {
  const batch = formatKafkaShell({ kind: 'produce-batch', topic: 'orders', messages: [{ value: 'a' }, { value: 'b' }] }, profile)
  assert.doesNotMatch(batch.script, /<<'KAFKA_MESSAGES'/)
  assert.match(batch.script, /printf '%s\\n' 'a'/)
  assert.match(batch.script, /printf '%s\\n' 'b'/)
  const tombstone = formatKafkaShell({ kind: 'tombstone', topic: 'orders', key: 'k' }, profile)
  assert.ok(tombstone.unsupported)
  assert.match(tombstone.script, /^# TOMBSTONE/m)
  const scan = formatKafkaShell({ kind: 'scan', topic: 'orders', partitions: [0], timestamp: 1 }, profile)
  assert.ok(scan.unsupported)
})

test('位点重置逐分区生成 --reset-offsets，并提示先 dry-run', () => {
  const result = formatKafkaShell({ kind: 'set-group-offsets', groupId: 'billing', topic: 'orders', expected: { 0: '1', 1: '2' }, offsets: { 0: '10', 1: '20' } }, profile)
  assert.match(result.script, /--partitions 0 --reset-offsets --to-offset 10 --execute/)
  assert.match(result.script, /--partitions 1 --reset-offsets --to-offset 20 --execute/)
  assert.ok(result.notes.some(note => note.includes('--dry-run')))
  const byTime = formatKafkaShell({ kind: 'set-group-offsets', groupId: 'billing', topic: 'orders', expected: { 0: '1' }, timestamp: 1760000000000, partitions: [0] }, profile)
  assert.match(byTime.script, /--to-datetime \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/)
})

test('TLS / SASL 连接会加 --command-config 并给出 client.properties 模板', () => {
  const secure = { brokers: ['b:9093'], tls: true, saslMechanism: 'scram-sha-512', username: 'app' }
  assert.equal(kafkaSecure(secure), true)
  const { script, notes } = formatKafkaShell({ kind: 'describe', topic: 'orders' }, secure)
  assert.match(script, /--command-config client\.properties/)
  assert.ok(notes.length > 0)
  const properties = kafkaClientProperties(secure)
  assert.match(properties, /security\.protocol=SASL_SSL/)
  assert.match(properties, /sasl\.mechanism=SCRAM-SHA-512/)
  assert.match(properties, /password="PASSWORD"/)
  assert.match(properties, /ssl\.truststore\.location=/)
  assert.equal(kafkaClientProperties(profile), '')
})

test('单条命令直接输出、不带脚本骨架，缺少 Broker 或未知命令给出明确结果', () => {
  const one = formatKafkaShell({ kind: 'describe', topic: 'a' }, profile)
  assert.match(one.script, /^kafka-topics\.sh /)
  assert.doesNotMatch(one.script, /#!|KAFKA_HOME=|BOOTSTRAP=|set -euo pipefail/)
  assert.match(formatKafkaShell({ kind: 'describe', topic: 'b' }, profile).script, /--topic 'b'/)
  assert.throws(() => formatKafkaShell({ kind: 'describe', topic: 'a' }, { brokers: [] }), /Broker/)
  assert.ok(formatKafkaShell({ kind: 'unknown-kind' }, profile).unsupported)
})

test('kafkaShellProfile 从连接设置里只取非敏感字段', () => {
  const result = kafkaShellProfile({ brokers: ['a:9092', 2], tls: true, saslMechanism: 'plain', username: 'u', password: 'secret' })
  assert.deepEqual(result, { brokers: ['a:9092'], tls: true, saslMechanism: 'plain', username: 'u' })
  assert.equal(JSON.stringify(result).includes('secret'), false)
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
