/**
 * OceanBase MySQL 实连验收：只使用本轮创建的随机表，结束只清理这些对象。
 * 没有显式提供实例时写 NOT_RUN 并以非零退出——未执行不得计为通过。
 */
import assert from 'node:assert/strict'
import { mkdir, writeFile, mkdtemp } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { ConnectionService } from '../src/host/connection-service.ts'

/** OB MySQL 自带系统库：只读探测时跳过，不作为写入目标。 */
const SYSTEM_SCHEMAS = new Set(['mysql', 'information_schema', 'performance_schema', 'sys', 'oceanbase', '__recyclebin'])
const required = ['DSH_TEST_OB_MYSQL_HOST', 'DSH_TEST_OB_MYSQL_PORT', 'DSH_TEST_OB_MYSQL_TENANT', 'DSH_TEST_OB_MYSQL_USER', 'DSH_TEST_OB_MYSQL_PASSWORD']
const report = { scope: 'OceanBase MySQL direct connection', status: 'NOT_RUN', at: new Date().toISOString(), checks: [], cleanup: 'NOT_RUN' }

await mkdir('artifacts/oceanbase-mysql', { recursive: true })
const output = resolve('artifacts/oceanbase-mysql/live-acceptance.json')
const live = process.env.DSH_TEST_OB_MYSQL_LIVE === '1'
const missing = required.filter(key => !process.env[key])

if (!live || missing.length) {
  report.reason = !live
    ? 'DSH_TEST_OB_MYSQL_LIVE 未设为 1：实连验收未执行'
    : `缺少环境变量：${missing.join(', ')}`
  await writeFile(output, JSON.stringify(report, null, 2))
  console.error(`NOT_RUN: OceanBase MySQL 实连验收未执行（${report.reason}）。设置 DSH_TEST_OB_MYSQL_LIVE=1 并提供 HOST/PORT/TENANT/USER/PASSWORD 后重跑。`)
  process.exit(1)
}

const credentials = {
  name: 'OceanBase MySQL acceptance',
  dialect: 'oceanbase-mysql',
  host: process.env.DSH_TEST_OB_MYSQL_HOST,
  port: Number(process.env.DSH_TEST_OB_MYSQL_PORT),
  tenant: process.env.DSH_TEST_OB_MYSQL_TENANT,
  cluster: process.env.DSH_TEST_OB_MYSQL_CLUSTER || '',
  database: process.env.DSH_TEST_OB_MYSQL_SCHEMA || '',
  username: process.env.DSH_TEST_OB_MYSQL_USER,
  password: process.env.DSH_TEST_OB_MYSQL_PASSWORD,
  environment: 'sit',
}
const suffix = crypto.randomUUID().replaceAll('-', '').slice(0, 12)
const writeTable = `dsh_ob_mysql_${suffix}`
const quote = name => '`' + String(name).replaceAll('`', '``') + '`'
const directory = await mkdtemp(join(resolve('artifacts/oceanbase-mysql'), 'run-'))
const service = new ConnectionService(() => true, directory, new URL('../lib/connection-worker.mjs', import.meta.url))

let connection, schema = credentials.database.trim(), targetTable = '', created = false
const run = (action, input, signal) => service.request(connection.id, connection.generation, action, input, signal)
const query = (sql, signal) => run('manual-query', { ...(schema ? { schema } : {}), sql }, signal)
const checks = report.checks

