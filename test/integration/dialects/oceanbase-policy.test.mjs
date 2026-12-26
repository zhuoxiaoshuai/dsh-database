import test from 'node:test'
import assert from 'node:assert/strict'
import { input } from '../../../test/support/ob-workflow-fixture.mjs'
import { validateConnection, connectionFingerprint } from '../../../src/shared/connection-input.ts'
import { clientWorkspaceDescriptor, isSqlDataSourceId, legacyDataSourceId } from '../../../src/shared/data-sources/registry.ts'
import { authorizeStatement } from '../../../src/host/query-policy.mjs'
import { writeError, oceanbaseOracleDialect } from '../../../src/host/data-sources/oceanbase-oracle/driver.mjs'

test('write without an authoritative affected-row receipt remains unknown', async () => {
  for (const rowsAffected of [undefined, null, -1, '1', NaN]) {
    await assert.rejects(oceanbaseOracleDialect.executeWrite({ execute: async () => ({ rowsAffected }) }, 'UPDATE T SET N=1'), e => e.effect === 'unknown')
  }
  assert.equal(await oceanbaseOracleDialect.executeWrite({ execute: async () => ({ rowsAffected: 0 }) }, 'UPDATE T SET N=1'), 0)
})

test('OB identity/config roundtrip is distinct and executable fields cannot enter saved settings', () => {
  const original = validateConnection({ ...input(), javaPath: 'evil.exe', DSH_DATABASE_JAVA: 'evil.exe' })
  assert.equal(original.tenant, 'test'); assert.equal(original.javaPath, undefined); assert.equal(original.DSH_DATABASE_JAVA, undefined)
  assert.notEqual(connectionFingerprint(original), connectionFingerprint({ ...original, tenant: 'other' }))
  assert.equal(isSqlDataSourceId('oceanbase-oracle'), true)
  assert.equal(legacyDataSourceId('oceanbase-oracle'), 'oceanbase-oracle')
  assert.equal(clientWorkspaceDescriptor('oceanbase-oracle').supportsStructureMaintenance, false)
  assert.throws(() => validateConnection({ ...input(), tenant: 'bad#cluster' }), /租户/)
  assert.throws(() => validateConnection({ ...input(), username: 'APP@test' }), /分别/)
})

test('OB authorization rejects DDL, PL, MERGE, unsupported EXPLAIN and mixed batches before dispatch', async () => {
  for (const text of ['CREATE TABLE X(ID INT)', 'DROP TABLE X', 'TRUNCATE TABLE X', 'BEGIN NULL; END;', 'MERGE INTO X USING Y ON (X.ID=Y.ID) WHEN MATCHED THEN UPDATE SET X.N=Y.N', 'EXPLAIN UPDATE X SET N=1', 'SELECT 1 FROM DUAL; DROP TABLE X']) {
    await assert.rejects(authorizeStatement('oceanbase-oracle', text, 'APP'), /仅支持/)
  }
  assert.equal((await authorizeStatement('oceanbase-oracle', 'EXPLAIN SELECT * FROM OB_FIXTURE', 'APP')).kind, 'explain')
  assert.equal((await authorizeStatement('oceanbase-oracle', 'UPDATE OB_FIXTURE SET NAME=\'x\' WHERE ID=1', 'APP')).kind, 'write')
})

test('write error classification is conservative about cancellation and commit ambiguity', () => {
  assert.equal(writeError(Object.assign(new Error(), { code: 'OB_JDBC', sqlState: '23000', vendorCode: 1 })).effect, 'none')
  for (const state of ['08006', '57014', 'HY000']) assert.equal(writeError(Object.assign(new Error(), { code: 'OB_JDBC', sqlState: state })).effect, 'unknown')
})
