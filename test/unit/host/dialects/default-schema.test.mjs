import test from 'node:test'
import assert from 'node:assert/strict'
import { connectionOwnsSchema, defaultExecutionSchema, pickDefaultSchema } from '../../../../src/shared/workbench.ts'

test('text execution default never uses the Oracle Service Name as a schema', () => {
  assert.equal(defaultExecutionSchema({ dialect: 'oracle', database: 'ORCLPDB1', settings: { username: 'system' } }), 'system')
  assert.equal(defaultExecutionSchema({ dialect: 'oracle', database: 'ORCLPDB1' }), '')
  assert.equal(defaultExecutionSchema({ dialect: 'mysql', database: 'app', settings: { username: 'root' } }), 'app')
  // OceanBase Oracle 的 database 就是默认 Schema，不能照搬 Oracle 的 Service Name 语义。
  assert.equal(defaultExecutionSchema({ dialect: 'oceanbase-oracle', database: 'APP', settings: { username: 'reader' } }), 'APP')
  assert.equal(defaultExecutionSchema({ dialect: 'redis', database: '0' }), '')
})

test('saved workbench schema wins when still listed', () => {
  assert.equal(pickDefaultSchema({
    dialect: 'oracle',
    schemas: ['SYS', 'HR', 'APP'],
    savedSchema: 'APP',
    username: 'hr',
  }), 'APP')
})

test('Oracle matches login username without depending on catalog order', () => {
  assert.equal(pickDefaultSchema({
    dialect: 'oracle',
    schemas: ['SYS', 'SYSTEM', 'HR', 'XDB'],
    username: 'hr',
  }), 'HR')
})

test('Oracle falls back to the first non-system schema', () => {
  assert.equal(pickDefaultSchema({
    dialect: 'oracle',
    schemas: ['SYS', 'SYSTEM', 'XDB', 'SALES'],
    username: 'nobody',
  }), 'SALES')
})

test('MySQL keeps the current database when it is listed', () => {
  assert.equal(pickDefaultSchema({
    dialect: 'mysql',
    schemas: ['information_schema', 'mysql', 'biz', 'app'],
    database: 'biz',
    username: 'root',
  }), 'biz')
})

test('MySQL ignores a saved schema that belongs to another connection', () => {
  assert.equal(pickDefaultSchema({
    dialect: 'mysql',
    schemas: ['information_schema', 'nl_cl_dev', 'nl_om_dev'],
    savedSchema: 'nl_risk',
    database: 'nl_cl_dev',
    username: 'npl_dev',
  }), 'nl_cl_dev')
})

test('Oracle ignores a saved schema that is not in the catalog list', () => {
  assert.equal(pickDefaultSchema({
    dialect: 'oracle',
    schemas: ['SYS', 'HR'],
    savedSchema: 'OTHER',
    username: 'hr',
  }), 'HR')
})


test('connectionOwnsSchema allows every schema in the known database list and rejects others', () => {
  const deb = { dialect: 'mysql', database: 'nl_cl_dev', databases: ['information_schema', 'nl_cl_dev', 'nl_om_dev'], settings: { username: 'npl_dev' } }
  assert.equal(connectionOwnsSchema(deb, 'nl_cl_dev'), true)
  assert.equal(connectionOwnsSchema(deb, 'nl_om_dev'), true)
  assert.equal(connectionOwnsSchema(deb, 'information_schema'), true)
  assert.equal(connectionOwnsSchema(deb, 'nl_risk'), false)
})

test('connectionOwnsSchema rejects a non-login Oracle schema when the list is known', () => {
  // Oracle 的 database 是 Service Name 而非 schema，归属只由登录账号同名 schema 和已读回的 schema 列表决定。
  const conn = { dialect: 'oracle', database: 'ORCL', databases: ['HR', 'APP'], settings: { username: 'HR' } }
  assert.equal(connectionOwnsSchema(conn, 'hr'), true)
  assert.equal(connectionOwnsSchema(conn, 'APP'), true)
  assert.equal(connectionOwnsSchema(conn, 'OTHER'), false)
})

test('connectionOwnsSchema treats an unread schema list as unknown instead of denying', () => {
  // 连接未指定默认库时握手只带回空列表，此时尚未读取库列表，不能据此判定“无权限”。
  assert.equal(connectionOwnsSchema({ dialect: 'mysql', database: '', databases: [] }, 'app'), true)
  assert.equal(connectionOwnsSchema({ dialect: 'oracle', database: '', databases: [], settings: { username: 'HR' } }, 'OTHER'), true)
  // 已确认库列表后，未列出的库仍然拒绝（见上一条用例）。
})

test('connectionOwnsSchema always allows the login database even if SHOW DATABASES omitted it', () => {
  assert.equal(connectionOwnsSchema({
    dialect: 'mysql',
    database: 'nl_cl_dev',
    databases: ['information_schema', 'nl_om_dev'],
  }, 'nl_cl_dev'), true)
})
