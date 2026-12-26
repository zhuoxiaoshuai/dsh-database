import test from 'node:test'
import assert from 'node:assert/strict'
import { authorize, extractExplainSql, splitStatements } from '../../../../src/host/data-sources/sqlserver/policy.mjs'
import { stripGoBatches } from '../../../../src/host/data-sources/sqlserver/sql-shared.mjs'
import { sql, sqlserverDialect } from '../../../../src/host/data-sources/sqlserver/driver.mjs'
import { statement, tableStatsStatement } from '../../../../src/host/data-sources/sqlserver/catalog-statement.mjs'
import { tableStats as sqlserverTableStats } from '../../../../src/host/data-sources/sqlserver/catalog.mjs'
import { sqlserverConfig, validateTarget } from '../../../../src/host/data-sources/sqlserver/connection.mjs'
import { sqlserverSource } from '../../../../src/shared/data-sources/sqlserver.ts'
import { connectionFingerprint, validateConnection } from '../../../../src/shared/connection-input.ts'

// ---- sqlserver-policy.test.mjs ----
{
test('should drop GO batch separators when they occupy their own line', () => {
  assert.deepEqual(splitStatements('SELECT 1\nGO\nSELECT 2\nGO 5'), ['SELECT 1', 'SELECT 2'])
  assert.equal(stripGoBatches("SELECT 'GO'\n-- GO\n/* GO */\nSELECT [GO] FROM t"), "SELECT 'GO'\n-- GO\n/* GO */\nSELECT [GO] FROM t")
})

test('should classify SELECT and CTE as read when no write target exists', async () => {
  const plain = await authorize('SELECT * FROM [dbo].[t] WHERE [a] = 1', 'dbo')
  assert.equal(plain.kind, 'select')
  assert.deepEqual(plain.tables, ['t'])
  const cte = await authorize('WITH c AS (SELECT * FROM [dbo].[t]) SELECT * FROM c', 'dbo')
  assert.equal(cte.kind, 'select')
  assert.deepEqual(cte.tables, ['t'])
})

test('should classify DML as write and extract targets when rows are modified', async () => {
  const insert = await authorize("INSERT INTO [dbo].[t] ([a]) VALUES (1)", 'dbo')
  assert.equal(insert.kind, 'write')
  assert.deepEqual(insert.targets, [{ schema: 'dbo', name: 't' }])
  const update = await authorize('UPDATE [dbo].[t] SET [a] = 1 WHERE [id] = 2', 'dbo')
  assert.equal(update.kind, 'write')
  assert.deepEqual(update.targets, [{ schema: 'dbo', name: 't' }])
  const remove = await authorize('DELETE FROM [dbo].[t] WHERE [id] = 2', 'dbo')
  assert.equal(remove.kind, 'write')
  assert.deepEqual(remove.targets, [{ schema: 'dbo', name: 't' }])
})

test('should reject dangerous statements instead of downgrading them to writes', async () => {
  for (const sql of [
    "EXEC xp_cmdshell 'dir'",
    'USE master',
    "SELECT * FROM OPENROWSET('SQLNCLI', 'Server=x', 'SELECT 1')",
    "BACKUP DATABASE t TO DISK = N'x.bak'",
    'DBCC CHECKDB',
    'GRANT SELECT ON t TO public',
    "WAITFOR DELAY '00:00:01'",
  ]) {
    await assert.rejects(authorize(sql, 'dbo'), /不允许执行该语句/, sql)
  }
})

test('should reject temp table writes when the target lifetime cannot be proven', async () => {
  await assert.rejects(authorize('UPDATE #tmp SET a = 1', 'dbo'), /临时表/)
})

test('should extract inner SQL from the display-only EXPLAIN wrapper', () => {
  assert.equal(extractExplainSql('EXPLAIN SELECT 1'), 'SELECT 1')
  assert.equal(extractExplainSql('explain\nSELECT 1;'), 'SELECT 1')
  assert.equal(extractExplainSql('SELECT 1'), '')
})
}

