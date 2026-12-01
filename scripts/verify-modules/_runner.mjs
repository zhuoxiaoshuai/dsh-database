// 模块验收执行器：启动宿主 → 注入夹具 → 按视口/主题遍历 → 收集断言 → 清理 → 写 verify-report/<id>.json。
// 状态桶（E §0）：PASS / FAIL / NOT-QUANTIFIABLE / UNVERIFIED-mutation / DESIGN-GAP。
// DESIGN-GAP 单独列示，不计 pass 也不计 fail（设计稿未定义该元素时既不能判绿也不能判红）。
// 脚本未交付或夹具未接 build 契约时输出 `na: 未实现`：na > 0 一律判「未通过」，退出码非 0，
// 只有显式设置 VERIFY_ALLOW_NA=1 时才放行（用于明知未接夹具的中间批次，不得作为验收口径）。
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { execSync, spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { launchBrowser } from '../lib/browser.mjs'
import { mutationEvidenceFingerprint, mutationEvidenceMatches } from '../lib/acceptance-gates.mjs'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const MODULE_ID = /^m(0\d|1[0-4])$/
const VERIFY_DIR = 'scripts/verify-modules'
const REPORT_DIR = 'verify-report'
const PASS = 'PASS'
const FAIL = 'FAIL'
const NOT_QUANTIFIABLE = 'NOT-QUANTIFIABLE'
const UNVERIFIED = 'UNVERIFIED-mutation'
const DESIGN_GAP = 'DESIGN-GAP'
// 第五种状态：实测有读数且判绿，但判据在静态变异下不可翻转（例如「两次展开态高度差」）。
// 它既不算 pass（没做过改坏→红→还原→复绿），也不算待取证（继续排队等一把不存在的刀），
// 必须在 check 上显式声明 nonVariant 原因，否则仍按 UNVERIFIED 处理。
const NON_VARIANT = 'NON-VARIANT'
// 模块级状态：na（断言一条没跑或运行期崩了）既不算 pass 也不算 fail，但必须让整体判为未通过。
const NA = 'NA'
const ALLOW_NA = process.env.VERIFY_ALLOW_NA === '1'
// 报告模式（--report-only）：照常出表但退出码恒 0，并在报告里写 gateRun=false。
// 默认严格模式不放宽；gateRun=false 的报告永远不能当出包依据。
const REPORT_ONLY = process.env.VERIFY_REPORT_ONLY === '1'

function withTimeout(promise, ms, id) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`${id} 超时（${ms}ms）`)), ms).unref?.()),
  ])
}

function ensureFreshness() {
  const result = spawnSync(process.execPath, ['scripts/gen-database-css.cjs', '--check'], { cwd: ROOT, encoding: 'utf8' })
  if (result.status === 0) return null
  return (result.stdout || result.stderr || 'style.css 与分片不一致').trim()
}

function normalizeStatus(check, output) {
  const raw = output?.status
  if (raw === PASS || raw === FAIL || raw === NOT_QUANTIFIABLE || raw === UNVERIFIED) return raw
  if (typeof raw === 'string' && raw.startsWith(DESIGN_GAP)) return raw
  return output?.pass ? PASS : FAIL
}

const DESIGN_GAP_RE = /^(DESIGN-GAP-D\d+)\b\s*(.*)$/

/**
 * 断言返回的 designGaps 每项既可以是字符串「DESIGN-GAP-D21 页级标题：原因」，
 * 也可以是对象 { id, title, reason, keep, guardrail }。
 * DESIGN-GAP 是第四种状态桶：不判绿、不判红，只在摘要与报告里显式列示。
 */
function parseDesignGap(check, entry) {
  const fields = typeof entry === 'string' ? { text: entry } : (entry ?? {})
  const text = String(fields.text ?? `${fields.id ?? ''} ${fields.title ?? ''}：${fields.reason ?? ''}`).trim()
  const matched = DESIGN_GAP_RE.exec(text)
  const status = fields.id?.startsWith(DESIGN_GAP) ? fields.id : (matched?.[1] ?? `${DESIGN_GAP}-${check.id}`)
  const rest = matched ? matched[2] : (fields.title ?? text)
  const cut = rest.indexOf('：')
  const expected = fields.title ?? (cut >= 0 ? rest.slice(0, cut) : rest)
  const reason = fields.reason ?? (cut >= 0 ? rest.slice(cut + 1) : '设计稿未定义')
  // 「保留实现值」优先取缺口文案里的「实现现值 …」，否则退回整段原因。
  const keepMatch = /实现现值\s*([^，；。）)]+)/.exec(text)
  return {
    id: `${check.id}#${status}`,
    dim: check.dim,
    expected: `${status} ${expected}`.trim(),
    designRef: status,
    status,
    reason,
    actual: fields.keep ?? keepMatch?.[1] ?? (cut >= 0 ? rest.slice(cut + 1) : reason),
    guardrail: fields.guardrail ?? '见对应断言的替代判据（expected）',
  }
}

function aggregate(checks, records) {
  return checks.map((check) => {
    const own = records.filter((r) => r.id === check.id)
    const failed = own.filter((r) => r.status === FAIL || r.status === UNVERIFIED)
    const design = own.find((r) => r.status.startsWith(DESIGN_GAP))
    const nq = own.find((r) => r.status === NOT_QUANTIFIABLE)
    const passed = own.find((r) => r.status === PASS)
    const nonVariant = own.find((r) => r.status === NON_VARIANT)
    // 「当前视口不适用」不等于整条不可量化：只要有一个视口真跑通且无失败，就记 PASS。
    // own 为空 = 这条断言本轮压根没有执行记录，必须判 NOT_QUANTIFIABLE，
    // 旧写法的兜底 `: PASS` 会把「没跑」直接记成绿。
    const status = failed.length > 0 ? FAIL : passed ? PASS : nonVariant ? NON_VARIANT : design ? design.status : NOT_QUANTIFIABLE
    return {
      ...own[0],
      id: check.id,
      status,
      ran: own.length > 0,
      mutation: check.mutation,
      mutationVerified: own.some((r) => r.mutationVerified === true),
      actual: own.length === 0 ? '本轮没有执行记录' : failed[0]?.actual ?? passed?.actual ?? own[0]?.actual ?? '',
    }
  })
}

function summarize(id, assertions, extras = {}) {
  // pass 只统计「已通过变异取证」的断言。实测绿但没做过「改坏→红→还原→复绿」的，
  // 在 runModuleInternal 里已统一降级为 UNVERIFIED，绝不并进 pass。
  const passed = assertions.filter((a) => a.status === PASS)
  // UNVERIFIED-mutation 是「没做变异取证」，不是红：混进 failed 会把全绿项读成一屏红，
  // 红项清单就失去意义。两者分开计数，状态判定只用真红 + na。
  const failed = assertions.filter((a) => a.status === FAIL).length
  // 声明了但本轮没有执行记录的断言记 skipped，并计入 na：没跑就不许算通过。
  const skipped = assertions.filter((a) => a.ran === false).length
  // 被排除出阻塞清单的条目必须在报告头逐条可见：只报一个数字，等于把局限变成无人过问的赦免。
  const nonVariantEntries = assertions
    .filter((a) => a.status === NON_VARIANT)
    .map((a) => ({ id: a.id, reason: a.nonVariantReason ?? a.mutation ?? '未写明原因' }))
  // 条数必须与 check 声明的 nonVariant 数量相等：少了是报表漏项，多了是凭空贴标，一律报错而不是照常出报告。
  if (typeof extras.nonVariantDeclared === 'number' && extras.nonVariantDeclared !== nonVariantEntries.length) {
    throw new Error(`nonVariant 报告头与声明不一致：声明 ${extras.nonVariantDeclared} 条，` +
      `报告头 ${nonVariantEntries.length} 条（报告头 ids=${nonVariantEntries.map((item) => item.id).join(',') || '无'}）`)
  }
  const summary = {
    id,
    assertions: assertions.length,
    // 四个真实计数：只报 pass 会把「一条没跑」也读成绿，所以 executed / skipped / na / failed 必须并列。
    executed: assertions.length - skipped,
    skipped,
    na: skipped,
    failed,
    pass: passed.length,
    // pass 与 passVerified 恒等：没取证的断言进不了 pass（口径见文件头）。
    passVerified: passed.length,
    fail: failed,
    notQuantifiable: assertions.filter((a) => a.status === NOT_QUANTIFIABLE).length,
    unverifiedMutation: assertions.filter((a) => a.status === UNVERIFIED).length,
    // 已声明不可变异（静态刀无法翻转）的条目：单列计数，不混进 pass / unverified。
    nonVariant: nonVariantEntries.length,
    // 报告头正文：每条 id + 一句理由，不进 pass、不进 gate，但必须一眼可见。
    nonVariantEntries,
    designGap: assertions.filter((a) => a.status.startsWith(DESIGN_GAP)).length,
    ...extras,
  }
  // 有失败 → FAIL；有断言没跑（na / skipped / 一条都没执行）→ NA；
  // 跑了但一条都没能判 PASS（全在缺变异取证清单里）→ UNVERIFIED；以上都没有才是 PASS。
  const computed = summary.failed > 0 ? FAIL
    : summary.na > 0 || summary.skipped > 0 || summary.executed === 0 ? NA
      : summary.pass === 0 && summary.unverifiedMutation > 0 ? UNVERIFIED
        : PASS
  summary.status = extras.status ?? computed
  // na 是「没跑或跑崩」的行数，跳过执行的断言也一并计入，别让 skipped 藏在另一个字段里被忽略。
  if (typeof summary.naLines === 'number') summary.na = summary.skipped + summary.naLines
  return summary
}

/** 实测值可能是对象，直接拼接会打成 [object Object]，报告里就丢了证据。 */
function brief(value, limit = 400) {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  return text && text.length > limit ? `${text.slice(0, limit)}…` : String(text)
}

function printSummary(summary, assertions, na) {
  console.log(`[${summary.id}] status=${summary.status} assertions=${summary.assertions} ` +
    `executed=${summary.executed} skipped=${summary.skipped} na=${summary.na} failed=${summary.failed} ` +
    `pass=${summary.pass}（均已变异取证） ` +
    `notQuantifiable=${summary.notQuantifiable} unverifiedMutation=${summary.unverifiedMutation} ` +
    `nonVariant=${summary.nonVariant ?? 0} designGap=${summary.designGap}` +
    (summary.staleCss ? ' staleCss=true（非验收结论）' : '') +
    (summary.productChangedDuringRun ? ` productChangedDuringRun=true（${(summary.productChangedKeys ?? []).join('/')} 在跑期间变化，不计通过）` : ''))
  const unverifiedOnly = assertions.filter((a) => a.status === UNVERIFIED)
  if (unverifiedOnly.length > 0) {
    console.log(`[${summary.id}] 实测绿但未做变异取证（UNVERIFIED，不计入 pass、不计入红）：`)
    for (const item of unverifiedOnly) {
      console.log(`  - ${item.id} | 计划变异=${item.mutation ?? '未声明'} | 实测=${brief(item.actual)}`)
    }
  }
  const failures = assertions.filter((a) => a.status === FAIL)
  // 报告头自证：被排除出阻塞清单的条目逐条列在这里，理由取自 check 声明，不必回脚本翻。
  if (summary.nonVariant > 0) {
    console.log(`[${summary.id}] NON-VARIANT ${summary.nonVariant} 条（不计入 pass、不进 gate 阻塞清单）：`)
    for (const item of summary.nonVariantEntries ?? []) {
      console.log(`  - ${item.id} | ${item.reason}`)
    }
  }
  if (failures.length > 0) {
    console.log(`[${summary.id}] fail:`)
    for (const item of failures) {
      console.log(`  - ${item.id} | 期望=${brief(item.expected, 200)} | 实测=${brief(item.actual)}${item.reason ? ` | 判红原因=${item.reason}` : ''}`)
    }
  }
  if (summary.designGap > 0) {
    console.log(`[${summary.id}] designGap:`)
    for (const item of assertions.filter((a) => a.status.startsWith(DESIGN_GAP))) {
      console.log(`  - ${item.status} | ${item.expected} | 原因=${item.reason ?? '设计稿未定义'} | 保留实现值=${item.actual} | 替代护栏=${item.guardrail ?? '无'}`)
    }
  }
  if (summary.notQuantifiable > 0) {
    console.log(`[${summary.id}] notQuantifiable:`)
    for (const item of assertions.filter((a) => a.status === NOT_QUANTIFIABLE)) {
      console.log(`  - ${item.id} | ${item.expected} | 原因=${item.reason ?? '未给出'} | 实测=${brief(item.actual)}`)
    }
  }
  for (const line of na) console.log(`[${summary.id}] na: ${line}`)
}

