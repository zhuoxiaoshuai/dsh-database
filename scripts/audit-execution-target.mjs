#!/usr/bin/env node
/**
 * 执行目标审计：找出「把连接标识当 SQL 执行目标（schema）」的下发点。
 *
 * 背景：Oracle 的 connection.database 是 Service Name（不是 Schema），
 * MySQL 的 connection.database 可能是空串；两者直接当 schema 下发，
 * 分别得到 ORA-01435 与 ER_NO_DB_ERROR(1046)。同一个错值有多个出口，
 * 逐处修必然漏，所以用一条规则把全部出口扫出来。
 *
 * 用法：
 *   node --experimental-strip-types scripts/audit-execution-target.mjs
 *   node --experimental-strip-types scripts/audit-execution-target.mjs --strict
 *
 * 退出码：默认 0（只报告）；--strict 且有致命项时 1（供 CI 阻断）。
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defaultExecutionSchema, pickDefaultSchema } from '../src/shared/workbench.ts'

const root = fileURLToPath(new URL('..', import.meta.url))
const strict = process.argv.includes('--strict')

/** 允许把「连接标识」写进 schema 的显式白名单：这些函数内部已按方言归一。 */
const SANCTIONED = /defaultExecutionSchema|pickDefaultSchema|executionTargetSchema|normalizeContext/

/** SQL 执行类动作；命中行附近出现任一即视为执行目标下发。 */
const EXECUTION_ACTIONS = [
  'query', 'manual-query', 'source-execute', 'shared-query-run', 'shared-query-explain',
  'execution-document-run', 'sql-knowledge-run', 'explain', 'browse',
]

const EXTENSIONS = ['.ts', '.tsx', '.mjs']
const SCAN_DIRS = ['src/client', 'src/host', 'src/shared']

function walk(dir) {
  const base = join(root, dir)
  let out = []
  for (const entry of readdirSync(base, { withFileTypes: true })) {
    const path = `${dir}/${entry.name}`
    if (entry.isDirectory()) out = out.concat(walk(path))
    else if (EXTENSIONS.some(extension => entry.name.endsWith(extension))) out.push(path)
  }
  return out
}

/**
 * 规则 T-1：`schema: <expr>` 的 expr 里出现裸 `.database`，且没有经过归一函数。
 * 这是本次事故的形态：连接的 Service Name / 空库被当成执行目标。
 *
 * 分两档，避免把「参数名叫 database 但调用方已归一」的写法误判成缺陷：
 *   fatal  —— 成员访问在一个连接对象上（connection.database / entry.connection.database）
 *   review —— 只是局部名/参数名叫 database，语义取决于调用方，需人工确认
 */
const CONNECTION_OBJECTS = /(?:^|[^\w$.])(?:connection|binding|row|item|entry\.connection|context)\.database\b/

function classifyExpression(expression) {
  if (CONNECTION_OBJECTS.test(expression)) return 'fatal'
  return 'review'
}

function findBareDatabaseTargets(files) {
  const fatal = [], review = []
  for (const file of files) {
    const lines = readFileSync(join(root, file), 'utf8').split(/\r?\n/)
    lines.forEach((line, index) => {
      if (/^\s*(?:\*|\/\/)/.test(line)) return
      const pattern = /\bschema\s*:\s*([^,}]+)/g
      let match
      while ((match = pattern.exec(line))) {
        const expression = match[1].trim()
        if (!/\bdatabase\b/.test(expression)) continue
        if (SANCTIONED.test(expression)) continue
        const nearby = [lines[index - 2], lines[index - 1], line, lines[index + 1], lines[index + 2]]
          .filter(Boolean).join('\n')
        const actions = EXECUTION_ACTIONS.filter(action => nearby.includes(`'${action}'`) || nearby.includes(`"${action}"`))
        const hit = { file, line: index + 1, expression, actions, text: line.trim() }
        ;(classifyExpression(expression) === 'fatal' ? fatal : review).push(hit)
      }
    })
  }
  return { fatal, review }
}

/**
 * 规则 T-2：`database: <标识符>` 把 UI 目标塞回连接对象再下发。
 * 本身合法，但目标为空串时不做前置校验就会得到 1046。
 */
