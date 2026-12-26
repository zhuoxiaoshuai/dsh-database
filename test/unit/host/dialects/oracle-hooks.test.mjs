import test from 'node:test'
import assert from 'node:assert/strict'
import { sql as oracleSql } from '../../../../src/host/data-sources/oracle/driver.mjs'
import { statement } from '../../../../src/host/data-sources/oracle/catalog-statement.mjs'
import { mergeRecentDialects, parseRecentDialects, pushRecentDialect, RECENT_DIALECTS_LIMIT } from '../../../../src/client/workspace/shell/recent-dialects.ts'

// ---- oracle-hooks.test.mjs ----
{
test('Oracle statistics use escaped literal values and preserve quoted-name case', () => {
  const statsStatement = oracleSql.analyzeTable('', "Mixed'Owner", "Table'); DELETE FROM t; --")
  assert.equal(statsStatement, "BEGIN DBMS_STATS.GATHER_TABLE_STATS(ownname => 'Mixed''Owner', tabname => 'Table''); DELETE FROM t; --'); END;")
})

test('Oracle 表搜索只按表名包含匹配，不因列名命中', () => {
  const request = statement({ kind: 'tables', schema: 'TEXT', search: 'A', offset: 0 })
  assert.match(request.sql, /COALESCE\(INSTR\(UPPER\(o\.object_name\),UPPER\(:2\)\),1\)>0/)
  assert.doesNotMatch(request.sql, /all_tab_columns/i, '表搜索不得扫描列名，避免无关表混进结果')
  assert.deepEqual(request.params, ['TEXT', 'A'], '参数只保留 schema 与 search')
})

test('Oracle 表列表不带 search 时保持原样', () => {
  const request = statement({ kind: 'tables', schema: 'APP', offset: 100 })
  assert.equal(request.sql.includes('INSTR'), false)
  assert.match(request.sql, /OFFSET 100 ROWS FETCH NEXT 101 ROWS ONLY/)
  assert.deepEqual(request.params, ['APP'])
})
}

// ---- recent-dialects.test.mjs ----
{
const rows = dialects => dialects.map((dialect, index) => ({ id: `c${index}`, dialect }))

test('should 读取为空 when 本地历史缺失或损坏', () => {
  assert.deepEqual(parseRecentDialects(null), [])
  assert.deepEqual(parseRecentDialects('not json'), [])
  assert.deepEqual(parseRecentDialects('{"dialect":"mysql"}'), [])
  assert.deepEqual(parseRecentDialects('[1,"mysql",null,"redis"]'), ['mysql', 'redis'])
})

test('should 截断到上限 when 本地历史超长', () => {
  const raw = JSON.stringify(Array.from({ length: 20 }, (_, index) => `d${index}`))
  assert.equal(parseRecentDialects(raw).length, RECENT_DIALECTS_LIMIT)
})

test('should 原样返回 when 方言已在首位', () => {
  const previous = ['oracle', 'mysql']
  assert.equal(pushRecentDialect(previous, 'oracle'), previous)
})

test('should 把使用过的方言提到最前且去重', () => {
  assert.deepEqual(pushRecentDialect(['oracle', 'mysql', 'redis'], 'redis'), ['redis', 'oracle', 'mysql'])
  assert.deepEqual(pushRecentDialect([], 'postgresql'), ['postgresql'])
})

test('should 按使用历史排序 when 有历史', () => {
  assert.deepEqual(
    mergeRecentDialects(['sqlserver', 'oracle'], rows(['mysql', 'postgresql', 'oracle'])),
    ['sqlserver', 'oracle', 'postgresql', 'mysql'],
  )
})

test('should 用连接列表倒序补位 when 还没有使用历史', () => {
  assert.deepEqual(
    mergeRecentDialects([], rows(['mysql', 'postgresql', 'sqlite', 'sqlserver', 'redis'])),
    ['redis', 'sqlserver', 'sqlite', 'postgresql'],
  )
})

test('should 只展示四个类型', () => {
  assert.equal(mergeRecentDialects(['a', 'b', 'c', 'd', 'e'], []).length, 4)
})

test('should 新建的连接类型立刻进榜', () => {
  const before = mergeRecentDialects([], rows(['mysql', 'oracle']))
  const after = mergeRecentDialects([], rows(['mysql', 'oracle', 'postgresql']))
  assert.deepEqual(before, ['oracle', 'mysql'])
  assert.deepEqual(after, ['postgresql', 'oracle', 'mysql'])
})
}
