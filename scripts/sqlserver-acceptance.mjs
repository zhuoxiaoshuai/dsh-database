/**
 * SQL Server 实连验收：只使用显式提供的测试实例，只创建本轮唯一命名的表。
 * 未提供实例时输出 NOT_RUN 并以非零退出码结束，不得折算为通过。
 */
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { ConnectionService } from '../src/host/connection-service.ts'
import { sqlserverDialect } from '../lib/data-sources/sqlserver/driver.mjs'

const required = ['DSH_TEST_SQLSERVER_HOST', 'DSH_TEST_SQLSERVER_PORT', 'DSH_TEST_SQLSERVER_USER', 'DSH_TEST_SQLSERVER_PASSWORD', 'DSH_TEST_SQLSERVER_DATABASE']
const report = { scope: 'SQL Server live connection', status: 'NOT_RUN', at: new Date().toISOString(), checks: [], cleanup: 'NOT_RUN', ntlm: 'NOT_RUN' }
await mkdir('artifacts/sqlserver', { recursive: true })
const output = resolve('artifacts/sqlserver/live-acceptance.json')
const live = process.env.DSH_TEST_SQLSERVER_LIVE === '1'
const missing = required.filter(key => !process.env[key])
if (!live || missing.length) {
  report.reason = !live ? 'DSH_TEST_SQLSERVER_LIVE 未设为 1：实连验收未执行' : `缺少测试实例变量：${missing.join(', ')}`
  await writeFile(output, JSON.stringify(report, null, 2))
  console.error(`NOT_RUN: SQL Server 实连验收未执行（${report.reason}）。`)
  process.exit(1)
}

const quote = value => sqlserverDialect.sql.quote(value)
const schema = process.env.DSH_TEST_SQLSERVER_SCHEMA || 'dbo'
const table = 'DSH_ACC_' + randomUUID().replaceAll('-', '').slice(0, 16).toUpperCase()
const credentials = {
  name: 'SQL Server acceptance',
  dialect: 'sqlserver',
  host: process.env.DSH_TEST_SQLSERVER_HOST,
  port: Number(process.env.DSH_TEST_SQLSERVER_PORT),
  database: process.env.DSH_TEST_SQLSERVER_DATABASE,
  username: process.env.DSH_TEST_SQLSERVER_USER,
  password: process.env.DSH_TEST_SQLSERVER_PASSWORD,
  authentication: process.env.DSH_TEST_SQLSERVER_DOMAIN ? 'ntlm' : 'sql',
  domain: process.env.DSH_TEST_SQLSERVER_DOMAIN || '',
  instanceName: process.env.DSH_TEST_SQLSERVER_INSTANCE || '',
  encrypt: process.env.DSH_TEST_SQLSERVER_ENCRYPT !== '0',
  trustServerCertificate: process.env.DSH_TEST_SQLSERVER_TRUST_CERT !== '0',
  environment: 'sit',
}
const directory = await mkdtemp(join(resolve('artifacts/sqlserver'), 'run-'))
const service = new ConnectionService(() => true, directory, new URL('../lib/connection-worker.mjs', import.meta.url))
let connection, admin, created = false

