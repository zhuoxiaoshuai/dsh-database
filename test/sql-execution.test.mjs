import test from 'node:test'
import assert from 'node:assert/strict'
import { executeDml, executeSelect, executeSql } from '../src/host/query.mjs'

function fakeOracleSelectPool(total) {
  const values = Array.from({ length: total }, (_, index) => ['v' + index])
  const db = {
    execute: async () => {
      let offset = 0
      return {
        metaData: [{ name: 'V', dbTypeName: 'VARCHAR2' }],
        resultSet: {
          getRows: async count => { const page = values.slice(offset, offset + count); offset += page.length; return page },
          close: async () => {},
        },
      }
    },
  }
  return { acquire: async () => ({ connection: db, release: async () => {}, discard: async () => {} }) }
}

test('should cap the default query at 500 rows and truncate oversized limits when rows exceed the cap', async () => {
  const input = { sql: 'SELECT V FROM T', schema: 'HR' }
  const extras = { authorized: { kind: 'select', sql: input.sql }, pool: fakeOracleSelectPool(600) }
  const defaulted = await executeSelect(input, { dialect: 'oracle' }, undefined, extras)
  assert.equal(defaulted.rows.length, 500)
  assert.equal(defaulted.truncated, true)
  const oversized = await executeSelect({ ...input, limit: 1000 }, { dialect: 'oracle' }, undefined, extras)
  assert.equal(oversized.rows.length, 500)
  assert.equal(oversized.truncated, true)
  const small = await executeSelect({ ...input, limit: 7 }, { dialect: 'oracle' }, undefined, extras)
  assert.equal(small.rows.length, 7)
})

test('should refuse non-manual sql-page writes when the connection is read-only uat or pvt', async () => {
  for (const env of ['uat', 'pvt']) {
    await assert.rejects(
      executeDml({ sql: 'UPDATE t SET x = 1', schema: 'biz' }, { dialect: 'mysql', environment: env, identity: 'x' }, undefined),
      /只读/,
    )
  }
})

test('manual sql-page writes are allowed in sit/uat/pvt and fail fast without a real database', async () => {
  for (const env of ['sit', 'uat', 'pvt']) {
    await assert.rejects(
      executeSql({ sql: 'DELETE FROM t WHERE x = 1', schema: 'biz', lane: 'manual' }, { dialect: 'mysql', environment: env, host: '127.0.0.1', port: 1, username: 'u', password: 'p', identity: 'x' }, undefined),
      error => !/只读权限/.test(error.message),
    )
  }
})

test('should refuse sql-page writes when dialect is unknown', async () => {
  await assert.rejects(
    executeDml({ sql: 'UPDATE t SET x = 1', schema: 'biz' }, { dialect: 'mssql', environment: 'sit', identity: 'x' }, undefined),
    /方言/,
  )
})

test('should attempt connection for sit environment write and fail fast without a real database', async () => {
  await assert.rejects(
    executeDml({ sql: 'UPDATE t SET x = 1', schema: 'biz' }, { dialect: 'mysql', environment: 'sit', host: '127.0.0.1', port: 1, username: 'u', password: 'p', identity: 'x' }, undefined),
  )
})
