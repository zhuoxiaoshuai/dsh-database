// 生成 docs/能力矩阵.md：数据源能力、共享限额、环境权限、验收入口一律取自代码。
// 代码是唯一事实源；README 只做叙述，不复述这些数值。改动代码后运行 `npm run docs:matrix`。
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const OUTPUT = join(ROOT, 'docs', '能力矩阵.md')
const CHECK = process.argv.includes('--check')

const { supportedAllDataSources, clientWorkspaceDescriptor } = await import('../src/shared/data-sources/registry.ts')
const { supportsTableStats } = await import('../src/shared/workbench.ts')
const limits = await import('../src/shared/limits.mjs')
const { environmentLabel, canAiWrite, canManualWrite } = await import('../src/shared/connection-permission.mjs')
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))

const ENVIRONMENTS = ['sit', 'uat', 'pvt', 'unset']
const ACCEPTANCE = {
  mysql: ['test:mysql'],
  'oceanbase-mysql': ['test:ob-mysql'],
  oracle: ['test:oracle', 'test:oracle19-types', 'test:oracle-types-ui'],
  'oceanbase-oracle': ['test:ob', 'test:ob-live'],
  sqlite: ['test:sqlite'],
  sqlserver: ['test:sqlserver'],
  postgresql: ['test:postgres'],
  redis: ['test:redis'],
  kafka: ['test:kafka', 'test:kafka-readonly-ui', 'test:kafka-builder-ui'],
  nacos: ['test:nacos-live', 'test:nacos-ui'],
}

const yesNo = value => value ? '是' : '否'
const available = value => value === undefined ? '—' : yesNo(value)
const cell = value => String(value).replaceAll('|', '\\|')

for (const id of Object.keys(ACCEPTANCE)) {
  if (!pkg.scripts || !ACCEPTANCE[id].every(name => Object.hasOwn(pkg.scripts, name))) {
    throw new Error(`能力矩阵的验收入口在 package.json 中不存在：${id} -> ${ACCEPTANCE[id].join(', ')}`)
  }
}

const REQUIRED_LIMITS = [
  'DEFAULT_QUERY_ROW_LIMIT', 'DEFAULT_QUERY_PAGE_SIZE', 'RESULT_PREVIEW_MAX_ROWS',
  'RESULT_PREVIEW_MAX_BYTES', 'RESULT_PREVIEW_MAX_COLUMNS', 'SQL_FIELD_MAX_LENGTH',
  'QUERY_RESULT_BUDGET_BYTES', 'CONNECTION_REQUEST_MAX_BYTES', 'SQL_CATALOG_MAX_OFFSET',
  'AI_EXECUTE_MAX_STATEMENTS',
]
for (const name of REQUIRED_LIMITS) {
  if (!(name in limits)) throw new Error(`能力矩阵引用的限额常量已不存在：shared/limits.mjs -> ${name}`)
}

const LIMIT_MEANINGS = {
  DEFAULT_QUERY_ROW_LIMIT: '查询与对象浏览的单次返回行数，也是服务端行上限',
  DEFAULT_QUERY_PAGE_SIZE: '对象浏览与人工查询自动分页的步长',
  RESULT_PREVIEW_MAX_ROWS: '执行回执与历史保留的预览行数',
  RESULT_PREVIEW_MAX_BYTES: '单条预览的字节预算',
  RESULT_PREVIEW_MAX_COLUMNS: '单条预览的列数上限',
  SQL_FIELD_MAX_LENGTH: '单条 SQL 文本的长度上限',
  QUERY_RESULT_BUDGET_BYTES: '单页结果的内存预算，超出按行截断',
  CONNECTION_REQUEST_MAX_BYTES: '普通请求体的字节预算',
  SQL_CATALOG_MAX_OFFSET: '目录分页允许的最大偏移',
  AI_EXECUTE_MAX_STATEMENTS: 'AI 一次调用可提交的最大语句数',
}

const mib = bytes => bytes % (1024 * 1024) === 0 ? `${bytes / (1024 * 1024)} MiB` : `${bytes} B`
const kib = bytes => bytes % 1024 === 0 ? `${bytes / 1024} KiB` : `${bytes} B`

const lines = []
lines.push('# 能力矩阵', '')
lines.push('> 本文件由 `scripts/gen-capability-matrix.mjs` 从代码生成，**不要手工编辑**。')
lines.push('> 改动数据源能力、共享限额或环境权限后运行 `npm run docs:matrix`；`npm run check` 会校验本文件与代码一致。', '')

