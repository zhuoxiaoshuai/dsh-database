import test from 'node:test'
import assert from 'node:assert/strict'
import { nativeDriverError, nativeErrorText } from '../../../src/host/connect-error.mjs'
import { mysqlText, redisText } from '../../../src/shared/connection-text.ts'

test('access denied returns the driver message exactly', () => {
  const message = "Access denied for user 'reader'@'10.0.0.8' (using password: YES)"
  const text = nativeErrorText({ code: 'ER_ACCESS_DENIED_ERROR', message })
  assert.equal(text, message)
})

test('handshake text keeps passwords and connection details', () => {
  const message = "Unknown system variable 'server_uuid' password=hunter2"
  assert.equal(nativeErrorText({ code: 'ER_UNKNOWN', message }), message)
  assert.equal(nativeErrorText({ message: 'failed password=secret' }), 'failed password=secret')
  assert.equal(nativeErrorText({ code: 'ECONNREFUSED', message: 'connect ECONNREFUSED 127.0.0.1:3306' }), 'connect ECONNREFUSED 127.0.0.1:3306')
  assert.equal(nativeErrorText({ code: 'EACCES', message: 'connect EACCES' }), 'connect EACCES')
  assert.equal(nativeErrorText({ code: 'NJS-500', message: 'ORA-12541: TNS:no listener' }), 'ORA-12541: TNS:no listener')
  assert.equal(nativeErrorText({}), '')
})

test('database errors return one native field and do not invent ORA codes', () => {
  const oracle = 'ORA-00923: FROM keyword not found where expected'
  assert.equal(nativeErrorText({ message: oracle, errorNum: 923, offset: 10 }), oracle)
  assert.equal(nativeErrorText({ message: '', errorNum: 923, offset: 10 }), '')
  assert.equal(/ORA-/.test(nativeErrorText({ message: '', errorNum: 923 })), false)

  const mysqlMessage = 'ER_PARSE_ERROR: You have an error in your SQL syntax'
  const mysql = nativeErrorText({
    code: 'ER_PARSE_ERROR',
    errno: 1064,
    sqlState: '42000',
    sqlMessage: "You have an error in your SQL syntax; check the manual that corresponds to your MySQL server version for the right syntax to use near 'FORM records' at line 1",
    message: mysqlMessage,
  })
  assert.equal(mysql, mysqlMessage)

  const sqlMessage = "You have an error in your SQL syntax; check the manual that corresponds to your MySQL server version for the right syntax to use near 'FORM records' at line 1"
  assert.equal(nativeErrorText({
    code: 'ER_PARSE_ERROR',
    errno: 1064,
    sqlState: '42000',
    sqlMessage,
    message: '',
  }), sqlMessage)
  assert.equal(nativeErrorText({ message: '数据库拒绝查询：already wrapped' }), '数据库拒绝查询：already wrapped')
  assert.equal(nativeErrorText({ code: 'NJS-500', message: '' }), 'NJS-500')
})

test('description strings and internal whitespace stay unchanged', () => {
  const description = 'connectString=(DESCRIPTION=(ADDRESS=(PROTOCOL=TCP)(HOST=db)(PORT=1521))(CONNECT_DATA=(SERVICE_NAME=ORCL)))'
  assert.equal(nativeErrorText(description), description)
  const spaced = 'keep   double space\nand the newline'
  assert.equal(nativeErrorText(spaced), spaced)
  assert.equal(nativeErrorText({ message: spaced }), spaced)
  assert.equal(nativeErrorText({ message: '', sqlMessage: '', code: '', cause: { message: 'from cause' } }), 'from cause')
})

test('native driver errors copy driver fields in order and skip empty fields', () => {
  const next = nativeDriverError({ code: 'ER_PARSE_ERROR', errno: 1064, sqlState: '42000', errorNum: 923, fatal: true, message: 'syntax error' })
  assert.ok(next instanceof Error)
  assert.equal(next.message, 'syntax error')
  assert.equal(next.code, 'ER_PARSE_ERROR')
  assert.equal(next.errno, 1064)
  assert.equal(next.sqlState, '42000')
  assert.equal(next.errorNum, 923)
  assert.equal(next.fatal, true)
  assert.deepEqual(Object.keys(next), ['code', 'errno', 'sqlState', 'errorNum', 'fatal'])
  const partial = nativeDriverError({ code: 'NJS-500', errno: null, sqlState: undefined, message: 'ORA-12541: TNS:no listener' })
  assert.equal(partial.message, 'ORA-12541: TNS:no listener')
  assert.deepEqual(Object.keys(partial), ['code'])
})

test('connection-string parse failures never echo plaintext userinfo', () => {
  // Node 的 URL 解析错误把原始连接串放在 error.input，message 只有 "Invalid URL"；
  // 回执只能取 message，绝不能把 user:pass@host 带给 UI 或模型。
  let caught
  try { new URL('mysql://reader:s3cret@db:bad/name') } catch (error) { caught = error }
  assert.ok(caught instanceof Error)
  assert.equal(String(caught.input).includes('s3cret'), true, 'Node 错误对象确实持有明文连接串')
  const text = nativeErrorText(caught)
  assert.equal(text.includes('s3cret'), false)
  assert.equal(text.includes('reader:'), false)

  // 显式携带原始串的包装错误同理：只取 message，不搬运 input 等附加字段。
  const wrapped = Object.assign(new Error('Invalid URL'), { input: 'redis://user:pass@host:6379/0' })
  assert.equal(nativeErrorText(wrapped), 'Invalid URL')
  assert.deepEqual(Object.keys(nativeDriverError(wrapped)), [])
  assert.equal(nativeDriverError(wrapped).message, 'Invalid URL')

  // 连接串导入入口把解析错误统一换成固定中文文案，同样不回显 userinfo。
  for (const parse of [
    () => mysqlText.parse('mysql://user:pass@host:bad/name'),
    () => redisText.parse('rediss://user:pass@host:bad/0'),
  ]) {
    assert.throws(parse, error => {
      assert.equal(error.message.includes('pass'), false)
      assert.equal(error.message.includes('user:'), false)
      return true
    })
  }
})

test('native driver errors fall back to the empty description text', () => {
  assert.equal(nativeDriverError({ message: '' }).message, '数据库没有返回错误说明。')
  assert.equal(nativeDriverError({}).message, '数据库没有返回错误说明。')
  assert.equal(nativeDriverError(null).message, '数据库没有返回错误说明。')
  assert.equal(nativeDriverError({ code: 'ECONNREFUSED', message: '' }).message, 'ECONNREFUSED')
  assert.equal(nativeDriverError({ sqlMessage: "You have an error in your SQL syntax" }).message, 'You have an error in your SQL syntax')
})
