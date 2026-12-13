/**
 * B4 · 错误引导：用 SQL 读数据字典时，必须直接给出可照抄的目录调用。
 *
 * 边界（方案 5.B4）：只拦「整句就是在读字典」的写法（SHOW / DESC / FROM 系统目录），
 * 不得扩大为无条件拦截所有含 information_schema、sys、pg_catalog 的 SQL。
 * 引导里的参数必须能直接用：目标钉住、DESC 的表名解析出来、缺列指向具体表。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { connectionOf, createControlledService, createSurface } from './helpers/ai-tool-harness.mjs'
import { ExecutionStore } from '../src/host/execution-store.ts'

function surfaceWith(connections) {
  const executions = new ExecutionStore(mkdtempSync(join(tmpdir(), 'ai-guidance-')), 'sync')
  const control = createControlledService({ connections })
  return { ...control, surface: createSurface({ service: control.service, executions }) }
}

const sqlDispatches = f => f.dispatch.filter(record => record.method === 'runSharedQuery')

test('B4 SHOW TABLES 引导到列表而不是库清单，并钉住目标', async () => {
  const f = surfaceWith([connectionOf({ id: 'sql-a', generation: 'gen-a' })])
  const listed = await f.surface.invoke('database_execute_sql', { sql: 'SHOW TABLES' })
  assert.equal(listed.ok, false)
  assert.equal(listed.code, 'USE_CATALOG_TOOL')
  assert.equal(listed.next[0].tool, 'database_catalog')
  assert.equal(listed.next[0].args.kind, 'tables', 'SHOW TABLES 应该引导列表，不是列库')
  assert.equal(listed.next[0].args.connectionId, 'sql-a')
  assert.equal(listed.next[0].args.generation, 'gen-a')
  assert.equal(listed.next[0].args.schema, 'app', '带上连接默认库，建议才能照抄')
  assert.deepEqual(sqlDispatches(f), [], '被引导的语句不得真的执行')

  const databases = await f.surface.invoke('database_execute_sql', { sql: 'SHOW DATABASES' })
  assert.equal(databases.next[0].args.kind, 'schemas')
})

test('B4 DESC 解析出表名，引导到具体表的目录调用', async () => {
  const f = surfaceWith([connectionOf({ id: 'sql-a' })])
  const described = await f.surface.invoke('database_execute_sql', { sql: 'DESC app.records' })
  assert.equal(described.ok, false)
  assert.equal(described.next[0].args.kind, 'table')
  assert.equal(described.next[0].args.table, 'records')
  assert.equal(described.next[0].args.schema, 'app')
  assert.equal(described.next[0].args.connectionId, 'sql-a')
  assert.deepEqual(sqlDispatches(f), [])

  const columns = await f.surface.invoke('database_execute_sql', { sql: "SHOW FULL COLUMNS FROM records" })
  assert.equal(columns.next[0].args.kind, 'table')
})

test('B4 系统目录查询按方言分别引导到目录工具', async () => {
  const f = surfaceWith([connectionOf({ id: 'sql-my' })])
  for (const sql of [
    'SELECT table_name FROM information_schema.tables WHERE table_schema = DATABASE()',
    'SELECT column_name FROM information_schema.columns WHERE table_name = \'records\'',
  ]) {
    const out = await f.surface.invoke('database_execute_sql', { sql })
    assert.equal(out.code, 'USE_CATALOG_TOOL', sql)
    // 系统目录查询无法可靠确定表名：给列表入口，不生成缺 table 的 describe。
    assert.equal(out.next[0].args.kind, 'tables')
    assert.equal(out.next[0].args.table, undefined)
  }
  assert.deepEqual(sqlDispatches(f), [])

  const pg = surfaceWith([connectionOf({ id: 'sql-pg', dialect: 'postgresql' })])
  for (const sql of ['SELECT relname FROM pg_catalog.pg_class', 'SELECT name FROM sys.tables']) {
    const out = await pg.surface.invoke('database_execute_sql', { sql })
    assert.equal(out.code, 'USE_CATALOG_TOOL', sql)
    assert.equal(out.next[0].args.connectionId, 'sql-pg')
  }
  assert.deepEqual(sqlDispatches(pg), [])
})

test('B4 业务 SQL 不被误拦，正常派发执行', async () => {
  const f = surfaceWith([connectionOf({ id: 'sql-a' })])
  for (const sql of [
    'SELECT * FROM sysconfig',
    'SELECT id FROM records WHERE note = \'information_schema\'',
    'SELECT * FROM app.records',
  ]) {
    const out = await f.surface.invoke('database_execute_sql', { sql })
    assert.equal(out.status, 'succeeded', `${sql} 应正常执行`)
    assert.equal(out.code, undefined)
  }
  assert.equal(sqlDispatches(f).length, 3, '三条业务 SQL 各派发一次')
})