const IDENTIFIER_LABEL = { '`': '反引号', '"': '双引号', '[]': '方括号' }
const identifier = quote => IDENTIFIER_LABEL[quote] ?? quote

lines.push('## 数据源', '')
lines.push('| 数据源 | 显示名 | 族 | 默认端口 | 对象树 | 结构维护 | 单次页大小 |')
lines.push('| --- | --- | --- | --- | --- | --- | --- |')
for (const id of supportedAllDataSources) {
  const source = clientWorkspaceDescriptor(id)
  lines.push(`| \`${source.id}\` | ${cell(source.displayName)} | ${source.family} | ${source.defaultPort ?? '—'} | ${yesNo(source.showsSchemaTree)} | ${available(source.supportsStructureMaintenance)} | ${source.family === 'sql' ? limits.DEFAULT_QUERY_PAGE_SIZE : '—'} |`)
}
lines.push('')

const sqlSources = supportedAllDataSources.map(id => clientWorkspaceDescriptor(id)).filter(source => source.family === 'sql')
if (sqlSources.length) {
  lines.push('## SQL 方言', '')
  lines.push('| 数据源 | 标识符 | 分页子句（示例） | 执行计划前缀 | 字段注释 | 展示索引 | 表统计 | 格式化语言 |')
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |')
  for (const source of sqlSources) {
    lines.push(`| \`${source.id}\` | ${identifier(source.identifierQuote)} | \`${cell(source.pageClause(limits.DEFAULT_QUERY_PAGE_SIZE, 0))}\` | \`${cell(source.explainPrefix)}\` | ${available(source.supportsColumnComment || source.inlineColumnComment)} | ${available(source.supportsShowIndex)} | ${yesNo(supportsTableStats(source.id))} | ${source.formatterLanguage} |`)
  }
  lines.push('')
}

lines.push('## 共享限额', '')
lines.push('| 常量 | 值 | 含义 |')
lines.push('| --- | --- | --- |')
for (const name of REQUIRED_LIMITS) {
  const value = limits[name]
  const rendered = name === 'QUERY_RESULT_BUDGET_BYTES' ? `${value}（${mib(value)}）`
    : name === 'CONNECTION_REQUEST_MAX_BYTES' || name === 'RESULT_PREVIEW_MAX_BYTES' ? `${value}（${kib(value)}）`
      : String(value)
  lines.push(`| \`${name}\` | ${rendered} | ${LIMIT_MEANINGS[name]} |`)
}
lines.push('')

lines.push('## 环境权限', '')
lines.push('| 环境 | 标签 | AI 查询 | AI 写入 | AI 结果脱敏 | 人工 SQL | 网格改数／结构维护 |')
lines.push('| --- | --- | --- | --- | --- | --- | --- |')
for (const env of ENVIRONMENTS) {
  const aiWrite = canAiWrite(env)
  lines.push(`| \`${env}\` | ${cell(environmentLabel[env])} | 是 | ${aiWrite ? '是' : '只读'} | ${aiWrite ? '否' : '是'} | 按数据库账号权限 | ${canManualWrite(env) ? '是' : '只读'} |`)
}
lines.push('')

lines.push('## 验收入口', '')
lines.push('| 数据源 | 命令 |')
lines.push('| --- | --- |')
for (const id of supportedAllDataSources) {
  lines.push(`| \`${id}\` | ${ACCEPTANCE[id].map(name => `\`npm run ${name}\``).join('<br>')} |`)
}
lines.push('')
lines.push(`验收脚本的存在不等于真实环境已跑通：真实实例验收记录以 \`artifacts/\` 下的报告为准，缺失时一律按 \`NOT_RUN\` 记录。`, '')

const text = lines.join('\n')
const previous = CHECK ? readFileSync(OUTPUT, 'utf8') : ''
if (CHECK) {
  if (previous !== text) {
    console.error(`docs/能力矩阵.md 与代码不一致。运行 npm run docs:matrix 重新生成。`)
    process.exitCode = 1
  } else {
    console.log('docs/能力矩阵.md 与代码一致。')
  }
} else {
  writeFileSync(OUTPUT, text)
  console.log(`已生成 docs/能力矩阵.md（${supportedAllDataSources.length} 个数据源）。`)
}