try {
  connection = await service.open(credentials, false)
  report.serverVersion = connection.version
  const query = (sql, signal) => service.request(connection.id, connection.generation, 'manual-query', { schema, sql }, signal)
  report.checks.push({ name: 'connect/probe', status: 'PASS' })

  const catalog = await service.catalog(connection.id, connection.generation, { kind: 'schemas' })
  assert.ok(Array.isArray(catalog.items) && catalog.items.length > 0)
  report.checks.push({ name: 'catalog schemas', status: 'PASS' })

  admin = await sqlserverDialect.openCatalog(credentials)
  await admin.request().batch(`CREATE TABLE ${quote(schema)}.${quote(table)} (
  [id] INT NOT NULL PRIMARY KEY,
  [name] NVARCHAR(100) NULL,
  [flag] BIT NOT NULL,
  [amount] MONEY NOT NULL,
  [created] DATETIMEOFFSET(3) NOT NULL,
  [blob] VARBINARY(16) NULL,
  [uid] UNIQUEIDENTIFIER NULL
)`)
  created = true
  await admin.request().batch(`INSERT INTO ${quote(schema)}.${quote(table)} ([id],[name],[flag],[amount],[created],[blob],[uid]) VALUES
  (1, N'一', 1, 12.34, SYSDATETIMEOFFSET(), 0x00FF, NEWID()),
  (2, N'two', 0, 0, SYSDATETIMEOFFSET(), NULL, NULL)`)
  report.checks.push({ name: 'create fixture table', status: 'PASS' })

  const rows = await query(`SELECT [id],[name],[flag],[amount],[blob] FROM ${quote(schema)}.${quote(table)} ORDER BY [id]`)
  assert.equal(rows.rows.length, 2)
  assert.equal(rows.rows[0][0], '1')
  assert.equal(rows.rows[0][1], '一')
  assert.equal(rows.rows[0][2], '1')
  assert.match(String(rows.rows[0][4]), /00ff/i)
  report.checks.push({ name: 'bind/read types (bit/money/varbinary/nvarchar)', status: 'PASS' })

  const page = await query(`SELECT [id] FROM ${quote(schema)}.${quote(table)} ORDER BY [id] OFFSET 0 ROWS FETCH NEXT 1 ROWS ONLY`)
  assert.equal(page.rows.length, 1)
  report.checks.push({ name: 'OFFSET/FETCH pagination', status: 'PASS' })

  const explain = await query(`EXPLAIN SELECT [id] FROM ${quote(schema)}.${quote(table)}`)
  assert.ok(explain.rows.length > 0)
  report.checks.push({ name: 'SHOWPLAN_XML explain', status: 'PASS' })

  const update = await query(`UPDATE ${quote(schema)}.${quote(table)} SET [name] = N'changed' WHERE [id] = 1`)
  assert.equal(Number(update.affectedRows || 0), 1)
  const changed = await query(`SELECT [name] FROM ${quote(schema)}.${quote(table)} WHERE [id] = 1`)
  assert.equal(changed.rows[0][0], 'changed')
  report.checks.push({ name: 'update/affected rows', status: 'PASS' })

  await query(`ALTER TABLE ${quote(schema)}.${quote(table)} ADD [extra] INT NULL`)
  await query(`ALTER TABLE ${quote(schema)}.${quote(table)} ALTER COLUMN [name] NVARCHAR(120) NULL`)
  report.checks.push({ name: 'DDL add/alter column', status: 'PASS' })

  const longQuery = sqlserverDialect.openQuery(credentials)
  try {
    const controller = new AbortController()
    const pending = sqlserverDialect.runSelect(longQuery, "WAITFOR DELAY '00:00:10'; SELECT 1", [], 10, (rows, bytes) => ({ rows, bytes, truncated: false }), { signal: controller.signal })
    setTimeout(() => controller.abort(), 200)
    await assert.rejects(pending, error => error?.cancelled === true || /取消|cancel/i.test(String(error?.message || '')))
    report.checks.push({ name: 'cancel', status: 'PASS' })
  } finally {
    await sqlserverDialect.destroy(longQuery)
  }

  if (process.env.DSH_TEST_SQLSERVER_DOMAIN) {
    const ntlm = { ...credentials, authentication: 'ntlm', domain: process.env.DSH_TEST_SQLSERVER_DOMAIN }
    const ntlmService = new ConnectionService(() => true, directory, new URL('../lib/connection-worker.mjs', import.meta.url))
    const ntlmConnection = await ntlmService.open(ntlm, false)
    await ntlmService.request(ntlmConnection.id, ntlmConnection.generation, 'manual-query', { schema, sql: 'SELECT 1' })
    report.ntlm = 'PASS'
    await ntlmService.close?.()
  } else {
    report.ntlm = 'NOT_RUN'
  }

  report.status = 'PASS'
} catch (error) {
  report.status = 'FAIL'
  report.error = error instanceof Error ? error.message : String(error)
  throw error
} finally {
  try {
    if (created && admin) await admin.request().batch(`DROP TABLE IF EXISTS ${quote(schema)}.${quote(table)}`)
    report.cleanup = created ? 'PASS' : 'NOT_RUN'
  } catch (error) {
    report.cleanup = 'FAIL'
    report.cleanupError = error instanceof Error ? error.message : String(error)
  }
  try { if (admin) await sqlserverDialect.destroy(admin) } catch { /* ignore */ }
  try { if (connection) await service.close?.() } catch { /* ignore */ }
  await writeFile(output, JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report))
}