function findUiTargetPassthrough(files) {
  const hits = []
  for (const file of files) {
    const lines = readFileSync(join(root, file), 'utf8').split(/\r?\n/)
    lines.forEach((line, index) => {
      if (/^\s*(?:\*|\/\/)/.test(line)) return
      const match = /\bdatabase\s*:\s*(target|schema|picked)\b/.exec(line)
      if (match) hits.push({ file, line: index + 1, expression: match[0].trim(), text: line.trim() })
    })
  }
  return hits
}

/** 方言矩阵：连接标识与「合法执行目标」的关系，用真实函数算，不靠注释猜。
 *  Schema 列表按各方言真实形态给（Oracle 是 owner、MySQL 是库名），不共用一份假数据。
 *  同时对照两条默认口径：defaultExecutionSchema（AI/文档/执行兜底）与 pickDefaultSchema（工作区选树）。
 *  两者不一致时，人工页与 AI 页会跑在不同目标上——不报错，但结果静默错位。 */
function targetMatrix() {
  const cases = [
    { label: 'oracle / service=ORCLPDB1 / user=system', schemas: ['SYS', 'SYSTEM', 'AUDSYS', 'PUBLIC', 'XDB'],
      connection: { dialect: 'oracle', database: 'ORCLPDB1', settings: { username: 'system' } } },
    { label: 'oracle / 同上 + 已保存 AUDSYS', schemas: ['SYS', 'SYSTEM', 'AUDSYS', 'PUBLIC', 'XDB'], savedSchema: 'AUDSYS',
      connection: { dialect: 'oracle', database: 'ORCLPDB1', settings: { username: 'system' } } },
    { label: 'oceanbase-oracle / db=APP / user=reader', schemas: ['SYS', 'APP', 'HR'],
      connection: { dialect: 'oceanbase-oracle', database: 'APP', settings: { username: 'reader' } } },
    { label: 'oceanbase-oracle / 同上 + 已保存 HR', schemas: ['SYS', 'APP', 'HR'], savedSchema: 'HR',
      connection: { dialect: 'oceanbase-oracle', database: 'APP', settings: { username: 'reader' } } },
    { label: 'oceanbase-oracle / db="" / user=reader', schemas: ['SYS', 'APP'],
      connection: { dialect: 'oceanbase-oracle', database: '', settings: { username: 'reader' } } },
    { label: 'oceanbase-oracle / db=ORCLPDB1（误填服务名）', schemas: ['SYS', 'APP'],
      connection: { dialect: 'oceanbase-oracle', database: 'ORCLPDB1', settings: { username: 'reader' } } },
    { label: 'mysql / db="" / user=root', schemas: ['information_schema', 'mysql', 'app', 'hippo4j_manager'],
      connection: { dialect: 'mysql', database: '', settings: { username: 'root' } } },
    { label: 'mysql / db=app / user=root', schemas: ['information_schema', 'mysql', 'app', 'hippo4j_manager'],
      connection: { dialect: 'mysql', database: 'app', settings: { username: 'root' } } },
    { label: 'redis / db=0', schemas: ['0'], connection: { dialect: 'redis', database: '0' } },
  ]
  return cases.map(({ label, schemas, savedSchema, connection }) => {
    const resolved = defaultExecutionSchema(connection)
    const picked = pickDefaultSchema({ dialect: connection.dialect, schemas, savedSchema, database: connection.database, username: connection.settings?.username })
    // 归一函数自己把 Service Name 当目标，才是真缺陷；空串是「未指定」，按数据库语义报错属预期。
    const isServiceName = connection.dialect === 'oracle' && !!resolved && resolved.toUpperCase() === String(connection.database || '').toUpperCase()
    const isBlank = !resolved && ['mysql', 'oracle', 'oceanbase-oracle'].includes(connection.dialect)
    // Oracle 未加引号的标识符按大写存储，大小写差异不算分叉。
    const divergent = resolved.toUpperCase() !== picked.toUpperCase()
    // OceanBase Oracle 的默认目标是连接配置本身，没有登录用户兜底：填错即与 Oracle 同型失败。
    const obUnbacked = connection.dialect === 'oceanbase-oracle' && !!resolved && !schemas.some(name => name.toUpperCase() === resolved.toUpperCase())
    return { label, resolved, picked, divergent, obUnbacked, verdict: isServiceName ? 'FATAL' : obUnbacked ? 'REVIEW' : isBlank ? 'DEGRADED' : 'OK' }
  })
}

