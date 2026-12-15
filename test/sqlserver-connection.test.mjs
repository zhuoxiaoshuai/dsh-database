import test from 'node:test'
import assert from 'node:assert/strict'
import { sqlserverConfig, validateTarget } from '../src/host/data-sources/sqlserver/connection.mjs'
import { sqlserverSource } from '../src/shared/data-sources/sqlserver.ts'
import { connectionFingerprint, validateConnection } from '../src/shared/connection-input.ts'

const base = {
  name: '', dialect: 'sqlserver', host: 'db.example.com', port: 1433, database: 'app',
  username: 'sa', password: 'secret', environment: 'sit', authentication: 'sql',
}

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