/* ------------------------------------------------------------------ *
 * 产物指纹：让每份报告自证「跑的是哪版产物」
 *
 * 口径：
 * - styleCssSha / styleCssBytes：运行时实际注入的 src/client/style.css；
 * - styleCssTsSha / styleCssTsBytes：生成物 src/client/style-css.ts（宿主打包时读它）；
 * - slicesManifestSha：manifest.json + 267 个 .css 分片，按文件名升序串联文件名与内容后取
 *   sha256。之所以不单独取 manifest.json：manifest 只记区间与归属，分片内容被手改时它不变；
 *   串联全量分片才能反映「有没有人改过切片」；
 * - sourceTreeSha：src/** 下全部参与构建的源文件（.ts/.tsx/.js/.jsx/.mjs/.cjs/.css/.json），
 *   按相对路径升序串联「路径 + 内容」后取 sha256，另记 sourceFileCount。
 *   口径：style.css 与 style-css.ts 本身就在 src/** 内，所以三份样式指纹是 sourceTreeSha 的子集。
 *   样式改动会同时触发两组指纹（正常）；反过来 sourceTreeSha 变而 styleCssSha/styleCssTsSha
 *   不变，只可能是 TSX/TS/JS 等非样式源文件被改动——这类改动以前完全不可见。
 * 跑前记一次、写报告前回读一次；任一指纹变化即 productChangedDuringRun=true，
 * 该报告不得计入通过（status 直接置 UNTRUSTWORTHY）。
 * ------------------------------------------------------------------ */
const PRODUCT_ARTIFACTS = {
  styleCss: 'src/client/style.css',
  styleCssTs: 'src/client/style-css.ts',
}
const SOURCE_ROOT = 'src'
const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.css', '.json'])
const SOURCE_SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'out', '.cache', 'coverage'])
const SOURCE_SKIP_SUFFIXES = ['.tmp', '.temp', '.log', '.bak', '.orig', '.swp', '.map']
let PRODUCT_BEFORE = null

function readArtifact(relative) {
  const buffer = fs.readFileSync(path.join(ROOT, relative))
  return { sha: createHash('sha256').update(buffer).digest('hex'), bytes: buffer.length }
}

function slicesFingerprint() {
  const dir = path.join(ROOT, 'src/client/styles')
  const names = fs.readdirSync(dir)
    .filter((name) => name.endsWith('.css') || name === 'manifest.json')
    .sort()
  const hash = createHash('sha256')
  for (const name of names) {
    // 文件名参与哈希：增删/改名同样改变指纹。
    hash.update(name).update('\0').update(fs.readFileSync(path.join(dir, name))).update('\0')
  }
  return { sha: hash.digest('hex'), count: names.length }
}

function collectSourceFiles(dir, acc) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (!SOURCE_SKIP_DIRS.has(entry.name)) collectSourceFiles(full, acc)
      continue
    }
    if (!entry.isFile()) continue
    const lower = entry.name.toLowerCase()
    if (SOURCE_SKIP_SUFFIXES.some((suffix) => lower.endsWith(suffix))) continue
    if (!SOURCE_EXTENSIONS.has(path.extname(lower))) continue
    acc.push(full)
  }
}

/** src/** 源码树指纹：按相对路径升序串联「路径 + 内容」，路径统一用 / 保证跨平台稳定。 */
function sourceTreeFingerprint() {
  const files = []
  collectSourceFiles(path.join(ROOT, SOURCE_ROOT), files)
  const relatives = files
    .map((file) => path.relative(ROOT, file).split(path.sep).join('/'))
    .sort()
  const hash = createHash('sha256')
  for (const relative of relatives) {
    hash.update(relative).update('\0').update(fs.readFileSync(path.join(ROOT, relative))).update('\0')
  }
  return { sha: hash.digest('hex'), count: relatives.length }
}

function productFingerprint() {
  const styleCss = readArtifact(PRODUCT_ARTIFACTS.styleCss)
  const styleCssTs = readArtifact(PRODUCT_ARTIFACTS.styleCssTs)
  const slices = slicesFingerprint()
  const sourceTree = sourceTreeFingerprint()
  return {
    styleCssSha: styleCss.sha,
    styleCssBytes: styleCss.bytes,
    styleCssTsSha: styleCssTs.sha,
    styleCssTsBytes: styleCssTs.bytes,
    slicesManifestSha: slices.sha,
    slicesCount: slices.count,
    sourceTreeSha: sourceTree.sha,
    sourceFileCount: sourceTree.count,
  }
}

/** 跑前快照：每个模块进程只取一次，避免把断言执行期间的重建误读成「跑前基线」。 */
function markRunStart() {
  PRODUCT_BEFORE = productFingerprint()
}

const PRODUCT_KEYS = ['styleCssSha', 'styleCssTsSha', 'slicesManifestSha', 'sourceTreeSha']

/**
 * 跑数前检查（闸门 A 的物证）：打印并落盘当前产物/源码树指纹 + src/** 未提交改动清单。
 * 只读：不写产品文件，唯一产物是 verify-report/precheck-*.json。
 */
