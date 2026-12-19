/**
 * AI 导入边界：元数据目标、凭据字段与环境标签在导入登记前一律拒绝。
 *
 * 行为覆盖用例；行为断言保持不变。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { validateAiImportConnections } from '../../../src/host/ai-tools.ts'

test('rejects metadata targets, credential fields and environment labels before import', () => {
  const invalid = validateAiImportConnections([
    { name: 'bad', dialect: 'mysql', host: 'metadata.google.internal', port: 3306, database: 'app', username: 'reader' },
    { name: 'creds', dialect: 'mysql', host: 'db.test', port: 3306, database: 'app', username: 'reader', password: 'secret' },
    { name: 'labelled', dialect: 'mysql', host: 'db.test', port: 3306, database: 'app', username: 'reader', environment: 'sit' },
  ])
  assert.equal(invalid.ok, false)
  assert.equal(invalid.errors.length, 3)
  assert.equal(invalid.errors[0].field, 'host')
  assert.equal(invalid.errors[1].field, 'password')
  // 环境标签是写权限闸门，AI 导入不能自带标签；连接登记后固定 unset。
  assert.equal(invalid.errors[2].field, 'environment')
  const valid = validateAiImportConnections([{ name: 'ok', dialect: 'mysql', host: 'db.test', port: 3306, database: 'app', username: 'reader' }])
  assert.equal(valid.ok, true)
})
