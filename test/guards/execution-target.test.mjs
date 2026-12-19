import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { executionTargetSchema } from '../../src/shared/workbench.ts'

const root = fileURLToPath(new URL('../../', import.meta.url))
const read = path => readFileSync(join(root, path), 'utf8')

/** 2026-12-01：Oracle 全库 1425、MySQL 全库 1046 的共同根因是「连接标识当执行目标」，
 *  这里同时钉住解析语义（值对不对）与下发路径（有没有绕过解析器）。 */

test('oracle never takes the Service Name as an execution target', () => {
  const connection = { dialect: 'oracle', database: 'ORCLPDB1', settings: { username: 'system' } }
  // 未给目标：落到登录用户，而不是 Service Name。
  assert.equal(executionTargetSchema(connection), 'system')
  // 工作区选中的 Schema 优先。
  assert.equal(executionTargetSchema(connection, 'AUDSYS'), 'AUDSYS')
  // 显式给出的值一律信任：没法从字面区分 Service Name 与同名 Schema（真实环境会撞名）。
  // 服务名不进执行目标，靠“入口不再读 connection.database”保证，不在解析器做事后猜测。
  assert.equal(executionTargetSchema(connection, 'ORCLPDB1'), 'ORCLPDB1')
  // 空值等于未指定。
  assert.equal(executionTargetSchema(connection, '   '), 'system')
  assert.equal(executionTargetSchema(connection, null), 'system')
})

test('oracle without a login name degrades to empty instead of the service name', () => {
  const connection = { dialect: 'oracle', database: 'ORCLPDB1' }
  assert.equal(executionTargetSchema(connection), '')
})

test('oceanbase oracle keeps the configured default schema and its explicit target', () => {
  const connection = { dialect: 'oceanbase-oracle', database: 'APP', settings: { username: 'reader' } }
  // OB 的 database 就是默认 Schema，与 Oracle 的 Service Name 语义不同。
  assert.equal(executionTargetSchema(connection), 'APP')
  assert.equal(executionTargetSchema(connection, 'HR'), 'HR')
  assert.equal(executionTargetSchema(connection, ' app '), 'app')
  // 留空走登录用户，不会像 MySQL 一样得到 1046。
  assert.equal(executionTargetSchema({ dialect: 'oceanbase-oracle', database: '', settings: { username: 'reader' } }), '')
})

test('mysql keeps the selected database and stays empty when nothing is declared', () => {
  assert.equal(executionTargetSchema({ dialect: 'mysql', database: 'app', settings: { username: 'root' } }), 'app')
  // 空库不猜默认库：猜错会把 1046 变成 1146，文案在驱动层转成可操作提示。
  assert.equal(executionTargetSchema({ dialect: 'mysql', database: '', settings: { username: 'root' } }), '')
  assert.equal(executionTargetSchema({ dialect: 'mysql', database: '' }, 'biz'), 'biz')
})

test('non-sql sources never receive an execution schema', () => {
  // Redis 的 database 是逻辑库序号；Kafka / Nacos 没有 schema 概念。
  assert.equal(executionTargetSchema({ dialect: 'redis', database: '0' }), '')
  assert.equal(executionTargetSchema({ dialect: 'redis', database: '0' }, '0'), '')
  assert.equal(executionTargetSchema({ dialect: 'kafka', database: '' }, 'x'), '')
  assert.equal(executionTargetSchema({ dialect: 'nacos', database: '' }, 'x'), '')
})

test('every execution entry resolves the target through the shared resolver', () => {
  // 这些文件就是错值的全部出口；任何一个绕过解析器都会重演 1425 / 1046。
  const entries = [
    'src/client/connection-bridge.ts',
    'src/client/knowledge-sql-request.ts',
    'src/client/sql-workspace-tab.tsx',
    'src/host/data-sources/sql-execution.ts',
  ]
  for (const path of entries) {
    const text = read(path)
    assert.match(text, /executionTargetSchema/, `${path} must resolve the target through executionTargetSchema`)
    assert.doesNotMatch(text, /\bschema\s*:\s*[^,}]*\b(?:connection|binding|entry\.connection)\.database\b/,
      `${path} must not hand the raw connection database to the driver`)
  }
})

test('no source file hands a raw connection database to a driver as the target', () => {
  const walk = dir => readdirSync(join(root, dir), { withFileTypes: true })
    .flatMap(entry => entry.isDirectory() ? walk(`${dir}/${entry.name}`)
      : ['.ts', '.tsx', '.mjs'].some(extension => entry.name.endsWith(extension)) ? [`${dir}/${entry.name}`] : [])
  const offenders = ['src/client', 'src/host', 'src/shared'].flatMap(walk).flatMap(file =>
    read(file).split(/\r?\n/).flatMap((line, index) => {
      if (/^\s*(?:\*|\/\/)/.test(line)) return []
      if (/defaultExecutionSchema|pickDefaultSchema|executionTargetSchema|normalizeContext/.test(line)) return []
      return /\bschema\s*:\s*[^,}]*\b(?:connection|binding|row|item|entry\.connection)\.database\b/.test(line)
        ? [`${file}:${index + 1}  ${line.trim()}`] : []
    }))
  assert.deepEqual(offenders, [], `raw connection database must never be used as an execution target:\n${offenders.join('\n')}`)
})