function runPrecheck(label = 'manual') {
  const fingerprint = productFingerprint()
  let git = { head: 'UNKNOWN', branch: 'UNKNOWN', srcChanges: [], gitError: null }
  try {
    git = {
      head: execSync('git rev-parse HEAD', { cwd: ROOT, encoding: 'utf8' }).trim(),
      branch: execSync('git rev-parse --abbrev-ref HEAD', { cwd: ROOT, encoding: 'utf8' }).trim(),
      srcChanges: execSync('git status --porcelain -- src', { cwd: ROOT, encoding: 'utf8' })
        .split('\n').map((line) => line.trimEnd()).filter(Boolean),
      gitError: null,
    }
  } catch (error) {
    git.gitError = String(error?.message ?? error)
  }
  const checkedAt = isoLocalTime()
  const record = { label, checkedAt, ...fingerprint, ...git }
  const dir = path.join(ROOT, REPORT_DIR)
  fs.mkdirSync(dir, { recursive: true })
  const stamp = checkedAt.replace(/[^0-9]/g, '').slice(0, 14)
  const file = path.join(dir, `precheck-${stamp}-${label}.json`)
  fs.writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`)
  console.log(`\n[verify:precheck] label=${label} 时间=${checkedAt} 分支=${git.branch} HEAD=${git.head.slice(0, 12)}`)
  console.log(`[verify:precheck] style.css=${fingerprint.styleCssSha.slice(0, 12)}…(${fingerprint.styleCssBytes}B) ` +
    `style-css.ts=${fingerprint.styleCssTsSha.slice(0, 12)}…(${fingerprint.styleCssTsBytes}B) ` +
    `分片=${fingerprint.slicesManifestSha.slice(0, 12)}…(${fingerprint.slicesCount} 项)`)
  console.log(`[verify:precheck] sourceTreeSha=${fingerprint.sourceTreeSha}（${fingerprint.sourceFileCount} 文件）`)
  console.log(`[verify:precheck] src/** 未提交改动：${git.srcChanges.length} 项`)
  for (const line of git.srcChanges) console.log(`  ${line}`)
  if (git.gitError) console.log(`[verify:precheck] git 读取失败：${git.gitError}`)
  console.log(`[verify:precheck] 已落盘：${path.relative(ROOT, file)}`)
  return record
}

/** 带本地时区偏移的 ISO 时间（如 2026-11-15T08:10:01.123+08:00），不用 UTC 的 Z 形式。 */
function isoLocalTime(date = new Date()) {
  const pad2 = (value) => String(value).padStart(2, '0')
  const offset = -date.getTimezoneOffset()
  const sign = offset >= 0 ? '+' : '-'
  const abs = Math.abs(offset)
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}` +
    `T${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}.` +
    `${String(date.getMilliseconds()).padStart(3, '0')}` +
    `${sign}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`
}

/** 写报告前回读并落盘字段；产物在跑期间变了就置 UNTRUSTWORTHY，覆盖原 status。 */
function stampProduct(summary) {
  const before = PRODUCT_BEFORE ?? productFingerprint()
  const after = productFingerprint()
  const changed = PRODUCT_KEYS.filter((key) => before[key] !== after[key])
  Object.assign(summary, after)
  summary.productChangedDuringRun = changed.length > 0
  // gateRun=false 的报告只用于看数字，不得作为出包依据（--report-only）。
  summary.gateRun = !REPORT_ONLY
  summary.finishedAt = isoLocalTime()
  if (changed.length > 0) {
    summary.productChangedKeys = changed
    summary.status = 'UNTRUSTWORTHY'
  }
  return summary
}

function writeReport(id, summary, assertions, na) {
  const dir = path.join(ROOT, REPORT_DIR)
  fs.mkdirSync(dir, { recursive: true })
  stampProduct(summary)
  fs.writeFileSync(path.join(dir, `${id}.json`), `${JSON.stringify({ summary, assertions, na }, null, 2)}\n`)
}

async function applyTheme(page, theme, fixture) {
  if (typeof fixture?.setTheme === 'function') {
    await fixture.setTheme(page, theme)
    return
  }
  await page.evaluate((value) => {
    if (window.__fixture?.setTheme) {
      window.__fixture.setTheme(value)
      return
    }
    const root = document.querySelector('[data-instance=main]') ?? document.querySelector('.db-workbench')
    if (root) root.dataset.dbScheme = value
  }, theme)
  await page.waitForTimeout(50)
}

/**
 * 场景间清理：check.restore → fixture.afterEach → 都没有就跳过。
 * 「跑完忘了切回」造成的假绿比写错断言更难查，所以把它做成框架能力：
 * 每条断言结束后强制调用，清理本身失败直接记一条 FAIL（不许静默吞掉）。
 */
async function restoreScene(ctx, check) {
  const hook = check.restore ?? ctx.fixture?.afterEach
  if (typeof hook === 'function') await withTimeout(Promise.resolve(hook(ctx)), 15000, `${check.id} restore`)
  // 整页复位是最后一道兜底：折叠状态、临时空态、被删掉的结果集一律清掉，
  // 保证下一条断言从同一份初始 DOM 起跑（不依赖每份草稿记得自我复原）。
  if (typeof ctx.fixture?.reset === 'function') await withTimeout(ctx.fixture.reset(), 30000, `${check.id} reset`)
}

/**
 * 夹具契约自检：声明了 fixtureDom 的选择器必须在页面上存在且可见。
 *
 * 「存在」看节点在 DOM 里，「可见」看它有实际绘制盒（宽高都 > 0 且未被 display:none 隐藏）。
 * 缺任何一项都返回它的选择器，供调用方判红。
 */
export async function missingFixtureDom(page, selectors) {
  if (!Array.isArray(selectors) || !selectors.length) return []
  if (typeof page?.evaluate !== 'function') return [...selectors]
  // 页面不可用（evaluate 抛错）时不能静默放行：返回全部选择器，交由调用方判红。
  const missing = await page.evaluate((list) => {
    const absent = []
    for (const selector of list) {
      const nodes = [...document.querySelectorAll(selector)]
      const visible = nodes.some((node) => {
        const rect = node.getBoundingClientRect()
        if (!(rect.width > 0 && rect.height > 0)) return false
        const style = getComputedStyle(node)
        if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false
        return true
      })
      if (!visible) absent.push(selector)
    }
    return absent
  }, selectors).catch(() => [...selectors])
  return missing
}

/** 夹具未接 build 契约：断言一条都没执行，记 na 并让退出码非 0（不许把「没跑」当绿） */
function missingFixture(id, spec) {
  // 把没执行的断言 id 全列出来：只报「N 条未执行」无法定位具体缺口。
  const ids = (spec.checks ?? []).map((check) => check.id)
  const na = [`${id}: fixture.build 未提供（用例草稿未接 runner 契约，${ids.length} 条断言全部未执行：${ids.join('、')}）`]
  const summary = summarize(id, [], { executed: 0, skipped: ids.length, na: 1, skippedIds: ids })
  // 先写报告（会回读产物指纹并可能改判 UNTRUSTWORTHY），再打印，保证屏幕与落盘一致。
  writeReport(id, summary, [], na)
  printSummary(summary, [], na)
  process.exitCode = ALLOW_NA ? 0 : 1
  return summary
}

export function selectChecks(checks, { skipMigration = false } = {}) {
  return skipMigration ? checks.filter((check) => check.migrationOnly !== true) : checks
}

/**
 * runModule(id, spec)
 * spec: { regions, viewports, theme, fixtures, checks, offline?, timeout? }
 * - offline: 文件级断言（不启浏览器），ctx 为空对象
 * - fixture.build(): 必须返回 { url, cleanup? }，否则按 na: 未实现 处理
 * 说明：用例脚本可能不 await 本函数（历史草稿即如此），这里记住最后一次运行的 promise，
 *       CLI 侧 await 它，避免「unsettled top-level await」以 13 退出。
 */
let LAST_RUN = null
/** 干跑模式（变异装置用）：模块照常执行，但只登记 spec、不起宿主。 */
export const DRY_SPECS = new Map()
export function runModule(id, spec) {
  if (process.env.VERIFY_DRY === '1') {
    DRY_SPECS.set(id, spec)
    return Promise.resolve({ id, dry: true })
  }
  LAST_RUN = runModuleInternal(id, spec)
  return LAST_RUN
}

async function runModuleInternal(id, spec) {
  // 产物指纹的「跑前」基线，必须在任何执行/清理之前取。
  markRunStart()
  const stale = ensureFreshness()
  // CSS 分片与 style.css 不同步 = 本轮测的不是最新样式，默认必须红。
  // VERIFY_ALLOW_STALE_CSS=1 已废弃：它仍能让本轮跑完以便看表，但 staleCss=true 的行一律计入
  // 聚合的「不得计入通过」，不再影响退出码。只想看表请用 --report-only（gateRun=false）。
  const staleBypass = Boolean(stale) && process.env.VERIFY_ALLOW_STALE_CSS === '1'
  if (stale && !staleBypass) {
    console.log(`[${id}] FAIL 前置：${stale}`)
    process.exitCode = 1
    return { id, fail: 1 }
  }
  if (staleBypass) console.log(`[${id}] 警告：CSS 分片与 style.css 不同步（${stale}），VERIFY_ALLOW_STALE_CSS=1 已废弃（只放行执行、不放行退出码），本轮结果对应已构建产物，不作验收结论。`)
  // 变异取证时只跑被变异的那一条，否则 15 条 × 20s 起步；报告也另存一份，
  // 不许覆盖正常批次的全量报告。
  const only = process.env.VERIFY_ONLY ?? ''
  const allChecks = selectChecks(spec.checks ?? [], { skipMigration: process.env.VERIFY_SKIP_MIGRATION === '1' })
  const checks = only ? allChecks.filter((check) => check.id === only) : allChecks
  const reportName = only ? `${id}@mutation` : id
  if (only && checks.length === 0) {
    console.log(`[${id}] VERIFY_ONLY=${only} 没有匹配的断言`)
    process.exitCode = 1
    return { id, fail: 1 }
  }
  const ledger = loadMutationLedger()
  const records = []
  const gapRecords = []
  // check 级 designGap 的错误写法（详见写入前校验），按断言 id 记账，整模块判 notRun。
  const gapFieldLost = []
  const na = []
  if (!spec.offline && typeof spec.fixture?.build !== 'function') return missingFixture(id, spec)

  let browser = null
  let fixture = null
  try {
    if (!spec.offline) {
      // 夹具基座契约：build() 返回 { url, cleanup?, ready?, setTheme?, afterEach?, ... }
      // 额外字段会原样并进 ctx.fixture，供断言使用（例如 fixture.emptyState()）。
      try {
        fixture = await spec.fixture.build()
      } catch (error) {
        // 夹具起不来 = 断言一条没跑，记 na 且退出码非 0；不要让它冒泡成「进程崩了、报告没写」。
        const naLine = `${id}: fixture.build 抛错：${error?.message ?? error}`
        const summary = summarize(id, [], { executed: 0, skipped: checks.length, na: 1, status: FAIL })
        writeReport(reportName, summary, [], [naLine])
        printSummary(summary, [], [naLine])
        process.exitCode = 1
        return summary
      }
      if (!fixture?.url) throw new Error(`${id}: fixture.build 未返回 url`)
      browser = await launchBrowser({ headless: true })
    }
    const viewports = spec.offline ? [{ width: 0, label: 'file' }] : (spec.viewports ?? [{ width: 1280 }])
    const themes = spec.offline ? ['light'] : (spec.theme ?? spec.themes ?? ['light'])
    for (const viewport of viewports) {
      for (const theme of themes) {
        let page = null
        let context = null
        const ctx = { viewport, theme, fixture: spec.offline ? spec.fixture : { ...spec.fixture, ...fixture } }
        if (!spec.offline) {
          // 剪贴板类断言（复制/粘贴）在无权限的 context 里 readText 必抛，会把「测不了」记成红。
          // fixture.permissions 显式声明需要的能力（如 clipboard-read），由这里在 context 上授予。
          const permissions = Array.isArray(fixture.permissions) ? fixture.permissions : []
          context = await browser.newContext({
            viewport: { width: viewport.width, height: viewport.height ?? 900 },
            ...(permissions.length ? { permissions } : {}),
          })
          page = await context.newPage()
          page.on('pageerror', (error) => records.push({ id: '__pageerror__', status: FAIL, actual: error.message }))
          await page.goto(fixture.url)
          await page.waitForSelector(fixture.ready ?? '[data-instance=main]', { timeout: spec.readyTimeout ?? 20000 })
          await fixture.attach?.(page)
          await applyTheme(page, theme, fixture)
          ctx.page = page
          // 夹具契约自检：声明了 fixtureDom 就必须在页面上真的存在且可见。
          // 缺节点是装置故障（不是「不适用」），此时其余断言会因前提不成立而产出误导性的 PASS，
          // 所以必须在这里就判红并终止本模块的执行。
          const missingDom = await missingFixtureDom(page, spec.fixtureDom)
          if (missingDom.length) {
            const naLine = `${id}: 夹具缺少必需节点：${missingDom.join('、')}`
            const summary = summarize(id, [], { executed: 0, skipped: checks.length, na: 1, status: FAIL })
            writeReport(reportName, summary, [], [naLine])
            printSummary(summary, [], [naLine])
            process.exitCode = 1
            return summary
          }
        }
        for (const check of checks) {
          try {
            if (typeof check.beforeEach === 'function' && page) await check.beforeEach(ctx)
            const output = await withTimeout(Promise.resolve(check.run(ctx)), spec.timeout ?? 20000, check.id)
            records.push({
              id: check.id,
              dim: check.dim,
              expected: check.expected,
              designRef: check.designRef,
              status: normalizeStatus(check, output),
              actual: output?.actual ?? '',
              reason: output?.reason,
              guardrail: output?.guardrail,
              mutation: check.mutate?.description ?? check.mutation,
              mutationVerified: check.mutationVerified === true || verifiedByLedger(ledger, id, check),
            })
            // check 级 designGap 属于错误结构：runner 只读 output.designGaps 数组，
            // 写在 check 定义上或 run() 返回值里都会被静默吞掉，报表就会把「登记过缺口」
            // 显示成 designGap=0 并判 PASS。一旦出现即整模块判 notRun（status=GAP-FIELD-LOST）。
            if (Object.hasOwn(check, 'designGap') ||
              (output && Object.hasOwn(output, 'designGap') && !Object.hasOwn(output, 'designGaps'))) {
              gapFieldLost.push(check.id)
            }
            // 多视口/多主题会重复上报同一条缺口，按「断言 + D 编号」去重，只列示一次。
            for (const entry of output?.designGaps ?? []) {
              const gap = parseDesignGap(check, entry)
              if (!gapRecords.some((item) => item.id === gap.id)) gapRecords.push(gap)
            }
          } catch (error) {
            records.push({ id: check.id, dim: check.dim, expected: check.expected, designRef: check.designRef, status: FAIL, actual: error?.message ?? String(error) })
          } finally {
            if (page) {
              try {
                await restoreScene(ctx, check)
              } catch (error) {
                records.push({ id: '__restore__', status: FAIL, actual: `${check.id} 场景清理失败：${error?.message ?? error}` })
              }
            }
          }
        }
        await context?.close()
      }
    }
  } finally {
    await browser?.close()
    await fixture?.cleanup?.()
  }
  const errors = records.filter((r) => r.id === '__pageerror__')
  const restoreErrors = records.filter((r) => r.id === '__restore__')
  const assertions = aggregate(checks, records.filter((r) => r.id !== '__pageerror__' && r.id !== '__restore__'))
  const unverifiedIds = spec.unverifiedByMutation ?? []
  // 未做变异取证 = 不计入 pass：实测绿但没被「改坏→红→还原→复绿」证明过的断言，
  // 一律落 UNVERIFIED 桶。旧写法把它记成 pass，才会出现「0/15 已验证却报 pass=15」。
  // 真红不受影响：FAIL 永远不会被降级，否则真故障会被「未取证」掩盖。
  // 声明了 nonVariant 的断言：判据在静态变异下不可翻转，实测读数照常记录，
  // 但既不能记 pass（没做过改坏→红），也不该长期挂在 UNVERIFIED 里等一把不存在的刀。
  const nonVariantChecks = new Map(
    // 用本轮实际执行的 checks，而不是 spec.checks：VERIFY_ONLY 单条跑时声明数也要跟着收窄，否则报告头恒报不一致。
    checks.filter((check) => check.nonVariant).map((check) => [check.id, check.nonVariant]),
  )
  const merged = assertions.map((a) => {
    if (a.status === FAIL) return { ...a, mutationVerified: false }
    const declared = nonVariantChecks.get(a.id)
    if (declared) {
      const reason = typeof declared === 'string' ? declared : (declared.reason ?? '')
      return { ...a, status: NON_VARIANT, mutationVerified: false, nonVariantReason: reason }
    }
    if (a.status === PASS && a.mutationVerified !== true) return { ...a, status: UNVERIFIED, mutationVerified: false }
    return a
  })
  // 登记在「未取证」清单里但本轮没产出记录的断言，必须显式报缺失，不能静默当成不存在。
  // 单条变异跑（VERIFY_ONLY）时其余断言本来就没跑，不参与这条检查。
  if (!only) {
    for (const id of unverifiedIds) {
      if (!assertions.some((a) => a.id === id)) na.push(`${id}: 已登记未取证清单，但本轮没有执行记录`)
    }
  }
  const withGaps = [...merged, ...gapRecords]
  const naLines = [
    ...na,
    ...gapFieldLost.map((id) => `${id}: designGap 字段丢失（check 返回 check 级 designGap，runner 只读 designGaps 数组，登记被吞）`),
    ...errors.map((e) => `pageerror: ${e.actual}`),
    ...restoreErrors.map((e) => `restore: ${e.actual}`),
  ]
  const crashed = errors.length > 0 || restoreErrors.length > 0
  const summary = summarize(id, withGaps, {
    pageErrors: errors.length,
    restoreErrors: restoreErrors.length,
    naLines: naLines.length,
    staleCss: staleBypass,
    gapFieldLost: gapFieldLost.length,
    // 报告头自证：声明了几条不可变异，报告头就得逐条列出几条（数量不等在 summarize 里直接抛错）。
    nonVariantDeclared: nonVariantChecks.size,
    // 页面报错 / 场景清理失败 / gap 字段丢失都是真实故障，不能混进 na 当「没测」。
    status: crashed ? FAIL : gapFieldLost.length > 0 ? 'GAP-FIELD-LOST' : undefined,
  })
  writeReport(reportName, summary, withGaps, naLines)
  printSummary(summary, withGaps, naLines)
  // 只有「全跑完且全绿」才是 0：fail、na、页面报错、清理失败任何一项都要让退出码非 0；
  // 全部断言缺变异取证（status=UNVERIFIED）同样不算通过，避免出现 pass=0 却自称 PASS 的假绿。
  // VERIFY_ALLOW_NA 只放行「没跑」（NA），不放行真红与未取证。
  const released = ALLOW_NA && summary.status === NA
  process.exitCode = summary.status === PASS || released ? 0 : 1
  return summary
}

function moduleScript(id) {
  const dir = path.join(ROOT, VERIFY_DIR)
  if (!fs.existsSync(dir)) return null
  const hit = fs.readdirSync(dir).find((file) => file.startsWith(`${id}-`) && file.endsWith('.mjs'))
  return hit ? path.join(dir, hit) : null
}

/* ------------------------------------------------------------------ *
 * 变异取证装置（一条机制服务所有模块与断言）
 *
 * 断言侧只声明：
 *   mutation: '人话描述'                         —— 报告里显示计划变异
 *   mutate: { file, find, replace, description } —— 机器可执行的变异点（find 必须唯一命中）
 *
 * 装置做四步：改坏实现 → 该断言必须变红 → 还原 → 必须复绿；
 * 通过后写 verify-report/mutations.json 台账，正常批量跑时据此把断言标成已取证。
 * 台账带失效条件：刀片（find/replace）、断言语义或 src 源码树指纹变化即自动作废，必须重跑变异。
 * ------------------------------------------------------------------ */
const LEDGER = 'verify-report/mutations.json'

function loadMutationLedger() {
  return readMutationLedger().data
}

/** 读台账正文与指纹：指纹回答「我读完之后，别人有没有再改过这份文件」。 */
function readMutationLedger() {
  try {
    const raw = fs.readFileSync(path.join(ROOT, LEDGER), 'utf8')
    return { raw, sha: createHash('sha256').update(raw).digest('hex'), data: JSON.parse(raw) }
  } catch {
    return { raw: null, sha: null, data: {} }
  }
}

/**
 * 原子落盘：先写同目录临时文件，再 rename 覆盖（同卷 rename 是原子的）。
 * expectedSha 是调用方读台账时的正文指纹；对不上说明别人已经改过这份台账，
 * 直接抛冲突让人看，不做静默合并——静默合并正是「丢更新不报错、只安静地少几条」的来源。
 * 返回落盘后的新指纹，供下一次写入比对。
 */
function saveMutationLedger(ledger, expectedSha) {
  const file = path.join(ROOT, LEDGER)
  const current = readMutationLedger()
  if (current.sha !== (expectedSha ?? null)) {
    throw new Error(`台账在本次取证期间被其它会话改动（期望 sha=${expectedSha ?? '无'}，` +
      `实际 sha=${current.sha ?? '无'}），拒绝静默合并`)
  }
  // 调用方持有的 ledger 是「读入的旧账 + 本轮新增」，同名键以本轮为准。
  const merged = { ...current.data, ...ledger }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(merged, null, 2)}\n`)
    fs.renameSync(tmp, file)
  } finally {
    // rename 成功后临时文件已不存在；写盘失败时清掉半截文件，不把它留给下一次读。
    if (fs.existsSync(tmp)) {
      try { fs.unlinkSync(tmp) } catch { /* 清理失败不能遮蔽真正的写盘错误 */ }
    }
  }
  return createHash('sha256').update(fs.readFileSync(file, 'utf8')).digest('hex')
}

