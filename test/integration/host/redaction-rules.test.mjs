import test from 'node:test'
import assert from 'node:assert/strict'
import { MAX_REDACTION_RULES, sanitizeRedactionRules } from '../../../src/shared/redaction.ts'
import { validateConnection } from '../../../src/shared/connection-input.ts'
import { normalizeLegacyStoredSettings } from '../../../src/host/data-sources/stored-config.ts'
import { SavedDatabaseConnections } from '../../../src/host/saved-connections.ts'
import { createRedactionRuleReader } from '../../../src/host/register.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
import { connectionInput } from '../../support/connection.mjs'
const input = connectionInput()
const validRule = { schema: ' app ', table: ' orders ', column: ' amount ', action: 'mask' }
const validStored = {
  schema: 'app',
  table: 'orders',
  column: 'amount',
  action: 'mask',
}

test('should treat missing or empty rules as no rules', () => {
  for (const value of [undefined, null, []]) {
    assert.deepEqual(sanitizeRedactionRules(value), { ok: true, rules: [] })
  }
  assert.equal('redactionRules' in validateConnection(input), false)
})

test('should trim rule fields and keep the declared action', () => {
  assert.deepEqual(sanitizeRedactionRules([validRule]), { ok: true, rules: [validStored] })
  assert.deepEqual(sanitizeRedactionRules([{ column: ' note ', action: 'allow' }]), {
    ok: true,
    rules: [{ column: 'note', action: 'allow' }],
  })
})

test('should reject invalid column', () => {
  for (const rule of [{ action: 'mask' }, { column: '', action: 'mask' }, { column: '   ', action: 'omit' }]) {
    const result = sanitizeRedactionRules([rule])
    assert.equal(result.ok, false)
    assert.match(result.error, /column|列/)
  }
})

test('should reject unknown action', () => {
  for (const action of ['deny', 'MASK', '', 1, undefined]) {
    const result = sanitizeRedactionRules([{ column: 'amount', action }])
    assert.equal(result.ok, false)
    assert.match(result.error, /action|动作/)
  }
})

test('should reject blank schema or table when provided', () => {
  for (const patch of [{ schema: '' }, { schema: '  ' }, { table: '' }, { table: '  ' }]) {
    const result = sanitizeRedactionRules([{ column: 'amount', action: 'mask', ...patch }])
    assert.equal(result.ok, false)
    assert.match(result.error, /schema|table|Schema|表/)
  }
})

test('should reject non-array and non-object rule entries', () => {
  assert.equal(sanitizeRedactionRules('mask').ok, false)
  assert.equal(sanitizeRedactionRules({ column: 'amount', action: 'mask' }).ok, false)
  assert.equal(sanitizeRedactionRules([null]).ok, false)
})

test('should reject more rules than the limit', () => {
  const rules = Array.from({ length: MAX_REDACTION_RULES + 1 }, () => ({ column: 'amount', action: 'mask' }))
  const result = sanitizeRedactionRules(rules)
  assert.equal(result.ok, false)
  assert.match(result.error, new RegExp(String(MAX_REDACTION_RULES)))
  assert.equal(sanitizeRedactionRules(rules.slice(0, MAX_REDACTION_RULES)).ok, true)
})

test('should reject invalid rules through the connection save validation', () => {
  assert.throws(
    () => validateConnection({ ...input, redactionRules: [{ column: '', action: 'mask' }] }),
    error => error instanceof Error && /column|列/.test(error.message),
  )
  assert.throws(
    () => validateConnection({ ...input, redactionRules: [{ column: 'amount', action: 'deny' }] }),
    error => error instanceof Error && /action|动作/.test(error.message),
  )
})

test('should keep valid rules through save validation and stored normalization', () => {
  const saved = validateConnection({ ...input, redactionRules: [validRule] })
  assert.deepEqual(saved.redactionRules, [validStored])
  const stored = normalizeLegacyStoredSettings({ ...input, password: '', redactionRules: [validStored] })
  assert.deepEqual(stored.redactionRules, [validStored])
  assert.equal(stored.password, undefined)
})

