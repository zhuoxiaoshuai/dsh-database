import test from 'node:test'
import assert from 'node:assert/strict'
import { splitMysqlManualScript, splitPostgresManualScript } from '../../../../src/host/data-sources/manual-script.mjs'
import { lexProfileOf } from '../../../../src/shared/sql-lex.ts'
import { writeDriverError } from '../../../../src/host/data-sources/sql-write-error.mjs'
import { writeError } from '../../../../src/host/data-sources/oceanbase-oracle/driver.mjs'
import { step } from '../../../../src/host/data-sources/oceanbase-oracle/session.mjs'
import { nativeDriverError } from '../../../../src/host/connect-error.mjs'
import { mysqlDialect } from '../../../../src/host/data-sources/mysql/driver.mjs'

test('MySQL splitter keeps semicolons inside literals, identifiers and comments', () => {
  assert.deepEqual(splitMysqlManualScript("SELECT ';' AS x; SELECT 2; -- tail"), {
    statements: ["SELECT ';' AS x", 'SELECT 2'], fallback: false,
  })
  assert.deepEqual(splitMysqlManualScript("SELECT 1 # ; comment\n; SELECT `a;b` FROM t; SELECT 2").statements,
    ['SELECT 1 # ; comment', 'SELECT `a;b` FROM t', 'SELECT 2'])
  assert.deepEqual(splitMysqlManualScript('SELECT 1; SELECT 2', 'oceanbase-mysql'), {
    statements: ['SELECT 1', 'SELECT 2'], fallback: false,
  })
  // 反斜杠转义只在 MySQL / OceanBase MySQL 打开，SQLite 的普通字符串保持原义。
  assert.equal(lexProfileOf('mysql').backslashEscapes, true)
  assert.equal(lexProfileOf('oceanbase-mysql').backslashEscapes, true)
  assert.equal(lexProfileOf('sqlite').backslashEscapes, false)
  assert.equal(splitMysqlManualScript("SELECT 'a\\';b' FROM t; SELECT 2", 'oceanbase-mysql').statements.length, 2)
})

test('MySQL splitter falls back to the whole script for opaque lexical regions or compound statements', () => {
  const scenarios = [
    "SELECT 'unterminated; SELECT 2",
    'DELIMITER $$\nCREATE PROCEDURE p() BEGIN SELECT 1; END$$\nDELIMITER ;\nCALL p();',
    '/*!40101 SET @OLD=1 */; SELECT 2;',
    '/*M! SET @OLD=1 */; SELECT 2;',
    'DO SLEEP(1); SELECT 2;',
    'CREATE PROCEDURE p() BEGIN SELECT 1; END; SELECT 2;',
    'CREATE TRIGGER tr BEFORE INSERT ON t FOR EACH ROW SET NEW.x = 1; SELECT 2;',
    'BEGIN SELECT 1; END; SELECT 2;',
  ]
  for (const source of scenarios) {
    const split = splitMysqlManualScript(source)
    assert.equal(split.fallback, true, source)
    assert.deepEqual(split.statements, [source], source)
  }
  assert.deepEqual(splitMysqlManualScript('BEGIN; INSERT INTO t VALUES (1); COMMIT;'), {
    statements: ['BEGIN', 'INSERT INTO t VALUES (1)', 'COMMIT'], fallback: false,
  })
  assert.deepEqual(splitMysqlManualScript('SELECT 1;'), { statements: ['SELECT 1'], fallback: false })
  assert.deepEqual(splitMysqlManualScript('   '), { statements: [], fallback: false })
})

test('PostgreSQL splitter respects dollar quotes and only falls back for compound or COPY STDIN scripts', () => {
  const body = 'CREATE FUNCTION f() RETURNS int LANGUAGE plpgsql AS $$ BEGIN RETURN 1; END; $$; SELECT f();'
  assert.deepEqual(splitPostgresManualScript(body), {
    statements: ['CREATE FUNCTION f() RETURNS int LANGUAGE plpgsql AS $$ BEGIN RETURN 1; END; $$', 'SELECT f()'], fallback: false,
  })
  assert.deepEqual(splitPostgresManualScript('SELECT $tag$; $tag$; SELECT 2').statements,
    ['SELECT $tag$; $tag$', 'SELECT 2'])
  for (const source of [
    'CREATE FUNCTION f() RETURNS int LANGUAGE sql BEGIN ATOMIC SELECT 1; END; SELECT 2;',
    'COPY t FROM STDIN; SELECT 2;',
    "SELECT $tag$unterminated; SELECT 2",
    "SELECT 'unterminated; SELECT 2",
  ]) {
    const split = splitPostgresManualScript(source)
    assert.equal(split.fallback, true, source)
    assert.deepEqual(split.statements, [source], source)
  }
})

