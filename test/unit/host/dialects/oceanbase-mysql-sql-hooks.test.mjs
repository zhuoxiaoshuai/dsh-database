import test from 'node:test'
import assert from 'node:assert/strict'
import { getDataSource } from '../../../support/runtime-providers.mjs'

const provider = getDataSource('oceanbase-mysql')
const sql = provider.driver.sql
const mysqlSql = getDataSource('mysql').driver.sql

test('should answer to the oceanbase-mysql id on provider, driver and SQL hooks', () => {
  assert.equal(provider.id, 'oceanbase-mysql')
  assert.equal(provider.driver.id, 'oceanbase-mysql')
  assert.equal(sql.id, 'oceanbase-mysql')
})

test('should quote identifiers exactly like MySQL on the same samples', () => {
  const samples = ['a`b', 'orders', 'a"b`c', '表名', '', 'a b']
  for (const sample of samples) {
    assert.equal(sql.quote(sample).length, mysqlSql.quote(sample).length, `长度不一致：${sample}`)
    const actual = sql.quote(sample), expected = mysqlSql.quote(sample)
    for (let index = 0; index < expected.length; index++) {
      assert.equal(actual[index], expected[index], `第 ${index} 个字符与 MySQL 不一致：${sample}`)
    }
  }
  assert.equal(sql.quote('a`b'), '`a``b`')
})

test('should keep MySQL-compatible binding, paging and case rules', () => {
  assert.equal(sql.bindPlaceholder(3), '?')
  assert.equal(sql.limitClause(500, 0), 'LIMIT 500 OFFSET 0')
  assert.equal(sql.limitClause(10, 20), 'LIMIT 10 OFFSET 20')
  assert.equal(sql.identifierCase, 'preserve')
})

test('should declare MySQL identifier limits and reject non-MySQL column types', () => {
  assert.equal(sql.maxIdentifierBytes, 64)
  assert.equal(sql.columnTypePattern.test('VARCHAR(255)'), true)
  assert.equal(sql.columnTypePattern.test('BIGINT'), true)
  assert.equal(sql.columnTypePattern.test('NUMBER(10)'), false)
})

test('should expose the data maintenance hooks', () => {
  for (const hook of ['equality', 'bindValue', 'writableObjectStatement']) {
    assert.equal(typeof sql[hook], 'function', hook)
  }
  // 写目标校验语句必须仍是参数化查询，不做字符串拼接。
  assert.match(sql.writableObjectStatement('app', 'orders').sql, /TABLE_SCHEMA=\? AND TABLE_NAME=\?/)
})

test('should refuse a standalone column comment statement because MySQL inlines it', () => {
  assert.throws(() => sql.commentColumn('`app`.`orders`', '`note`', "'备注'"), /不支持独立的字段注释语句/)
})

test('should declare data maintenance open and structure maintenance closed', () => {
  assert.equal(provider.capabilities.dataMaintenance, true)
  assert.equal(provider.capabilities.structureMaintenance, false)
  assert.equal(provider.capabilities.showIndex, true)
  assert.equal(provider.capabilities.columnComment, false)
})
