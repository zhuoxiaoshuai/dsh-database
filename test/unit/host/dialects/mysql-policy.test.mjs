import test from 'node:test'
import assert from 'node:assert/strict'
import { authorizeStatement, authorizeSelect } from '../../../../src/host/query-policy.mjs'
import { mysqlDialect } from '../../../../src/host/data-sources/mysql/driver.mjs'

test('MySQL policy rejects MariaDB executable comments and server file reads', async () => {
  for (const sql of [
    "SELECT * FROM records /*M! INTO OUTFILE '/tmp/x' */",
    "SELECT LOAD_FILE('/etc/passwd') FROM dual",
  ]) {
    const result = await authorizeStatement('mysql', sql, 'app')
    assert.equal(result.kind, 'write', sql)
    if (!sql.includes("'LOAD_FILE")) await assert.rejects(authorizeSelect('mysql', sql, 'app'), /SELECT/)
  }
  assert.equal((await authorizeStatement('mysql', "SELECT 'LOAD_FILE(x)' FROM dual", 'app')).kind, 'select')
})

test('MySQL write preparation bounds both row and metadata locks without losing driver deadlines', async () => {
  const queries = [], connection = { promise: () => ({ query: async value => { queries.push(value) } }) }
  await mysqlDialect.prepareWrite(connection, 'app')
  assert.ok(queries.every(value => typeof value.timeout === 'number' && value.timeout > 0))
  assert.match(queries.map(value => value.sql).join(';'), /innodb_lock_wait_timeout=10, SESSION lock_wait_timeout=10/)
})
