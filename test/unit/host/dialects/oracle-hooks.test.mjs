import test from 'node:test'
import assert from 'node:assert/strict'
import { sql as oracleSql } from '../../../../src/host/data-sources/oracle/driver.mjs'
import { statement } from '../../../../src/host/data-sources/oracle/catalog-statement.mjs'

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
