import test from 'node:test'
import assert from 'node:assert/strict'
import { statement, tableStatsStatement } from '../../../../src/host/data-sources/sqlserver/catalog-statement.mjs'
import { sqlserverConfig, validateTarget } from '../../../../src/host/data-sources/sqlserver/connection.mjs'
import { sqlserverSource } from '../../../../src/shared/data-sources/sqlserver.ts'
import { connectionFingerprint, validateConnection } from '../../../../src/shared/connection-input.ts'

const base = {
  name: '', dialect: 'sqlserver', host: 'db.example.com', port: 1433, database: 'app',
  username: 'sa', password: 'secret', environment: 'sit', authentication: 'sql',
}

test('should list user schemas when reading the schema root', () => {
  const request = statement({ kind: 'schemas' })
  assert.match(request.sql, /sys\.schemas/)
  assert.match(request.sql, /NOT IN \('sys','INFORMATION_SCHEMA','guest'\)/)
  assert.deepEqual(request.params, [])
})

test('should read tables from sys.objects when a schema is selected', () => {
  const request = statement({ kind: 'tables', schema: 'sales' })
  assert.match(request.sql, /sys\.objects/)
  assert.match(request.sql, /o\.type IN \('U','V'\)/)
  assert.match(request.sql, /MS_Description/)
  assert.deepEqual(request.params, ['sales'])
})

test('should read columns and object metadata through OBJECT_ID parameters', () => {
  for (const kind of ['columns', 'table', 'browse']) {
    const request = statement({ kind, schema: 'sales', table: 'orders' })
    assert.match(request.sql, /sys\.columns/)
    assert.match(request.sql, /OBJECT_ID\(@p1 \+ '\.' \+ @p2\)/)
    assert.deepEqual(request.params, ['sales', 'orders'])
    // IDENTITY 是 T-SQL 保留字：裸别名会让整条语句报 Incorrect syntax near the keyword 'identity'。
    assert.doesNotMatch(request.sql, /AS identity\b/i, 'IDENTITY 别名必须加方括号')
    assert.match(request.sql, /AS \[identity\]/)
  }
})

test('should read indexes and constraints with the documented alias shape', () => {
  const indexes = statement({ kind: 'indexes', schema: 'sales', table: 'orders' })
  assert.match(indexes.sql, /sys\.indexes/)
  assert.match(indexes.sql, /INDEX_NAME/)
  assert.match(indexes.sql, /Non_unique/)
  const constraints = statement({ kind: 'constraints', schema: 'sales', table: 'orders' })
  assert.match(constraints.sql, /sys\.key_constraints/)
  assert.match(constraints.sql, /sys\.foreign_keys/)
  assert.match(constraints.sql, /sys\.check_constraints/)
})

test('should build statistics placeholders from the requested table list', () => {
  const request = tableStatsStatement({ schema: 'sales', tables: ['orders', 'items'] })
  assert.match(request.sql, /o\.name IN \(@p2,@p3\)/)
  assert.deepEqual(request.params, ['sales', 'orders', 'items'])
  assert.throws(() => tableStatsStatement({ schema: 'sales', tables: [] }), /缺少统计表名/)
})

test('should require a database when the SQL Server target is validated', () => {
  assert.throws(() => validateTarget(''), /必须指定数据库/)
  assert.throws(() => validateTarget('x'.repeat(129)), /数据库名称无效/)
  assert.doesNotThrow(() => validateTarget('app'))
})

test('should map SQL authentication and encryption switches into the mssql config', () => {
  const config = sqlserverConfig(base)
  assert.equal(config.authentication.type, 'default')
  assert.equal(config.user, 'sa')
  assert.equal(config.password, 'secret')
  assert.equal(config.options.encrypt, true)
  assert.equal(config.options.trustServerCertificate, true)
  assert.equal(config.port, 1433)

  const hardened = sqlserverConfig({ ...base, encrypt: false, trustServerCertificate: false, instanceName: 'SQLEXPRESS' })
  assert.equal(hardened.options.encrypt, false)
  assert.equal(hardened.options.trustServerCertificate, false)
  assert.equal(hardened.options.instanceName, 'SQLEXPRESS')
})

test('should map NTLM credentials into authentication options instead of top-level user', () => {
  const config = sqlserverConfig({ ...base, authentication: 'ntlm', domain: 'CORP' })
  assert.equal(config.authentication.type, 'ntlm')
  assert.equal(config.authentication.options.domain, 'CORP')
  assert.equal(config.authentication.options.userName, 'sa')
  assert.equal(config.authentication.options.password, 'secret')
  assert.equal(config.user, undefined)
})

test('should persist SQL Server extras and reject NTLM without a domain', () => {
  const input = validateConnection(base)
  assert.equal(input.authentication, 'sql')
  assert.equal(input.encrypt, true)
  assert.equal(input.trustServerCertificate, true)

  const ntlm = validateConnection({ ...base, authentication: 'ntlm', domain: 'CORP' })
  assert.equal(ntlm.authentication, 'ntlm')
  assert.equal(ntlm.domain, 'CORP')

  assert.throws(() => validateConnection({ ...base, authentication: 'ntlm' }), /NTLM 认证必须填写 domain/)
  assert.throws(() => validateConnection({ ...base, database: '' }), /必须指定数据库/)
})

test('should change the connection fingerprint when authentication or encryption changes', () => {
  const first = connectionFingerprint({ ...base, authentication: 'sql', encrypt: true })
  const otherAuth = connectionFingerprint({ ...base, authentication: 'ntlm', domain: 'CORP', encrypt: true })
  const otherEncryption = connectionFingerprint({ ...base, authentication: 'sql', encrypt: false })
  assert.notEqual(first, otherAuth)
  assert.notEqual(first, otherEncryption)
  assert.notEqual(otherAuth, otherEncryption)
  assert.equal(sqlserverSource.connection.requiresPassword, true)
})
