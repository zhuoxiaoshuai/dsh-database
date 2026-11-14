import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { latestPublishedByFamily } from '../src/host/sql-template-similarity.ts'

// 遍历落盘的 knowledge.json，断言“不存在两个可见同名 head”。
// 可见 = SQL 未归档且未发布隐藏的版本链 head；命令未归档。跨连接、跨方言/数据源都算同名。
const OUTPUTS = [
  'knowledge-terminal-retention',
  'knowledge-command-owner', 'knowledge-execution-adjacent',
]

/** 每个验收目录只取最新一次 run 的 store，避免历史产物干扰本次断言。 */
function latestStoreFile(dir) {
  if (!existsSync(dir)) return undefined
  const stores = readdirSync(dir).map(name => join(dir, name))
    .filter(path => path && statSync(path).isDirectory() && path.includes('store-'))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
  return stores.length ? join(stores[0], 'knowledge.json') : undefined
}

function duplicates(items) {
  const byTitle = new Map()
  for (const item of items) byTitle.set(item.title, [...(byTitle.get(item.title) || []), item.id])
  return [...byTitle.entries()].filter(([, ids]) => ids.length > 1)
}

const requested = process.argv.slice(2)
const files = requested.length
  ? requested.map(path => resolve(path))
  : [
      ...OUTPUTS.map(name => latestStoreFile(resolve('artifacts/ui', name))).filter(Boolean),
      join(homedir(), '.dsh', 'database', 'knowledge.json'),
    ].filter(existsSync)

assert.ok(files.length, '至少要有一个落盘文件可校验')

let assertions = 0
let templateHeads = 0
let commandHeads = 0
const report = []
for (const path of files) {
  const file = JSON.parse(readFileSync(path, 'utf8'))
  const templates = latestPublishedByFamily(file.templates || []).filter(item => !item.archived && !item.unpublished)
  const commands = (file.commands || []).filter(item => !item.archived)
  const templateDup = duplicates(templates)
  const commandDup = duplicates(commands)
  assert.deepEqual(templateDup, [], `${path}: visible SQL heads share a title`)
  assertions += 1
  assert.deepEqual(commandDup, [], `${path}: visible command heads share a title`)
  assertions += 1
  templateHeads += templates.length
  commandHeads += commands.length
  // 两轮验收对比用：标题集合的稳定摘要（排序后哈希），不含时间戳等易变字段。
  const digest = createHash('sha256')
    .update([...templates.map(item => `T:${item.title}`), ...commands.map(item => `C:${item.title}`)].sort().join('\n'))
    .digest('hex').slice(0, 16)
  report.push({ path, templateHeads: templates.length, commandHeads: commands.length, digest, status: 'PASS' })
  console.log(`PASS ${path} templates=${templates.length} commands=${commands.length}`)
}
console.log(JSON.stringify({ assertions, templateHeads, commandHeads, files: report }, null, 2))
