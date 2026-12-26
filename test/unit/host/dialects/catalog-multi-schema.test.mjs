import test from 'node:test'
import assert from 'node:assert/strict'
import { statement as mysqlStatement } from '../../../../src/host/data-sources/mysql/catalog-statement.mjs'
import { read as mysqlRead } from '../../../../src/host/data-sources/mysql/catalog.mjs'
import { statement as pgStatement } from '../../../../src/host/data-sources/postgresql/catalog-statement.mjs'
import { read as pgRead } from '../../../../src/host/data-sources/postgresql/catalog.mjs'
import { statement as sqlserverStatement } from '../../../../src/host/data-sources/sqlserver/catalog-statement.mjs'
import { read as sqlserverRead } from '../../../../src/host/data-sources/sqlserver/catalog.mjs'
import { statement as oracleStatement } from '../../../../src/host/data-sources/oracle/catalog-statement.mjs'
import { read as oracleRead } from '../../../../src/host/data-sources/oracle/catalog.mjs'
import { statement as obStatement } from '../../../../src/host/data-sources/oceanbase-oracle/catalog-statement.mjs'
import { read as obRead } from '../../../../src/host/data-sources/oceanbase-oracle/catalog.mjs'

const SEARCH = "N%_Q'7"

test('multi-schema statements bind the search text as a literal parameter and expand schema lists', () => {
  const schemas = ['app', 'report']
  const mysql = mysqlStatement({ kind: 'tables', schemas, search: SEARCH })
  assert.deepEqual(mysql.params, [...schemas, SEARCH])
  assert.equal(mysql.sql.includes(SEARCH), false)
  assert.match(mysql.sql, /TABLE_SCHEMA IN \(\?,\?\)/)
  assert.match(mysql.sql, /ORDER BY TABLE_SCHEMA,TABLE_NAME LIMIT 101 OFFSET 0$/)
  const pg = pgStatement({ kind: 'tables', schemas, search: SEARCH })
  assert.deepEqual(pg.params, [schemas, SEARCH])
  assert.equal(pg.sql.includes(SEARCH), false)
  assert.match(pg.sql, /ANY\(\$1::text\[\]\)/)
  assert.match(pg.sql, /ORDER BY n\.nspname, c\.relname LIMIT 101 OFFSET 0$/)
  const sqlserver = sqlserverStatement({ kind: 'tables', schemas, search: SEARCH })
  assert.deepEqual(sqlserver.params, [SEARCH, ...schemas])
  assert.equal(sqlserver.sql.includes(SEARCH), false)
  assert.match(sqlserver.sql, /@p1/)
  assert.match(sqlserver.sql, /IN \(@p2,@p3\)/)
  assert.match(sqlserver.sql, /ORDER BY s\.name, o\.name OFFSET 0 ROWS FETCH NEXT 101 ROWS ONLY$/)
  const oracle = oracleStatement({ kind: 'tables', schemas, search: SEARCH })
  assert.deepEqual(oracle.params, [...schemas, SEARCH])
  assert.equal(oracle.sql.includes(SEARCH), false)
  assert.match(oracle.sql, /owner IN \(:1,:2\)/)
  const ob = obStatement({ kind: 'tables', schemas, search: SEARCH })
  assert.deepEqual(ob.params, [...schemas, SEARCH])
  assert.equal(ob.sql.includes(SEARCH), false)
  assert.match(ob.sql, /owner IN \(:1,:2\)/)

  const nextPage = { kind: 'tables', schemas, search: SEARCH, offset: 150 }
  assert.match(mysqlStatement(nextPage).sql, /LIMIT 101 OFFSET 150$/)
  assert.match(pgStatement(nextPage).sql, /LIMIT 101 OFFSET 150$/)
  assert.match(sqlserverStatement(nextPage).sql, /OFFSET 150 ROWS FETCH NEXT 101 ROWS ONLY$/)
})

