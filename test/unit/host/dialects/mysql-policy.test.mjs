import test from 'node:test'
import assert from 'node:assert/strict'
import { connectionOwnsSchema, defaultExecutionSchema, pickDefaultSchema, supportsTableStats, TABLE_STATS_DIALECTS } from '../../../../src/shared/workbench.ts'
import { authorizeStatement, authorizeSelect } from '../../../../src/host/query-policy.mjs'
import { mysqlDialect } from '../../../../src/host/data-sources/mysql/driver.mjs'
import { obIdentity } from '../../../../src/host/data-sources/oceanbase-mysql/connection.mjs'
import { oceanbaseMysqlDialect } from '../../../../src/host/data-sources/oceanbase-mysql/driver.mjs'
import { oceanbaseMysqlSource } from '../../../../src/shared/data-sources/oceanbase-mysql.ts'
import { connectionFingerprint, validateConnection } from '../../../../src/shared/connection-input.ts'
import { formatConnectionText, obMysqlText } from '../../../../src/shared/connection-text.ts'
import { getDataSource } from '../../../support/runtime-providers.mjs'
import { catalogStatementFor } from '../../../../src/host/sql-catalog-operation.ts'
import { statement as mysqlStatement } from '../../../../src/host/data-sources/mysql/catalog-statement.mjs'
import { authorize, extractExplainSql, splitStatements } from '../../../../src/host/data-sources/oceanbase-mysql/policy.mjs'
import { authorize as mysqlAuthorize, extractExplainSql as mysqlExtractExplainSql, splitStatements as mysqlSplitStatements } from '../../../../src/host/data-sources/mysql/policy.mjs'
import { read, statement } from '../../../../src/host/data-sources/oracle/catalog.mjs'
import { oracleType } from '../../../../src/shared/oracle-types.mjs'
import { SchemaCache } from '../../../../src/client/schema/schema-cache.ts'

