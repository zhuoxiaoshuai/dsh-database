import test from 'node:test'
import assert from 'node:assert/strict'
import { createSessionManager } from '../../../src/host/session-manager.mjs'
import { connectionFailure } from '../../../src/host/connection-failure.mjs'
import { runDdlSteps } from '../../../src/host/maintenance.mjs'
import { kafkaTarget, authenticationRequired } from '../../../src/shared/connection-rules.mjs'
import { kafkaFingerprint } from '../../../src/host/data-sources/kafka/connection.mjs'
import { sameLogin } from '../../../src/host/connection-service-support.ts'
import { submitConnection } from '../../../src/client/workspace/connection/submit-connection.ts'
import { connectionFailureText, connectionTestSuccess, FAILURE_MAX, shortVersion, singleLineText, VERSION_MAX } from '../../../src/shared/connection-test-text.ts'

test('catalog transport failure ends the request once; recovery never replays business work', async () => {
  let created = 0, runs = 0, probes = 0
  const sessions = createSessionManager({ dialect: 'mysql',
    createCatalog: async () => ({ id: ++created }), destroy: async () => {},
    probe: async () => { probes++; return { identity: 'reader' } },
  })
  await sessions.ensureCatalog()
  await assert.rejects(sessions.withCatalog(async () => {
    runs++; throw Object.assign(new Error('lost'), { code: 'ECONNRESET' })
  }), /lost/)
  assert.equal(runs, 1)
  assert.equal(created, 1)
  await sessions.recoverCatalog()
  assert.equal(created, 2)
  await sessions.recoverCatalog()
  assert.equal(probes, 2, 'a healthy physical session must not be initialized again')
  await sessions.close()
})

test('OceanBase permission failures preserve the usable catalog session', async () => {
  let destroyed = 0
  const sessions = createSessionManager({ dialect: 'oceanbase-oracle',
    createCatalog: async () => ({}), probe: async () => ({ identity: 'reader' }),
    destroy: async () => { destroyed++ },
  })
  await sessions.ensureCatalog()
  await assert.rejects(sessions.withCatalog(async () => {
    throw Object.assign(new Error('ORA-01031: insufficient privileges'), { vendorCode: 1031, category: 'permission' })
  }))
  assert.equal(sessions.health, 'ready')
  assert.equal(destroyed, 0)
  await sessions.close()
})

test('ordinary errors mentioning connection are not evidence of network failure', () => {
  assert.equal(connectionFailure(new Error('Connection metadata object not found')), 'operation')
  assert.equal(connectionFailure(Object.assign(new Error('lost'), { code: 'ECONNRESET' })), 'network')
  assert.equal(connectionFailure({ sqlState: '08006' }), 'network')
})

test('DDL cancellation preserves an acknowledged step and never dispatches the next statement', async () => {
  const controller = new AbortController(), sent = []
  const result = await runDdlSteps({ signal: controller.signal, steps: [{ sql: 'DDL A', state: 'pending' }, { sql: 'DDL B', state: 'pending' }],
    execute: async sql => { sent.push(sql); controller.abort() }, read: async () => { throw new Error('cancelled read must not start') }, dependencies: async () => {} })
  assert.deepEqual(sent, ['DDL A'])
  assert.equal(result.status, 'partial')
  assert.equal(result.steps[0].state, 'success')
  assert.equal(result.steps[1].state, 'pending')
})

test('Kafka target normalization preserves Host fingerprints and credential boundaries', () => {
  const a = { dialect: 'kafka', brokers: ['B:09092', 'a:9092', 'b:9092'], tls: true, saslMechanism: 'plain', username: ' user ' }
  const b = { ...a, brokers: ['a:9092', 'b:9092'], username: 'user' }
  assert.deepEqual(kafkaTarget(a), kafkaTarget(b)); assert.equal(kafkaFingerprint(a), 'kafka\0a:9092\0b:9092\0true\0plain\0user\0')
  const saved = { ...b, caDigest: 'a'.repeat(64) }
  assert.equal(sameLogin(saved, b), true)
  assert.equal(sameLogin(saved, { ...b, tls: false }), false)
  assert.equal(sameLogin(saved, { ...b, username: 'other' }), false)
  assert.equal(sameLogin(saved, { ...b, caPem: '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----' }), false)
})

test('authentication requirements match all six source families', () => {
  for (const dialect of ['mysql', 'oracle', 'oceanbase-oracle']) assert.deepEqual(authenticationRequired({ dialect }), { username: true, password: true })
  for (const dialect of ['sqlite', 'redis', 'nacos', 'kafka']) assert.deepEqual(authenticationRequired({ dialect }), { username: false, password: false })
  assert.equal(authenticationRequired({ dialect: 'kafka', saslMechanism: 'plain' }).password, true)
})