/** 台账绑定刀片、断言语义和源码树；任一变化都必须重跑变异，不能凭 find 未变复用。 */
function verifiedByLedger(ledger, moduleId, check) {
  const spec = check?.mutate
  if (!spec?.file || typeof spec.find !== 'string' || spec.find === '') return false
  const entry = ledger[`${moduleId}:${check.id}`]
  if (!entry) return false
  let sourceText
  try { sourceText = fs.readFileSync(path.join(ROOT, spec.file), 'utf8') } catch { return false }
  return mutationEvidenceMatches(entry, check, (PRODUCT_BEFORE ?? productFingerprint()).sourceTreeSha, sourceText)
}

/** 夹具真正加载的 CSS 产物：改它们才会改变当轮渲染（分片只能经 style:build 进产物）。 */
const RUNTIME_CSS_ARTIFACTS = new Set(['src/client/style.css', 'src/client/theme.css', 'src/client/style-css.ts'])

/**
 * 变异目标硬校验：`mutate.file` 必须是被测运行时真正加载的文件。
 * 反例：改 `src/client/styles/m06-03.css` 里的 padding，夹具注入的是拼好的 style.css，
 * 渲染不变 → 断言照样绿 → 被误读成「这条断言对实现不敏感」，实际是刀子砍在空气上。
 */
function assertRuntimeTarget(check) {
  const file = check.mutate.file ?? ''
  if (!file.endsWith('.css')) return
  if (RUNTIME_CSS_ARTIFACTS.has(file)) return
  throw new Error(`${check.id} 的 mutate.file=${file} 不是运行时加载的 CSS：` +
    `请改指向 ${[...RUNTIME_CSS_ARTIFACTS].join(' / ')}（分片要先 style:build 才影响渲染，装置只支持改产物）`)
}

const sha256Text = (text) => createHash('sha256').update(text).digest('hex')

/**
 * 变异期间独占 style.css：构建入口见到这把锁必须让路，
 * 否则重建会在变异中间把产物覆盖掉，留下「半新半旧 + 残改变异」。
 */
const MUTATION_LOCK = 'src/client/style.css.mutation.lock'

function acquireMutationLock(moduleId, checks) {
  const file = path.join(ROOT, MUTATION_LOCK)
  if (fs.existsSync(file)) {
    const holder = fs.readFileSync(file, 'utf8').trim().replace(/\s+/g, ' ')
    throw new Error(`已有变异在跑（${holder}）：等它结束再跑，别抢 style.css`)
  }
  const payload = { pid: process.pid, startedAt: new Date().toISOString(), module: moduleId, checks: checks.map((check) => check.id) }
  fs.writeFileSync(file, `${JSON.stringify(payload)}\n`)
  return file
}

function releaseMutationLock(file) {
  try {
    fs.rmSync(file, { force: true })
  } catch (error) {
    console.error(`[mutate] 警告：锁释放失败（${file}）：${error.message}`)
  }
}

function applyMutation(check) {
  const spec = check.mutate
  assertRuntimeTarget(check)
  const file = path.join(ROOT, spec.file)
  const original = fs.readFileSync(file, 'utf8')
  const hits = original.split(spec.find).length - 1
  if (hits !== 1) throw new Error(`${check.id} 变异点命中 ${hits} 次（必须恰好 1 次）：${spec.file}`)
  const mutated = original.replace(spec.find, spec.replace ?? '')
  fs.writeFileSync(file, mutated)
  return { file, original, mutated, sha256: sha256Text(original) }
}

function restoreMutation(patch) {
  const current = fs.readFileSync(patch.file, 'utf8')
  // 逐字节还原只能保证「我改的我还原了」，保证不了别人没在我变异期间改同一个文件：
  // 当前内容既不是我的变异版、也不是原始版，就说明被外部重建/改写过，本轮取证必须作废。
  const foreign = current !== patch.mutated && current !== patch.original
  if (current !== patch.original) fs.writeFileSync(patch.file, patch.original)
  const after = fs.readFileSync(patch.file, 'utf8')
  if (after !== patch.original || sha256Text(after) !== patch.sha256) throw new Error(`还原失败：${patch.file}`)
  return { foreign }
}

/* ---------------- 变异尝试流水（按天分文件，先记账再动手） ---------------- */
const ATTEMPT_DIR = 'verify-report/mutation-attempts'
const FREEZE_ATTEMPT_DIR = 'verify-report/mutation-attempts-frozen'

function attemptFilePath(date = new Date()) {
  const day = isoLocalTime(date).slice(0, 10).replace(/-/g, '')
  // 冻结那一轮单独归档，不与日常尝试混在同一目录，免得被当成本轮流水。
  const dir = process.env.VERIFY_FREEZE_ROUND === '1' ? FREEZE_ATTEMPT_DIR : ATTEMPT_DIR
  // 自检要演练写盘，必须指到临时目录，别把伪造条目混进真流水。
  return path.join(ROOT, process.env.VERIFY_ATTEMPT_DIR || dir, `${day}.json`)
}

function readAttempts(file) {
  try {
    const list = JSON.parse(fs.readFileSync(file, 'utf8'))
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}

function writeAttempts(file, list) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `${JSON.stringify(list, null, 2)}\n`)
}

/** 改坏前先落一条 restoredAt=null：即使进程被杀，也能回答「这个文件的这次写入是谁干的」。 */
function beginAttempt(moduleId, check, shaBefore, sourceTreeSha) {
  const file = attemptFilePath()
  const list = readAttempts(file)
  const entry = {
    module: moduleId,
    checkId: check.id,
    kind: 'broken',
    file: check.mutate.file,
    find: String(check.mutate.find ?? ''),
    replace: String(check.mutate.replace ?? ''),
    appliedAt: isoLocalTime(),
    restoredAt: null,
    shaBefore,
    shaAfter: null,
    observedResult: '已改坏，尚未还原（进程可能中断）',
    sourceTreeSha,
  }
  list.push(entry)
  writeAttempts(file, list)
  return { file, entry }
}

/** 回填还原结果：双 sha 自证；布尔只能证明「我检查过了」。 */
function settleAttempt(handle, fields) {
  const list = readAttempts(handle.file)
  const index = list.findIndex((item) => item.checkId === handle.entry.checkId && item.appliedAt === handle.entry.appliedAt)
  if (index < 0) return
  list[index] = { ...list[index], ...fields, restoredAt: isoLocalTime() }
  writeAttempts(handle.file, list)
}

function fileSha(absolute) {
  try { return sha256Text(fs.readFileSync(absolute, 'utf8')) } catch { return null }
}