test('server rejections classify as definite while transport and interruption stay unknown', () => {
  assert.equal(writeDriverError(Object.assign(new Error('syntax'), { code: 'ER_PARSE_ERROR' }), 'syntax').effect, 'none')
  for (const code of ['22P02', '23505', '42P01', '0A000', '26000', '28000', '2B000', '2F000', '3D000', '3F000']) {
    assert.equal(writeDriverError(Object.assign(new Error('pg'), { code }), 'pg').effect, 'none', code)
  }
  for (const code of ['08006', '57014', 'XX000', '40P01', '53300']) {
    assert.equal(writeDriverError(Object.assign(new Error('pg'), { code }), 'pg').effect, 'unknown', code)
  }
  const oracle = writeDriverError(Object.assign(new Error('ORA-00942'), { errorNum: 942 }), 'ORA-00942')
  assert.equal(oracle.effect, 'none')
  assert.equal(oracle.databaseCode, 'ORA-00942')
  assert.equal(oracle.message, 'ORA-00942')
  for (const errorNum of [1013, 3113, 3114, 3135]) {
    assert.equal(writeDriverError(Object.assign(new Error('interrupted'), { errorNum }), 'interrupted').effect, 'unknown', String(errorNum))
  }
})

test('OceanBase Oracle keeps vendor rejections definitive and messages untouched', () => {
  const definitive = writeError(Object.assign(new Error('ORA-00942: table or view does not exist'), {
    code: 'OB_JDBC', sqlState: 'HY000', vendorCode: 942,
  }))
  assert.equal(definitive.effect, 'none')
  assert.equal(definitive.category, 'database-rejection')
  assert.equal(definitive.databaseCode, '942')
  assert.equal(definitive.message, 'ORA-00942: table or view does not exist')
  for (const vendorCode of [1013, 3113, 3114, 3135]) {
    assert.equal(writeError(Object.assign(new Error('interrupted'), { code: 'OB_JDBC', sqlState: 'HY000', vendorCode })).effect, 'unknown')
  }
  assert.equal(writeError(Object.assign(new Error('network'), { code: 'OB_JDBC', sqlState: '08006' })).effect, 'unknown')
})

test('session step and native driver errors preserve the database text', async () => {
  const error = Object.assign(new Error('IO Error: Connection reset'), { vendorCode: 17002, sqlState: '08006' })
  await assert.rejects(step('jdbc-login', 'OPEN', async () => { throw error }),
    caught => caught === error && caught.message === 'IO Error: Connection reset'
      && caught.stage === 'jdbc-login' && caught.operation === 'OPEN')
  const native = nativeDriverError(Object.assign(new Error('Query inactivity timeout'), { code: 'PROTOCOL_SEQUENCE_TIMEOUT' }))
  assert.equal(native.message, 'Query inactivity timeout')
  assert.equal(native.code, 'PROTOCOL_SEQUENCE_TIMEOUT')
})

test('MySQL manual errors no longer get Chinese wrappers or custom timeout wording', async () => {
  const reject = async (error, sql = 'UPDATE t SET a = 1') => {
    const db = { promise: () => ({ query: async () => { throw error } }) }
    let caught
    await assert.rejects(mysqlDialect.executeManual(db, sql, []), thrown => { caught = thrown; return true })
    return caught
  }
  const noDb = await reject(Object.assign(new Error('No database selected'), { code: 'ER_NO_DB_ERROR' }))
  assert.equal(noDb.message, 'No database selected')
  assert.doesNotMatch(noDb.message, /未指定数据库|原始错误/)
  const timeout = await reject(Object.assign(new Error('Query inactivity timeout'), { code: 'PROTOCOL_SEQUENCE_TIMEOUT' }))
  assert.equal(timeout.message, 'Query inactivity timeout')
  assert.equal(timeout.code, 'PROTOCOL_SEQUENCE_TIMEOUT')
})