test('unknown dialects are not forced to carry credentials', () => {
  assert.deepEqual(authenticationRequired({ dialect: 'not-a-dialect' }), { username: false, password: false })
})

test('legacy submission adapter preserves create, update and failures', async () => {
  const input = { dialect: 'mysql' }, calls = [], bridge = { connect: async body => { calls.push(body); return { id: 'new' } }, updateConnection: async (id, body) => ({ id, body }) }
  assert.equal((await submitConnection(bridge, input)).id, 'new'); assert.equal(calls[0], input)
  assert.deepEqual(await submitConnection(bridge, input, 'old'), { id: 'old', body: input })
  await assert.rejects(submitConnection({ connect: async () => { throw new Error('failed') } }, input), /failed/)
})

/** 各驱动真实回传形态（2026-12-12 抓取）：测试连接结果必须压成同一形状。 */
const drivers = [
  ['mysql', '8.0.36-0ubuntu0.22.04.1', '8.0.36'],
  ['mysql-tidb', '5.7.25-TiDB-v7.5.0', '7.5.0'],
  ['postgresql', 'PostgreSQL 16.2 on x86_64-pc-linux-gnu, compiled by gcc (GCC) 12.2.0, 64-bit', '16.2'],
  ['oracle', 'Oracle Database 19c Enterprise Edition Release 19.0.0.0.0 - Production', '19.0.0.0.0'],
  ['oceanbase-oracle', 'Oracle Database 19c Enterprise Edition Release 19.0.0.0.0 - Production', '19.0.0.0.0'],
  ['oceanbase-mysql', '5.7.25-OceanBase_CE-v4.2.1.4', '4.2.1.4'],
  ['sqlserver', 'Microsoft SQL Server 2022 (RTM-CU12) (KB5033663) - 16.0.4085.2 (X64)\r\n\tDec  4 2023 14:19:16\r\n\tCopyright (C) 2020 Microsoft Corporation\r\n\tStandard Edition (64-bit) on Linux', '16.0.4085.2'],
  ['sqlite', '3.45.1', '3.45.1'],
  ['redis', 'Redis 7.2.4', '7.2.4'],
  ['kafka', 'Kafka', 'Kafka'],
  ['nacos', '2.4.3 API', '2.4.3'],
]

test('every driver version collapses to a short numeric version', () => {
  for (const [name, raw, expected] of drivers) {
    assert.equal(shortVersion(raw), expected, `${name}: ${raw}`)
    assert.ok(shortVersion(raw).length <= VERSION_MAX, `${name}: 版本不超过 ${VERSION_MAX} 字符`)
  }
})

test('success line keeps the fixed three-part shape and never grows with driver text', () => {
  for (const [name, raw] of drivers) {
    const line = connectionTestSuccess(raw, 12)
    assert.equal(line, `连接成功 · ${shortVersion(raw)} · 12 ms`, name)
    assert.ok(line.length <= 40, `${name}: 成功文案 ≤ 40 字符（实际 ${line.length}）`)
    assert.equal(line.includes('\n'), false, `${name}: 不含换行`)
  }
  assert.equal(connectionTestSuccess('', 3), '连接成功 · 已连接 · 3 ms')
  assert.equal(connectionTestSuccess('8.0.36', Number.NaN), '连接成功 · 8.0.36 · 0 ms')
  assert.equal(connectionTestSuccess('8.0.36', -4), '连接成功 · 8.0.36 · 0 ms')
})

test('failure text keeps only the first line and clips long driver errors', () => {
  const sqlserver = new Error('Failed to connect to 10.0.0.8:1433 in 15000ms\r\nError: connect ECONNREFUSED 10.0.0.8:1433\r\n    at TCPConnectWrap.afterConnect')
  assert.equal(connectionFailureText(sqlserver), 'Failed to connect to 10.0.0.8:1433 in 15000ms')
  assert.equal(connectionFailureText('ORA-12541: TNS:no listener'), 'ORA-12541: TNS:no listener')
  assert.equal(connectionFailureText(new Error('')), '连接失败，请检查连接信息。')
  assert.equal(connectionFailureText(undefined), '连接失败，请检查连接信息。')
  const long = 'x'.repeat(FAILURE_MAX + 30)
  assert.equal(connectionFailureText(long).length, FAILURE_MAX + 1)
  assert.ok(connectionFailureText(long).endsWith('…'))
  assert.equal(connectionFailureText(long).includes('\n'), false)
})

test('status line helper shares the same clipping for tree labels', () => {
  assert.equal(singleLineText('  连接超时\n第二行  '), '连接超时')
  assert.equal(singleLineText('a'.repeat(10), 4), 'aaaa…')
})