test('MySQL multi-schema read uses database pagination and returns 100 rows with more flag', async () => {
  const calls = []
  const page = Array.from({ length: 101 }, (_, index) => ({
    schema: 'app', name: `orders_${String(index).padStart(3, '0')}`, kind: 'BASE TABLE', comment: '',
  }))
  const connection = {
    execute: async (request, params) => {
      calls.push({ request, params })
      return [page, []]
    },
  }
  const first = await mysqlRead(connection, { kind: 'tables', schemas: ['app', 'report'], search: 'orders' })
  assert.deepEqual(calls[0].params, ['app', 'report', 'orders'])
  assert.match(calls[0].request.sql, /LIMIT 101 OFFSET 0$/)
  assert.equal(first.items.length, 100)
  assert.equal(first.more, true)

  const second = await mysqlRead(connection, { kind: 'tables', schemas: ['app', 'report'], search: 'orders', offset: 100 })
  assert.deepEqual(calls[1].params, ['app', 'report', 'orders'])
  assert.match(calls[1].request.sql, /LIMIT 101 OFFSET 100$/)
  assert.equal(second.items.length, 100)
  assert.equal(second.more, true)
})

test('MySQL multi-schema read flags unsupported batch but propagates permission failures', async () => {
  const unsupported = await mysqlRead({
    execute: async () => { throw Object.assign(new Error('parse error'), { errno: 1064, code: 'ER_PARSE_ERROR' }) },
  }, { kind: 'tables', schemas: ['app'], search: 'orders' })
  assert.equal(unsupported.batchUnsupported, true)
  await assert.rejects(mysqlRead({
    execute: async () => { throw Object.assign(new Error('SELECT command denied'), { errno: 1142, code: 'ER_TABLEACCESS_DENIED_ERROR' }) },
  }, { kind: 'tables', schemas: ['app'], search: 'orders' }))
})

test('PostgreSQL multi-schema read maps rows and classifies unsupported/permission errors', async () => {
  const seen = []
  const connection = {
    query: async config => {
      seen.push(config)
      return { rows: [{ schema: 'app', name: 'orders', kind: 'BASE TABLE', comment: '' }] }
    },
  }
  const result = await pgRead(connection, { kind: 'tables', schemas: ['app', 'report'], search: 'orders' })
  assert.deepEqual(seen[0].values, [['app', 'report'], 'orders'])
  assert.match(seen[0].text, /LIMIT 101 OFFSET 0$/)
  assert.deepEqual(result.items.map(item => `${item.schema}.${item.name}`), ['app.orders'])
  const page = Array.from({ length: 101 }, (_, index) => ({
    schema: 'app', name: `orders_${String(index).padStart(3, '0')}`, kind: 'BASE TABLE', comment: '',
  }))
  const pageConnection = {
    query: async config => {
      seen.push(config)
      return { rows: page }
    },
  }
  const first = await pgRead(pageConnection, { kind: 'tables', schemas: ['app', 'report'], search: 'orders' })
  assert.equal(first.items.length, 100)
  assert.equal(first.more, true)
  assert.match(seen.at(-1).text, /LIMIT 101 OFFSET 0$/)
  const second = await pgRead(pageConnection, { kind: 'tables', schemas: ['app', 'report'], search: 'orders', offset: 100 })
  assert.deepEqual(seen.at(-1).values, [['app', 'report'], 'orders'])
  assert.match(seen.at(-1).text, /LIMIT 101 OFFSET 100$/)
  assert.equal(second.items.length, 100)
  assert.equal(second.more, true)
  const unsupported = await pgRead({
    query: async () => { throw Object.assign(new Error('syntax error'), { code: '42601' }) },
  }, { kind: 'tables', schemas: ['app'], search: 'orders' })
  assert.equal(unsupported.batchUnsupported, true)
  await assert.rejects(pgRead({
    query: async () => { throw Object.assign(new Error('permission denied'), { code: '42501' }) },
  }, { kind: 'tables', schemas: ['app'], search: 'orders' }))
})

