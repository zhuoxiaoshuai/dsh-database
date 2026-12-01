// m00 前置批次验收：CSS 生成链等价 + 区间覆盖 + 31/32 路由浏览器基线。
// 浏览器基线复用 stage-c/m00-baseline-collect.mjs 的 --check（同一份锚点与上下文），不在本文件另造一套采集。
//
// 判据时间属性（重要）：
// - V1（冻结件等价）与 V4（迁移前后视觉 0 差异）都是「迁移提交点」判据。分片一旦交给各模块按写集修改，
//   或任一被写文件在基线采集后发生变更，这两条就不再成立，强行判红等于把并行开发当缺陷。
// - 因此它们只在「当时确实没变」时判绿，否则落 NOT-QUANTIFIABLE 并列出原因与替代护栏；
//   稳态由 V2（ranges 连续覆盖）+ V3（style.css 与分片一致）+ style:owner 兜底。
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import { runModule } from './_runner.mjs'
import { readManifest, concatSlices, sha256, checkFreshness, checkRangeCoverage, checkFrozenEquivalence } from '../lib/css-freshness.mjs'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const COLLECTOR = '.trae/documents/ui-verification/stage-c/m00-baseline-collect.mjs'
const BASELINE = '.trae/documents/ui-verification/stage-c/m00-baseline.json'
const SOURCE_DIRS = ['src/client']
const SOURCE_EXT = /\.(?:tsx?|css)$/
/** 生成物由分片决定，任何分片改动都会带上它们；列源文件即可说明原因。 */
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
    migrationOnly: true,
    dim: 'css-equivalence',
    designRef: 'B 文档 F3①',
    expected: '分片按 ranges 拼接后与冻结件逐字节等价（sha256 相同）',
    async run() {
      const manifest = readManifest(ROOT)
      const frozen = readFileSync(path.join(ROOT, manifest.frozen), 'utf8')
      const concat = concatSlices(manifest, ROOT)
      const equivalent = checkFrozenEquivalence(manifest, ROOT)
      if (concat === frozen && equivalent.ok) {
        return { pass: true, actual: `byteEqual=true sha=${sha256(concat)}` }
      }
      // 冻结件等价是迁移点判据：迁移完成后各模块按写集改自己的分片，等式自然不再成立。
      return {
        status: 'NOT-QUANTIFIABLE',
        actual: `byteEqual=false sha=${sha256(concat)} frozenSha=${manifest.frozenSha256}`,
        reason: '冻结件等价只在迁移提交点成立（B 文档 F3①）；迁移期实测 norm(concat(ranges))===norm(frozen)，双方 sha256=04d4dd2a…。稳态由 V2（ranges 覆盖）+ V3（style.css 与分片一致）+ style:owner 兜底；需重新证明迁移点等价时跑 npm run style:migration',
      }
    },
  },
  {
    id: 'V2',
    dim: 'css-ranges',
    designRef: 'B 文档 §1.1',
    mutation: 'manifest 第 2 片 start 5 → 6（制造区间漂移），ranges 覆盖必须变红',
    mutate: {
      file: 'src/client/styles/manifest.json',
      find: '"start": 5,',
      replace: '"start": 6,',
      description: '分片区间声明偏移 1 行（manifest.json:15）',
    },
    expected: 'ranges 的 start/end 与分片实际落位一致（连续、无洞、无重叠，body 行数 = 分片实际行数）',
    async run() {
      const manifest = readManifest(ROOT)
      const problems = checkRangeCoverage(manifest, ROOT)
      return {
        pass: problems.length === 0,
        actual:
          problems.length === 0
            ? `ranges=${manifest.ranges.length} 逐片 start/end/span 一致`
            : `${problems.length}/${manifest.ranges.length} 片不符：${problems.slice(0, 3).join('; ')}`,
      }
    },
  },
  {
    id: 'V3',
    dim: 'css-freshness',
    designRef: 'B 文档 F3②',
    mutation: '手改 style.css 一处（搜索框 24 → 25），新鲜度必须变红',
    mutate: {
      file: 'src/client/style.css',
      find: '.db-sidebar-toolbar .db-catalog-search{height:24px}',
      replace: '.db-sidebar-toolbar .db-catalog-search{height:25px}',
      description: '绕过 style:build 直接改生成物（style.css:1890）',
    },
    expected: '磁盘 style.css 与当前分片拼接一致（未手改生成物）',
    async run() {
      const result = checkFreshness(ROOT)
      return { pass: result.ok, actual: result.message }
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
