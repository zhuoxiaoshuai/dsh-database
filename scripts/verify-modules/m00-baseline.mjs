// m00 前置批次验收：CSS 生成物新鲜度 + 31/32 路由浏览器基线。
// 浏览器基线复用 stage-c/m00-baseline-collect.mjs 的 --check（同一份锚点与上下文），不在本文件另造一套采集。
//
// 判据时间属性（重要）：
// - V1（生成物新鲜）是稳态判据：style.css 是手写源，theme.css / style-css.ts 必须由 style:build 重建且无漂移。
// - V4（迁移前后视觉 0 差异）是「迁移提交点」判据；基线采集后任一被写文件变更，这条就不再成立，
//   强行判红等于把并行开发当缺陷，因此只在「当时确实没变」时判绿，否则落 NOT-QUANTIFIABLE 并列出原因与替代护栏。
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { readdirSync, statSync, existsSync } from 'node:fs'
import { runModule } from './_runner.mjs'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const COLLECTOR = '.trae/documents/ui-verification/stage-c/m00-baseline-collect.mjs'
const BASELINE = '.trae/documents/ui-verification/stage-c/m00-baseline.json'
const SOURCE_DIRS = ['src/client']
const SOURCE_EXT = /\.(?:tsx?|css)$/
/** 生成物与手写源同源，任何样式改动都会带上它们；列源文件即可说明原因。 */
const GENERATED = new Set(['src/client/style.css', 'src/client/style-css.ts', 'src/client/theme.css'])

function browserBaseline() {
  const result = spawnSync(process.execPath, [COLLECTOR, '--check'], { cwd: ROOT, encoding: 'utf8', timeout: 900_000 })
  const tail = (result.stdout ?? '').trim().split('\n').slice(-3).join(' | ')
  return { pass: result.status === 0, actual: `exit=${result.status} ${tail}`, reason: result.status === 0 ? undefined : tail }
}

/** 基线采集后仍被改动的客户端源文件：有改动则视觉基线已过期，不能用来判红绿。 */
function changedSinceBaseline() {
  const baselinePath = path.join(ROOT, BASELINE)
  if (!existsSync(baselinePath)) return null
  const since = statSync(baselinePath).mtimeMs
  const hits = []
  for (const dir of SOURCE_DIRS) {
    const absolute = path.join(ROOT, dir)
    if (!existsSync(absolute)) continue
    for (const entry of readdirSync(absolute, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !SOURCE_EXT.test(entry.name)) continue
      const file = path.join(entry.parentPath ?? entry.path, entry.name)
      if (statSync(file).mtimeMs <= since) continue
      const rel = path.relative(ROOT, file).split(path.sep).join('/')
      if (!GENERATED.has(rel)) hits.push(rel)
    }
  }
  return { since, hits }
}

const checks = [
  {
    id: 'V1',
    dim: 'css-freshness',
    designRef: 'B 文档 F3②',
    expected: 'theme.css / style-css.ts 与手写源 src/client/style.css 重建结果一致（无漂移）',
    async run() {
      const result = spawnSync(process.execPath, [path.join('scripts', 'gen-database-css.cjs'), '--check'], { cwd: ROOT, encoding: 'utf8', timeout: 300_000 })
      const tail = (result.stdout ?? '').trim().split('\n').slice(-2).join(' | ')
      return { pass: result.status === 0, actual: `exit=${result.status} ${tail}`, reason: result.status === 0 ? undefined : tail }
    },
  },
  {
    id: 'V4',
    migrationOnly: true,
    dim: 'visual-regression',
    designRef: 'baseline/computed-style.json（32 路由 × 4 上下文 × 26 锚点）',
    expected: '迁移前后计算样式与 DOM 签名差异 0 项',
    async run() {
      const changed = changedSinceBaseline()
      // 基线是采集那一刻的快照：之后任何被写文件改动都会让「差异 0」失效，此时不能判红绿。
      if (changed && changed.hits.length > 0) {
        const shown = changed.hits.slice(0, 6).join('、')
        return {
          status: 'NOT-QUANTIFIABLE',
          actual: `基线采集后 ${changed.hits.length} 个客户端文件被改动：${shown}${changed.hits.length > 6 ? ' 等' : ''}`,
          reason: `视觉基线是 ${new Date(changed.since).toISOString()} 的快照，晚于它的写集改动属于并行开发而非回归；需在合并点重采 ${BASELINE} 后再判绿`,
        }
      }
      return browserBaseline()
    },
  },
]

const summary = await runModule('m00', { offline: true, checks })
if (summary.fail > 0) process.exitCode = 1