// ---- default-schema.test.mjs ----
{
test('text execution default never uses the Oracle Service Name as a schema', () => {
  assert.equal(defaultExecutionSchema({ dialect: 'oracle', database: 'ORCLPDB1', settings: { username: 'system' } }), 'system')
  assert.equal(defaultExecutionSchema({ dialect: 'oracle', database: 'ORCLPDB1' }), '')
  assert.equal(defaultExecutionSchema({ dialect: 'mysql', database: 'app', settings: { username: 'root' } }), 'app')
  // OceanBase Oracle 的 database 就是默认 Schema，不能照搬 Oracle 的 Service Name 语义。
  assert.equal(defaultExecutionSchema({ dialect: 'oceanbase-oracle', database: 'APP', settings: { username: 'reader' } }), 'APP')
  assert.equal(defaultExecutionSchema({ dialect: 'redis', database: '0' }), '')
})

test('saved workbench schema wins when still listed', () => {
  assert.equal(pickDefaultSchema({
    dialect: 'oracle',
    schemas: ['SYS', 'HR', 'APP'],
    savedSchema: 'APP',
    username: 'hr',
  }), 'APP')
})

test('Oracle matches login username without depending on catalog order', () => {
  assert.equal(pickDefaultSchema({
    dialect: 'oracle',
    schemas: ['SYS', 'SYSTEM', 'HR', 'XDB'],
    username: 'hr',
  }), 'HR')
})

test('Oracle falls back to the first non-system schema', () => {
  assert.equal(pickDefaultSchema({
    dialect: 'oracle',
    schemas: ['SYS', 'SYSTEM', 'XDB', 'SALES'],
    username: 'nobody',
  }), 'SALES')
})

test('MySQL keeps the current database when it is listed', () => {
  assert.equal(pickDefaultSchema({
    dialect: 'mysql',
    schemas: ['information_schema', 'mysql', 'biz', 'app'],
    database: 'biz',
    username: 'root',
  }), 'biz')
})

test('MySQL ignores a saved schema that belongs to another connection', () => {
  assert.equal(pickDefaultSchema({
    dialect: 'mysql',
    schemas: ['information_schema', 'nl_cl_dev', 'nl_om_dev'],
    savedSchema: 'nl_risk',
    database: 'nl_cl_dev',
    username: 'npl_dev',
  }), 'nl_cl_dev')
})

test('Oracle ignores a saved schema that is not in the catalog list', () => {
  assert.equal(pickDefaultSchema({
    dialect: 'oracle',
    schemas: ['SYS', 'HR'],
    savedSchema: 'OTHER',
    username: 'hr',
  }), 'HR')
})


test('connectionOwnsSchema allows every schema in the known database list and rejects others', () => {
  const deb = { dialect: 'mysql', database: 'nl_cl_dev', databases: ['information_schema', 'nl_cl_dev', 'nl_om_dev'], settings: { username: 'npl_dev' } }
  assert.equal(connectionOwnsSchema(deb, 'nl_cl_dev'), true)
  assert.equal(connectionOwnsSchema(deb, 'nl_om_dev'), true)
  assert.equal(connectionOwnsSchema(deb, 'information_schema'), true)
  assert.equal(connectionOwnsSchema(deb, 'nl_risk'), false)
})

test('connectionOwnsSchema rejects a non-login Oracle schema when the list is known', () => {
  // Oracle 的 database 是 Service Name 而非 schema，归属只由登录账号同名 schema 和已读回的 schema 列表决定。
  const conn = { dialect: 'oracle', database: 'ORCL', databases: ['HR', 'APP'], settings: { username: 'HR' } }
  assert.equal(connectionOwnsSchema(conn, 'hr'), true)
  assert.equal(connectionOwnsSchema(conn, 'APP'), true)
  assert.equal(connectionOwnsSchema(conn, 'OTHER'), false)
})

test('connectionOwnsSchema treats an unread schema list as unknown instead of denying', () => {
  // 连接未指定默认库时握手只带回空列表，此时尚未读取库列表，不能据此判定“无权限”。
  assert.equal(connectionOwnsSchema({ dialect: 'mysql', database: '', databases: [] }, 'app'), true)
  assert.equal(connectionOwnsSchema({ dialect: 'oracle', database: '', databases: [], settings: { username: 'HR' } }, 'OTHER'), true)
  // 已确认库列表后，未列出的库仍然拒绝（见上一条用例）。
})

test('connectionOwnsSchema always allows the login database even if SHOW DATABASES omitted it', () => {
  assert.equal(connectionOwnsSchema({
    dialect: 'mysql',
    database: 'nl_cl_dev',
    databases: ['information_schema', 'nl_om_dev'],
  }, 'nl_cl_dev'), true)
})
}

// ---- mysql-policy.test.mjs ----
{
test('MySQL policy rejects MariaDB executable comments and server file reads', async () => {
  for (const sql of [
    "SELECT * FROM records /*M! INTO OUTFILE '/tmp/x' */",
    "SELECT LOAD_FILE('/etc/passwd') FROM dual",
  ]) {
    const result = await authorizeStatement('mysql', sql, 'app')
    assert.equal(result.kind, 'write', sql)
    if (!sql.includes("'LOAD_FILE")) await assert.rejects(authorizeSelect('mysql', sql, 'app'), /SELECT/)
  }
  assert.equal((await authorizeStatement('mysql', "SELECT 'LOAD_FILE(x)' FROM dual", 'app')).kind, 'select')
})

test('MySQL write preparation bounds both row and metadata locks without losing driver deadlines', async () => {
  const queries = [], connection = { promise: () => ({ query: async value => { queries.push(value) } }) }
  await mysqlDialect.prepareWrite(connection, 'app')
  assert.ok(queries.every(value => typeof value.timeout === 'number' && value.timeout > 0))
  assert.match(queries.map(value => value.sql).join(';'), /innodb_lock_wait_timeout=10, SESSION lock_wait_timeout=10/)
})
}