function runFiltered(moduleId, checkId, env = {}) {
  const file = moduleScript(moduleId)
  if (!file) return { status: 'NO-SCRIPT', actual: `${moduleId} 脚本不存在`, tail: [] }
  const report = path.join(ROOT, REPORT_DIR, `${moduleId}@mutation.json`)
  fs.rmSync(report, { force: true })
  const result = spawnSync(process.execPath, [path.relative(ROOT, file)], {
    cwd: ROOT, encoding: 'utf8', env: { ...process.env, VERIFY_ONLY: checkId, ...env },
  })
  const body = fs.existsSync(report) ? JSON.parse(fs.readFileSync(report, 'utf8')) : null
  const assertion = body?.assertions?.find((item) => item.id === checkId)
  return {
    exit: result.status ?? 1,
    status: assertion?.status ?? 'NO-REPORT',
    actual: assertion?.actual ?? '',
    // 只记「真的过期了」，不能记「调用时传了放行开关」：开关是常开参数，记它等于每条台账都标脏。
    staleCss: body?.summary?.staleCss === true,
    tail: `${result.stdout ?? ''}\n${result.stderr ?? ''}`.split('\n').filter(Boolean).slice(-6),
  }
}

async function mutateAll(moduleId, onlyId) {
  if (!MODULE_ID.test(moduleId ?? '')) {
    console.error('用法：node scripts/verify-modules/_runner.mjs --mutate <m00..m14> [检查 id ...]')
    process.exitCode = 1
    return
  }
  const onlyIds = onlyId == null || (Array.isArray(onlyId) && onlyId.length === 0) ? null : Array.isArray(onlyId) ? onlyId : [onlyId]
  const file = moduleScript(moduleId)
  if (!file) {
    console.error(`[mutate] ${moduleId} 脚本不存在`)
    process.exitCode = 1
    return
  }
  // 干跑模式只登记 spec、不起浏览器：用同一份断言声明驱动变异，不给每个模块再写一套清单。
  process.env.VERIFY_DRY = '1'
  try {
    await import(pathToFileURL(file).href)
    for (let i = 0; i < 50 && !DRY_SPECS.has(moduleId); i++) await new Promise((done) => setTimeout(done, 100))
  } finally {
    delete process.env.VERIFY_DRY
    process.exitCode = 0
  }
  const spec = DRY_SPECS.get(moduleId)
  if (!spec) {
    console.error(`[mutate] ${moduleId} 未在 5s 内完成 spec 登记`)
    process.exitCode = 1
    return
  }
  const targets = (spec.checks ?? [])
    .filter((check) => check.mutate && !check.nonVariant && (!onlyIds || onlyIds.includes(check.id)))
  if (targets.length === 0) {
    console.error(`[mutate] ${moduleId}${onlyId ? `:${onlyId}` : ''} 没有声明 mutate 的断言`)
    process.exitCode = 1
    return
  }
  // 出包前必跑项：确定空操作 / 未落刀 / 多点命中一律不落刀。
  // 空操作改完行为不变，断言必然复绿——取证只会得出「该断言无判别力」的假结论；
  // 未落刀与多点命中 applyMutation 本来就会抛（hits !== 1），这里提前拦，避免开了锁才失败。
  const refused = []
  for (const check of targets) {
    let text = null
    try { text = fs.readFileSync(path.join(ROOT, check.mutate.file), 'utf8') } catch { text = null }
    const judged = text === null
      ? { verdict: MUTATION_VERDICTS.miss, reason: `目标文件不存在：${check.mutate.file}` }
      : judgeMutation(text, check.mutate)
    if (judged.verdict === MUTATION_VERDICTS.suspect) {
      console.warn(`[mutate] ⚠ ${check.id} 疑似空操作（${judged.reason}）：先行放行，取证结果需人工复核`)
      continue
    }
    if (judged.verdict !== MUTATION_VERDICTS.ok) refused.push({ check, judged })
  }
  if (refused.length > 0) {
    console.error(`[mutate] 拒绝开跑：${refused.length} 条变异声明不成立（先跑 verify:audit-mutate 修声明）`)
    for (const { check, judged } of refused) {
      console.error(`  - ${moduleId}:${check.id} | ${judged.verdict} | ${check.mutate.file} | ${judged.reason}`)
    }
    process.exitCode = 1
    return
  }
  // 整批只取一次源树指纹：单条变异自己的改坏→还原不该改变它，变了就是外部写入。
  const treeSha = sourceTreeFingerprint().sha
  const ledgerState = readMutationLedger()
  const ledger = ledgerState.data
  // 同一批取证可能跑十几分钟；每次落盘前用这条指纹确认台账没被别的会话改过。
  let ledgerSha = ledgerState.sha
  let verified = 0
  let broken = 0
  let lock
  try {
    lock = acquireMutationLock(moduleId, targets)
  } catch (error) {
    console.error(`[mutate] ${error?.message ?? error}`)
    process.exitCode = 1
    return
  }
  try {
    for (const check of targets) {
      console.log(`\n[mutate] ${moduleId}:${check.id} | ${check.mutate.description ?? check.mutation ?? ''}`)
      const targetPath = path.join(ROOT, check.mutate.file)
      // 先落一条 restoredAt=null 再动手：进程被杀时，这个文件仍能回答「那次写入是谁干的」。
      const shaBefore = fileSha(targetPath)
      const attempt = beginAttempt(moduleId, check, shaBefore, treeSha)
      // shaAfter 只回读一次；还原是否干净由「shaAfter === shaBefore」直接判，不再存布尔结论。
      const settle = (fields) => {
        settleAttempt(attempt, { shaAfter: fileSha(targetPath), ...fields })
      }
      let red = null
      let patch = null
      let failure = null
      let restore = { foreign: false, error: null }
      try {
        patch = applyMutation(check)
        red = runFiltered(moduleId, check.id, { VERIFY_ALLOW_STALE_CSS: '1' })
      } catch (error) {
        // 先攒着：写在 catch 里会拿到「尚未还原」的 shaAfter，等 finally 还原完再落账。
        failure = error
      } finally {
        // 异常退出也必须还原，否则会留下残改变异；还原本身失败单独记 broken，不许静默吞掉。
        if (patch) {
          try {
            restore = restoreMutation(patch)
          } catch (error) {
            restore.error = error
          }
        }
      }
      if (failure) {
        console.log(`[mutate] ✗ ${check.id} 变异未能应用：${failure?.message ?? failure}`)
        settle({ kind: 'broken', observedResult: `变异未能应用：${failure?.message ?? failure}` })
        broken += 1
        continue
      }
      if (restore.error) {
        console.log(`[mutate] ✗ ${check.id} 还原失败：${restore.error.message}`)
        settle({ kind: 'restoreFailed', observedResult: `还原失败：${restore.error.message}` })
        broken += 1
        continue
      }
      if (restore.foreign) {
        console.log(`[mutate] ✗ ${check.id} 还原期间文件被外部修改（${check.mutate.file}）：` +
          '另一个会话重建/改写了它，本轮取证作废（不是断言不敏感）')
        settle({ kind: 'broken', observedResult: '还原期间文件被外部修改，本轮取证作废' })
        broken += 1
        continue
      }
      if (red.status !== FAIL) {
        console.log(`[mutate] ✗ ${check.id} 改坏后没有变红（status=${red.status}）实测=${brief(red.actual)}`)
        for (const line of red.tail) console.log(`    ${line}`)
        settle({ kind: 'notRed', observedResult: `改坏后 status=${red.status}，实测=${brief(red.actual, 200)}` })
        broken += 1
        continue
      }
      // 复绿也放行过期样式：取证判的是断言对实现的敏感度，不是生成物新鲜度；
      // 别的会话可能正在改分片，卡 freshness 会把「实现已还原」误判成失败。
      const green = runFiltered(moduleId, check.id, { VERIFY_ALLOW_STALE_CSS: '1' })
      if (green.status !== PASS && green.status !== UNVERIFIED) {
        console.log(`[mutate] ✗ ${check.id} 还原后未复绿（status=${green.status}）实测=${brief(green.actual)}`)
        for (const line of green.tail) console.log(`    ${line}`)
        settle({ kind: 'broken', observedResult: `改坏后红(${red.status})，还原后未复绿（status=${green.status}）` })
        broken += 1
        continue
      }
      ledger[`${moduleId}:${check.id}`] = {
        file: check.mutate.file,
        find: check.mutate.find,
        replace: check.mutate.replace ?? '',
        ...mutationEvidenceFingerprint(check, treeSha),
        // 记复绿那一次是否真的过期（取报告 summary.staleCss），不再无条件写 true。
        staleBypass: green.staleCss === true,
        verifiedAt: new Date().toISOString(),
      }
      try {
        ledgerSha = saveMutationLedger(ledger, ledgerSha)
      } catch (error) {
        // 台账被别人改过：不覆盖、不静默合并，本批立即停下，把冲突原文交给人看。
        console.log(`[mutate] ✗ ${check.id} 台账写入冲突：${error?.message ?? error}`)
        settle({ kind: 'broken', observedResult: `台账写入冲突：${error?.message ?? error}` })
        broken += 1
        break
      }
      settle({ kind: 'verified', observedResult: `改坏后红(${red.status}) 实测=${brief(red.actual, 200)} → 还原后 ${green.status}` })
      console.log(`[mutate] ✓ ${check.id} 改坏→红(${red.status})→还原→${green.status}`)
      verified += 1
    }
  } finally {
    releaseMutationLock(lock)
  }
  console.log(`\n[mutate] ${moduleId} 汇总：verified=${verified} broken=${broken} total=${targets.length}`)
  process.exitCode = broken === 0 ? 0 : 1
}

function printNa(id) {
  const lines = [`${id}: 未实现（${VERIFY_DIR}/${id}-*.mjs 不存在）`]
  const summary = summarize(id, [], { executed: 0, skipped: 0, na: 1 })
  writeReport(id, summary, [], lines)
  printSummary(summary, [], lines)
  return summary
}

// 模块脚本必须用子进程跑：它们 import 本文件，若从本文件的 TLA 里 await import(脚本)
// 会形成循环 TLA 死锁（entry 等 m14 求值完成，m14 等 entry 求值完成）。
function runOne(id) {
  const file = moduleScript(id)
  if (!file) {
    printNa(id)
    // 单个模块跑：脚本缺失同样是「没跑」，退出码必须非 0。
    return ALLOW_NA ? 0 : 1
  }
  const result = spawnSync(process.execPath, [path.relative(ROOT, file)], { cwd: ROOT, stdio: 'inherit' })
  return result.status ?? 1
}

/** `--only m03,m04`：子集跑，便于修完一个模块就复跑一个。 */
function parseOnly(argv) {
  const index = argv.indexOf('--only')
  if (index < 0) return null
  const raw = argv[index + 1] ?? ''
  const ids = [...new Set(raw.split(',').map((value) => value.trim()).filter(Boolean))]
  const bad = ids.filter((id) => !MODULE_ID.test(id))
  if (ids.length === 0 || bad.length > 0) {
    console.error(`--only 需要逗号分隔的模块 id（m00..m14），收到：${raw || '(空)'}`)
    return { invalid: true }
  }
  return ids
}

function reportSha(file) {
  try {
    return sha256Text(fs.readFileSync(file, 'utf8')).slice(0, 12)
  } catch {
    return 'NO-REPORT'
  }
}

function pad(value, width) {
  const text = String(value ?? '-')
  return text.length >= width ? text : `${text}${' '.repeat(width - text.length)}`
}

/**
 * 聚合闸门的唯一判定出口：表里看见什么，退出码就对应什么，不允许靠人读表补判。
 * blocking = 真红/未取证；notRun = 没跑成（NA / 还原 / 产物不合 / pass=0 / staleCss / gap 丢失）。
 */
