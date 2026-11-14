// 模块验收执行器：启动宿主 → 注入夹具 → 按视口/主题遍历 → 收集断言 → 清理 → 写 verify-report/<id>.json。
// 状态桶（E §0）：PASS / FAIL / NOT-QUANTIFIABLE / UNVERIFIED-mutation / DESIGN-GAP。
// DESIGN-GAP 单独列示，不计 pass 也不计 fail（设计稿未定义该元素时既不能判绿也不能判红）。
// 脚本未交付或夹具未接 build 契约时输出 `na: 未实现`：na > 0 一律判「未通过」，退出码非 0，
// 只有显式设置 VERIFY_ALLOW_NA=1 时才放行（用于明知未接夹具的中间批次，不得作为验收口径）。
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { launchBrowser } from '../lib/browser.mjs'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const MODULE_ID = /^m(0\d|1[0-4])$/
const VERIFY_DIR = 'scripts/verify-modules'
const REPORT_DIR = 'verify-report'
const PASS = 'PASS'
const FAIL = 'FAIL'
const NOT_QUANTIFIABLE = 'NOT-QUANTIFIABLE'
const UNVERIFIED = 'UNVERIFIED-mutation'
const DESIGN_GAP = 'DESIGN-GAP'
// 模块级状态：na（断言一条没跑或运行期崩了）既不算 pass 也不算 fail，但必须让整体判为未通过。
const NA = 'NA'
const ALLOW_NA = process.env.VERIFY_ALLOW_NA === '1'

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
    // 「当前视口不适用」不等于整条不可量化：只要有一个视口真跑通且无失败，就记 PASS。
    // own 为空 = 这条断言本轮压根没有执行记录，必须判 NOT-QUANTIFIABLE，
    // 旧写法的兜底 `: PASS` 会把「没跑」直接记成绿。
    const status = failed.length > 0 ? FAIL : passed ? PASS : design ? design.status : NOT_QUANTIFIABLE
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
    `notQuantifiable=${summary.notQuantifiable} unverifiedMutation=${summary.unverifiedMutation} designGap=${summary.designGap}` +
    (summary.staleCss ? ' staleCss=true（非验收结论）' : ''))
  const unverifiedOnly = assertions.filter((a) => a.status === UNVERIFIED)
  if (unverifiedOnly.length > 0) {
    console.log(`[${summary.id}] 实测绿但未做变异取证（UNVERIFIED，不计入 pass、不计入红）：`)
    for (const item of unverifiedOnly) {
      console.log(`  - ${item.id} | 计划变异=${item.mutation ?? '未声明'} | 实测=${brief(item.actual)}`)
    }
  }
  const failures = assertions.filter((a) => a.status === FAIL)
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
  for (const line of na) console.log(`[${summary.id}] na: 未实现（${line}）`)
}

function writeReport(id, summary, assertions, na) {
  const dir = path.join(ROOT, REPORT_DIR)
  fs.mkdirSync(dir, { recursive: true })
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

/** 夹具未接 build 契约：断言一条都没执行，记 na 并让退出码非 0（不许把「没跑」当绿） */
function missingFixture(id, spec) {
  const na = [`${id}: fixture.build 未提供（用例草稿未接 runner 契约，${spec.checks.length} 条断言全部未执行）`]
  const summary = summarize(id, [], { executed: 0, skipped: spec.checks.length, na: 1 })
  printSummary(summary, [], na)
  writeReport(id, summary, [], na)
  process.exitCode = ALLOW_NA ? 0 : 1
  return summary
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
  const stale = ensureFreshness()
  // CSS 分片与 style.css 不同步 = 本轮测的不是最新样式，默认必须红。
  // VERIFY_ALLOW_STALE_CSS=1 仅供「另一会话正在改样式分片、本会话只查断言口径」时临时放行，
  // 放行后摘要带 staleCss=true，禁止把该轮结果当验收结论。
  const staleBypass = Boolean(stale) && process.env.VERIFY_ALLOW_STALE_CSS === '1'
  if (stale && !staleBypass) {
    console.log(`[${id}] FAIL 前置：${stale}`)
    process.exitCode = 1
    return { id, fail: 1 }
  }
  if (staleBypass) console.log(`[${id}] 警告：CSS 分片与 style.css 不同步（${stale}），已按 VERIFY_ALLOW_STALE_CSS=1 放行；本轮结果对应已构建产物，不作验收结论。`)
  // 变异取证时只跑被变异的那一条，否则 15 条 × 20s 起步；报告也另存一份，
  // 不许覆盖正常批次的全量报告。
  const only = process.env.VERIFY_ONLY ?? ''
  const allChecks = spec.checks ?? []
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
        printSummary(summary, [], [naLine])
        writeReport(reportName, summary, [], [naLine])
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
              mutation: check.mutation,
              mutationVerified: check.mutationVerified === true || verifiedByLedger(ledger, id, check),
            })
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
  const merged = assertions.map((a) => {
    if (a.status === FAIL) return { ...a, mutationVerified: false }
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
    ...errors.map((e) => `pageerror: ${e.actual}`),
    ...restoreErrors.map((e) => `restore: ${e.actual}`),
  ]
  const crashed = errors.length > 0 || restoreErrors.length > 0
  const summary = summarize(id, withGaps, {
    pageErrors: errors.length,
    restoreErrors: restoreErrors.length,
    naLines: naLines.length,
    staleCss: staleBypass,
    // 页面报错 / 场景清理失败都是真实故障，不能混进 na 当「没测」。
    status: crashed ? FAIL : undefined,
  })
  printSummary(summary, withGaps, naLines)
  writeReport(reportName, summary, withGaps, naLines)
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
 * 台账带失效条件：变异点原文不在文件里（实现被改过 / 还原失败）就自动作废。
 * ------------------------------------------------------------------ */
const LEDGER = 'verify-report/mutations.json'

function loadMutationLedger() {
  try { return JSON.parse(fs.readFileSync(path.join(ROOT, LEDGER), 'utf8')) } catch { return {} }
}

function saveMutationLedger(ledger) {
  const file = path.join(ROOT, LEDGER)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `${JSON.stringify(ledger, null, 2)}\n`)
}