// ---- oceanbase-mysql-connection.test.mjs ----
{
const TENANT_ERROR = { message: '请输入有效的 OceanBase 租户名称。' }
const IDENTITY_ERROR = { message: '用户名和租户请分别填写。' }
const CLUSTER_ERROR = { message: '集群名格式不正确。' }

/** 一份通过共享校验的合法输入；用例只改自己关心的字段。 */
const validInput = () => ({
  name: 'OB MySQL 验收',
  dialect: 'oceanbase-mysql',
  host: 'dbhost',
  port: 2883,
  database: 'appdb',
  username: 'app',
  password: 's3cret',
  environment: 'sit',
  tenant: 't1',
  cluster: '',
})

test('should build user@tenant[#cluster] identity when tenant and cluster are given', () => {
  // Arrange & Act & Assert
  assert.equal(obIdentity({ username: 'app', tenant: 't1' }), 'app@t1')
  assert.equal(obIdentity({ username: 'app', tenant: 't1', cluster: 'obcluster' }), 'app@t1#obcluster')
  // 空集群名与缺省等价，不能渲染出尾随的 #。
  assert.equal(obIdentity({ username: 'app', tenant: 't1', cluster: '' }), 'app@t1')
})

test('should reject a missing or malformed tenant when building identity', () => {
  assert.throws(() => obIdentity({ username: 'app' }), TENANT_ERROR)
  assert.throws(() => obIdentity({ username: 'app', tenant: '' }), TENANT_ERROR)
  assert.throws(() => obIdentity({ username: 'app', tenant: 't 1' }), TENANT_ERROR)
  assert.throws(() => obIdentity({ username: 'app', tenant: 't'.repeat(129) }), TENANT_ERROR)
})

test('should demand a separate username when it carries @ or #', () => {
  assert.throws(() => obIdentity({ username: 'app@t1', tenant: 't1' }), IDENTITY_ERROR)
  assert.throws(() => obIdentity({ username: 'app#obcluster', tenant: 't1' }), IDENTITY_ERROR)
  assert.throws(() => obIdentity({ username: '', tenant: 't1' }), IDENTITY_ERROR)
})

test('should reject a cluster name with illegal characters', () => {
  assert.throws(() => obIdentity({ username: 'app', tenant: 't1', cluster: 'a b' }), CLUSTER_ERROR)
  assert.throws(() => obIdentity({ username: 'app', tenant: 't1', cluster: 'c1;drop' }), CLUSTER_ERROR)
  assert.doesNotThrow(() => obIdentity({ username: 'app', tenant: 't1', cluster: 'obcluster:2883' }))
})

test('should declare port 2881 and keep structure maintenance closed when the descriptor loads', () => {
  assert.equal(oceanbaseMysqlSource.defaultPort, 2881)
  assert.equal(oceanbaseMysqlSource.supportsStructureMaintenance, false)
})

test('should reject a connection input without tenant when validating', () => {
  const { tenant, ...withoutTenant } = validInput()
  // Arrange & Act & Assert
  assert.equal(tenant, 't1')
  assert.throws(() => validateConnection(withoutTenant), TENANT_ERROR)
  assert.throws(() => validateConnection({ ...validInput(), tenant: '' }), TENANT_ERROR)
})

test('should preserve dialect, tenant and cluster when the connection input is valid', () => {
  const input = validateConnection({ ...validInput(), cluster: 'obcluster' })
  assert.equal(input.dialect, 'oceanbase-mysql')
  assert.equal(input.tenant, 't1')
  assert.equal(input.cluster, 'obcluster')
  // 未填写集群时归一成空串，避免 undefined 进入指纹与命令行。
  assert.equal(validateConnection(validInput()).cluster, '')
})

test('should change the connection fingerprint when tenant or cluster changes', () => {
  const base = validInput()
  assert.equal(connectionFingerprint(base), connectionFingerprint(validInput()))
  assert.notEqual(connectionFingerprint(base), connectionFingerprint({ ...base, tenant: 't2' }))
  assert.notEqual(connectionFingerprint(base), connectionFingerprint({ ...base, cluster: 'obcluster' }))
  // 与身份无关的改名不得改变指纹。
  assert.equal(connectionFingerprint(base), connectionFingerprint({ ...base, name: '另一个名字' }))
})

test('should parse an obclient command into host, port and identity fields', () => {
  const parsed = obMysqlText.parse('obclient -h dbhost -P2883 -u app@tenant#cluster -p')
  assert.equal(parsed.dialect, 'oceanbase-mysql')
  assert.equal(parsed.fields.host, 'dbhost')
  assert.equal(parsed.fields.port, 2883)
  assert.equal(parsed.fields.username, 'app')
  assert.equal(parsed.fields.tenant, 'tenant')
  assert.equal(parsed.fields.cluster, 'cluster')
})

test('should commit through the promise wrapper for callback mysql connections', async () => {
  // Arrange：人工 SQL 的连接是回调式 mysql2 连接，commit() 返回 Query 而非 Promise；
  // 公共收尾直接 await 它会抛「.then() on result of query() that is not a promise」。
  let committed = 0
  const connection = { promise: () => ({ commit: async () => { committed++ } }) }
  // Act & Assert
  assert.equal(oceanbaseMysqlDialect.commit, mysqlDialect.commit, 'OceanBase MySQL 必须复用 MySQL 的提交实现')
  await oceanbaseMysqlDialect.commit(connection)
  assert.equal(committed, 1)
})

test('should format a command that parses back to the same target', () => {
  const settings = { dialect: 'oceanbase-mysql', host: 'dbhost', port: 2883, username: 'app', database: 'appdb', tenant: 't1', cluster: 'c1' }
  const text = formatConnectionText(settings)
  assert.equal(typeof text, 'string')
  assert.equal(text, 'obclient -h dbhost -P2883 -u app@t1#c1 -p -D appdb')

  const back = obMysqlText.parse(text).fields
  assert.equal(back.host, settings.host)
  assert.equal(back.port, settings.port)
  assert.equal(back.username, settings.username)
  assert.equal(back.tenant, settings.tenant)
  assert.equal(back.cluster, settings.cluster)
  assert.equal(back.database, settings.database)
})

test('should refuse to format a command when tenant is missing or TLS is on', () => {
  const settings = { dialect: 'oceanbase-mysql', host: 'dbhost', port: 2883, username: 'app', database: 'appdb', tenant: 't1', cluster: 'c1' }
  assert.equal(formatConnectionText({ ...settings, tenant: '' }), undefined)
  assert.equal(formatConnectionText({ ...settings, tls: true }), undefined)
})
}

