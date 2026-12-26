/**
 * PostgreSQL 实连验收：只使用本轮创建的随机 schema/表，结束只清理这些对象。
 * 没有显式提供实例时写 NOT_RUN 并以非零退出——未执行不得计为通过。
 */
import assert from 'node:assert/strict'
import { mkdir, writeFile, mkdtemp } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { ConnectionService } from '../src/host/connection-service.ts'

const required = ['DSH_TEST_POSTGRES_HOST', 'DSH_TEST_POSTGRES_USER', 'DSH_TEST_POSTGRES_PASSWORD', 'DSH_TEST_POSTGRES_DATABASE']
const missing = required.filter(key => !process.env[key])
const report = {
  scope: 'PostgreSQL direct connection',
  status: 'NOT_RUN',
  at: new Date().toISOString(),
  checks: [],
  cleanup: 'NOT_RUN',
}

await mkdir('artifacts/postgres', { recursive: true })
const output = resolve('artifacts/postgres/live-acceptance.json')

if (missing.length) {
  report.reason = `缺少环境变量：${missing.join(', ')}`
  await writeFile(output, JSON.stringify(report, null, 2))
  console.error(`NOT_RUN: PostgreSQL 实连验收未执行（${report.reason}）。`)
  process.exit(1)
}

const credentials = {
  name: 'PostgreSQL acceptance',
  dialect: 'postgresql',
  host: process.env.DSH_TEST_POSTGRES_HOST,
  port: Number(process.env.DSH_TEST_POSTGRES_PORT || 5432),
  database: process.env.DSH_TEST_POSTGRES_DATABASE,
  username: process.env.DSH_TEST_POSTGRES_USER,
  password: process.env.DSH_TEST_POSTGRES_PASSWORD,
  environment: 'sit',
  sslmode: process.env.DSH_TEST_POSTGRES_SSLMODE || 'disable',
}
const schema = 'dsh_pg_' + crypto.randomUUID().replaceAll('-', '').slice(0, 12)
const directory = await mkdtemp(join(resolve('artifacts/postgres'), 'run-'))
const service = new ConnectionService(() => true, directory, new URL('../lib/connection-worker.mjs', import.meta.url))

let connection
const run = async (action, input, signal) => service.request(connection.id, connection.generation, action, input, signal)
const query = (sql, params = []) => run('manual-query', { schema, sql, params })

try {
  connection = await service.open(credentials, false)
  report.serverVersion = connection.version
  report.checks.push({ name: 'connect + probe', status: 'PASS' })

  await query(`CREATE SCHEMA ${schema}`)
  await query(`CREATE TABLE ${schema}.orders (id BIGINT PRIMARY KEY, amount NUMERIC(20,4), note TEXT, created_at TIMESTAMPTZ)`)
  await query(`INSERT INTO ${schema}.orders VALUES (1, 1234567890123456.7891, NULL, '2026-12-11 10:00:00+08')`)
  report.checks.push({ name: 'ddl create schema/table + insert', status: 'PASS' })

  const value = await query('SELECT id, amount, note, created_at FROM ' + schema + '.orders WHERE id = $1', ['1'])
  assert.equal(String(value.rows[0][0]), '1')
  assert.equal(String(value.rows[0][1]), '1234567890123456.7891')
  assert.equal(value.rows[0][2], null)
  assert.ok(!(value.rows[0][3] instanceof Date), '时间戳必须按原文返回，不能变成 JS Date')
  report.checks.push({ name: 'bound parameter + numeric/timestamptz preserved as text', status: 'PASS' })

  const catalogs = await service.catalog(connection.id, connection.generation, { kind: 'schemas' })
  assert.ok(catalogs.items.some(item => item.name === schema), '新建 schema 必须出现在目录里')
  const tables = await service.catalog(connection.id, connection.generation, { kind: 'tables', schema })
  assert.ok(tables.items.some(item => item.name === 'orders' && /TABLE/i.test(item.kind)))
  const table = await service.catalog(connection.id, connection.generation, { kind: 'table', schema, table: 'orders' })
  assert.equal(table.primaryKeys[0], 'id')
  assert.ok(table.columns.some(column => column.name === 'amount' && /NUMERIC/i.test(column.type)))
  report.checks.push({ name: 'catalog schemas/tables/columns/primary keys', status: 'PASS' })

  const browse = await run('browse', { schema, table: 'orders', page: 0 })
  assert.equal(browse.rows.length, 1)
  report.checks.push({ name: 'browse page', status: 'PASS' })

  const request = body => run('maintenance', body)
  const capability = await request({ kind: 'capability', schema, table: 'orders', source: 'table' })
  assert.equal(capability.canEnable, true)
  await request({ kind: 'enable', enabled: true, capabilityId: capability.id })
  const preview = await request({
    kind: 'preview', schema, table: 'orders',
    operation: { kind: 'update', values: { note: '已修改' }, original: { id: '1', amount: '1234567890123456.7891', note: null } },
  })
  const receipt = await request({ kind: 'execute', id: preview.id, confirmed: true })
  assert.equal(receipt.status, 'success')
  assert.equal((await query(`SELECT note FROM ${schema}.orders WHERE id = 1`)).rows[0][0], '已修改')
  report.checks.push({ name: 'grid update through maintenance', status: 'PASS' })

  const ddl = await request({
    kind: 'ddl-preview', schema, table: 'orders',
    operations: [{ kind: 'addColumn', column: { name: 'memo', type: 'TEXT', nullable: true } }],
  })
  const ddlReceipt = await request({ kind: 'execute', id: ddl.id, confirmed: true })
  assert.equal(ddlReceipt.status, 'success')
  const altered = await service.catalog(connection.id, connection.generation, { kind: 'table', schema, table: 'orders' })
  assert.ok(altered.columns.some(column => column.name === 'memo'))
  report.checks.push({ name: 'ddl add column', status: 'PASS' })

  const controller = new AbortController()
  const slow = run('manual-query', { schema, sql: 'SELECT pg_sleep(30)' }, controller.signal).catch(error => error)
  await delay(1200)
  controller.abort()
  const cancelled = await slow
  assert.ok(cancelled instanceof Error, '取消后必须抛错而不是当成正常完成')
  report.checks.push({ name: 'cancel long-running query', status: 'PASS' })
} catch (error) {
  report.status = 'FAIL'
  report.error = String(error?.message || error)
  report.checks.push({ name: 'acceptance run', status: 'FAIL', detail: report.error })
} finally {
  try {
    if (connection) {
      await run('manual-query', { schema, sql: `DROP SCHEMA IF EXISTS ${schema} CASCADE` })
      report.cleanup = 'PASS'
    }
  } catch (error) {
    report.cleanup = 'FAIL'
    report.cleanupError = String(error?.message || error)
  }
  try {
    await service.dispose()
  } catch (error) {
    report.cleanup = 'FAIL'
    report.cleanupError = [report.cleanupError, String(error?.message || error)].filter(Boolean).join('\n')
  }
  report.status = report.status === 'FAIL' ? 'FAIL' : 'PASS'
  await writeFile(output, JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report))
  if (report.status !== 'PASS' || report.cleanup !== 'PASS') process.exitCode = 1
}
