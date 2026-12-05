import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createSqlTextExecution } from '../src/host/data-sources/sql-execution.ts'
import { mysqlDialect } from '../src/host/data-sources/mysql/driver.mjs'
import { oracleDialect } from '../src/host/data-sources/oracle/driver.mjs'
import { oceanbaseOracleDialect } from '../src/host/data-sources/oceanbase-oracle/driver.mjs'
import { statement as oracleStatement } from '../src/host/data-sources/oracle/catalog-statement.mjs'
import { statement as oceanbaseStatement } from '../src/host/data-sources/oceanbase-oracle/catalog-statement.mjs'

const options = { sourceKind: 'sql', entry: 'manual-query' }

async function humanAuthorize(execution, sql, binding, schema = 'app') {
  const prepared = execution.prepareText(sql, { schema }, options)
  return execution.authorize(prepared, 'user', binding, options)
}

test('manual SQL never guesses a database from the catalog list', async () => {
  const execution = createSqlTextExecution('mysql')
  const authorized = await humanAuthorize(execution, 'SELECT * FROM records', { dialect: 'mysql', environment: 'sit', databases: ['app', 'biz'] }, '')
  // 猜第一个库会让 1046 变成 1146（USE 到错误的库）；空库按数据库自己的语义报错。
  assert.equal(authorized.input.schema, '')
  assert.equal(authorized.input.sql, 'SELECT * FROM records')
})

test('manual SQL keeps the request untouched when no schema is known at all', async () => {
  const execution = createSqlTextExecution('mysql')
  const prepared = execution.prepareText('SELECT * FROM records', { schema: '' }, options)
  const authorized = await execution.authorize(prepared, 'user', { dialect: 'mysql', environment: 'sit' }, options)
  assert.equal(authorized.action, 'manual-query')
  assert.equal(authorized.input.schema, '')
  assert.equal(authorized.input.sql, 'SELECT * FROM records')
})

test('manual SQL keeps the submitted text even when the dialect parser cannot read it', async () => {
  const execution = createSqlTextExecution('mysql')
  const awkward = 'select * from records into outfile "/tmp/x"'
  const authorized = await humanAuthorize(execution, awkward, { dialect: 'mysql', environment: 'sit' })
  assert.equal(authorized.input.sql, awkward)
  assert.equal(authorized.authorized, undefined)
})

test('a failed read-only statement stays failed, while a write keeps the unknown effect', async () => {
  const execution = createSqlTextExecution('mysql')
  const binding = { dialect: 'mysql', environment: 'sit' }
  const status = async (sql, dispatched = true) => (await humanAuthorize(execution, sql, binding)).classifyInterruption(new Error('数据库拒绝该语句'), { dispatched })
  assert.equal(await status('SELECT * FROM records'), 'failed')
  assert.equal(await status('SELECT * FROM records'), 'failed')
  assert.equal(await status('/* note */\nselect 1'), 'failed')
  assert.equal(await status('UPDATE records SET id = 2'), 'unknown')
  assert.equal(await status('WITH c AS (SELECT 1) DELETE FROM records'), 'unknown')
  assert.equal(await status("SELECT * INTO OUTFILE '/tmp/x' FROM records"), 'unknown')
})

test('mysql rejections stay definitive for a single statement and conservative for batches', async () => {
  const failing = code => ({ promise: () => ({ query: async () => { throw Object.assign(new Error(code), { code }) } }) })
  await assert.rejects(mysqlDialect.executeManual(failing('ER_NO_DB_ERROR'), 'SET @probe = 1', [], {}),
    error => error.category === 'database-rejection' && error.effect === 'none')
  // 单条语句：服务端拒绝就是没有执行，不能再报成“写入未知”。
  await assert.rejects(mysqlDialect.executeManual(failing('ER_PARSE_ERROR'), 'SET @probe = 1', [], {}),
    error => error.category === 'database-rejection' && error.effect === 'none')
  // 多语句串里前缀可能已提交，只能保守按 unknown。
  await assert.rejects(mysqlDialect.executeManual(failing('ER_PARSE_ERROR'), 'UPDATE t SET a = 1; SELECT broken', [], {}),
    error => error.effect === 'unknown')
})