try {
  connection = await service.open(credentials, false)
  report.serverVersion = connection.version

  // 1. 连接探针：版本非空，且实例必须是 MySQL 兼容模式（Oracle 模式属于另一个数据源）。
  assert.ok(String(connection.version || '').trim(), '连接探针必须返回版本')
  const mode = await query("SHOW VARIABLES LIKE 'ob_compatibility_mode'")
  assert.equal(String(mode.rows?.[0]?.[1] || '').toUpperCase(), 'MYSQL', '该实例必须是 OceanBase MySQL 兼容模式')
  checks.push({ name: '连接探针：版本非空且兼容模式为 MYSQL', status: 'PASS', detail: { version: connection.version } })

  // 2. schemas 目录。
  const schemas = await service.catalog(connection.id, connection.generation, { kind: 'schemas' })
  assert.ok(Array.isArray(schemas.items) && schemas.items.length > 0, '至少应能列出当前账号可见的库')
  checks.push({ name: 'schemas 目录', status: 'PASS', detail: { count: schemas.items.length } })

  // 3. tables / columns / indexes 目录：取第一个非系统库里的第一张表。
  if (!schema) schema = (schemas.items.map(item => String(item.name || ''))).find(name => name && !SYSTEM_SCHEMAS.has(name.toLowerCase())) || ''
  const tables = schema ? await service.catalog(connection.id, connection.generation, { kind: 'tables', schema }) : undefined
  const firstTable = tables?.items?.[0]
  if (!schema || !firstTable) {
    checks.push({ name: 'tables / columns / indexes 目录', status: 'NOT_RUN', reason: schema ? `${schema} 中没有表，无法读取表结构。` : '实例中没有非系统库，无法定位业务表。' })
  } else {
    targetTable = String(firstTable.name || '')
    const structure = await service.catalog(connection.id, connection.generation, { kind: 'table', schema, table: targetTable })
    assert.ok(Array.isArray(structure.columns) && structure.columns.length > 0, '表结构必须返回字段')
    const indexes = await service.catalog(connection.id, connection.generation, { kind: 'indexes', schema, table: targetTable })
    assert.ok(Array.isArray(indexes.indexes?.values), '索引目录必须返回列表')
    checks.push({ name: 'tables / columns / indexes 目录', status: 'PASS',
      detail: { schema, table: targetTable, columns: structure.columns.length, indexes: indexes.indexes.values.length } })
  }

  // 4. 手工查询：常量、DECIMAL 精度保留与时间值形状。
  const one = await query('SELECT 1')
  assert.equal(Number(one.rows?.[0]?.[0]), 1, 'SELECT 1 应返回 1')
  const typed = await query("SELECT CAST('12345678901234567890.0123456789' AS DECIMAL(30,10)) AS amount, NOW() AS ts")
  assert.equal(typed.rows?.[0]?.[0], '12345678901234567890.0123456789', 'DECIMAL(30,10) 必须按原文返回')
  assert.match(String(typed.rows?.[0]?.[1]), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/, 'NOW() 必须按日期字符串返回')
  checks.push({ name: '手工查询 SELECT 1 与 DECIMAL/NOW 取值形状', status: 'PASS' })

  // 5. 分页：对上面那张表执行 LIMIT 5 OFFSET 0。
  if (!targetTable) {
    checks.push({ name: '分页 LIMIT 5 OFFSET 0', status: 'NOT_RUN', reason: '第 3 项没有定位到可读表，分页无法执行。' })
  } else {
    const page = await query(`SELECT * FROM ${quote(schema)}.${quote(targetTable)} LIMIT 5 OFFSET 0`)
    assert.ok(Array.isArray(page.rows) && page.rows.length <= 5, '分页返回行数不得超过 5')
    checks.push({ name: '分页 LIMIT 5 OFFSET 0', status: 'PASS', detail: { rows: page.rows.length } })
  }

  // 6. 取消：取消是预期结果，不能记成失败；环境不支持取消也不能伪造成通过。
  try {
    const controller = new AbortController()
    const slow = query('SELECT SLEEP(30)', controller.signal).then(() => null, error => error)
    await delay(1200)
    controller.abort()
    const outcome = await slow
    if (outcome instanceof Error) checks.push({ name: '取消长查询', status: 'PASS', detail: { code: outcome.code || '' } })
    else checks.push({ name: '取消长查询', status: 'NOT_RUN', reason: '查询在取消生效前已完成，未能验证取消路径。' })
  } catch (error) {
    // 取消链路本身抛错（例如载体会话不支持中断）时同样不算失败，但必须如实标注未验证。
    checks.push({ name: '取消长查询', status: 'NOT_RUN', reason: `取消路径不可用：${String(error?.message || error)}` })
  }

  // 7. 写入：只有显式开启时才建本轮随机表，最后必定删除。
  if (process.env.DSH_TEST_OB_MYSQL_TEST_WRITES !== '1') {
    checks.push({ name: '写入：建表/插入/更新/删除/删表', status: 'NOT_RUN', reason: '设置 DSH_TEST_OB_MYSQL_TEST_WRITES=1（仅非生产测试库）后才会执行。' })
  } else if (!schema) {
    checks.push({ name: '写入：建表/插入/更新/删除/删表', status: 'NOT_RUN', reason: '没有可用 Schema，写入验收无法执行。' })
  } else {
    const target = `${quote(schema)}.${quote(writeTable)}`
    try {
      await query(`CREATE TABLE ${target} (id INT PRIMARY KEY, note VARCHAR(64))`)
      created = true
      await query(`INSERT INTO ${target} (id, note) VALUES (1, '初始值')`)
      await query(`UPDATE ${target} SET note = '修改后' WHERE id = 1`)
      const updated = await query(`SELECT note FROM ${target} WHERE id = 1`)
      assert.equal(updated.rows?.[0]?.[0], '修改后', '更新后必须读到新值')
      await query(`DELETE FROM ${target} WHERE id = 1`)
      const counted = await query(`SELECT COUNT(*) AS total FROM ${target}`)
      assert.equal(String(counted.rows?.[0]?.[0]), '0', '删除后行数必须为 0')
      checks.push({ name: '写入：建表/插入/更新/删除/删表', status: 'PASS' })
    } finally {
      if (created) { await query(`DROP TABLE ${target}`); created = false; report.cleanup = 'PASS' }
    }
  }
  report.status = report.checks.some(check => check.status === 'NOT_RUN') ? 'PARTIAL' : 'PASS'
} catch (error) {
  report.status = 'FAIL'
  report.error = { name: error?.name || 'Error', message: String(error?.message || error) }
  report.checks.push({ name: 'acceptance run', status: 'FAIL', detail: report.error.message })
} finally {
  if (created && connection) {
    try { await query(`DROP TABLE ${quote(schema)}.${quote(writeTable)}`); report.cleanup = 'PASS' } catch (error) { report.cleanup = 'FAIL'; report.cleanupError = String(error?.message || error) }
  }
  await service.dispose()
  await writeFile(output, JSON.stringify(report, null, 2))
  console.log(JSON.stringify({ status: report.status, cleanup: report.cleanup, checks: report.checks }, null, 2))
  // PARTIAL 表示有检查项没跑（如无表可读、取消未触发）：未执行的验收不得当成通过，
  // 默认按非零退出；确需在 CI 里接受部分结果时显式设置 DSH_OB_MYSQL_ALLOW_PARTIAL=1。
  const partialAccepted = report.status === 'PARTIAL' && process.env.DSH_OB_MYSQL_ALLOW_PARTIAL === '1'
  if (report.status === 'FAIL' || report.cleanup === 'FAIL' || (report.status === 'PARTIAL' && !partialAccepted)) process.exitCode = 1
}
