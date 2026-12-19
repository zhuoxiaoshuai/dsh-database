import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeSqlExperience } from '../../../src/host/sql-template-normalizer.ts'
import { explainSqlParseFailure, formatSqlParseIssue } from '../../../src/shared/sql-parse-issue.ts'
import { SqlTemplateStore } from '../../../src/host/sql-template-store.ts'
import { temporaryDirectory } from '../../support/temp-dir.mjs'
function store(t) {
  return new SqlTemplateStore(temporaryDirectory(t, 'sql-parse-issue-'))
}
const CONN = '33333333-3333-4333-8333-333333333333'

test('parse failures explain themselves in words the user can act on', async () => {
  const unclosedParen = await normalizeSqlExperience('SELECT id FROM orders WHERE id IN (1, 2', 'mysql')
  assert.equal(unclosedParen.features.parseOk, false)
  assert.equal(unclosedParen.parseIssue?.reason, '有未闭合的括号')

  const unclosedQuote = await normalizeSqlExperience("SELECT id FROM orders WHERE name = 'abc", 'mysql')
  assert.equal(unclosedQuote.parseIssue?.reason, '有未闭合的引号')

  const cutOff = await normalizeSqlExperience('SELECT id FROM orders WHERE', 'mysql')
  assert.equal(cutOff.parseIssue?.reason, '语句不完整，末尾少了内容')

  const block = await normalizeSqlExperience("BEGIN\n  dbms_output.put_line('x');\nEND;", 'mysql')
  assert.match(block.parseIssue?.reason || '', /PL\/SQL 块或存储过程/)

  // Oracle 走 ANTLR：只取错误位置上的那个词，不搬 expecting 列表。
  const oracleTypo = await normalizeSqlExperience('SELECT * FORM orders', 'oracle')
  assert.equal(oracleTypo.parseIssue?.reason, '「FORM」附近的写法解析不了')
  const oracleCut = await normalizeSqlExperience('UPDATE orders SET', 'oracle')
  assert.equal(oracleCut.parseIssue?.reason, '语句不完整，末尾少了内容')

  // 人话里不能出现解析器的 expected 列表。
  for (const draft of [unclosedParen, unclosedQuote, cutOff, block, oracleTypo]) {
    assert.doesNotMatch(draft.parseIssue?.reason || '', /Expected|expecting|mismatched|found\.|\[0-9\]/)
  }
})

test('a valid SQL carries no parse issue at all', async () => {
  const draft = await normalizeSqlExperience('SELECT id FROM orders WHERE id = 1', 'mysql')
  assert.equal(draft.features.parseOk, true)
  assert.equal(draft.parseIssue, undefined)
})

test('format puts the statement and line in front of the reason', () => {
  assert.equal(formatSqlParseIssue({ reason: '有未闭合的括号', statement: 2, line: 12 }), '第 2 条语句（第 12 行起）有未闭合的括号')
  assert.equal(formatSqlParseIssue({ reason: '有未闭合的括号' }), '有未闭合的括号')
  assert.equal(explainSqlParseFailure('', '   ', 'mysql'), '这里没有可解析的 SQL')
})

test('unparsed SQL may overwrite an existing template body and keeps the reason', async t => {
  const directory = temporaryDirectory(t, 'sql-parse-issue-')
  const templates = new SqlTemplateStore(directory)
  const first = await templates.publish({
    sql: 'SELECT id FROM orders WHERE id = 1', dialect: 'mysql', connectionId: CONN, action: 'create', title: '查订单',
  })
  await templates.whenIdle()

  const next = await templates.publish({
    sql: 'SELECT id FROM orders WHERE id IN (1, 2', dialect: 'mysql', connectionId: CONN,
    action: 'newVersion', targetId: first.id, expectedVersion: 1,
  })
  assert.equal(next.version, 2, '未解析也允许覆盖，版本照常前进')
  assert.equal(next.features.parseOk, false)
  assert.equal(next.parseIssue?.reason, '有未闭合的括号')
  assert.equal(next.parseIssue?.statement, 1)
  assert.equal(next.parseIssue?.line, 1)

  // 重新读盘仍在：用户下次打开条目还能看到要改哪里。
  const reopened = new SqlTemplateStore(directory)
  const restored = reopened.get(next.id, true)
  assert.equal(restored.parseIssue?.reason, '有未闭合的括号')
})

test('merge still refuses unparsed bodies but explains the spot', async t => {
  const templates = store(t)
  const target = await templates.publish({ sql: 'SELECT id FROM orders WHERE id = 1', dialect: 'mysql', connectionId: CONN, action: 'create', title: 'A' })
  const source = await templates.publish({ sql: 'SELECT name FROM customers WHERE id = 2', dialect: 'mysql', connectionId: CONN, action: 'create', title: 'B' })
  await templates.whenIdle()
  await assert.rejects(templates.merge({
    targetId: target.id, sourceIds: [source.id], connectionId: CONN, dialect: 'mysql',
    sql: 'SELECT id FROM orders WHERE id IN (1, 2',
  }), error => {
    const message = String(error.message)
    assert.match(message, /第 1 条语句（第 1 行起）有未闭合的括号/)
    assert.doesNotMatch(message, /Expected|found\./)
    return true
  })
})