export function classifyAggregate(rows) {
  const blocking = rows.filter((row) => (row.fail ?? 0) > 0 || (row.unverifiedMutation ?? 0) > 0)
  // 用 Set 而不是 includes：row 是对象引用，大表下 includes 是 O(n²)。
  const blockingSet = new Set(blocking)
  const notRun = rows.filter((row) => !blockingSet.has(row) && notRunReasons(row).length > 0)
  return { blocking, notRun }
}

/** 「不得计入通过」的逐条原因，全部取自报告里的现实字段，清单可直接定位。 */
function notRunReasons(row) {
  const reasons = []
  if (row.status !== PASS) reasons.push(`status=${row.status}`)
  if (row.productChangedDuringRun === true) reasons.push('跑期间产物变化')
  if (row.staleCss === true) reasons.push('staleCss（分片与 style.css 不同步，数字不可作依据）')
  // pass=0：全是 NQ 或全是 DESIGN-GAP 的模块一条都没真验过，判 PASS 就是假绿。
  if ((row.assertions ?? 0) > 0 && (row.pass ?? 0) === 0) reasons.push('pass=0（一条都没真验过）')
  if ((row.gapFieldLost ?? 0) > 0) reasons.push(`gap 字段丢失 ${row.gapFieldLost} 处`)
  if (row.aggregateFingerprintMismatch === true) reasons.push('报告产物与本轮结束产物不一致')
  return reasons
}

function printTable(rows) {
  const header = ['模块', '断言', 'pass(取证)', 'fail', 'NQ', 'DG', 'UNVERIFIED', 'staleCss', 'gate', 'srcTree', '报告sha', '状态']
  const widths = [6, 6, 11, 5, 4, 4, 11, 9, 6, 14, 14, 14]
  const line = (cells) => cells.map((cell, i) => pad(cell, widths[i])).join(' ')
  console.log(`\n${line(header)}`)
  console.log(widths.map((w) => '-'.repeat(w)).join(' '))
  for (const row of rows) {
    console.log(line([
      row.id,
      row.assertions ?? 0,
      `${row.pass ?? 0}(${row.passVerified ?? 0})`,
      row.fail ?? 0,
      row.notQuantifiable ?? 0,
      row.designGap ?? 0,
      row.unverifiedMutation ?? 0,
      row.staleCss === true ? 'true' : 'false',
      row.gateRun === false ? 'false' : 'true',
      row.sourceTreeSha ? `${row.sourceTreeSha.slice(0, 12)}…` : '无指纹',
      row.reportSha,
      row.status,
    ]))
  }
  const total = (key) => rows.reduce((sum, row) => sum + (row[key] ?? 0), 0)
  console.log(widths.map((w) => '-'.repeat(w)).join(' '))
  console.log(line([
    '合计',
    total('assertions'),
    `${total('pass')}(${total('passVerified')})`,
    total('fail'),
    total('notQuantifiable'),
    total('designGap'),
    total('unverifiedMutation'),
    rows.some((row) => row.staleCss === true) ? '有' : '无',
    rows.some((row) => row.gateRun === false) ? '含' : '全',
    `${new Set(rows.map((row) => row.sourceTreeSha ?? 'none')).size} 版`,
    '-',
    '-',
  ]))
}

async function runAll(onlyIds = null, reportOnly = false, skipMigration = false) {
  const report = path.join(ROOT, REPORT_DIR)
  fs.mkdirSync(report, { recursive: true })
  if (reportOnly) {
    // 子进程继承该环境变量，写报告时统一落 gateRun=false。
    process.env.VERIFY_REPORT_ONLY = '1'
    console.log('[verify:all] 报告模式（--report-only）：退出码恒 0，报告带 gateRun=false，不得作为出包依据')
  }
  // 全量跑前/跑后各取一次产物指纹：期间被样式窗口重建，整批结论不可信。
  const before = productFingerprint()
  const ids = onlyIds?.length
    ? onlyIds
    : Array.from({ length: 15 }, (_, i) => `m${String(i).padStart(2, '0')}`)
  if (onlyIds?.length) console.log(`[verify:all] 子集模式：${ids.join(', ')}（其余模块保留上一轮报告，不参与本轮结论）`)
  // 全量跑自动落一份「跑前检查」物证（子集跑不落，避免干扰冻结证据）。
  if (!onlyIds?.length) runPrecheck('before')
  const rows = []
  const gapDetails = []
  const naDetails = []
  // 豁免清单也要从报告体里捞，而不是只累加 summary 的数字：数字对不上时必须能看出是谁被漏了。
  const nonVariantDetails = []
  for (const id of ids) {
    const file = path.join(report, `${id}.json`)
    // 旧报告先挪到 .prev.json，而不是直接删：子进程崩/被中断时能把上一份真实报告还原。
    // 但还原的文件不冒充本轮结果——下面按 FAIL 记账并显式打印，聚合只认本轮产物。
    const backup = `${file}.prev`
    fs.rmSync(backup, { force: true })
    const hadPrevious = fs.existsSync(file)
    if (hadPrevious) fs.renameSync(file, backup)
    const result = spawnSync(process.execPath, [path.join(VERIFY_DIR, '_runner.mjs'), id], {
      cwd: ROOT,
      encoding: 'utf8',
      env: { ...process.env, VERIFY_SKIP_MIGRATION: skipMigration ? '1' : '0' },
    })
    const restored = !fs.existsSync(file) && hadPrevious
    if (restored) {
      fs.renameSync(backup, file)
      console.log(`[${id}] 本轮未产出报告，已还原上一份 ${path.basename(file)}（报告 sha 见下表）；该文件不冒充本轮结果`)
    } else {
      fs.rmSync(backup, { force: true })
    }
    const body = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null
    const summary = body?.summary ?? { id, fail: 1, failed: 1, na: 1, executed: 0, skipped: 0, status: FAIL }
    // 子进程非 0 而报告自称通过 → 不采信报告，按 FAIL 记账（防止「报告绿、退出码红」被读成绿）。
    if (result.status !== 0 && summary.status === PASS) summary.status = FAIL
    // 还原出来的是上一轮的真实报告，字段可能仍写 PASS：状态必须显式改成 RESTORED-PREVIOUS，不得计入本轮。
    if (restored) {
      summary.status = 'RESTORED-PREVIOUS'
      summary.restoredFromPreviousRun = true
    }
    rows.push({ ...summary, exit: result.status, reportSha: reportSha(file) })
    for (const item of body?.assertions ?? []) {
      if (item.status?.startsWith(DESIGN_GAP)) gapDetails.push(`- ${id} | ${item.status} | ${item.expected} | 原因=${item.reason ?? '设计稿未定义'} | 保留实现值=${item.actual} | 替代护栏=${item.guardrail ?? '无'}`)
      if (item.status === NON_VARIANT) nonVariantDetails.push(`- ${id} | ${item.id} | ${item.nonVariantReason ?? '未写明原因'}`)
    }
    for (const line of body?.na ?? []) naDetails.push(`- ${id} | ${line}`)
    if (result.status !== 0) console.log(`\n[${id}] 退出码 ${result.status}\n${(result.stdout ?? '').split('\n').slice(-6).join('\n')}`)
  }
  const after = productFingerprint()
  const changedKeys = PRODUCT_KEYS.filter((key) => before[key] !== after[key])
  const untrustworthy = changedKeys.length > 0
  const changedModules = rows.filter((row) => row.productChangedDuringRun === true).map((row) => row.id)
  // 「期间变更」之外还要抓「报告产物与本轮结束时产物不一致」：模块先跑、样式后改，前者同样不可信。
  const mismatched = rows.filter((row) => !row.productChangedDuringRun && before.styleCssSha &&
    (row.styleCssSha !== after.styleCssSha || row.styleCssTsSha !== after.styleCssTsSha ||
      row.sourceTreeSha !== after.sourceTreeSha))

  const total = (key) => rows.reduce((sum, row) => sum + (row[key] ?? 0), 0)
  const gapList = rows.filter((row) => row.designGap > 0).map((row) => `${row.id}(${row.designGap})`)
  printTable(rows)
  console.log(`\n[verify:all] 产物指纹（跑后）：style.css=${after.styleCssSha.slice(0, 12)}…(${after.styleCssBytes}B) ` +
    `style-css.ts=${after.styleCssTsSha.slice(0, 12)}…(${after.styleCssTsBytes}B) ` +
    `分片集合=${after.slicesManifestSha.slice(0, 12)}…(${after.slicesCount} 项)`)
  // 源码树指纹保留跑前/跑后两个值：只留跑后的话，TSX 在期间被改会被样式指纹相同的假象盖住。
  console.log(`[verify:all] 源码树：跑前=${before.sourceTreeSha.slice(0, 12)}…(${before.sourceFileCount} 文件) ` +
    `跑后=${after.sourceTreeSha.slice(0, 12)}…(${after.sourceFileCount} 文件)`)
  if (!onlyIds?.length) runPrecheck('after')
  console.log(`[verify:all] 整体状态：${untrustworthy ? 'UNTRUSTWORTHY' : 'TRUSTWORTHY'}` +
    (untrustworthy ? `（跑期间变化：${changedKeys.join(', ')}）` : ''))
  if (changedModules.length > 0) console.log(`[verify:all] 报告期间产物变了的模块：${changedModules.join(', ')}`)
  if (mismatched.length > 0) console.log(`[verify:all] 报告产物与本轮结束产物不一致的模块：${mismatched.map((row) => row.id).join(', ')}`)
  console.log(`[verify:all] designGap: ${gapList.length ? gapList.join(', ') : '无'}`)
  // gap 字段丢失是「缺口登记被吞」的信号：数字为零不代表没有缺口，必须单独点名。
  const gapLostList = rows.filter((row) => (row.gapFieldLost ?? 0) > 0).map((row) => `${row.id}(${row.gapFieldLost})`)
  console.log(`[verify:all] gap 字段丢失：${gapLostList.length ? gapLostList.join(', ') : '无'}`)
  for (const line of gapDetails) console.log(`[verify:all] ${line}`)
  for (const line of naDetails) console.log(`[verify:all] ${line}`)
  // 豁免清单必须在汇总里逐条可见：只有数字没有明细，等于把「有据可查的局限」变成「无人过问的赦免」。
  const nonVariantCounted = total('nonVariant')
  console.log(`[verify:all] 不计入阻塞清单（NON-VARIANT）：${nonVariantCounted} 条`)
  for (const line of nonVariantDetails) console.log(`[verify:all] ${line}`)
  if (nonVariantCounted !== nonVariantDetails.length) {
    console.log(`[verify:all] NON-VARIANT 数量不一致：报告合计 ${nonVariantCounted} 条，明细 ${nonVariantDetails.length} 条（报告不自洽，按失败处理）`)
    process.exitCode = 1
  }
  console.log(`[verify:all] 计数：assertions=${total('assertions')} executed=${total('executed')} skipped=${total('skipped')} ` +
    `pass=${total('pass')} fail=${total('fail')} notQuantifiable=${total('notQuantifiable')} ` +
    `unverifiedMutation=${total('unverifiedMutation')} nonVariant=${nonVariantCounted} designGap=${total('designGap')}`)

  // 报告产物与本轮结束产物不一致的模块，逐行打标后交给同一个判定出口（不再只打印）。
  for (const row of mismatched) row.aggregateFingerprintMismatch = true
  const { blocking, notRun } = classifyAggregate(rows)
  console.log(`\n[verify:all] 阻塞项清单：${blocking.length + notRun.length === 0 ? '无' : ''}`)
  for (const row of blocking) {
    console.log(`  - ${row.id} | fail=${row.fail} unverifiedMutation=${row.unverifiedMutation} | 报告 ${row.reportSha} | 先把红项/未取证清零再出包`)
  }
  for (const row of notRun) {
    console.log(`  - ${row.id} | ${notRunReasons(row).join('；')} | na=${row.na ?? 0} | 报告 ${row.reportSha} | 不得计入通过`)
  }
  if (untrustworthy) console.log(`  - 整体 | 产物在整轮运行期间被改动（${changedKeys.join(', ')}），本轮结论作废，需冻结产物后重跑`)
  // 退出码：任一模块 fail>0 或 UNVERIFIED>0 → 非 0；NA / 产物期间变化同样非 0。
  // VERIFY_ALLOW_NA 只放行「各模块确实只是 NA」的中途批次，不放行真红、未取证或产物变更。
  const onlyNa = rows.every((row) => row.status === NA)
  const released = ALLOW_NA && onlyNa && blocking.length === 0 && !untrustworthy
  if (reportOnly) {
    // 只出表、不设闸：退出码恒 0，但每份报告都已带 gateRun=false，不能当出包依据。
    console.log('\n[verify:all] 报告模式：退出码 0（不设闸）；本轮报告 gateRun=false，不得作为出包依据')
    process.exitCode = 0
  } else {
    process.exitCode = (blocking.length === 0 && notRun.length === 0 && !untrustworthy) || released ? 0 : 1
  }
}

