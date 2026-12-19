import { test } from 'node:test'
import assert from 'node:assert/strict'
import { normalizeKafkaConfig, kafkaFingerprint, kafkaWorkerConfig } from '../../../src/host/data-sources/kafka/connection.mjs'
import { normalizeLegacyStoredSettings } from '../../../src/host/data-sources/stored-config.ts'
import { connectionInput } from '../../support/connection.mjs'
test('legacy SQL settings without locks or notes stay loadable with the old shape', () => {
  const input = connectionInput()
  const stored = normalizeLegacyStoredSettings({ ...input, password: '' })
  assert.equal(stored.host, input.host)
  assert.equal(stored.port, input.port)
  assert.equal(stored.database, input.database)
  assert.equal('tableLocks' in stored, false)
  assert.equal('tableNotes' in stored, false)
})

test('Kafka brokers are bounded, canonical and part of the identity', () => {
  const input = normalizeKafkaConfig({ brokers: ['B.example:9092', 'b.example:9092', '[::1]:9093'], saslMechanism: 'none' })
  assert.deepEqual(input.brokers, ['[::1]:9093', 'b.example:9092'])
  assert.equal(kafkaFingerprint({ ...input, brokers: [...input.brokers].reverse() }), kafkaFingerprint(input))
  assert.throws(() => normalizeKafkaConfig({ brokers: [] }), /Broker/)
  assert.throws(() => normalizeKafkaConfig({ brokers: ['a:0'] }), /Broker/)
  assert.throws(() => normalizeKafkaConfig({ brokers: ['a:9092'], saslMechanism: 'oauth' }), /认证机制/)
})

test('Kafka readOnly lock survives normalization only when explicitly enabled', () => {
  const base = { brokers: ['a:9092'], saslMechanism: 'none' }
  assert.equal('readOnly' in normalizeKafkaConfig(base), false)
  assert.equal(normalizeKafkaConfig({ ...base, readOnly: true }).readOnly, true)
})

test('Kafka PLAIN may omit TLS and credentials never enter fingerprint', () => {
  const plaintext = normalizeKafkaConfig({ brokers: ['a:9092'], saslMechanism: 'plain', username: 'u', password: 'secret' })
  assert.equal(plaintext.tls, false)
  const plainWorker = kafkaWorkerConfig(plaintext)
  assert.equal(plainWorker.sasl.mechanism, 'plain')
  assert.equal(plainWorker.ssl, undefined)
  const config = normalizeKafkaConfig({ brokers: ['a:9092'], tls: true, saslMechanism: 'plain', username: 'u', password: 'secret' })
  const changed = { ...config, password: 'different' }
  assert.equal(kafkaFingerprint(config), kafkaFingerprint(changed))
  const worker = kafkaWorkerConfig(config)
  assert.equal(worker.sasl.password, 'secret')
  assert.equal(worker.ssl.rejectUnauthorized, true)
  assert.equal(worker.allowAutoTopicCreation, false)
})