/** 台账只在「变异点原文仍在文件里」时有效，避免拿旧取证冒充新实现。 */
function verifiedByLedger(ledger, moduleId, check) {
  const spec = check?.mutate
  if (!spec?.file || typeof spec.find !== 'string' || spec.find === '') return false
  const entry = ledger[`${moduleId}:${check.id}`]
  if (!entry || entry.file !== spec.file || entry.find !== spec.find) return false
  try { return fs.readFileSync(path.join(ROOT, spec.file), 'utf8').includes(entry.find) } catch { return false }
}

function applyMutation(check) {
  const spec = check.mutate
  const file = path.join(ROOT, spec.file)
  const original = fs.readFileSync(file, 'utf8')
  const hits = original.split(spec.find).length - 1
  if (hits !== 1) throw new Error(`${check.id} 变异点命中 ${hits} 次（必须恰好 1 次）：${spec.file}`)
  fs.writeFileSync(file, original.replace(spec.find, spec.replace ?? ''))
  return { file, original }
}

function restoreMutation(patch) {
  if (fs.readFileSync(patch.file, 'utf8') !== patch.original) fs.writeFileSync(patch.file, patch.original)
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
    tail: `${result.stdout ?? ''}\n${result.stderr ?? ''}`.split('\n').filter(Boolean).slice(-6),
  }
}

async function mutateAll(moduleId, onlyId) {
  if (!MODULE_ID.test(moduleId ?? '')) {
    console.error('用法：node scripts/verify-modules/_runner.mjs --mutate <m00..m14> [检查 id]')
    process.exitCode = 1
    return
  }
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
  const targets = (spec.checks ?? []).filter((check) => check.mutate && (!onlyId || check.id === onlyId))
  if (targets.length === 0) {
    console.error(`[mutate] ${moduleId}${onlyId ? `:${onlyId}` : ''} 没有声明 mutate 的断言`)
    process.exitCode = 1
    return
  }
  const ledger = loadMutationLedger()
  let verified = 0
  let broken = 0
  for (const check of targets) {
    console.log(`\n[mutate] ${moduleId}:${check.id} | ${check.mutate.description ?? check.mutation ?? ''}`)
    let red
    let patch = null
    try {
      patch = applyMutation(check)
      red = runFiltered(moduleId, check.id, { VERIFY_ALLOW_STALE_CSS: '1' })
    } catch (error) {
      console.log(`[mutate] ✗ ${check.id} 变异未能应用：${error?.message ?? error}`)
      broken += 1
      continue
    } finally {
      if (patch) restoreMutation(patch)
    }
    if (red.status !== FAIL) {
      console.log(`[mutate] ✗ ${check.id} 改坏后没有变红（status=${red.status}）实测=${brief(red.actual)}`)
      for (const line of red.tail) console.log(`    ${line}`)
      broken += 1
      continue
    }
    const green = runFiltered(moduleId, check.id, {})
    if (green.status !== PASS && green.status !== UNVERIFIED) {
      console.log(`[mutate] ✗ ${check.id} 还原后未复绿（status=${green.status}）实测=${brief(green.actual)}`)
      for (const line of green.tail) console.log(`    ${line}`)
      broken += 1
      continue
    }
    ledger[`${moduleId}:${check.id}`] = {
      file: check.mutate.file,
      find: check.mutate.find,
      replace: check.mutate.replace ?? '',
      verifiedAt: new Date().toISOString(),
    }
    saveMutationLedger(ledger)
    console.log(`[mutate] ✓ ${check.id} 改坏→红(${red.status})→还原→${green.status}`)
    verified += 1
  }
  console.log(`\n[mutate] ${moduleId} 汇总：verified=${verified} broken=${broken} total=${targets.length}`)
  process.exitCode = broken === 0 ? 0 : 1
}