// ---- oceanbase-mysql-sql-hooks.test.mjs ----
{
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
}

// ---- oceanbase-mysql.test.mjs ----
{
/** MySQL 侧真实支持的目录入参；tables 额外覆盖 SHOW 不可用的回退分支。 */
const requests = [
  { kind: 'schemas' },
  { kind: 'tables', schema: 'app' },
  { kind: 'tables', schema: 'app', showTables: false },
  { kind: 'schema', schema: 'app' },
  { kind: 'columns', schema: 'app', table: 'orders' },
  { kind: 'indexes', schema: 'app', table: 'orders' },
  { kind: 'table', schema: 'app', table: 'orders' },
  { kind: 'browse', schema: 'app', table: 'orders' },
]

const CLUSTER_ERROR = { message: 'OceanBase MySQL 连接不支持集群级语句。' }
/** 只比较跨方言应当一致的三个字段，targets 等实现细节不在对拍范围。 */
const comparable = policy => ({ kind: policy.kind, tables: policy.tables, sql: policy.sql })

test('should reuse the MySQL catalog module when the provider is assembled', () => {
  assert.equal(getDataSource('oceanbase-mysql').catalog, getDataSource('mysql').catalog)
})

test('should expose catalog statement, read and table stats hooks on the provider', () => {
  const catalog = getDataSource('oceanbase-mysql').catalog
  for (const hook of ['statement', 'read', 'tableStats']) assert.equal(typeof catalog[hook], 'function', hook)
})

test('should point catalog display statements at the MySQL dialect for every supported request', () => {
  for (const request of requests) {
    assert.deepEqual(catalogStatementFor('oceanbase-mysql', request), mysqlStatement(request), `${request.kind} 目录展示语句应与 MySQL 一致`)
  }
})

test('should delegate table stats to the MySQL implementation', () => {
  const catalog = getDataSource('oceanbase-mysql').catalog
  assert.equal(catalog.tableStats, getDataSource('mysql').catalog.tableStats)
})

test('should enable table stats for OceanBase MySQL because it reuses the MySQL catalog', () => {
  assert.ok(TABLE_STATS_DIALECTS.includes('mysql'))
  assert.equal(supportsTableStats('oceanbase-mysql'), true)
  assert.equal(typeof getDataSource('oceanbase-mysql').catalog.tableStats, 'function')
  for (const dialect of TABLE_STATS_DIALECTS) assert.equal(typeof getDataSource(dialect).catalog?.tableStats, 'function', `${dialect} 能力白名单必须导出 tableStats`)
})

test('should reject the same unsupported inputs as MySQL', () => {
  for (const request of [{ kind: 'nope', schema: 'app' }, { kind: 'tables', schema: '' }]) {
    const message = fn => { try { fn() } catch (error) { return error.message } return '' }
    assert.equal(message(() => catalogStatementFor('oceanbase-mysql', request)), message(() => mysqlStatement(request)), request.kind)
  }
})

test('should reject every cluster-level statement when it heads the statement', async () => {
  const statements = [
    'ALTER SYSTEM SET rootservice_list = "1.1.1.1:2882"',
    'CREATE TENANT t1',
    'DROP TENANT t1',
    'ALTER TENANT t1 SET VARIABLES ob_read_consistency = "STRONG"',
    'CREATE RESOURCE UNIT u1 MAX_CPU 1',
    'DROP RESOURCE POOL p1',
    'BOOTSTRAP',
    'FLASHBACK TABLE orders TO BEFORE DROP',
  ]
  for (const statement of statements) {
    await assert.rejects(authorize(statement, 'app'), CLUSTER_ERROR, statement)
  }
})

test('should still reject cluster-level statements when comments lead the statement', async () => {
  await assert.rejects(authorize('/* hint */ ALTER SYSTEM BOOTSTRAP', 'app'), CLUSTER_ERROR)
  await assert.rejects(authorize('-- c\nCREATE TENANT t1', 'app'), CLUSTER_ERROR)
  await assert.rejects(authorize('# c\nbootstrap', 'app'), CLUSTER_ERROR)
})

test('should not reject ordinary statements that merely mention tenant or resource pool', async () => {
  const selected = await authorize('SELECT * FROM tenant', 'app')
  assert.equal(selected.kind, 'select')
  const pool = await authorize('SELECT resource_pool FROM t', 'app')
  assert.equal(pool.kind, 'select')

  const inserted = await authorize('INSERT INTO tenant (id) VALUES (1)', 'app')
  assert.equal(inserted.kind, 'write')
  assert.ok(inserted.tables.includes('tenant'))
})

test('should match MySQL on the same select and update when authorizing', async () => {
  for (const [statement, schema] of [
    ['SELECT o.id FROM app.orders o JOIN app.items i ON i.id = o.id', 'app'],
    ['UPDATE app.orders SET note = ? WHERE id = ?', 'app'],
  ]) {
    assert.deepEqual(comparable(await authorize(statement, schema)), comparable(await mysqlAuthorize(statement, schema)), statement)
  }
})

test('should share explain extraction and statement splitting with MySQL', () => {
  assert.equal(extractExplainSql('EXPLAIN SELECT 1'), mysqlExtractExplainSql('EXPLAIN SELECT 1'))
  assert.equal(extractExplainSql('EXPLAIN SELECT 1'), 'SELECT 1')
  assert.deepEqual(splitStatements('SELECT 1; SELECT 2'), mysqlSplitStatements('SELECT 1; SELECT 2'))
  assert.equal(splitStatements('SELECT 1; SELECT 2').length, 2)
})
}