/* ------------------------------------------------------------------ *
 * 变异声明体检（只读，不落刀）
 *
 * 目的：重取取证前先回答「这一刀改完行为会不会变」。空操作变异改完行为不变，
 * 断言必然复绿 —— 重取一遍等于白跑，还会得出「该断言无判别力」的假结论。
 * 只读判定，不改任何文件；判定不了的一律进「疑似」，不猜成有效。
 * ------------------------------------------------------------------ */
const MUTATION_VERDICTS = {
  noop: '确定空操作',
  suspect: '疑似空操作',
  miss: '未落刀',
  // 换行符声明错误：声明写 LF、目标文件是 CRLF，原文全等匹配必然 0 命中。
  // 这类刀现在根本落不下去（空转 → 断言复绿 = 假绿），和「find 写错了」不是一回事，必须单列。
  crlf: '换行符不匹配',
  multi: '多点命中',
  ok: '看起来有效',
}

// 冻结守卫锚点（2026-11-15 重新冻结：编辑器那路最后一次 `style:build` 的产物，`style:build:check` exit 0）。
// 该轮产物 = `b6a223e820217104df49375c99927c04a47ca824d649aef8e22dd9f3cb90e926` / 220138B，theme.css 仍 3017B。
// 体检只在冻结产物上才有意义：变异进行中读到的可能是「改坏未还原」的中间态，产物漂移则说明基线已不是这份。
// **每次重新冻结基线都必须同步更新这里**，三个字段缺一不可（少更一个，守卫就会永远报偏离）：
//   styleCssSha       → src/client/style.css 的 sha256（构建产物，实际注入页面的那份）
//   styleCssTsSha     → src/client/style-css.ts 的 sha256（宿主打包时读它）
//   slicesManifestSha → src/client/styles/ 下 manifest.json + 全部分片，按文件名升序串联「文件名\0内容\0」后的 sha256
// 取值口径：先 `npm run style:build`，确认 `npm run style:build:check` exit 0，再实测；不得手抄历史值。
const FROZEN_BASELINE = {
  styleCssSha: 'b6a223e820217104df49375c99927c04a47ca824d649aef8e22dd9f3cb90e926',
  styleCssTsSha: 'd193af8ae70e90ccc964084341ea2babf1b835b8ebd87c2fa0c7cc92b8177db8',
  slicesManifestSha: '21839eaffe880ccb712426b81b05034a9dc1064eb5dd7dc830502ffe82c3f464',
}

/**
 * 体检前置守卫：锁在 → 拒绝（读到的可能是中间态）；指纹不等于冻结基线 → 拒绝。
 * 纯函数，不碰文件系统，方便自检用构造输入覆盖。
 * 拒绝时必须同时给出「实测值」与「期望值」，否则无法区分是自己跑错了还是守卫过期了。
 */
function auditGuard({ lock, styleCssSha, styleCssTsSha, slicesManifestSha }) {
  if (lock) return '变异进行中，体检不可信（.mutation.lock 存在）'
  const actualOf = { styleCssSha, styleCssTsSha, slicesManifestSha }
  const drift = Object.entries(FROZEN_BASELINE)
    .filter(([key, expected]) => actualOf[key] !== expected)
    .map(([key, expected]) => `${key}：实测 ${actualOf[key] ?? '缺失'} / 期望 ${expected}`)
  return drift.length > 0
    ? `产物已偏离冻结基线：${drift.join('；')}。若这是刚重新冻结过基线，请同步更新 _runner.mjs 的 FROZEN_BASELINE（三个字段一起改）。`
    : null
}

/** 去注释、去空白、去行尾分号：用来识别「只改了注释/空白」。 */
function stripNoise(text) {
  return String(text)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '')
    .replace(/\s+/g, '')
    .replace(/^;+|;+$/g, '')
}

function countHits(haystack, needle) {
  if (!needle) return 0
  let count = 0
  let from = 0
  for (;;) {
    const at = haystack.indexOf(needle, from)
    if (at < 0) return count
    count += 1
    from = at + needle.length
  }
}

/** 换行归一：CRLF 与孤立 CR 统一成 LF。只用于「原文 0 命中」后的重试，不改变落刀时的实际匹配。 */
function normalizeNewlines(text) {
  return String(text).replace(/\r\n?/g, '\n')
}

/** 单条变异声明的行为判别。只做机器可判的模式，其余交给「疑似」。 */
function judgeMutation(fileText, mutate) {
  const find = String(mutate.find ?? '')
  const replace = String(mutate.replace ?? '')
  const hits = countHits(fileText, find)
  if (hits === 0) {
    // 0 命中先别急着归「未落刀」：声明用 LF、文件是 CRLF 时全等匹配必然 0 命中，
    // 换行归一后重试一次，能唯一命中就说明是换行符声明错误（这把刀现在落不下去）。
    const normalizedHits = find.includes('\n') || find.includes('\r')
      ? countHits(normalizeNewlines(fileText), normalizeNewlines(find))
      : 0
    if (normalizedHits === 1) {
      return {
        verdict: MUTATION_VERDICTS.crlf,
        reason: '原文 0 命中 / 归一后 1 命中，疑为换行符声明错误（按现声明落不了刀，会空转成假绿）',
        hits,
        normalizedHits,
      }
    }
    if (normalizedHits > 1) {
      return {
        verdict: MUTATION_VERDICTS.multi,
        reason: `原文 0 命中、换行归一后命中 ${normalizedHits} 处：换行声明错误且落点不唯一`,
        hits,
        normalizedHits,
      }
    }
    return { verdict: MUTATION_VERDICTS.miss, reason: 'find 在目标文件 0 命中（换行归一后仍 0），变异根本没落刀', hits, normalizedHits }
  }
  if (hits > 1) return { verdict: MUTATION_VERDICTS.multi, reason: `find 命中 ${hits} 处，实际只替换第一处，未必命中断言依赖的位置`, hits }
  if (replace === find) return { verdict: MUTATION_VERDICTS.noop, reason: 'replace 与 find 完全相同', hits }
  if (stripNoise(replace) === stripNoise(find)) {
    return { verdict: MUTATION_VERDICTS.noop, reason: '只改了注释/空白/分号，代码语义不变', hits }
  }
  const appended = replace.startsWith(find) ? replace.slice(find.length) : null
  if (appended !== null) {
    const extra = stripNoise(appended)
    // 追加了恒不成立的分支：if (false) / if (!true) / while (false)。
    if (/\b(?:if|while)\s*\(\s*(?:false|!\s*true)\s*\)/.test(appended)) {
      return { verdict: MUTATION_VERDICTS.noop, reason: '追加的分支条件恒不成立，渲染/控制流不变', hits }
    }
    if (extra === '' || /^void0?;?$/.test(extra) || extra === '0' || /^console\.\w+\([^)]*\);?$/.test(extra)) {
      return { verdict: MUTATION_VERDICTS.noop, reason: '只追加了无效语句（void / 日志 / 常量），行为不变', hits }
    }
    if (/^(?:const|let|var)\b/.test(extra) && !/\b(?:return|throw)\b/.test(extra)) {
      return { verdict: MUTATION_VERDICTS.suspect, reason: '追加了局部声明但无 return/throw，需人确认是否影响渲染', hits }
    }
  }
  return {
    verdict: MUTATION_VERDICTS.ok,
    reason: appended === null ? '删改/替换了原有代码' : '追加的语句可能改变控制流或渲染',
    hits,
  }
}

/** 逐模块干跑取 spec，体检全部 mutate 声明；输出三张清单 + 未落刀/多点命中专列。 */
async function auditMutate() {
  // 只读命令也会被「改坏未还原」的中间态骗到（m04 那次误报「未落刀」就是这个原因）。
  const refusal = auditGuard({
    lock: fs.existsSync(path.join(ROOT, MUTATION_LOCK)),
    styleCssSha: readArtifact(PRODUCT_ARTIFACTS.styleCss).sha,
    styleCssTsSha: readArtifact(PRODUCT_ARTIFACTS.styleCssTs).sha,
    slicesManifestSha: slicesFingerprint().sha,
  })
  if (refusal) {
    console.error(`[audit] 拒绝体检：${refusal}`)
    process.exitCode = 1
    return
  }
  const ids = Array.from({ length: 15 }, (_, i) => `m${String(i).padStart(2, '0')}`)
  const rows = []
  const skipped = []
  for (const moduleId of ids) {
    const file = moduleScript(moduleId)
    if (!file) { skipped.push(`${moduleId}: 无脚本`); continue }
    process.env.VERIFY_DRY = '1'
    try {
      await import(pathToFileURL(file).href)
      for (let i = 0; i < 50 && !DRY_SPECS.has(moduleId); i++) await new Promise((done) => setTimeout(done, 100))
    } catch (error) {
      skipped.push(`${moduleId}: 干跑失败 ${error?.message ?? error}`)
    } finally {
      delete process.env.VERIFY_DRY
    }
    const spec = DRY_SPECS.get(moduleId)
    if (!spec) { skipped.push(`${moduleId}: 5s 内未登记 spec`); continue }
    for (const check of spec.checks ?? []) {
      // 已定性不可变异的条目不再体检：它的刀本来就翻不动判据，报 ok 只会误导成「还有效」。
      if (!check.mutate || check.nonVariant) continue
      let fileText = null
      try { fileText = fs.readFileSync(path.join(ROOT, check.mutate.file), 'utf8') } catch { fileText = null }
      const judged = fileText === null
        ? { verdict: MUTATION_VERDICTS.miss, reason: `目标文件不存在：${check.mutate.file}`, hits: 0 }
        : judgeMutation(fileText, check.mutate)
      rows.push({ module: moduleId, checkId: check.id, file: check.mutate.file, ...judged })
    }
  }
  const pick = (verdict) => rows.filter((row) => row.verdict === verdict)
  console.log(`[audit] 共 ${rows.length} 条 mutate 声明，涉及 ${new Set(rows.map((r) => r.module)).size} 个模块`)
  for (const verdict of Object.values(MUTATION_VERDICTS)) {
    const list = pick(verdict)
    console.log(`\n[audit] ${verdict}：${list.length} 条`)
    for (const row of list) console.log(`  - ${row.module}:${row.checkId} | ${row.file} | ${row.reason}`)
  }
  if (skipped.length) console.log(`\n[audit] 未体检模块：${skipped.join('；')}`)
  const stamp = isoLocalTime().slice(0, 19).replace(/[-:T]/g, '')
  const out = path.join(ROOT, REPORT_DIR, `mutate-audit-${stamp}.json`)
  fs.mkdirSync(path.dirname(out), { recursive: true })
  fs.writeFileSync(out, `${JSON.stringify({ ranAt: isoLocalTime(), total: rows.length, skipped, rows }, null, 2)}\n`)
  console.log(`\n[audit] 落盘：${path.relative(ROOT, out)}`)
  const defects = rows.filter((row) => row.verdict !== MUTATION_VERDICTS.ok && row.verdict !== MUTATION_VERDICTS.suspect)
  process.exitCode = defects.length === 0 ? 0 : 1
}

