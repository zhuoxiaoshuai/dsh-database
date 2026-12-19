import test from 'node:test'
import assert from 'node:assert/strict'
import { sql, sqlserverDialect } from '../../../../src/host/data-sources/sqlserver/driver.mjs'

test('should treat the manual-script commit as a no-op on autocommit pools', async () => {
  // 每条语句都由连接池自动提交；没有 db.commit，收尾不能因为找不到方法而抛错。
  assert.equal(typeof sqlserverDialect.commit, 'function')
  await sqlserverDialect.commit({})
})

test('should quote identifiers with brackets when the name contains a closing bracket', () => {
  assert.equal(sql.quote('order detail]'), '[order detail]]]')
  assert.equal(sql.quote('dbo'), '[dbo]')
})

test('should use SQL Server placeholders, paging and identifier limit', () => {
  assert.equal(sql.bindPlaceholder(3), '@p3')
  assert.equal(sql.limitClause(500, 0), 'OFFSET 0 ROWS FETCH NEXT 500 ROWS ONLY')
  assert.equal(sql.maxIdentifierBytes, 128)
  assert.equal(sql.identityClause, ' IDENTITY(1,1)')
  assert.equal(sql.columnDefinition('v'), 'v')
})

test('should emit ALTER COLUMN only for type and nullability', () => {
  assert.equal(
    sql.alterColumn('[dbo].[t]', '[a] nvarchar(50) NOT NULL', { name: 'a', type: 'nvarchar(50)', nullable: false }),
    'ALTER TABLE [dbo].[t] ALTER COLUMN [a] nvarchar(50) NOT NULL',
  )
  for (const column of [
    { name: 'a', default: 'x' },
    { name: 'a', comment: '说明' },
    { name: 'a', identity: true },
  ]) {
    assert.throws(() => sql.alterColumn('[dbo].[t]', '[a] int NOT NULL', column), /不支持同时修改/)
  }
})

test('should write comments as extended properties when the column comment changes', () => {
  const statement = sql.commentColumn('[dbo].[t]', '[a]', "'说明'", 'dbo', 't')
  assert.match(statement, /sp_updateextendedproperty/)
  assert.match(statement, /sp_addextendedproperty/)
  assert.match(statement, /MS_Description/)
  assert.match(statement, /@level2name=N'a'/)
})

test('should generate SQL Server specific rename, drop index and statistics statements', () => {
  assert.equal(sql.renameTable('[dbo].[old]', '[new]'), "EXEC sp_rename N'[dbo].[old]', N'new'")
  assert.equal(sql.dropIndex('[dbo].[t]', '[ix]'), 'DROP INDEX [ix] ON [dbo].[t]')
  assert.equal(sql.analyzeTable('[dbo].[t]'), 'UPDATE STATISTICS [dbo].[t]')
  assert.equal(sql.dropConstraint('[dbo].[t]', '[ck]'), 'ALTER TABLE [dbo].[t] DROP CONSTRAINT [ck]')
})

test('should keep binary and complex columns read-only when capabilities are checked', () => {
  for (const type of ['varbinary(20)', 'binary(8)', 'image', 'xml', 'geography', 'geometry', 'hierarchyid', 'sql_variant']) {
    const capability = sql.columnCapabilities({ type })
    assert.equal(capability.writable, false, type)
    assert.equal(capability.comparable, false, type)
    assert.equal(capability.sortable, false, type)
  }
  // 数据页排序校验读的是 sortable；缺这个字段会让 SQL Server 任何列排序都被拒。
  assert.deepEqual(sql.columnCapabilities({ type: 'int' }), { writable: true, comparable: true, sortable: true })
})

test('should look up writable objects in sys.objects with schema and name parameters', () => {
  const request = sql.writableObjectStatement('dbo', 't')
  assert.match(request.sql, /sys\.objects/)
  assert.deepEqual(request.params, ['dbo', 't'])
})