// ---- oracle-catalog-columns.test.mjs ----
{
const columnRows = [
  { NAME: 'ID', TYPE: 'NUMBER', NULLABLE: 'N', EXTRA: 'NO', PRECISION: 10, SCALE: 0, LENGTH: null, BYTELENGTH: 22, CHARUSED: null, CHARACTERSET: null, TYPEOWNER: null },
  { NAME: 'TOTAL', TYPE: 'NUMBER', NULLABLE: 'Y', EXTRA: 'NO', PRECISION: 10, SCALE: 0, LENGTH: null, BYTELENGTH: 22, CHARUSED: null, CHARACTERSET: null, TYPEOWNER: null },
]

test('should not reference VIRTUAL_COLUMN on ALL_TAB_COLUMNS when building the column statement', () => {
  const request = statement({ kind: 'columns', schema: 'APP', table: 'ORDERS' })
  assert.match(request.sql, /FROM all_tab_columns c/i)
  assert.doesNotMatch(request.sql, /virtual_column/i)
})

test('should return table columns when the dictionary lacks VIRTUAL_COLUMN and stop probing', async () => {
  let virtualProbes = 0
  const db = {
    callTimeout: 5000,
    execute: async sql => {
      if (/FROM all_tab_columns c/i.test(sql)) return { rows: columnRows }
      if (/FROM all_tab_cols/i.test(sql)) {
        virtualProbes++
        throw Object.assign(new Error('ORA-00904: "VIRTUAL_COLUMN": invalid identifier'), { code: 'ORA-00904' })
      }
      return { rows: [] }
    },
  }
  const first = await read(db, { kind: 'table', schema: 'APP', table: 'ORDERS' })
  assert.deepEqual(first.columns.map(column => column.name), ['ID', 'TOTAL'])
  assert.equal(first.columns[0].virtualColumn, undefined)
  const second = await read(db, { kind: 'table', schema: 'APP', table: 'ORDERS' })
  assert.deepEqual(second.columns.map(column => column.name), ['ID', 'TOTAL'])
  assert.equal(virtualProbes, 1, '能力探测失败后应按连接缓存，不再重复打库')
})

test('should flag virtual columns when ALL_TAB_COLS exposes VIRTUAL_COLUMN', async () => {
  const db = {
    callTimeout: 5000,
    execute: async sql => {
      if (/FROM all_tab_columns c/i.test(sql)) return { rows: columnRows }
      if (/FROM all_tab_cols/i.test(sql)) return { rows: [{ COLUMN_NAME: 'ID', VIRTUAL_COLUMN: 'NO' }, { COLUMN_NAME: 'TOTAL', VIRTUAL_COLUMN: 'YES' }] }
      return { rows: [] }
    },
  }
  const result = await read(db, { kind: 'table', schema: 'APP', table: 'ORDERS' })
  const virtual = result.columns.find(column => column.name === 'TOTAL')
  assert.equal(virtual.virtualColumn, 'YES')
  assert.equal(oracleType(virtual).writable, false, '虚拟列不可写')
  assert.equal(oracleType(result.columns.find(column => column.name === 'ID')).writable, true)
})

test('should load the query page table structure through SchemaCache when VIRTUAL_COLUMN is unavailable', async () => {
  let columnQueries = 0
  const db = {
    callTimeout: 5000,
    execute: async sql => {
      if (/FROM all_tab_columns c/i.test(sql)) { columnQueries++; return { rows: columnRows } }
      if (/FROM all_tab_cols/i.test(sql)) throw Object.assign(new Error('ORA-00904: "VIRTUAL_COLUMN": invalid identifier'), { code: 'ORA-00904' })
      return { rows: [] }
    },
  }
  const connection = { id: 'oracle-pane', generation: 'g', dialect: 'oracle', live: true }
  const cache = new SchemaCache(async (_connection, input) => input.kind === 'tables'
    ? { items: [], collectedAt: '', source: 'fixture' }
    : read(db, input), { emitCoalesceMs: 0 })
  try {
    const detail = await cache.loadTable(connection, 'APP', 'ORDERS')
    assert.deepEqual(detail.columns.map(column => column.name), ['ID', 'TOTAL'])
    assert.equal(columnQueries, 1, '查看表结构只执行一次主列查询')
  } finally { cache.cancelPending() }
})

test('should fetch the whole 501-row dictionary window in one round trip', async () => {
  const options = []
  const db = {
    callTimeout: 5000,
    execute: async (_sql, _params, runOptions) => { options.push(runOptions); return { rows: [] } },
  }
  await read(db, { kind: 'columns', schema: 'APP', table: 'ORDERS' })
  assert.equal(options[0]?.maxRows, 501)
  // 高延迟链路上按驱动默认 100 行分多次往返会成倍放大 RTT；一次取满可显著缩短元数据耗时。
  assert.equal(options[0]?.prefetchRows, 501)
  assert.equal(options[0]?.fetchArraySize, 501)
})

test('should query only the index dictionary for the indexes kind', async () => {
  const executed = []
  const db = {
    callTimeout: 5000,
    execute: async sql => {
      executed.push(sql)
      return { rows: sql.includes('FROM all_indexes') ? [{ INDEX_NAME: 'IX_ORDERS', UNIQUENESS: 'UNIQUE', INDEX_TYPE: 'NORMAL', COLUMN_NAME: 'ID', COLUMN_POSITION: 1 }] : [] }
    },
  }
  const request = statement({ kind: 'indexes', schema: 'APP', table: 'ORDERS' })
  assert.match(request.sql, /FROM all_indexes i/i)
  assert.doesNotMatch(request.sql, /all_tab_columns/i)
  const result = await read(db, { kind: 'indexes', schema: 'APP', table: 'ORDERS' })
  assert.equal(executed.length, 1)
  assert.match(executed[0], /FROM all_indexes/i)
  assert.equal(result.indexes.status, 'actual')
})

function oracleKeyRows(kind, count) {
  return Array.from({ length: count }, (_, index) => kind === 'indexes'
    ? { INDEX_NAME: `IX_${index}`, UNIQUENESS: 'NONUNIQUE', INDEX_TYPE: 'NORMAL', COLUMN_NAME: 'ID', COLUMN_POSITION: 1 }
    : { CONSTRAINT_NAME: `CK_${index}`, CONSTRAINT_TYPE: 'C', STATUS: 'ENABLED', COLUMN_NAME: 'ID', POSITION: 1 })
}

function oracleKeysConnection(indexes, constraints) {
  return {
    callTimeout: 5000,
    async execute(sql) {
      if (/FROM all_indexes/i.test(sql)) return { rows: indexes }
      if (/FROM all_constraints/i.test(sql)) return { rows: constraints }
      if (/FROM all_tab_columns/i.test(sql)) return { rows: columnRows }
      if (/FROM all_tab_cols/i.test(sql)) return { rows: [] }
      throw new Error(`unexpected Oracle catalog query: ${sql}`)
    },
  }
}

test('Oracle index sections mark the 501-row probe boundary as partial and keep normalized values', async () => {
  for (const count of [500, 501, 502]) {
    const result = await read(oracleKeysConnection(oracleKeyRows('indexes', count), []), { kind: 'indexes', schema: 'APP', table: 'ORDERS' })
    assert.equal(result.indexes.status, count >= 501 ? 'partial' : 'actual')
    assert.equal(result.indexes.truncated, count >= 501)
    assert.equal(result.indexes.values.length, count)
    assert.equal(result.indexes.values[0].name, 'IX_0')
    if (count >= 501) assert.match(result.indexes.reason, /上限|不完整/)
  }
})

test('Oracle table key sections mark truncated indexes and constraints without conflating column truncation', async () => {
  for (const count of [500, 501, 502]) {
    const result = await read(oracleKeysConnection(oracleKeyRows('indexes', count), oracleKeyRows('constraints', count)), {
      kind: 'table', schema: 'APP', table: 'ORDERS', detailScope: 'keys',
    })
    for (const section of [result.indexes, result.constraints]) {
      assert.equal(section.status, count >= 501 ? 'partial' : 'actual')
      assert.equal(section.truncated, count >= 501)
      assert.equal(section.values.length, count)
    }
    assert.equal(result.constraints.values[0].name, 'CK_0')
    assert.notEqual(result.truncated, true, '索引/约束截断不篡改列结果自己的截断标记')
  }
})

test('Oracle catalog tool consumers surface partial key metadata instead of claiming completeness', async () => {
  const { prepareCatalogTool } = await import('../../../../src/host/sql-catalog-operation.ts')
  const result = await read(oracleKeysConnection(oracleKeyRows('indexes', 501), []), { kind: 'table', schema: 'APP', table: 'ORDERS', detailScope: 'keys' })
  const tool = prepareCatalogTool({ name: 'fixture', dialect: 'oracle' }, { kind: 'table', schema: 'APP', table: 'ORDERS' })
  const outcome = await tool.read(async input => input.kind === 'table' ? result : { indexes: result.indexes, collectedAt: result.collectedAt, source: result.source }, () => {})
  assert.equal(outcome.value.indexes.status, 'partial')
  assert.match(outcome.conclusion, /不完整|上限/)
})

test('should default a table detail read to keys without querying DBMS_METADATA', async () => {
  const executed = []
  const db = {
    callTimeout: 5000,
    async execute(sql) {
      executed.push(sql)
      if (/FROM all_tab_columns c/i.test(sql)) return { rows: columnRows }
      if (/FROM all_tab_cols/i.test(sql)) return { rows: [] }
      if (/FROM all_indexes/i.test(sql)) return { rows: oracleKeyRows('indexes', 1) }
      if (/FROM all_constraints/i.test(sql)) return { rows: oracleKeyRows('constraints', 1) }
      return { rows: [] }
    },
  }
  const result = await read(db, { kind: 'table', schema: 'APP', table: 'ORDERS' })
  assert.equal(executed.some(sql => /DBMS_METADATA/i.test(sql)), false, '默认表详情不应执行 DDL 查询')
  assert.deepEqual(result.columns.map(column => column.name), ['ID', 'TOTAL'])
  assert.equal(result.indexes.status, 'actual')
  assert.equal(result.constraints.status, 'actual')
  assert.equal(result.definition, undefined)
  assert.equal(result.storage, undefined)
})

test('should still return the table definition when detailScope is explicitly full', async () => {
  const executed = []
  const db = {
    callTimeout: 5000,
    async execute(sql) {
      executed.push(sql)
      if (/DBMS_METADATA/i.test(sql)) return { rows: [[{ length: 12, getData: async () => 'CREATE TABLE', close: async () => {} }]] }
      if (/FROM all_tab_columns c/i.test(sql)) return { rows: columnRows }
      if (/FROM all_tab_cols/i.test(sql)) return { rows: [] }
      if (/FROM all_indexes/i.test(sql)) return { rows: oracleKeyRows('indexes', 1) }
      if (/FROM all_constraints/i.test(sql)) return { rows: oracleKeyRows('constraints', 1) }
      return { rows: [] }
    },
  }
  const result = await read(db, { kind: 'table', schema: 'APP', table: 'ORDERS', detailScope: 'full' })
  assert.equal(executed.some(sql => /DBMS_METADATA/i.test(sql)), true, '显式 full 仍应取建表语句')
  assert.equal(result.definition.status, 'actual')
  assert.equal(result.definition.values[0].ddl, 'CREATE TABLE')
})

test('should forward full detail when the catalog tool is called with brief=false', async () => {
  const { prepareCatalogTool } = await import('../../../../src/host/sql-catalog-operation.ts')
  const tool = prepareCatalogTool({ name: 'fixture', dialect: 'oracle' }, { kind: 'table', schema: 'APP', table: 'ORDERS', brief: false })
  assert.equal(tool.input.detailScope, 'full')
  const briefTool = prepareCatalogTool({ name: 'fixture', dialect: 'oracle' }, { kind: 'table', schema: 'APP', table: 'ORDERS' })
  assert.equal(briefTool.input.detailScope, undefined, '默认 brief 不应触发重查询')
})

test('should forward full detail when the catalog tool is called with detailScope=full', async () => {
  // AI 要完整结构最自然的写法是 detailScope:'full'。旧实现把它排除成 undefined 后落到 brief 默认值，
  // 静默返回精简列（丢 precision/scale/length/storage/definition），AI 拿到不完整数据却不自知。
  const { prepareCatalogTool } = await import('../../../../src/host/sql-catalog-operation.ts')
  const tool = prepareCatalogTool({ name: 'fixture', dialect: 'oracle' }, { kind: 'table', schema: 'APP', table: 'ORDERS', detailScope: 'full' })
  assert.equal(tool.input.detailScope, 'full')
})
}