/** 桶契约自检：DESIGN-GAP 不计 pass 也不计 fail，且必须在摘要里显式出现 */
function selftest() {
  const checks = [
    { id: 'm14-V1', dim: 'layout', expected: '页级标题', designRef: 'DESIGN-GAP-D21' },
    { id: 'm14-V2', dim: 'layout', expected: '普通断言' },
  ]
  const records = [
    { id: 'm14-V1', dim: 'layout', expected: '页级标题', status: PASS, actual: '可判项全部命中' },
    { id: 'm14-V2', dim: 'layout', expected: '普通断言', status: PASS, actual: 'ok' },
  ]
  // 走与 m14 完全一致的入口：断言返回 designGaps 数组（字符串形态，取自 m14-base.mjs D21 原文）。
  const realGap = 'DESIGN-GAP-D21 页级标题：设计稿未定义该元素目标字号（12.5 属面板标题/品牌名，不复用）；实现现值 28px/700，仅记缺口，不判绿红'
  const gaps = [parseDesignGap(checks[0], realGap)]
  const assertions = [...aggregate(checks, records), ...gaps]
  const summary = summarize('selftest', assertions, { na: 0 })
  printSummary(summary, assertions, [])
  const gap = assertions.find((a) => a.status.startsWith(DESIGN_GAP))
  const ok = summary.assertions === 3 && summary.pass === 2 && summary.fail === 0 && summary.designGap === 1 &&
    gap?.status === 'DESIGN-GAP-D21' && gap.expected === 'DESIGN-GAP-D21 页级标题' &&
    gap.reason.includes('设计稿未定义该元素目标字号') && gap.actual === '28px/700'
  console.log(`[selftest] DESIGN-GAP 桶 assertions=${summary.assertions} pass=${summary.pass} fail=${summary.fail} designGap=${summary.designGap} → ${ok ? 'PASS' : 'FAIL'}`)
  // NON-VARIANT 报告头回归：豁免条目必须逐条带 id + 理由出现在报告头，且声明数不符时必须抛错。
  const nvAssertions = [{
    id: 'm12-I3', dim: 'interaction', expected: '展开前后卡片高度差 ≤2px', status: NON_VARIANT, ran: true,
    actual: '{"before":404,"collapsed":34,"after":404}', nonVariantReason: '判据是两次展开态高度差，静态刀翻不动',
  }]
  const nvSummary = summarize('selftest-nv', nvAssertions, { nonVariantDeclared: 1 })
  printSummary(nvSummary, nvAssertions, [])
  let nvThrew = false
  try { summarize('selftest-nv', nvAssertions, { nonVariantDeclared: 2 }) } catch { nvThrew = true }
  const nvOk = nvSummary.nonVariant === 1 && nvSummary.pass === 0 && nvSummary.unverifiedMutation === 0 &&
    nvSummary.nonVariantEntries?.length === 1 && nvSummary.nonVariantEntries[0].id === 'm12-I3' &&
    nvSummary.nonVariantEntries[0].reason.includes('静态刀翻不动') && nvThrew
  console.log(`[selftest] NON-VARIANT 报告头（1 条带理由 / 声明数不符抛错）→ ${nvOk ? 'PASS' : 'FAIL'}`)
  // 聚合闸门回归：五类「表里看着绿但不得计入通过」的行必须让退出码非 0。
  const gateCases = [
    ['clean', [{ id: 'a', assertions: 3, pass: 3, fail: 0, unverifiedMutation: 0, status: PASS }], 0],
    ['pass0', [{ id: 'b', assertions: 4, pass: 0, fail: 0, unverifiedMutation: 0, status: PASS }], 1],
    ['stale', [{ id: 'c', assertions: 3, pass: 3, fail: 0, unverifiedMutation: 0, status: PASS, staleCss: true }], 1],
    ['mismatch', [{ id: 'd', assertions: 3, pass: 3, fail: 0, unverifiedMutation: 0, status: PASS, aggregateFingerprintMismatch: true }], 1],
    ['gapLost', [{ id: 'e', assertions: 3, pass: 3, fail: 0, unverifiedMutation: 0, status: 'GAP-FIELD-LOST', gapFieldLost: 1 }], 1],
  ]
  const gateBad = gateCases.filter(([, rows, want]) => {
    const verdict = classifyAggregate(rows)
    return (verdict.blocking.length === 0 && verdict.notRun.length === 0 ? 0 : 1) !== want
  }).map(([name]) => name)
  console.log(`[selftest] classifyAggregate 五例（clean 0 / pass0 1 / stale 1 / mismatch 1 / gapLost 1）→ ${gateBad.length ? `FAIL(${gateBad.join(',')})` : 'PASS'}`)
  // 尝试流水回归：动手前必须先落 restoredAt=null，还原后回填双 sha；任何一步缺字段都算坏。
  const attemptDir = path.join(REPORT_DIR, 'tmp-selftest-attempts')
  let attemptBad = ''
  process.env.VERIFY_ATTEMPT_DIR = attemptDir
  try {
    const check = { id: 'selftest-C1', mutate: { file: 'src/client/style.css', find: 'a', replace: 'b' } }
    const handle = beginAttempt('selftest', check, 'sha-before', 'tree-sha')
    const pending = readAttempts(handle.file).at(-1)
    settleAttempt(handle, { kind: 'verified', shaAfter: 'sha-before', observedResult: 'ok' })
    const settled = readAttempts(handle.file).at(-1)
    if (pending?.restoredAt !== null) attemptBad = '动手前未落 restoredAt=null'
    else if (settled?.kind !== 'verified' || settled?.shaAfter !== 'sha-before' || !settled?.restoredAt) attemptBad = '还原结果未回填'
    else if (settled?.shaBefore !== 'sha-before' || settled?.sourceTreeSha !== 'tree-sha') attemptBad = 'shaBefore/sourceTreeSha 丢失'
  } catch (error) {
    attemptBad = error?.message ?? String(error)
  } finally {
    delete process.env.VERIFY_ATTEMPT_DIR
    fs.rmSync(path.join(ROOT, attemptDir), { recursive: true, force: true })
  }
  console.log(`[selftest] mutation-attempts 流水（先记账 restoredAt=null → 回填双 sha）→ ${attemptBad ? `FAIL(${attemptBad})` : 'PASS'}`)
  // 体检守卫：锁在必须拒；指纹等于基线必须放；任一指纹漂移必须拒。
  const base = { ...FROZEN_BASELINE }
  const guardCases = [
    ['锁存在→拒', auditGuard({ ...base, lock: '{"pid":1}' }), true],
    ['等于基线→放行', auditGuard({ ...base, lock: null }), false],
    ['样式漂移→拒', auditGuard({ ...base, lock: null, styleCssSha: 'deadbeef' }), true],
    ['分片漂移→拒', auditGuard({ ...base, lock: null, slicesManifestSha: 'deadbeef' }), true],
  ]
  const guardBad = guardCases.filter(([, verdict, refuse]) => Boolean(verdict) !== refuse).map(([name]) => name)
  console.log(`[selftest] audit 守卫四例（锁拒 / 基线放 / 样式漂移拒 / 分片漂移拒）→ ${guardBad.length ? `FAIL(${guardBad.join(',')})` : 'PASS'}`)
  // 换行符分类：声明写 LF、目标文件是 CRLF 时原文 0 命中，必须归 crlf-mismatch 而不是「未落刀」；
  // 原文本来就 LF 的必须照常判 ok，不能被这次重试误伤。
  const crlfFile = 'const a = 1\r\nconst b = 2\r\n'
  const crlfCases = [
    ['LF 声明 × CRLF 文件→crlf-mismatch', judgeMutation(crlfFile, { find: 'const a = 1\nconst b', replace: 'const a = 9\nconst b' }), MUTATION_VERDICTS.crlf],
    ['CRLF 声明 × CRLF 文件→ok', judgeMutation(crlfFile, { find: 'const a = 1\r\nconst b', replace: 'const a = 9\r\nconst b' }), MUTATION_VERDICTS.ok],
    ['LF 声明 × LF 文件→ok', judgeMutation('const a = 1\nconst b = 2\n', { find: 'const a = 1\nconst b', replace: 'const a = 9\nconst b' }), MUTATION_VERDICTS.ok],
    ['完全不匹配→miss', judgeMutation(crlfFile, { find: 'const zzz = 1\nconst b', replace: 'x' }), MUTATION_VERDICTS.miss],
  ]
  const crlfBad = crlfCases.filter(([, judged, want]) => judged.verdict !== want).map(([name, judged]) => `${name}(实际 ${judged.verdict})`)
  console.log(`[selftest] 换行符分类四例（LF×CRLF 判 crlf-mismatch / CRLF×CRLF 放 / LF×LF 放 / 不匹配判 miss）→ ${crlfBad.length ? `FAIL(${crlfBad.join(',')})` : 'PASS'}`)
  process.exitCode = ok && nvOk && gateBad.length === 0 && !attemptBad && guardBad.length === 0 && crlfBad.length === 0 ? 0 : 1
}

// 入口守卫：模块脚本会 import 本文件，若只比对 argv[1] 会在 --mutate 干跑时把 CLI 再执行一遍，
// 造成 mutateAll 自递归、顶层 await 永不落地（exit 13）。干跑期间一律跳过 CLI。
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename) && process.env.VERIFY_DRY !== '1') {
  const arg = process.argv[2]
  // 不能在这里 await：--mutate 要 import 模块脚本，而模块脚本又 import 本文件；
  // 本文件求值未完成时那次 import 会一直等，形成循环等待（表现是 exit 13 / unsettled TLA）。
  const fail = (error) => { console.error(error?.stack || error); process.exitCode = 1 }
  const only = parseOnly(process.argv.slice(2))
  // --report-only 只作用于 --all：出表但不设闸，报告落 gateRun=false。
  const reportOnly = process.argv.includes('--report-only')
  const skipMigration = process.argv.includes('--skip-migration')
  if (only?.invalid) {
    process.exitCode = 1
  } else if (arg === '--precheck') runPrecheck('manual')
  else if (arg === '--all') runAll(only, reportOnly, skipMigration).catch(fail)
  else if (arg === '--selftest') selftest()
  else if (arg === '--audit-mutate') auditMutate().catch(fail)
  else if (arg === '--mutate') mutateAll(process.argv[3], process.argv.slice(4)).catch(fail)
  else if (MODULE_ID.test(arg ?? '')) {
    process.exitCode = runOne(arg)
  } else {
    console.error('用法：node scripts/verify-modules/_runner.mjs <m00..m14> | --all [--only m03,m04] [--skip-migration] [--report-only] | --precheck | --mutate <m00..m14> [检查 id] | --audit-mutate | --selftest')
    process.exitCode = 1
  }
}
