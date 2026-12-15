import test from 'node:test'
import assert from 'node:assert/strict'
import { connectionFailureText, connectionTestSuccess, FAILURE_MAX, shortVersion, singleLineText, VERSION_MAX } from '../src/shared/connection-test-text.ts'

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
