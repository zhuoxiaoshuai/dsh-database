import test from 'node:test'
import assert from 'node:assert/strict'
import { buildBrowse, buildFilteredBrowse } from '../../../src/host/browse.mjs'
import { authorizeSelect } from '../../../src/host/query-policy.mjs'
import { DEFAULT_QUERY_PAGE_SIZE } from '../../../src/shared/limits.ts'
const metadata = { columns: [{ name: 'id', key: 'PRI' }, { name: 'note' }] }
test('browse binds filters and preserves stable primary ordering at the database', async () => {
  const plan = buildBrowse('mysql', { schema: 'business', table: 'records', page: 1, filters: [{ column: 'note', operator: 'contains', value: "%' OR 1=1 --" }], sort: { column: 'note', direction: 'DESC' } }, metadata)
  assert.ok(!plan.sql.includes('OR 1=1')); assert.ok(plan.sql.includes('`note` DESC, `id` ASC')); assert.ok(plan.sql.includes(`OFFSET ${DEFAULT_QUERY_PAGE_SIZE}`)); assert.deepEqual(plan.params, ["%!%' OR 1=1 --%"])
  assert.ok((await authorizeSelect('mysql', plan.sql, 'business')).tables.includes('records'))
})
test('browse refuses forged fields, ordering, operators, oversized filters and invalid pages', () => {
  for (const extra of [{ page: -1 }, { filters: [{ column: 'id; DROP', operator: 'eq', value: '1' }] }, { sort: { column: 'id', direction: 'DESC;DELETE' } }, { filters: [{ column: 'id', operator: '__proto__', value: '1' }] }]) assert.throws(() => buildBrowse('mysql', { schema: 'business', table: 'records', page: 0, ...extra }, metadata))
})
test('SQL Server 分页 SQL 无排序时必须自带 ORDER BY 占位', async () => {
  // 无主键、无用户排序：必须补 ORDER BY (SELECT NULL)，否则 OFFSET/FETCH 在 SQL Server 报语法错误。
  const noKey = buildBrowse('sqlserver', { schema: 'dbo', table: 'demo_types', page: 0 }, { columns: [{ name: 'id', type: 'int' }, { name: 'name', type: 'nvarchar' }] })
  assert.match(noKey.sql, /ORDER BY \(SELECT NULL\) OFFSET 0 ROWS FETCH NEXT \d+ ROWS ONLY$/)
  // 有主键补齐排序时不再重复补占位。
  const keyed = buildBrowse('sqlserver', { schema: 'dbo', table: 'demo_types', page: 1 }, { columns: [{ name: 'id', type: 'int', key: 'PRI' }, { name: 'name', type: 'nvarchar' }] })
  assert.match(keyed.sql, /ORDER BY \[id\] ASC OFFSET \d+ ROWS FETCH NEXT \d+ ROWS ONLY$/)
  assert.doesNotMatch(keyed.sql, /SELECT NULL/)
  // 用户显式排序同样不补占位。
  const sorted = buildBrowse('sqlserver', { schema: 'dbo', table: 'demo_types', page: 0, sort: { column: 'id', direction: 'DESC' } }, { columns: [{ name: 'id', type: 'int', key: 'PRI' }, { name: 'name', type: 'nvarchar' }] })
  assert.match(sorted.sql, /ORDER BY \[id\] DESC OFFSET 0 ROWS FETCH NEXT \d+ ROWS ONLY$/)
  assert.doesNotMatch(sorted.sql, /SELECT NULL/)
  // 筛选浏览同理：无排序补占位，有排序不补。
  const filteredNoSort = await buildFilteredBrowse('sqlserver', { schema: 'dbo', table: 'demo_types', page: 0, filterSql: 'id = 1' })
  assert.match(filteredNoSort.sql, /WHERE \(id = 1\) ORDER BY \(SELECT NULL\) OFFSET 0 ROWS FETCH NEXT \d+ ROWS ONLY$/)
  const filteredSort = await buildFilteredBrowse('sqlserver', { schema: 'dbo', table: 'demo_types', page: 0, filterSql: '', sort: { column: 'id', direction: 'ASC' } })
  assert.match(filteredSort.sql, /ORDER BY \[id\] ASC OFFSET 0 ROWS FETCH NEXT \d+ ROWS ONLY$/)
  assert.doesNotMatch(filteredSort.sql, /SELECT NULL/)
})

test('CTE names do not hide qualified physical tables from object checks', async () => {
  assert.ok((await authorizeSelect('mysql', 'WITH records AS (SELECT 1 AS id) SELECT * FROM business.records', 'business')).tables.includes('records'))
  assert.ok((await authorizeSelect('oracle', 'WITH records AS (SELECT 1 AS id FROM DUAL) SELECT * FROM BUSINESS.RECORDS', 'BUSINESS')).tables.includes('RECORDS'))
})

test('free table filters produce one bounded readonly page for every SQL source', async () => {
  const input = {schema:'APP', table:'RECORDS', page:2, sort:{column:'ID', direction:'DESC'}}
  for (const dialect of ['mysql','oracle','oceanbase-oracle']) {
    const {sql, limit} = await buildFilteredBrowse(dialect, {...input, filterSql:"ID IN (SELECT ID FROM APP.RECORDS) AND NOTE = 'a;--b'"})
    assert.equal(limit, DEFAULT_QUERY_PAGE_SIZE)
    assert.match(sql, /WHERE \(ID IN \(SELECT ID FROM APP\.RECORDS\)/)
    assert.match(sql, /ORDER BY .ID. DESC/)
    assert.match(sql, new RegExp(`OFFSET ${DEFAULT_QUERY_PAGE_SIZE * 2}`))
    const empty = await buildFilteredBrowse(dialect, {...input, filterSql:''})
    assert.doesNotMatch(empty.sql, /WHERE/)
    for (const filterSql of ['1=1); DELETE FROM APP.RECORDS; --','1=1) UNION SELECT 1','ID IN (SELECT ID FROM APP.RECORDS FOR UPDATE)','1=1 /*x*/','(@x := 1) = 1','APP.USER_FUNCTION(ID) = 1',"GET_LOCK('x',1)=1"]) {
      await assert.rejects(buildFilteredBrowse(dialect, {...input, filterSql}), /查询页/)
    }
    for (const filterSql of ['abcé(1)=1', 'INſTR(1)=1', '$custom(1)=1', '1custom(1)=1']) {
      await assert.rejects(buildFilteredBrowse(dialect, {...input, filterSql}), /查询页/)
    }
    await assert.rejects(buildFilteredBrowse(dialect, {...input, filterSql:'', filters:[]}), /查询页/)
  }
})
