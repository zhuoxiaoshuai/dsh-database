import test from 'node:test'
import assert from 'node:assert/strict'
import { AI_RESOLVE_DEFAULT_SCHEMA, resolveAiExecutionTarget } from '../../../../src/host/ai-tools.ts'

test('MySQL execution target falls back to the connected database', () => {
  const connection = { dialect: 'mysql', database: 'app', settings: { username: 'root' } }
  assert.deepEqual(resolveAiExecutionTarget(connection, undefined), { schema: 'app', schemaSource: 'connection-default' })
  assert.deepEqual(resolveAiExecutionTarget(connection, '  biz  '), { schema: 'biz', schemaSource: 'explicit' })
  assert.deepEqual(resolveAiExecutionTarget(connection, ''), { schema: 'app', schemaSource: 'connection-default' })
})

test('Oracle execution target never falls back to the Service Name', () => {
  const connection = { dialect: 'oracle', database: 'ORCLPDB1', settings: { username: 'reader' } }
  assert.deepEqual(resolveAiExecutionTarget(connection, undefined), { schema: 'reader', schemaSource: 'connection-default' })
  assert.deepEqual(resolveAiExecutionTarget(connection, 'AUDSYS'), { schema: 'AUDSYS', schemaSource: 'explicit' })
  assert.notEqual(resolveAiExecutionTarget(connection, undefined).schema, connection.database)
})

test('OceanBase Oracle uses the configured database as the default schema', () => {
  const connection = { dialect: 'oceanbase-oracle', database: 'APP', settings: { username: 'reader' } }
  assert.deepEqual(resolveAiExecutionTarget(connection, undefined), { schema: 'APP', schemaSource: 'connection-default' })
})

test('an empty connection target still requires an explicit schema', () => {
  const mysql = { dialect: 'mysql', database: '', settings: { username: 'root' } }
  assert.deepEqual(resolveAiExecutionTarget(mysql, undefined), { schema: '', schemaSource: 'connection-default' })
  assert.deepEqual(resolveAiExecutionTarget({ dialect: 'oracle', database: 'ORCLPDB1' }, undefined), { schema: '', schemaSource: 'connection-default' })
})

test('the rollback switch restores the old explicit-only contract', () => {
  const connection = { dialect: 'mysql', database: 'app', settings: { username: 'root' } }
  assert.equal(AI_RESOLVE_DEFAULT_SCHEMA, true)
  assert.deepEqual(resolveAiExecutionTarget(connection, undefined, false), { schema: '', schemaSource: 'legacy-required' })
  assert.deepEqual(resolveAiExecutionTarget(connection, 'biz', false), { schema: 'biz', schemaSource: 'explicit' })
})
