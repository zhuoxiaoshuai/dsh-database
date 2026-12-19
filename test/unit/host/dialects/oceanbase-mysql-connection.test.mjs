import test from 'node:test'
import assert from 'node:assert/strict'
import { obIdentity } from '../../../../src/host/data-sources/oceanbase-mysql/connection.mjs'
import { mysqlDialect } from '../../../../src/host/data-sources/mysql/driver.mjs'
import { oceanbaseMysqlDialect } from '../../../../src/host/data-sources/oceanbase-mysql/driver.mjs'
import { oceanbaseMysqlSource } from '../../../../src/shared/data-sources/oceanbase-mysql.ts'
import { connectionFingerprint, validateConnection } from '../../../../src/shared/connection-input.ts'
import { formatConnectionText, obMysqlText } from '../../../../src/shared/connection-text.ts'

const TENANT_ERROR = { message: '请输入有效的 OceanBase 租户名称。' }
const IDENTITY_ERROR = { message: '用户名和租户请分别填写。' }
const CLUSTER_ERROR = { message: '集群名格式不正确。' }

/** 一份通过共享校验的合法输入；用例只改自己关心的字段。 */
const validInput = () => ({
  name: 'OB MySQL 验收',
  dialect: 'oceanbase-mysql',
  host: 'dbhost',
  port: 2883,
  database: 'appdb',
  username: 'app',
  password: 's3cret',
  environment: 'sit',
  tenant: 't1',
  cluster: '',
})

test('should build user@tenant[#cluster] identity when tenant and cluster are given', () => {
  // Arrange & Act & Assert
  assert.equal(obIdentity({ username: 'app', tenant: 't1' }), 'app@t1')
  assert.equal(obIdentity({ username: 'app', tenant: 't1', cluster: 'obcluster' }), 'app@t1#obcluster')
  // 空集群名与缺省等价，不能渲染出尾随的 #。
  assert.equal(obIdentity({ username: 'app', tenant: 't1', cluster: '' }), 'app@t1')
})

test('should reject a missing or malformed tenant when building identity', () => {
  assert.throws(() => obIdentity({ username: 'app' }), TENANT_ERROR)
  assert.throws(() => obIdentity({ username: 'app', tenant: '' }), TENANT_ERROR)
  assert.throws(() => obIdentity({ username: 'app', tenant: 't 1' }), TENANT_ERROR)
  assert.throws(() => obIdentity({ username: 'app', tenant: 't'.repeat(129) }), TENANT_ERROR)
})

test('should demand a separate username when it carries @ or #', () => {
  assert.throws(() => obIdentity({ username: 'app@t1', tenant: 't1' }), IDENTITY_ERROR)
  assert.throws(() => obIdentity({ username: 'app#obcluster', tenant: 't1' }), IDENTITY_ERROR)
  assert.throws(() => obIdentity({ username: '', tenant: 't1' }), IDENTITY_ERROR)
})

test('should reject a cluster name with illegal characters', () => {
  assert.throws(() => obIdentity({ username: 'app', tenant: 't1', cluster: 'a b' }), CLUSTER_ERROR)
  assert.throws(() => obIdentity({ username: 'app', tenant: 't1', cluster: 'c1;drop' }), CLUSTER_ERROR)
  assert.doesNotThrow(() => obIdentity({ username: 'app', tenant: 't1', cluster: 'obcluster:2883' }))
})

test('should declare port 2881 and keep structure maintenance closed when the descriptor loads', () => {
  assert.equal(oceanbaseMysqlSource.defaultPort, 2881)
  assert.equal(oceanbaseMysqlSource.supportsStructureMaintenance, false)
})

test('should reject a connection input without tenant when validating', () => {
  const { tenant, ...withoutTenant } = validInput()
  // Arrange & Act & Assert
  assert.equal(tenant, 't1')
  assert.throws(() => validateConnection(withoutTenant), TENANT_ERROR)
  assert.throws(() => validateConnection({ ...validInput(), tenant: '' }), TENANT_ERROR)
})

test('should preserve dialect, tenant and cluster when the connection input is valid', () => {
  const input = validateConnection({ ...validInput(), cluster: 'obcluster' })
  assert.equal(input.dialect, 'oceanbase-mysql')
  assert.equal(input.tenant, 't1')
  assert.equal(input.cluster, 'obcluster')
  // 未填写集群时归一成空串，避免 undefined 进入指纹与命令行。
  assert.equal(validateConnection(validInput()).cluster, '')
})

test('should change the connection fingerprint when tenant or cluster changes', () => {
  const base = validInput()
  assert.equal(connectionFingerprint(base), connectionFingerprint(validInput()))
  assert.notEqual(connectionFingerprint(base), connectionFingerprint({ ...base, tenant: 't2' }))
  assert.notEqual(connectionFingerprint(base), connectionFingerprint({ ...base, cluster: 'obcluster' }))
  // 与身份无关的改名不得改变指纹。
  assert.equal(connectionFingerprint(base), connectionFingerprint({ ...base, name: '另一个名字' }))
})

test('should parse an obclient command into host, port and identity fields', () => {
  const parsed = obMysqlText.parse('obclient -h dbhost -P2883 -u app@tenant#cluster -p')
  assert.equal(parsed.dialect, 'oceanbase-mysql')
  assert.equal(parsed.fields.host, 'dbhost')
  assert.equal(parsed.fields.port, 2883)
  assert.equal(parsed.fields.username, 'app')
  assert.equal(parsed.fields.tenant, 'tenant')
  assert.equal(parsed.fields.cluster, 'cluster')
})

test('should commit through the promise wrapper for callback mysql connections', async () => {
  // Arrange：人工 SQL 的连接是回调式 mysql2 连接，commit() 返回 Query 而非 Promise；
  // 公共收尾直接 await 它会抛「.then() on result of query() that is not a promise」。
  let committed = 0
  const connection = { promise: () => ({ commit: async () => { committed++ } }) }
  // Act & Assert
  assert.equal(oceanbaseMysqlDialect.commit, mysqlDialect.commit, 'OceanBase MySQL 必须复用 MySQL 的提交实现')
  await oceanbaseMysqlDialect.commit(connection)
  assert.equal(committed, 1)
})

test('should format a command that parses back to the same target', () => {
  const settings = { dialect: 'oceanbase-mysql', host: 'dbhost', port: 2883, username: 'app', database: 'appdb', tenant: 't1', cluster: 'c1' }
  const text = formatConnectionText(settings)
  assert.equal(typeof text, 'string')
  assert.equal(text, 'obclient -h dbhost -P2883 -u app@t1#c1 -p -D appdb')

  const back = obMysqlText.parse(text).fields
  assert.equal(back.host, settings.host)
  assert.equal(back.port, settings.port)
  assert.equal(back.username, settings.username)
  assert.equal(back.tenant, settings.tenant)
  assert.equal(back.cluster, settings.cluster)
  assert.equal(back.database, settings.database)
})

test('should refuse to format a command when tenant is missing or TLS is on', () => {
  const settings = { dialect: 'oceanbase-mysql', host: 'dbhost', port: 2883, username: 'app', database: 'appdb', tenant: 't1', cluster: 'c1' }
  assert.equal(formatConnectionText({ ...settings, tenant: '' }), undefined)
  assert.equal(formatConnectionText({ ...settings, tls: true }), undefined)
})