function printNa(id) {
  const lines = [`${id}: 未实现（${VERIFY_DIR}/${id}-*.mjs 不存在）`]
  const summary = summarize(id, [], { executed: 0, skipped: 0, na: 1 })
  printSummary(summary, [], lines)
  writeReport(id, summary, [], lines)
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

async function runAll() {
  const report = path.join(ROOT, REPORT_DIR)
  fs.mkdirSync(report, { recursive: true })
  const rows = []
  const gapDetails = []
  const naDetails = []
  for (let i = 0; i <= 14; i++) {
    const id = `m${String(i).padStart(2, '0')}`
    const file = path.join(report, `${id}.json`)
    // 先删旧报告：子进程崩在写报告之前时，不能拿上一轮的报告冒充本轮结果。
    fs.rmSync(file, { force: true })
    const result = spawnSync(process.execPath, [path.join(VERIFY_DIR, '_runner.mjs'), id], { cwd: ROOT, encoding: 'utf8' })
    const body = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null
    const summary = body?.summary ?? { id, fail: 1, failed: 1, na: 1, executed: 0, skipped: 0, status: FAIL }
    // 子进程非 0 而报告自称通过 → 不采信报告，按 FAIL 记账（防止「报告绿、退出码红」被读成绿）。
    if (result.status !== 0 && summary.status === PASS) summary.status = FAIL
    rows.push({ ...summary, exit: result.status })
    for (const item of body?.assertions ?? []) {
      if (item.status?.startsWith(DESIGN_GAP)) gapDetails.push(`- ${id} | ${item.status} | ${item.expected} | 原因=${item.reason ?? '设计稿未定义'} | 保留实现值=${item.actual} | 替代护栏=${item.guardrail ?? '无'}`)
    }
    for (const line of body?.na ?? []) naDetails.push(`- ${id} | ${line}`)
    if (result.status !== 0) console.log(`[${id}] 退出码 ${result.status}\n${(result.stdout ?? '').split('\n').slice(-6).join('\n')}`)
  }
  const total = (key) => rows.reduce((sum, row) => sum + (row[key] ?? 0), 0)
  const naList = rows.filter((row) => (row.na ?? 0) > 0).map((row) => `${row.id}(${row.na})`)
  const gapList = rows.filter((row) => row.designGap > 0).map((row) => `${row.id}(${row.designGap})`)
  console.log(`\n[verify:modules] 模块状态：${rows.map((row) => `${row.id}=${row.status ?? 'UNKNOWN'}`).join(' ')}`)
  console.log(`[verify:modules] executed=${total('executed')} skipped=${total('skipped')} na=${total('na')} ` +
    `failed=${total('failed')} pass=${total('pass')} notQuantifiable=${total('notQuantifiable')} ` +
    `unverifiedMutation=${total('unverifiedMutation')} designGap=${total('designGap')}`)
  console.log(`[verify:modules] designGap: ${gapList.length ? gapList.join(', ') : '无'}`)
  for (const line of gapDetails) console.log(`[verify:modules] ${line}`)
  console.log(`[verify:modules] na: ${naList.length ? naList.join(', ') : '无'}`)
  for (const line of naDetails) console.log(`[verify:modules] ${line}`)
  // 整体通过 = 每个模块都 PASS；只放行显式的 VERIFY_ALLOW_NA 且各模块确实只是 NA。
  const blocked = rows.filter((row) => row.status !== PASS)
  const onlyNa = blocked.every((row) => row.status === NA)
  process.exitCode = blocked.length === 0 || (ALLOW_NA && onlyNa) ? 0 : 1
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
  process.exitCode = ok ? 0 : 1
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const arg = process.argv[2]
  if (arg === '--all') await runAll()
  else if (arg === '--selftest') selftest()
  else if (arg === '--mutate') await mutateAll(process.argv[3], process.argv[4])
  else if (MODULE_ID.test(arg ?? '')) {
    process.exitCode = runOne(arg)
  } else {
    console.error('用法：node scripts/verify-modules/_runner.mjs <m00..m14> | --all | --mutate <m00..m14> [检查 id] | --selftest')
    process.exitCode = 1
  }
}