test('oracle retries the uppercase schema name before giving up on ORA-01435', async () => {
  const calls = []
  const db = { execute: async sql => {
    calls.push(sql)
    if (sql.includes('CURRENT_SCHEMA = "system"')) throw Object.assign(new Error('ORA-01435: user does not exist'), { errorNum: 1435 })
    return {}
  } }
  await oracleDialect.prepareManual(db, 'system')
  assert.deepEqual(calls, [
    'ALTER SESSION SET CURRENT_SCHEMA = "system"',
    'ALTER SESSION SET CURRENT_SCHEMA = "SYSTEM"',
  ])
  // 大写也不是用户（Service Name / PUBLIC 一类）时必须失败，不能静默沿用登录默认 Schema。
  const misses = []
  await assert.rejects(oracleDialect.prepareManual({ execute: async sql => { misses.push(sql); throw Object.assign(new Error('ORA-01435'), { errorNum: 1435 }) } }, 'ORCLPDB1'), /CURRENT_SCHEMA|ORA-01435/)
  assert.deepEqual(misses, ['ALTER SESSION SET CURRENT_SCHEMA = "ORCLPDB1"'])
})

test('Oracle and OceanBase stop every session preparation path when the schema does not exist', async () => {
  for (const [name, dialect, codeKey] of [['Oracle', oracleDialect, 'errorNum'], ['OceanBase', oceanbaseOracleDialect, 'vendorCode']]) {
    for (const method of ['prepareReadonly', 'prepareManual', 'prepareWrite']) {
      const calls = [], commits = []
      const db = {
        async execute(sql) { calls.push(sql); throw Object.assign(new Error('ORA-01435: user does not exist'), { [codeKey]: 1435 }) },
        async autoCommit(value) { commits.push(value) },
      }
      await assert.rejects(dialect[method](db, 'missing_schema'), /CURRENT_SCHEMA|ORA-01435/, `${name} ${method}`)
      assert.deepEqual(calls, [
        'ALTER SESSION SET CURRENT_SCHEMA = "missing_schema"',
        'ALTER SESSION SET CURRENT_SCHEMA = "MISSING_SCHEMA"',
      ], `${name} ${method} must not continue after schema failure`)
      assert.deepEqual(commits, [], `${name} ${method} must not change transaction mode`)
    }
  }
})

test('oracle schema catalog only lists real users so PUBLIC cannot be chosen', () => {
  const schemas = oracleStatement({ kind: 'schemas', search: '' })
  // 主表必须是 all_users（PUBLIC 是角色，不是可切换用户）；all_objects 只做存在性探测，
  // 不能再对全库对象做 GROUP BY 聚合，否则大实例或高延迟链路上会被元数据预算直接判超时。
  assert.match(schemas.sql, /FROM all_users u/i)
  assert.match(schemas.sql, /EXISTS \(SELECT 1 FROM all_objects o/i)
  assert.doesNotMatch(schemas.sql, /GROUP BY/i)
})

test('oceanbase schema catalog aligns with oracle and skips the full GROUP BY scan', () => {
  const schemas = oceanbaseStatement({ kind: 'schemas', search: '' })
  // 与 Oracle 对齐：all_users 作主表，all_objects 只做 EXISTS 存在性探测，不能出现全库 GROUP BY。
  assert.match(schemas.sql, /FROM all_users/i)
  assert.match(schemas.sql, /EXISTS \(SELECT 1 FROM all_objects/i)
  assert.doesNotMatch(schemas.sql, /GROUP BY/i)
})

test('read acquisitions prepare read-only sessions; only write goes through prepareWrite', () => {
  const source = readFileSync(new URL('../src/host/query.mjs', import.meta.url), 'utf8')
  assert.ok(source.includes("if(purpose==='write')await dialect.prepareWrite(db,schema)"), '只有 write 才准备写会话')
  assert.equal(source.includes("'utility'"), false, 'explain/show 不再走写准备')
})