// ---- sqlserver-sql-hooks.test.mjs ----
{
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
}

// ---- sqlserver.test.mjs ----
{
const base = {
  name: '', dialect: 'sqlserver', host: 'db.example.com', port: 1433, database: 'app',
  username: 'sa', password: 'secret', environment: 'sit', authentication: 'sql',
}

test('should list user schemas when reading the schema root', () => {
  const request = statement({ kind: 'schemas' })
  assert.match(request.sql, /sys\.schemas/)
  assert.match(request.sql, /NOT IN \('sys','INFORMATION_SCHEMA','guest'\)/)
  assert.deepEqual(request.params, [])
})

test('should read tables from sys.objects when a schema is selected', () => {
  const request = statement({ kind: 'tables', schema: 'sales' })
  assert.match(request.sql, /sys\.objects/)
  assert.match(request.sql, /o\.type IN \('U','V'\)/)
  assert.match(request.sql, /MS_Description/)
  assert.deepEqual(request.params, ['sales'])
})

test('should read columns and object metadata through OBJECT_ID parameters', () => {
  for (const kind of ['columns', 'table', 'browse']) {
    const request = statement({ kind, schema: 'sales', table: 'orders' })
    assert.match(request.sql, /sys\.columns/)
    assert.match(request.sql, /OBJECT_ID\(@p1 \+ '\.' \+ @p2\)/)
    assert.deepEqual(request.params, ['sales', 'orders'])
    // IDENTITY 是 T-SQL 保留字：裸别名会让整条语句报 Incorrect syntax near the keyword 'identity'。
    assert.doesNotMatch(request.sql, /AS identity\b/i, 'IDENTITY 别名必须加方括号')
    assert.match(request.sql, /AS \[identity\]/)
  }
})

test('should read indexes and constraints with the documented alias shape', () => {
  const indexes = statement({ kind: 'indexes', schema: 'sales', table: 'orders' })
  assert.match(indexes.sql, /sys\.indexes/)
  assert.match(indexes.sql, /INDEX_NAME/)
  assert.match(indexes.sql, /Non_unique/)
  const constraints = statement({ kind: 'constraints', schema: 'sales', table: 'orders' })
  assert.match(constraints.sql, /sys\.key_constraints/)
  assert.match(constraints.sql, /sys\.foreign_keys/)
  assert.match(constraints.sql, /sys\.check_constraints/)
})

test('should build statistics placeholders from the requested table list', () => {
  const request = tableStatsStatement({ schema: 'sales', tables: ['orders', 'items'] })
  assert.match(request.sql, /o\.name IN \(@p2,@p3\)/)
  assert.deepEqual(request.params, ['sales', 'orders', 'items'])
  assert.throws(() => tableStatsStatement({ schema: 'sales', tables: [] }), /缺少统计表名/)
})

function fakeStatsConnection(handler) {
  const calls = []
  const connection = {
    request() {
      const inputs = {}
      const request = {
        timeout: undefined,
        input(name, value) { inputs[name] = value; return request },
        async query(sql) {
          calls.push({ sql, params: Object.values(inputs), timeout: request.timeout })
          return handler(sql, inputs)
        },
      }
      return request
    },
  }
  return { connection, calls }
}

test('should normalize SQL Server table statistics rows from the DMV', async () => {
  const { connection } = fakeStatsConnection(() => ({ recordset: [{ name: 'orders', dataBytes: 4096, estimatedRows: 12 }] }))
  const result = await sqlserverTableStats(connection, { schema: 'sales', tables: ['orders'] })
  assert.deepEqual(result.items.map(item => [item.name, item.dataBytes, item.estimatedRows]), [['orders', 4096, 12]])
  assert.match(result.source, /dm_db_partition_stats/)
})

test('should return unavailable for SQL Server statistics permission and timeout failures', async () => {
  const cases = [
    ['permission', Object.assign(new Error('The user does not have permission to perform this action.'), { number: 297 })],
    ['timeout', Object.assign(new Error('Timeout: Request failed to complete in 1500ms'), { code: 'ETIMEOUT' })],
    ['DMV unavailable', new Error("Invalid object name 'sys.dm_db_partition_stats'.")],
  ]
  for (const [name, failure] of cases) {
    const { connection } = fakeStatsConnection(() => { throw failure })
    const result = await sqlserverTableStats(connection, { schema: 'sales', tables: ['orders'] })
    assert.deepEqual(result.items, [], name)
    assert.match(result.source, /统计不可用/, name)
  }
})

test('should propagate SQL Server statistics network, authentication and cancellation failures', async () => {
  const cases = [
    ['network', Object.assign(new Error('Connection lost - read ECONNRESET'), { code: 'ECONNRESET' })],
    ['authentication', Object.assign(new Error('Login failed for user sa'), { code: 'ELOGIN' })],
    ['cancelled', Object.assign(new Error('cancelled'), { cancelled: true })],
  ]
  for (const [name, failure] of cases) {
    const { connection } = fakeStatsConnection(() => { throw failure })
    await assert.rejects(
      () => sqlserverTableStats(connection, { schema: 'sales', tables: ['orders'] }),
      error => error === failure,
      name,
    )
  }
})

test('should require a database when the SQL Server target is validated', () => {
  assert.throws(() => validateTarget(''), /必须指定数据库/)
  assert.throws(() => validateTarget('x'.repeat(129)), /数据库名称无效/)
  assert.doesNotThrow(() => validateTarget('app'))
})

test('should map SQL authentication and encryption switches into the mssql config', () => {
  const config = sqlserverConfig(base)
  assert.equal(config.authentication.type, 'default')
  assert.equal(config.user, 'sa')
  assert.equal(config.password, 'secret')
  assert.equal(config.options.encrypt, true)
  assert.equal(config.options.trustServerCertificate, true)
  assert.equal(config.port, 1433)

  const hardened = sqlserverConfig({ ...base, encrypt: false, trustServerCertificate: false, instanceName: 'SQLEXPRESS' })
  assert.equal(hardened.options.encrypt, false)
  assert.equal(hardened.options.trustServerCertificate, false)
  assert.equal(hardened.options.instanceName, 'SQLEXPRESS')
})

test('should map NTLM credentials into authentication options instead of top-level user', () => {
  const config = sqlserverConfig({ ...base, authentication: 'ntlm', domain: 'CORP' })
  assert.equal(config.authentication.type, 'ntlm')
  assert.equal(config.authentication.options.domain, 'CORP')
  assert.equal(config.authentication.options.userName, 'sa')
  assert.equal(config.authentication.options.password, 'secret')
  assert.equal(config.user, undefined)
})

test('should persist SQL Server extras and reject NTLM without a domain', () => {
  const input = validateConnection(base)
  assert.equal(input.authentication, 'sql')
  assert.equal(input.encrypt, true)
  assert.equal(input.trustServerCertificate, true)

  const ntlm = validateConnection({ ...base, authentication: 'ntlm', domain: 'CORP' })
  assert.equal(ntlm.authentication, 'ntlm')
  assert.equal(ntlm.domain, 'CORP')

  assert.throws(() => validateConnection({ ...base, authentication: 'ntlm' }), /NTLM 认证必须填写 domain/)
  assert.throws(() => validateConnection({ ...base, database: '' }), /必须指定数据库/)
})

test('should change the connection fingerprint when authentication or encryption changes', () => {
  const first = connectionFingerprint({ ...base, authentication: 'sql', encrypt: true })
  const otherAuth = connectionFingerprint({ ...base, authentication: 'ntlm', domain: 'CORP', encrypt: true })
  const otherEncryption = connectionFingerprint({ ...base, authentication: 'sql', encrypt: false })
  assert.notEqual(first, otherAuth)
  assert.notEqual(first, otherEncryption)
  assert.notEqual(otherAuth, otherEncryption)
  assert.equal(sqlserverSource.connection.requiresPassword, true)
})
}