test('should degrade damaged stored rules without dropping the legacy record', () => {
  const stored = normalizeLegacyStoredSettings({
    ...input,
    password: '',
    redactionRules: [{ column: '', action: 'deny' }],
  })
  assert.equal(stored.redactionRules, undefined)
  assert.equal(stored.host, input.host)
  assert.equal(stored.database, input.database)
})

test('should persist and reload rules roundtrip', t => {
  const { directory, cleanup } = temporaryDirectory('redaction-rules-')
  t.after(cleanup)
  const settings = validateConnection({ ...input, redactionRules: [validRule] })
  new SavedDatabaseConnections(directory).save({ connections: [{ id: 'connection-1', settings }] })
  const reloaded = new SavedDatabaseConnections(directory).load()
  assert.deepEqual(reloaded.connections[0].settings.redactionRules, [validStored])
})

test('should keep old persisted records without rules readable', t => {
  const { directory, cleanup } = temporaryDirectory('redaction-rules-legacy-')
  t.after(cleanup)
  const settings = validateConnection(input)
  new SavedDatabaseConnections(directory).save({ connections: [{ id: 'connection-1', settings }] })
  const reloaded = new SavedDatabaseConnections(directory).load()
  assert.equal(reloaded.connections[0].settings.redactionRules, undefined)
  assert.equal(reloaded.connections[0].settings.host, input.host)
})

test('should reject invalid rules when the store writes directly', t => {
  const { directory, cleanup } = temporaryDirectory('redaction-rules-reject-')
  t.after(cleanup)
  assert.throws(
    () => new SavedDatabaseConnections(directory).save({
      connections: [{ id: 'connection-1', settings: { ...input, redactionRules: [{ column: '', action: 'mask' }] } }],
    }),
    error => error instanceof Error && /列名|column/.test(error.message),
  )
})

test('should apply kafka connection rules through its save validation', async () => {
  const { kafkaModule } = await import('../../../src/host/data-sources/kafka/module.ts')
  const kafkaInput = {
    name: 'kafka-fixture', dialect: 'kafka', brokers: ['broker.test:9092'], tls: false,
    saslMechanism: 'none', username: '', password: '', environment: 'sit',
    redactionRules: [{ column: ' value ', action: 'omit' }],
  }
  assert.deepEqual(kafkaModule.connection.validate(kafkaInput).redactionRules, [{ column: 'value', action: 'omit' }])
  assert.throws(
    () => kafkaModule.connection.validate({ ...kafkaInput, redactionRules: [{ column: '', action: 'omit' }] }),
    error => error instanceof Error && /column|列/.test(error.message),
  )
})

test('should read connection rules fresh on every call and scope them to their connection', () => {
  const connections = [
    { id: 'connection-1', settings: { redactionRules: [{ column: 'amount', action: 'mask' }] } },
    { id: 'connection-2' },
    { id: 'connection-3', settings: { redactionRules: [{ connectionId: 'other', column: 'note', action: 'omit' }] } },
  ]
  const read = createRedactionRuleReader({ list: () => connections })
  assert.deepEqual(read(), [
    { connectionId: 'connection-1', column: 'amount', action: 'mask' },
    { connectionId: 'other', column: 'note', action: 'omit' },
  ])

  // 保存后的变化在下一次读取时必须体现，且规则字段不被冻结。
  connections[0].settings.redactionRules = [{ table: 'orders', column: 'amount', action: 'allow' }]
  assert.deepEqual(read(), [
    { connectionId: 'connection-1', table: 'orders', column: 'amount', action: 'allow' },
    { connectionId: 'other', column: 'note', action: 'omit' },
  ])

  // 旧连接缺少 settings 或 rules 时不产生规则，行为与升级前一致。
  assert.deepEqual(createRedactionRuleReader({ list: () => [{ id: 'legacy' }] })(), [])
})
