import test from 'node:test'
import assert from 'node:assert/strict'
import { validateConnection, connectionFingerprint, ConnectionService } from '../../../src/host/connection-service.ts'
import { normalizeLegacyStoredSettings } from '../../../src/host/data-sources/stored-config.ts'
import { hostPortConnectionInput } from '../../../src/client/workspace/connection/connection-form-host-port-input.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
const input = { name: '', dialect: 'mysql', host: 'localhost', port: 3306, database: '', oracleMode: 'service', username: 'dev', password: ' p@ss ', environment: 'dev' }
test('MySQL database/name optional, password whitespace preserved, Oracle target required and descriptors rejected', () => {
  assert.equal(validateConnection(input).name, 'MySQL · localhost:3306')
  assert.equal(validateConnection(input).environment, 'sit')
  assert.equal(validateConnection(input).password, ' p@ss ')
  assert.equal(validateConnection({ ...input, host: '[::1]' }).host, '[::1]')
  for (const patch of [{ port: 0 }, { port: 1.5 }, { host: 'db)(INJECT=x)' }, { host: '[::1](INJECT)' }, { host: '[localhost]' }, { username: '' }, { dialect: 'oracle' }, { dialect: 'oracle', database: 'x)(SID=y)' }, { password: 'x'.repeat(4097) }]) assert.throws(() => validateConnection({ ...input, ...patch }))
  assert.equal(validateConnection({ ...input, dialect: 'oracle', database: 'ORCL', oracleMode: 'sid' }).oracleMode, 'sid')
})
test('readOnly lock is kept only when explicitly enabled, absent by default', () => {
  // 存量连接没有该字段：缺省必须保持不存在，序列化结果与升级前一致。
  assert.equal('readOnly' in validateConnection(input), false)
  assert.equal(validateConnection({ ...input, readOnly: true }).readOnly, true)
  assert.equal('readOnly' in validateConnection({ ...input, readOnly: 'yes' }), false)
})
test('connection form backfills readOnly when editing and defaults to off', () => {
  const editing = {
    id: 'c1', name: '只读库', dialect: 'mysql', environment: 'uat', version: '',
    settings: { name: '只读库', dialect: 'mysql', host: 'db.test', port: 3306, database: 'app', oracleMode: 'service', username: 'dev', environment: 'uat', readOnly: true },
    hasPassword: true,
  }
  assert.equal(hostPortConnectionInput('mysql', 3306, '', { passwordStorage: true, editing }).readOnly, true)
  assert.equal(hostPortConnectionInput('mysql', 3306, '', { passwordStorage: true, editing: { ...editing, settings: { ...editing.settings, readOnly: false } } }).readOnly, false)
  assert.equal('readOnly' in hostPortConnectionInput('mysql', 3306, '', { passwordStorage: true }), false)
})
test('new connections default to unset so AI stays read-only until SIT is picked', () => {
  // 默认落最保守档：与 UAT/PVT 同为 AI 只读，AI 写入必须由用户显式选 SIT。
  assert.equal(hostPortConnectionInput('mysql', 3306, '', { passwordStorage: true }).environment, 'unset')
  assert.equal(hostPortConnectionInput('postgresql', 5432, '', { passwordStorage: false }).environment, 'unset')
})
test('stored settings retain readOnly so the edit form can backfill it', () => {
  assert.equal(normalizeLegacyStoredSettings({ ...input, password: '', readOnly: true }).readOnly, true)
  assert.equal('readOnly' in normalizeLegacyStoredSettings({ ...input, password: '' }), false)
})
test('passwordOptional allows empty password; live validate still requires one', () => {
  const draft = validateConnection({ ...input, password: '' }, { passwordOptional: true })
  assert.equal(draft.password, '')
  assert.throws(() => validateConnection({ ...input, password: '' }), /请输入密码/)
})
test('connectionFingerprint ignores empty mysql database and lowercases host', () => {
  const base = { dialect: 'mysql', host: 'DB.test', port: 3306, database: '', username: 'reader' }
  assert.equal(connectionFingerprint(base), connectionFingerprint({ ...base, host: 'db.test' }))
  assert.notEqual(connectionFingerprint(base), connectionFingerprint({ ...base, database: 'app' }))
  assert.equal(
    connectionFingerprint({ dialect: 'oracle', host: 'db.test', port: 1521, database: 'ORCL', username: 'scott', oracleMode: 'service' }),
    connectionFingerprint({ dialect: 'oracle', host: 'db.test', port: 1521, database: 'ORCL', username: 'scott', oracleMode: 'service' }),
  )
  assert.notEqual(
    connectionFingerprint({ dialect: 'oracle', host: 'db.test', port: 1521, database: 'ORCL', username: 'scott', oracleMode: 'service' }),
    connectionFingerprint({ dialect: 'oracle', host: 'db.test', port: 1521, database: 'ORCL', username: 'scott', oracleMode: 'sid' }),
  )
})
test('workbench reads do not require a conversation and disposed services cannot start connections', async t => {
  const { directory, cleanup } = temporaryDirectory('connection-disposed-')
  t.after(cleanup)
  const service = new ConnectionService(owner => owner === 'a', directory)
  try {
    // 会话不再是工作台读写门禁。
    assert.deepEqual(service.list(), [])
    await service.dispose()
    await assert.rejects(service.open(input, false))
  } finally { await service.dispose() }
})
