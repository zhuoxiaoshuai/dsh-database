import test from 'node:test'
import assert from 'node:assert/strict'
import { mysqlDialect } from '../../../../src/host/data-sources/mysql/driver.mjs'
import { oracleDialect } from '../../../../src/host/data-sources/oracle/driver.mjs'
// 行为覆盖用例。

for (const [name, driver, db, code] of [
  ['mysql', mysqlDialect, { promise: () => ({ query: async () => { throw { code: 'ER_DUP_ENTRY' } } }) }, 'ER_DUP_ENTRY'],
  ['oracle', oracleDialect, { execute: async () => { throw { errorNum: 1 } } }, 'ORA-00001'],
]) test(`${name} actual write adapter retains definitive rejection classification`, async () => {
  await assert.rejects(driver.executeWrite(db, 'INSERT INTO records VALUES (1)'), error => error.effect === 'none' && error.databaseCode === code && error.category === 'database-rejection')
})