test('SQL Server multi-schema read maps rows and classifies unsupported/permission errors', async () => {
  const seen = []
  const connection = {
    request: () => ({
      inputs: [],
      input(name, value) { this.inputs.push([name, value]) },
      timeout: 0,
      async query(text) {
        seen.push({ text, inputs: this.inputs })
        if (text === 'FAIL_UNSUPPORTED') return { recordset: [] }
        return { recordset: [{ schema: 'app', name: 'orders', kind: 'TABLE', comment: '' }] }
      },
    }),
  }
  const result = await sqlserverRead(connection, { kind: 'tables', schemas: ['app', 'report'], search: 'orders' })
  assert.deepEqual(seen[0].inputs, [['p1', 'orders'], ['p2', 'app'], ['p3', 'report']])
  assert.match(seen[0].text, /OFFSET 0 ROWS FETCH NEXT 101 ROWS ONLY$/)
  assert.deepEqual(result.items.map(item => `${item.schema}.${item.name}`), ['app.orders'])
  const page = Array.from({ length: 101 }, (_, index) => ({
    schema: 'app', name: `orders_${String(index).padStart(3, '0')}`, kind: 'TABLE', comment: '',
  }))
  const pageConnection = {
    request: () => ({
      inputs: [],
      input(name, value) { this.inputs.push([name, value]) },
      timeout: 0,
      async query(text) {
        seen.push({ text, inputs: this.inputs })
        return { recordset: page }
      },
    }),
  }
  const first = await sqlserverRead(pageConnection, { kind: 'tables', schemas: ['app', 'report'], search: 'orders' })
  assert.equal(first.items.length, 100)
  assert.equal(first.more, true)
  assert.match(seen.at(-1).text, /OFFSET 0 ROWS FETCH NEXT 101 ROWS ONLY$/)
  const second = await sqlserverRead(pageConnection, { kind: 'tables', schemas: ['app', 'report'], search: 'orders', offset: 100 })
  assert.deepEqual(seen.at(-1).inputs, [['p1', 'orders'], ['p2', 'app'], ['p3', 'report']])
  assert.match(seen.at(-1).text, /OFFSET 100 ROWS FETCH NEXT 101 ROWS ONLY$/)
  assert.equal(second.items.length, 100)
  assert.equal(second.more, true)

  const failing = (number) => ({
    request: () => ({ input() {}, timeout: 0, async query() { throw Object.assign(new Error('fixture'), { number }) } }),
  })
  const unsupported = await sqlserverRead(failing(102), { kind: 'tables', schemas: ['app'], search: 'orders' })
  assert.equal(unsupported.batchUnsupported, true)
  await assert.rejects(sqlserverRead(failing(229), { kind: 'tables', schemas: ['app'], search: 'orders' }))
})

test('Oracle multi-schema read maps rows and classifies unsupported/permission errors', async () => {
  const seen = []
  const connection = {
    callTimeout: 0,
    async execute(sql, params) {
      seen.push({ sql, params })
      return { rows: [{ SCHEMA: 'APP', NAME: 'ORDERS', KIND: 'TABLE', COMMENT: 'orders' }] }
    },
  }
  const result = await oracleRead(connection, { kind: 'tables', schemas: ['APP', 'REPORT'], search: 'orders' })
  assert.deepEqual(seen[0].params, ['APP', 'REPORT', 'orders'])
  assert.match(seen[0].sql, /OFFSET 0 ROWS FETCH NEXT 101 ROWS ONLY/)
  assert.equal(result.items[0].schema, 'APP')
  assert.equal(result.items[0].name, 'ORDERS')

  const failing = code => ({
    callTimeout: 0,
    async execute() { throw Object.assign(new Error(code), { code }) },
  })
  const unsupported = await oracleRead(failing('ORA-00904'), { kind: 'tables', schemas: ['APP'], search: 'orders' })
  assert.equal(unsupported.batchUnsupported, true)
  await assert.rejects(oracleRead(failing('ORA-01031'), { kind: 'tables', schemas: ['APP'], search: 'orders' }))
})

test('OceanBase Oracle multi-schema read maps rows and falls back without comments on dictionary error', async () => {
  const seen = []
  let call = 0
  const metaData = ['SCHEMA', 'NAME', 'KIND', 'COMMENT'].map(name => ({ name }))
  const db = {
    callTimeout: 0,
    async execute(sql, params) {
      seen.push({ sql, params })
      call += 1
      if (call === 1) throw Object.assign(new Error('ORA-00904: invalid identifier'), { vendorCode: 904 })
      return { rows: [['APP', 'ORDERS', 'TABLE', 'orders']], metaData }
    },
  }
  const result = await obRead(db, { kind: 'tables', schemas: ['APP'], search: 'orders' })
  assert.equal(seen.length, 2)
  assert.match(seen[0].sql, /all_tab_comments/)
  assert.equal(seen[1].sql.includes('all_tab_comments'), false)
  assert.equal(result.items[0].schema, 'APP')
  assert.equal(result.items[0].name, 'ORDERS')
  assert.match(result.source, /无注释回退/)

  const deniedDb = {
    callTimeout: 0,
    async execute() { throw Object.assign(new Error('ORA-01031: insufficient privileges'), { vendorCode: 1031 }) },
  }
  await assert.rejects(obRead(deniedDb, { kind: 'tables', schemas: ['APP'], search: 'orders' }))
})