/** 一个裸下发点对各方言的后果：只有 SQL 方言会真的做 Schema 切换。 */
function impactOf(hit) {
  const actions = hit.actions.length ? hit.actions.join('/') : '未识别出执行动作（需人工确认）'
  return `oracle→ORA-01435、mysql→1046（${actions}）`
}

const files = SCAN_DIRS.flatMap(walk)
const { fatal: bare, review } = findBareDatabaseTargets(files)
const passthrough = findUiTargetPassthrough(files)
const matrix = targetMatrix()

const pad = (text, width) => String(text).padEnd(width)
console.log('执行目标审计（connection 标识 vs SQL 执行目标）')
console.log(`扫描 ${files.length} 个文件：${SCAN_DIRS.join(', ')}\n`)

console.log('A. 方言矩阵：两条默认口径各自会给出什么')
console.log(`${pad('连接', 46)}${pad('defaultExecutionSchema', 24)}${pad('pickDefaultSchema', 20)}${pad('口径', 8)}判定`)
for (const row of matrix) {
  console.log(`${pad(row.label, 46)}${pad(row.resolved === '' ? "'' (空)" : row.resolved, 24)}${pad(row.picked || "'' (空)", 20)}${pad(row.divergent ? 'DIFF' : 'same', 8)}${row.verdict}`)
}

console.log('\nB. 裸用连接标识作执行目标（规则 T-1，致命）')
if (!bare.length) console.log('  无')
for (const hit of bare) {
  console.log(`  ${hit.file}:${hit.line}  schema: ${hit.expression}`)
  console.log(`      → ${impactOf(hit)}`)
  console.log(`      ${hit.text.length > 150 ? hit.text.slice(0, 150) + '…' : hit.text}`)
}

console.log('\nC. 名为 database 的目标（规则 T-1b，需人工确认调用方已归一）')
if (!review.length) console.log('  无')
for (const hit of review) {
  console.log(`  ${hit.file}:${hit.line}  schema: ${hit.expression}`)
  console.log(`      ${hit.text.length > 150 ? hit.text.slice(0, 150) + '…' : hit.text}`)
}

console.log('\nD. UI 目标透传（规则 T-2，需空值前置校验）')
if (!passthrough.length) console.log('  无')
for (const hit of passthrough) console.log(`  ${hit.file}:${hit.line}  ${hit.expression}`)

const divergentRows = matrix.filter(row => row.divergent)
console.log('\nE. 两条默认口径的差异（规则 T-3，仅提示，不阻断）')
console.log('   defaultExecutionSchema 供 AI/文档/执行兜底，pickDefaultSchema 供工作区选树。')
console.log('   两者不同只影响「还没选过目标」时的首次默认；一旦工作区选中了目标，')
console.log('   三条执行路径都必须用选中的那个值（由规则 T-1 保证）。')
if (!divergentRows.length) console.log('  无')
for (const row of divergentRows) {
  console.log(`  ${row.label}`)
  console.log(`      default=${row.resolved || "''"}  picked=${row.picked || "''"}`)
}

const unbacked = matrix.filter(row => row.obUnbacked)
console.log('\nF. OceanBase Oracle：默认目标无登录用户兜底')
if (!unbacked.length) console.log('  无')
for (const row of unbacked) {
  console.log(`  ${row.label} → 目标 ${row.resolved} 不在 Schema 列表内：与 Oracle 同型，执行必报 ORA-01435`)
}

const fatal = bare.length + matrix.filter(row => row.verdict === 'FATAL').length
const reviewTotal = review.length + matrix.filter(row => row.verdict === 'REVIEW').length
const degraded = matrix.filter(row => row.verdict === 'DEGRADED').length
console.log(`\n结论：致命 ${fatal} 项（裸下发 ${bare.length} + 矩阵 ${matrix.filter(row => row.verdict === 'FATAL').length}），`
  + `待确认 ${reviewTotal} 项，口径差异 ${divergentRows.length} 项（提示），降级 ${degraded} 项`)
console.log('口径：执行目标只能由 executionTargetSchema 解析（显式选中 → 方言默认），同一连接的三条执行路径必须同源；')
console.log('      连接的 Service Name / 空串永远不合法。修复后本脚本应报告 0 项致命、0 项待确认。')

if (strict && fatal > 0) process.exitCode = 1
