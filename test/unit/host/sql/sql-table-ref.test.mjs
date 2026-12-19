import test from 'node:test'
import assert from 'node:assert/strict'
import { identifierChainAt } from '../../../../src/shared/sql-table-ref.ts'

const at = (sql, needle, dialect = 'mysql', occurrence = 0) => {
  let offset = -1
  for (let index = 0; index <= occurrence; index += 1) offset = sql.indexOf(needle, offset + 1)
  return offset < 0 ? -1 : offset + Math.floor(needle.length / 2)
}

test('plain and schema-qualified identifiers resolve to part chains', () => {
  const sql = 'SELECT * FROM app.demo WHERE id = 1'
  assert.deepEqual(identifierChainAt(sql, at(sql, 'demo'), 'mysql'), { parts: ['app', 'demo'], index: 1 })
  assert.deepEqual(identifierChainAt(sql, at(sql, 'app'), 'mysql'), { parts: ['app', 'demo'], index: 0 })
  const single = 'select * from demo'
  assert.deepEqual(identifierChainAt(single, at(single, 'demo'), 'mysql'), { parts: ['demo'], index: 0 })
})

test('identifier at token boundaries still resolves', () => {
  const sql = 'select * from demo;'
  const end = sql.indexOf('demo') + 'demo'.length
  assert.deepEqual(identifierChainAt(sql, end, 'mysql'), { parts: ['demo'], index: 0 })
  assert.deepEqual(identifierChainAt(sql, sql.indexOf('demo'), 'mysql'), { parts: ['demo'], index: 0 })
})

test('quoted identifiers follow each dialect identifier quote', () => {
  const mysql = 'select * from `my table`'
  assert.deepEqual(identifierChainAt(mysql, at(mysql, 'my table'), 'mysql'), { parts: ['my table'], index: 0 })
  const mysqlDotted = 'select * from `my db`.`my table`'
  assert.deepEqual(identifierChainAt(mysqlDotted, at(mysqlDotted, 'my table'), 'mysql'), { parts: ['my db', 'my table'], index: 1 })
  const oracle = 'select * from "APP"."EMP"'
  assert.deepEqual(identifierChainAt(oracle, at(oracle, 'EMP'), 'oracle'), { parts: ['APP', 'EMP'], index: 1 })
  const sqlserver = 'select * from [dbo].[users]'
  assert.deepEqual(identifierChainAt(sqlserver, at(sqlserver, 'users'), 'sqlserver'), { parts: ['dbo', 'users'], index: 1 })
})

test('comments and string literals do not resolve as tables', () => {
  const stringSql = "select 'demo' from demo"
  assert.equal(identifierChainAt(stringSql, at(stringSql, 'demo'), 'mysql'), undefined)
  assert.deepEqual(identifierChainAt(stringSql, at(stringSql, 'demo', 'mysql', 1), 'mysql'), { parts: ['demo'], index: 0 })
  const commentSql = 'select * from demo -- demo\nwhere id = 1'
  assert.equal(identifierChainAt(commentSql, at(commentSql, 'demo', 'mysql', 1), 'mysql'), undefined)
  const blockSql = 'select /* demo */ * from demo'
  assert.equal(identifierChainAt(blockSql, at(blockSql, 'demo'), 'mysql'), undefined)
})

test('column qualifier chains keep cursor index for table fallback', () => {
  const sql = 'select demo.id from demo'
  assert.deepEqual(identifierChainAt(sql, at(sql, 'demo'), 'mysql'), { parts: ['demo', 'id'], index: 0 })
  assert.deepEqual(identifierChainAt(sql, at(sql, 'id'), 'mysql'), { parts: ['demo', 'id'], index: 1 })
})

test('positions on isolated punctuation or whitespace return undefined', () => {
  assert.equal(identifierChainAt(' . ', 1, 'mysql'), undefined)
  assert.equal(identifierChainAt(' . ', 0, 'mysql'), undefined)
  assert.equal(identifierChainAt('', 0, 'mysql'), undefined)
})