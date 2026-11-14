/**
 * 行为验收套件（独立于区域几何矩阵，可单独跑、可单独红）。
 *
 * 覆盖：
 * - GA-06 结果面板状态机：默认不显示 → 执行出现 → 收起/展开 → 删除（取消/确认）→ 重跑恢复
 * - GA-06 结果头结构白名单 + 图标三元组（字形/尺寸/线宽/姿态）
 * - GA-08 查找条交互：聚焦 / 输入 / 退格删空 / 清除只清空 / Ctrl+F 全选 / Esc 四条件 AND
 * - GA-08 命中计数交叉校验（分母 = 高亮格数，分子 = 当前高亮序号）
 * - GA-08 宿主 capture 干扰（preventDefault / stopImmediatePropagation）的显式判定
 * - GA-08 版面关系 R1–R5（hint 贴右 / field 172 / 包含关系 / 分母 / 行选中不变）
 * - GA-09 不可维护按钮：aria-disabled 双档一致 / 原因文本宽窄档 / 点击只出提示不切换
 * - GA-L  toast 不遮挡查找条与命令条
 * - GA-03 默认查询页签：具名常量不含 query，按需仍可打开
 *
 * 判定纪律：
 * - 所有条件用 AND 组合，禁止 `!a || b` / `value === '' || value === null` 这类「关与不关都过」的写法。
 * - 每条断言返回命名条件数组（check 内部逐条判定），失败信息直接点名「哪个条件不成立 + 期望/实际」。
 * - status ∈ pass | fail | na；na 不计入 pass。na 来源：无覆盖、无文件、channel=B 未执行。
 *
 * 区域矩阵接法（只做设计，不改别人的文件）：
 * - 交互维必须读取本文件 items[].region + items[].status，按 region 汇总引用，例如
 *   「GA-08 交互：19 项，1 红（GA08-B08c）」；禁止退化成笼统 pass。
 * - JSON 内 matrix.byRegion 已按区聚合，直接消费即可。
 *
 * 运行：
 *   npm run test:behavior                       # 全量
 *   npm run test:behavior -- --region GA-06     # 单区
 *   npm run test:behavior -- --include-b        # 含 channel=B（默认 na）
 * 产物：artifacts/ui/behavior/behavior.json（失败项附截图）
 * 退出码：任一 fail = 1；只有 pass/na = 0
 */
import { launchBrowser } from './lib/browser.mjs'
import { startFixtureServer } from './lib/fixture-server.mjs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build, transform } from 'esbuild'
import { TOAST_OCCLUSION_TARGETS, formatOcclusion, summarizeOcclusion } from './lib/acceptance-shared.mjs'

const OUT = resolve('artifacts/ui/behavior')
const BUILD_DIR = resolve('.tmp/ui-behavior')
const ARG_REGION = (() => {
  const index = process.argv.indexOf('--region')
  return index >= 0 ? String(process.argv[index + 1] || '').toUpperCase() : ''
})()
const INCLUDE_B = process.argv.includes('--include-b')

await mkdir(OUT, { recursive: true })
await mkdir(BUILD_DIR, { recursive: true })

/* ---------------------------------------------------------------- 条件与判定 */

/** 单条命名条件。所有断言只允许用 AND 组合这些条件。 */
function cond(name, ok, expected, actual) {
  return { name, ok: Boolean(ok), expected: String(expected), actual: String(actual) }
}

/** 汇总条件数组：任一不成立即整体失败，并点名第一个不成立的条件。 */
function summarizeConditions(conditions) {
  const failed = conditions.filter(item => !item.ok)
  if (!failed.length) return null
  const first = failed[0]
  const extra = failed.length > 1 ? `；另 ${failed.length - 1} 项也不成立` : ''
  return {
    condition: first.name,
    expected: first.expected,
    actual: first.actual,
    reason: `条件「${first.name}」不成立：期望 ${first.expected}，实际 ${first.actual}${extra}`,
  }
}

/* ---------------------------------------------------------------- 静态契约项 */

/** 用 esbuild 去类型后以 data URL 导入纯 TS 常量模块。 */
async function importTsModule(path) {
  const source = await readFile(path, 'utf8')
  const { code } = await transform(source, { loader: 'ts', format: 'esm' })
  return import(`data:text/javascript,${encodeURIComponent(code)}`)
}

async function contractChecks() {
  const items = []
  // 契约项依赖源码文件：文件不存在记 na（无文件），不计 pass；文件在但内容不符才是 fail。
  const TABS_FILE = 'src/client/workspace/source/default-tabs.ts'
  const WORKSPACE_FILE = 'src/client/workspace/source/source-workspace.tsx'
  const tabsSource = await readFile(TABS_FILE, 'utf8').catch(() => null)
  if (tabsSource === null) {
    items.push({
      id: 'GA03-B14', region: 'GA-03', dimension: 'function', channel: 'C',
      name: '默认命令页签不含查询', status: 'na', reason: `无文件：${TABS_FILE} 不存在`, expected: '文件存在', actual: '文件缺失',
    })
  } else {
    try {
      const mod = await importTsModule(TABS_FILE)
      const tabs = [...(mod.DEFAULT_COMMAND_TABS || [])]
      const ok = mod.OPEN_QUERY_TAB_BY_DEFAULT === false && tabs.join('|') === 'overview|ai|knowledge'
      items.push({
        id: 'GA03-B14', region: 'GA-03', dimension: 'function', channel: 'C',
        name: '默认命令页签不含查询', status: ok ? 'pass' : 'fail', reason: ok ? '' : '默认页签契约不符',
        expected: 'OPEN_QUERY_TAB_BY_DEFAULT=false，默认 = overview|ai|knowledge',
        actual: `OPEN_QUERY_TAB_BY_DEFAULT=${mod.OPEN_QUERY_TAB_BY_DEFAULT}，默认 = ${tabs.join('|') || '（模块未导出）'}`,
      })
    } catch (error) {
      items.push({
        id: 'GA03-B14', region: 'GA-03', dimension: 'function', channel: 'C',
        name: '默认命令页签不含查询', status: 'fail', reason: `导入失败：${error instanceof Error ? error.message.split('\n')[0] : String(error)}`,
        expected: 'default-tabs.ts 导出 OPEN_QUERY_TAB_BY_DEFAULT 与 DEFAULT_COMMAND_TABS',
        actual: '模块导入失败',
      })
    }
  }
  const workspace = await readFile(WORKSPACE_FILE, 'utf8').catch(() => null)
  if (workspace === null) {
    items.push({
      id: 'GA03-B15', region: 'GA-03', dimension: 'function', channel: 'C',
      name: '查询页签按需仍可打开', status: 'na', reason: `无文件：${WORKSPACE_FILE} 不存在`, expected: '文件存在', actual: '文件缺失',
    })
  } else {
    const usesConstant = /initialItems:\s*DEFAULT_COMMAND_TABS/.test(workspace)
    const opensOnDemand = /navigation\.open\(\{id:\s*'query'\}\)/.test(workspace)
    const ok = usesConstant && opensOnDemand
    items.push({
      id: 'GA03-B15', region: 'GA-03', dimension: 'function', channel: 'C',
      name: '查询页签按需仍可打开', status: ok ? 'pass' : 'fail', reason: ok ? '' : '按需打开契约不符',
      expected: 'initialItems 引用 DEFAULT_COMMAND_TABS，且保留 navigation.open({id:\'query\'})',
      actual: `引用常量=${usesConstant}，按需打开=${opensOnDemand}`,
    })
  }
  return items
}

/* ---------------------------------------------------------------- 浏览器夹具 */

const fixtureSource = await readFile('scripts/behavior/fixture-entry.tsx', 'utf8')
const sourceCss = (await readFile('src/client/theme.css', 'utf8'))
  + (await readFile('src/client/style.css', 'utf8')).replace("@import './theme.css';", '')

await build({
  stdin: {
    resolveDir: resolve('.'),
    sourcefile: 'ui-behavior-fixture.tsx',
    loader: 'tsx',
    contents: fixtureSource.replace("'__SOURCE_CSS__'", JSON.stringify(sourceCss)),
  },
  bundle: true,
  format: 'esm',
  outdir: BUILD_DIR,
  entryNames: 'fixture',
  assetNames: 'fixture',
})
await writeFile(
  resolve(BUILD_DIR, 'index.html'),
  '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">'
  + '<style>html,body,#app{height:100%;margin:0}</style></head><body><div id="app"></div>'
  + '<script type="module" src="/fixture.js"></script></body></html>',
)

const server = await startFixtureServer(BUILD_DIR)
const browser = await launchBrowser({ headless: true })
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
page.setDefaultTimeout(15000)
const pageErrors = []
page.on('pageerror', error => pageErrors.push(error.message))
page.on('console', message => { if (message.type() === 'error') pageErrors.push(message.text()) })
await page.goto(`http://127.0.0.1:${server.address().port}/`)
await page.locator('.db-sql-toolbar').waitFor()
await page.evaluate(() => window.fixture.installSourceCss())
await page.mouse.move(0, 0)

const items = []
const wanted = region => !ARG_REGION || region === ARG_REGION

/**
 * 执行一条断言。
 * fn 返回：字符串（单一结论）/ 命名条件数组 / {status:'na', reason}。
 * channel=B 的用例默认不执行，记 na（na 不计入 pass）。
 */
async function check(region, id, name, fn, options = {}) {
  if (!wanted(region)) return
  const channel = options.channel || 'C'
  const base = { id, region, dimension: options.dimension || 'interaction', channel, name }
  if (channel === 'B' && !INCLUDE_B) {
    items.push({ ...base, status: 'na', reason: 'channel=B 需真机执行，本轮未执行', actual: '未执行' })
    return
  }
  try {
    const result = await fn()
    if (result && !Array.isArray(result) && result.status === 'na') {
      items.push({ ...base, status: 'na', reason: result.reason, actual: result.reason })
      return
    }
    if (Array.isArray(result)) {
      const failure = summarizeConditions(result)
      if (failure) {
        const shot = resolve(OUT, `${id}.png`)
        await page.screenshot({ path: shot, animations: 'disabled', timeout: 8000 }).catch(() => {})
        items.push({ ...base, status: 'fail', reason: failure.reason, expected: failure.expected, actual: failure.actual, conditions: result, evidence: shot })
      } else {
        items.push({ ...base, status: 'pass', reason: '', actual: '全部条件成立', conditions: result })
      }
      return
    }
    items.push({ ...base, status: 'pass', reason: '', actual: result ?? '达成' })
  } catch (error) {
    const message = error instanceof Error ? error.message.split('\n')[0] : String(error)
    const shot = resolve(OUT, `${id}.png`)
    await page.screenshot({ path: shot, animations: 'disabled', timeout: 8000 }).catch(() => {})
    items.push({ ...base, status: 'fail', reason: `执行异常：${message}`, actual: message, evidence: shot })
  }
}

const frameCount = () => page.locator('.db-query-result-frame').count()
const rowCount = () => page.locator('.db-query-result-grid tbody tr').count()
const assert = (ok, message) => { if (!ok) throw new Error(message) }
const focusClass = () => page.evaluate(() => document.activeElement?.className || '')
const searchValue = () => page.locator('.db-grid-search-input').inputValue()
const searchBarCount = () => page.locator('.db-grid-search').count()

async function focusEditorAndRun() {
  await page.locator('.db-editor .cm-content').click()
  await page.keyboard.press('Control+Enter')
  await page.locator('.db-query-result-grid tbody tr').first().waitFor({ timeout: 10000 })
}

async function ensureResult() {
  if (await rowCount() === 0) await focusEditorAndRun()
}

async function ensureSearchOpen() {
  await ensureResult()
  if (await searchBarCount() === 0) {
    await page.locator('.db-query-result-grid .db-grid-scroll').first().focus()
    await page.keyboard.press('Control+f')
  }
  await page.locator('.db-grid-search-input').waitFor({ timeout: 5000 })
  await page.locator('.db-grid-search-input').focus()
}

/** 结果头 5 个动作的图标证据：字形由 lucide class 指认，尺寸/线宽读浏览器计算值。 */
const ICON_EXPECTATIONS = {
  收起结果: { glyph: 'chevron-right', size: 12, rotate: 'matrix(0, 1, -1, 0, 0, 0)' },
  复制: { glyph: 'copy', size: 12 },
  CSV: { glyph: 'download', size: 12 },
  JSON: { glyph: 'file-json', size: 12 },
  删除结果: { glyph: 'trash-2', size: 12 },
}

async function captureHeadIcons() {
  return page.evaluate(() => {
    const actions = document.querySelector('.db-query-result-head-actions')
    if (!actions) return []
    return [...actions.querySelectorAll('button')].map(button => {
      const svg = button.querySelector('svg')
      const style = svg ? getComputedStyle(svg) : null
      const box = svg ? svg.getBoundingClientRect() : null
      return {
        label: button.getAttribute('aria-label') || (button.textContent || '').trim(),
        classes: svg ? [...svg.classList] : [],
        width: box ? Math.round(box.width * 100) / 100 : 0,
        height: box ? Math.round(box.height * 100) / 100 : 0,
        cssWidth: style ? style.width : '',
        stroke: style ? Number.parseFloat(style.strokeWidth) : Number.NaN,
        transform: style ? style.transform : '',
        ariaHidden: svg ? svg.getAttribute('aria-hidden') : null,
        fill: style ? style.fill : '',
      }
    })
  })
}

async function captureHeadStructure() {
  return page.evaluate(() => {
    const root = document.querySelector('.db-query-result-head')
    if (!root) return null
    const actions = root.querySelector(':scope > .db-query-result-head-actions')
    const buttons = actions ? [...actions.querySelectorAll('button')] : []
    return {
      height: root.getBoundingClientRect().height,
      labels: buttons.map(button => button.getAttribute('aria-label') || (button.textContent || '').trim()),
      unnamed: buttons.filter(button => !(button.getAttribute('aria-label') || button.getAttribute('title') || (button.textContent || '').trim())).length,
      children: [...root.children].map(element => ({
        tag: element.tagName,
        cls: typeof element.className === 'string' ? element.className : '',
      })),
      hasActions: Boolean(actions),
      hasTabs: Boolean(root.querySelector(':scope > .db-query-result-tabs')),
    }
  })
}

const HEAD_BLOCK_WHITELIST = ['db-query-result-head-actions', 'db-query-result-tabs', 'db-query-result-status']

function iconConditions(icons, label) {
  const expected = ICON_EXPECTATIONS[label]
  const icon = icons.find(item => item.label === label)
  if (!expected || !icon) {
    return [cond(`${label} 图标存在`, false, `存在 aria-label=${label} 的图标`, icon ? '存在' : '缺失')]
  }
  const glyphOk = icon.classes.includes(`lucide-${expected.glyph}`)
  const sizeOk = Math.abs(icon.width - expected.size) <= 1
    && Math.abs(icon.height - expected.size) <= 1
    && icon.cssWidth === `${expected.size}px`
  const strokeOk = Math.abs(icon.stroke - 1.7) <= 0.1
  const conditions = [
    cond(`${label} 图标字形`, glyphOk, `class 含 lucide-${expected.glyph}`, icon.classes.join(' ')),
    cond(`${label} 图标尺寸`, sizeOk, `${expected.size}×${expected.size}（计算宽 ${expected.size}px）`, `${icon.width}×${icon.height}（计算宽 ${icon.cssWidth}）`),
    cond(`${label} 图标线宽`, strokeOk, '1.7', icon.stroke),
    cond(`${label} 图标非填充`, icon.fill === 'none', 'fill=none', icon.fill),
    cond(`${label} 图标 aria-hidden`, icon.ariaHidden === 'true', 'true', icon.ariaHidden),
  ]
  if (expected.rotate) conditions.push(cond(`${label} 图标姿态`, icon.transform === expected.rotate, expected.rotate, icon.transform))
  return conditions
}

const toggleState = () => page.evaluate(() => {
  const button = document.querySelector('.db-maintenance-toggle')
  if (!button) return null
  const reason = button.querySelector('.db-maintenance-reason')
  return {
    ariaDisabled: button.getAttribute('aria-disabled'),
    ariaPressed: button.getAttribute('aria-pressed'),
    label: (button.textContent || '').trim(),
    title: button.getAttribute('title'),
    reasonVisible: reason ? reason.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) : false,
    reasonText: reason ? (reason.textContent || '') : '',
  }
})

/** 切到「不可维护」态：capability 只在执行 SQL 时重取，且 enabled=true 会压过 canEnable=false。 */
async function ensureBlockedToggle(rowIndex) {
  // 维护已开（R-M31 等前置）时先关掉，否则短词只会是「关闭维护」，等「不可维护」必然超时。
  const toggle = page.locator('.db-maintenance-toggle').first()
  if (await toggle.count() && /关闭维护/.test((await toggle.innerText().catch(() => '')).trim())) {
    await toggle.click({ force: true }).catch(() => {})
    await page.waitForTimeout(400)
  }
  // capability 只在执行 SQL 时拉取（useQueryMaintenance.detectEditable），
  // 因此必须先置开关再重跑，不能只切选中格。
  await page.evaluate(() => window.fixture.setBlockMaintenance(true))
  await focusEditorAndRun()
  await page.locator('.db-query-result-grid tbody tr').nth(rowIndex).locator('td').nth(1).click({ force: true })
  await page.locator('.db-maintenance-toggle').waitFor({ timeout: 8000 })
  await page.waitForFunction(
    () => (document.querySelector('.db-maintenance-toggle')?.textContent || '').includes('不可维护'),
    { timeout: 8000 },
  )
  await page.waitForTimeout(200)
}

const BLOCKED_REASON = '结果不含主键，无法定位要修改的行。'

/* ---------------------------------------------------------------- 用例 */

for (const item of await contractChecks()) {
  if (!wanted(item.region)) continue
  items.push(item)
}

let lastRunRows = 0

await check('GA-06', 'GA06-B01', '未执行时结果面板不渲染，默认 gutter 形态正确', async () => {
  const frames = await frameCount()
  const grids = await page.locator('.db-query-result-grid').count()
  const gutterButtons = await page.locator('.db-pane-gutter-y button').count()
  const restore = page.locator('.db-result-restore[aria-label="展开结果"]')
  const restoreBox = await restore.boundingBox()
  const splitBox = await page.locator('.db-sql-split').boundingBox()
  return [
    cond('结果面板不渲染', frames === 0, '0 个 .db-query-result-frame', `${frames} 个`),
    cond('结果网格不渲染', grids === 0, '0 个 .db-query-result-grid', `${grids} 个`),
    cond('gutter 内无按钮', gutterButtons === 0, '0 个按钮', `${gutterButtons} 个`),
    cond('默认恢复条存在', Boolean(restoreBox), '存在 .db-result-restore', restoreBox ? '存在' : '缺失'),
    cond('默认恢复条 24px', Boolean(restoreBox) && Math.abs(restoreBox.height - 24) <= 1, '24±1', restoreBox ? restoreBox.height : '—'),
    cond('默认恢复条整条可达', Boolean(restoreBox) && Boolean(splitBox) && Math.abs(restoreBox.width - splitBox.width) <= 1, '与 .db-sql-split 同宽', restoreBox && splitBox ? `${restoreBox.width}/${splitBox.width}` : '—'),
  ]
})

await check('GA-06', 'GA06-B02', 'Ctrl+Enter 后结果面板出现', async () => {
  await focusEditorAndRun()
  const frames = await frameCount()
  const rows = await rowCount()
  lastRunRows = rows
  assert(frames === 1, `期望 1 个结果面板，实际 ${frames}`)
  assert(rows > 0, `期望结果行 > 0，实际 ${rows}`)
  return `结果面板 1 个，结果行 ${rows}`
})

await check('GA-06', 'GA06-B03', '收起结果后出现 24px 恢复条且 gutter 无按钮', async () => {
  // 先证明分隔条本体是设计形态：4px 线、无按钮。
  const gutter = page.locator('.db-pane-gutter-y:not(.is-collapsed)').first()
  const gutterBox = await gutter.boundingBox()
  const gutterButtons = await page.locator('.db-pane-gutter-y button').count()
  assert(!!gutterBox, '分隔条不存在')
  assert(Math.abs(gutterBox.height - 5) <= 1, `分隔条期望 4px 线 + 1px 边框（5±1），实际 ${gutterBox.height}`)
  assert(gutterButtons === 0, `分隔条内不得有按钮，实际 ${gutterButtons}`)
  await page.locator('.db-query-result-head button[aria-label="收起结果"]').click()
  await page.waitForTimeout(300)
  const frames = await frameCount()
  const restore = page.locator('.db-result-restore[aria-label="展开结果"]')
  const restoreBox = await restore.boundingBox()
  assert(frames === 0, `收起后期望 0 个结果面板，实际 ${frames}`)
  assert(!!restoreBox, '收起后未出现 24px 恢复条')
  assert(Math.abs(restoreBox.height - 24) <= 1, `恢复条期望 24 高，实际 ${restoreBox.height}`)
  assert(Math.abs(restoreBox.width - gutterBox.width) <= 1, `恢复条应整条可点（全宽），实际 ${restoreBox.width}/${gutterBox.width}`)
  return `分隔条 ${Math.round(gutterBox.height)}px 无按钮；恢复条 ${Math.round(restoreBox.width)}×${Math.round(restoreBox.height)}`
})

await check('GA-06', 'GA06-B04', '展开后结果恢复且行数与收起前一致', async () => {
  await page.locator('.db-result-restore[aria-label="展开结果"]').click()
  await page.waitForTimeout(300)
  const rows = await rowCount()
  const frames = await frameCount()
  assert(frames === 1, `展开后期望 1 个结果面板，实际 ${frames}`)
  assert(rows > 0, `展开后期望结果行 > 0，实际 ${rows}`)
  assert(rows === lastRunRows, `展开后行数应与收起前一致：收起前 ${lastRunRows}，展开后 ${rows}`)
  return `展开后结果面板 1 个，结果行 ${rows}（与收起前一致）`
})

await check('GA-06', 'GA06-B05', '删除结果需确认，取消后保留', async () => {
  const before = await rowCount()
  await page.locator('.db-query-result-head button[aria-label="删除结果"]').click()
  const dialog = page.locator('[role="dialog"]').last()
  await dialog.waitFor({ timeout: 5000 })
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  await dialog.waitFor({ state: 'hidden', timeout: 5000 })
  await page.waitForTimeout(200)
  const after = await rowCount()
  assert(after === before, `取消后期望行数仍为 ${before}，实际 ${after}`)
  return `确认框出现并关闭；取消后行数保持 ${after}`
})

await check('GA-06', 'GA06-B06', '确认删除后结果清空但面板仍在', async () => {
  await page.locator('.db-query-result-head button[aria-label="删除结果"]').click()
  const dialog = page.locator('[role="dialog"]').last()
  await dialog.waitFor({ timeout: 5000 })
  await dialog.getByRole('button', { name: '删除结果', exact: true }).click()
  await page.waitForTimeout(400)
  const rows = await rowCount()
  const grids = await page.locator('.db-query-result-grid').count()
  const frames = await frameCount()
  const text = await page.locator('.db-query-result-frame').innerText()
  assert(rows === 0 && grids === 0, `期望结果清空（行 0 / 网格 0），实际（行 ${rows} / 网格 ${grids}）`)
  assert(text.includes('结果已删除'), '确认删除后应有可见的「结果已删除」提示')
  assert(frames === 1, `删除结果不应顺带收起面板：期望 1 个 frame，实际 ${frames}`)
  return '结果已清空、面板仍在，并有可见提示'
})

await check('GA-06', 'GA06-B07', '删除后重新执行可恢复', async () => {
  await focusEditorAndRun()
  const rows = await rowCount()
  lastRunRows = rows
  assert(rows > 0, `重跑后期望结果行 > 0，实际 ${rows}`)
  return `重跑后结果行 ${rows}`
})

await check('GA-06', 'GA06-B07b', '删除结果：确认式或撤销式至少一条成立', async () => {
  const before = await rowCount()
  const cell = page.locator('.db-query-result-grid tbody tr').nth(0).locator('td').nth(0)
  const firstCell = (await cell.innerText()).trim()
  const deleteButton = page.locator('.db-query-result-head button[aria-label="删除结果"]')
  const dialog = page.locator('[role="dialog"]').last()

  // 路径 A（确认式）：取消后行数不变 → 确认后行数归零。
  await deleteButton.click()
  await dialog.waitFor({ timeout: 5000 })
  const cancelCount = await dialog.getByRole('button', { name: '取消', exact: true }).count()
  let cancelKeeps = false
  if (cancelCount > 0) {
    await dialog.getByRole('button', { name: '取消', exact: true }).click()
    await dialog.waitFor({ state: 'hidden', timeout: 5000 })
    await page.waitForTimeout(150)
    cancelKeeps = (await rowCount()) === before
  }
  await deleteButton.click()
  await dialog.waitFor({ timeout: 5000 })
  const confirmCount = await dialog.getByRole('button', { name: '删除结果', exact: true }).count()
  let confirmClears = false
  if (confirmCount > 0) {
    await dialog.getByRole('button', { name: '删除结果', exact: true }).click()
    await page.waitForTimeout(400)
    confirmClears = (await rowCount()) === 0
  }
  const pathA = cancelCount > 0 && cancelKeeps && confirmClears

  // 路径 B（撤销式）：删除后出现可点撤销 → 点击后行数与内容都回来。
  const undo = page.locator('.db-workspace-toast button, [role="status"] button').filter({ hasText: '撤销' }).first()
  const undoVisible = (await undo.count()) > 0 ? await undo.isVisible().catch(() => false) : false
  let restoredRows = -1
  let restoredCell = null
  if (undoVisible) {
    await undo.click()
    await page.waitForTimeout(400)
    restoredRows = await rowCount()
    restoredCell = (await cell.innerText().catch(() => '')).trim() || null
  }
  const pathB = undoVisible && restoredRows === before && restoredCell === firstCell

  // 无论哪条路径成立，都为后续用例恢复一份结果，避免把本条的状态传染给 B16 之后。
  if ((await rowCount()) === 0) await focusEditorAndRun()
  // 口径是「二选一」：两条路径都跑、都留证据，但只有聚合条件参与判定，
  // 避免未实现的那条把已成立的那条拖红（路径明细写进 actual）。
  return [
    cond('删除前有结果', before > 0, '>0', before),
    cond(
      '二选一至少成立一条（A 确认式 / B 撤销式）',
      pathA || pathB,
      'A 或 B 完整成立',
      `A=${pathA}（取消入口=${cancelCount > 0}/取消保留=${cancelKeeps}/确认归零=${confirmClears}）；B=${pathB}（撤销可见=${undoVisible}/行数=${restoredRows}/内容=${JSON.stringify(restoredCell)}）；当前实现走 ${pathA ? 'A（确认式）' : pathB ? 'B（撤销式）' : '两条都不完整'}`,
    ),
  ]
})

await check('GA-06', 'GA06-B16', '结果头结构白名单与动作集合精确相等', async () => {
  const head = await captureHeadStructure()
  assert(!!head, '结果头不存在')
  const expectedLabels = ['CSV', 'JSON', '复制', '删除结果', '收起结果']
  const actualLabels = [...head.labels].sort()
  const stray = head.children.filter(child => !HEAD_BLOCK_WHITELIST.some(name => child.cls.split(/\s+/).includes(name)))
  return [
    cond('动作数量 = 5', head.labels.length === 5, '5', `${head.labels.length}（${head.labels.join('/')}）`),
    cond('动作集合精确相等', actualLabels.join('|') === [...expectedLabels].sort().join('|'), expectedLabels.join('|'), actualLabels.join('|') || '（空）'),
    cond('无无名动作', head.unnamed === 0, '0', head.unnamed),
    cond('头部动作容器存在', head.hasActions, '存在 .db-query-result-head-actions', head.hasActions ? '存在' : '缺失'),
    cond('头部页签容器存在', head.hasTabs, '存在 .db-query-result-tabs', head.hasTabs ? '存在' : '缺失'),
    cond('无白名单外子块', stray.length === 0, HEAD_BLOCK_WHITELIST.join('|'), stray.length ? stray.map(item => `${item.tag}.${item.cls}`).join(' / ') : '无'),
    cond('头部高度 26', Math.abs(head.height - 26) <= 1, '26±1', Math.round(head.height)),
  ]
})

await check('GA-06', 'GA06-B17', '查找条与页脚/网格的版面关系', async () => {
  const rects = await page.evaluate(() => {
    const pick = selector => {
      const node = document.querySelector(selector)
      if (!node) return null
      const box = node.getBoundingClientRect()
      return { x: box.x, y: box.y, width: box.width, height: box.height, right: box.right, bottom: box.bottom }
    }
    return { bar: pick('.db-grid-search'), foot: pick('.db-sql-result-foot'), grid: pick('.db-query-result-grid') }
  })
  assert(rects.bar && rects.foot && rects.grid, '查找条 / 页脚 / 网格不存在')
  const vOverlap = Math.min(rects.bar.bottom, rects.foot.bottom) - Math.max(rects.bar.y, rects.foot.y)
  assert(vOverlap <= 1, `查找条与页脚垂直重叠 ${vOverlap.toFixed(2)}px（>1px 即视为压住页脚）`)
  assert(Math.abs(rects.bar.height - 26) <= 1, `查找条期望 26 高，实际 ${rects.bar.height}`)
  assert(rects.bar.width <= rects.grid.width + 1, '查找条宽度不得超出网格')
  return `查找条 ${Math.round(rects.bar.width)}×${Math.round(rects.bar.height)}，与页脚垂直重叠 ${vOverlap.toFixed(2)}px`
})

/* GA-06 图标三元组：逐动作一条断言，失败时能直接指认「哪个按钮的哪一项」。 */
await check('GA-06', 'GA06-I2a', '图标三元组：收起结果（12 / 1.7 / rotate 90）', async () => {
  const icons = await captureHeadIcons()
  return iconConditions(icons, '收起结果')
})

await check('GA-06', 'GA06-I2b', '图标三元组：复制（12 / 1.7）', async () => {
  const icons = await captureHeadIcons()
  return iconConditions(icons, '复制')
})

await check('GA-06', 'GA06-I2c', '图标三元组：CSV（12 / 1.7）', async () => {
  const icons = await captureHeadIcons()
  return iconConditions(icons, 'CSV')
})

await check('GA-06', 'GA06-I2d', '图标三元组：JSON（12 / 1.7）', async () => {
  const icons = await captureHeadIcons()
  return iconConditions(icons, 'JSON')
})

await check('GA-06', 'GA06-I2e', '图标三元组：删除结果（12 / 1.7）', async () => {
  const icons = await captureHeadIcons()
  return iconConditions(icons, '删除结果')
})

/* ---------------------------------------------------------------- GA-08 查找条 */

await check('GA-08', 'GA08-B08', '点击查找框：聚焦 AND 光标在末尾 AND 行选中不变', async () => {
  await ensureSearchOpen()
  await page.locator('.db-grid-search-input').fill('10001')
  // 先建立「已选中一行」的前置，否则「行选中不变」在 -1→-1 上会假绿。
  await page.locator('.db-query-result-grid tbody tr').nth(0).locator('td').nth(1).click()
  await page.waitForTimeout(100)
  const rowBefore = await page.evaluate(() => [...document.querySelectorAll('.db-query-result-grid tbody tr')].findIndex(row => row.classList.contains('is-active')))
  await page.locator('.db-grid-search-input').click()
  const state = await page.evaluate(() => {
    const input = document.querySelector('.db-grid-search-input')
    const row = [...document.querySelectorAll('.db-query-result-grid tbody tr')].findIndex(item => item.classList.contains('is-active'))
    return {
      focused: document.activeElement === input,
      cls: document.activeElement?.className || '',
      caret: input?.selectionStart ?? -1,
      length: input?.value.length ?? -1,
      readonly: input ? input.readOnly || input.disabled : true,
      row,
    }
  })
  return [
    cond('焦点在查找框', state.focused === true, 'true', `${state.focused}（${state.cls}）`),
    cond('光标在内容末尾', state.caret === state.length, `selectionStart=${state.length}`, `selectionStart=${state.caret}`),
    cond('输入框可编辑', state.readonly === false, 'readOnly/disabled 均 false', state.readonly),
    cond('查找前已选中一行', rowBefore >= 0, '>=0', rowBefore),
    cond('行选中不变', state.row === rowBefore, rowBefore, state.row),
  ]
})

await check('GA-08', 'GA08-B09', '逐字符键入 10001：每步 value/计数/高亮同步，beforeinput 未被取消', async () => {
  await ensureSearchOpen()
  await page.locator('.db-grid-search-input').fill('')
  await page.evaluate(() => {
    window.__beforeInput = []
    window.__beforeInputProbe = event => { window.__beforeInput.push({ type: event.inputType, prevented: event.defaultPrevented }) }
    // 冒泡阶段记录：此刻目标上的 handler 已全部执行，defaultPrevented 反映是否被取消。
    window.addEventListener('beforeinput', window.__beforeInputProbe)
  })
  const steps = []
  const expected = '10001'
  for (const char of expected) {
    await page.keyboard.type(char, { delay: 40 })
    await page.waitForTimeout(80)
    steps.push(await page.evaluate(() => {
      const cells = [...document.querySelectorAll('td.is-cell-match')]
      const currents = [...document.querySelectorAll('td.is-cell-match-current')]
      const current = currents[0]
      return {
        value: document.querySelector('.db-grid-search-input')?.value ?? null,
        count: (document.querySelector('.db-grid-search-count')?.textContent || '').trim(),
        matched: cells.length,
        currentCount: currents.length,
        ordinal: current ? cells.indexOf(current) + 1 : 0,
        focused: document.activeElement?.classList.contains('db-grid-search-input') === true,
      }
    }))
  }
  const probe = await page.evaluate(() => {
    window.removeEventListener('beforeinput', window.__beforeInputProbe)
    return window.__beforeInput
  })
  const conditions = [cond('键入 5 个字符产生 5 次 beforeinput', probe.length === 5, '5', probe.length)]
  steps.forEach((step, index) => {
    const prefix = expected.slice(0, index + 1)
    const parts = step.count.split('/')
    const denominator = Number(parts[1])
    const previous = index === 0 ? null : Number(steps[index - 1].count.split('/')[1])
    conditions.push(
      cond(`第 ${index + 1} 步输入值`, step.value === prefix, prefix, JSON.stringify(step.value)),
      cond(`第 ${index + 1} 步计数句式 n/m`, parts.length === 2 && parts.every(part => /^\d+$/.test(part)), 'n/m', step.count),
      cond(`第 ${index + 1} 步分母 = 高亮格数`, denominator === step.matched, step.matched, parts[1]),
      cond(`第 ${index + 1} 步仍聚焦输入框`, step.focused === true, 'true', step.focused),
      cond(`第 ${index + 1} 步命中数不增加`, previous === null || denominator <= previous, previous === null ? '首步' : `≤${previous}`, parts[1]),
    )
    if (parts.length === 2 && step.matched > 0) {
      conditions.push(cond(`第 ${index + 1} 步当前高亮唯一`, step.currentCount === 1, '1', step.currentCount))
    }
  })
  // 每一步的 beforeinput 都不得被取消，否则就是「靠宿主恰好不拦」的假绿。
  probe.forEach((entry, index) => {
    conditions.push(cond(`第 ${index + 1} 次 beforeinput 未 preventDefault`, entry.prevented === false, 'false', entry.prevented))
  })
  return conditions
})

await check('GA-08', 'GA08-B10', '退格/Delete 可删到空，空态继续按键无副作用', async () => {
  // 显式建立前置，不依赖上一条用例的残留值。
  await ensureSearchOpen()
  await page.locator('.db-grid-search-input').fill('10001')
  await page.locator('.db-grid-search-input').focus()
  for (let i = 0; i < 5; i += 1) await page.keyboard.press('Backspace')
  const afterBackspace = await searchValue()
  await page.keyboard.press('Backspace')
  const afterSixth = await page.evaluate(() => {
    const input = document.querySelector('.db-grid-search-input')
    return { value: input?.value ?? null, caret: input?.selectionStart ?? -1 }
  })
  const afterExtras = await page.evaluate(() => {
    const input = document.querySelector('.db-grid-search-input')
    const before = input?.value
    return { before }
  })
  await page.keyboard.press('Home')
  await page.keyboard.press('End')
  await page.keyboard.press('ArrowRight')
  const afterArrows = await searchValue()
  await page.keyboard.type('10001', { delay: 40 })
  await page.keyboard.press('Home')
  await page.keyboard.press('Delete')
  const deleted = await searchValue()
  for (let i = 0; i < 4; i += 1) await page.keyboard.press('Delete')
  const deletedAll = await searchValue()
  return [
    cond('退格×5 到空', afterBackspace === '', '空串', JSON.stringify(afterBackspace)),
    cond('第 6 次退格不报错且光标在 0', afterSixth.value === '' && afterSixth.caret === 0, 'value=空且 caret=0', `value=${JSON.stringify(afterSixth.value)} caret=${afterSixth.caret}`),
    cond('空态 Home/End/ArrowRight 不改变值', afterArrows === afterExtras.before, '值不变', `前 ${JSON.stringify(afterExtras.before)} / 后 ${JSON.stringify(afterArrows)}`),
    cond('Delete 删掉光标处字符', deleted === '0001', '0001', deleted),
    cond('Delete 继续删到空', deletedAll === '', '空串', JSON.stringify(deletedAll)),
  ]
})

await check('GA-08', 'GA08-B11', '清除按钮：清空 AND 焦点留在输入框 AND 条仍可见', async () => {
  await page.locator('.db-grid-search-input').click()
  await page.locator('.db-grid-search-input').fill('')
  await page.keyboard.type('林', { delay: 40 })
  await page.locator('button[aria-label="清除查找"]').click()
  await page.waitForTimeout(150)
  const value = await searchValue()
  const cls = await focusClass()
  const visible = await page.locator('.db-grid-search').isVisible()
  return [
    cond('清空', value === '', '空串', JSON.stringify(value)),
    cond('焦点留在输入框', cls.includes('db-grid-search-input'), '.db-grid-search-input', cls),
    cond('查找条仍可见', visible === true, 'true', visible),
  ]
})

await check('GA-08', 'GA08-B12', 'Ctrl+F 聚焦并全选，重复触发幂等，且宿主捕获监听收不到', async () => {
  await page.locator('.db-grid-search-input').click()
  await page.locator('.db-grid-search-input').fill('')
  await page.keyboard.type('10001', { delay: 40 })
  // 宿主角度：document 捕获阶段还挂着一个 Ctrl+F 监听。产品必须在更早的 window 捕获阶段
  // stopPropagation，宿主这个监听才收不到；否则宿主可以 preventDefault 抢走查找入口。
  await page.evaluate(() => {
    window.__hostCtrlF = 0
    window.__hostCtrlFProbe = event => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') window.__hostCtrlF += 1
    }
    document.addEventListener('keydown', window.__hostCtrlFProbe, true)
  })
  await page.locator('.db-query-result-grid .db-grid-scroll').first().focus()
  await page.keyboard.press('Control+f')
  await page.waitForTimeout(150)
  const first = await page.evaluate(() => {
    const input = document.querySelector('.db-grid-search-input')
    return input ? { focused: document.activeElement === input, start: input.selectionStart, end: input.selectionEnd, length: input.value.length, host: window.__hostCtrlF } : null
  })
  await page.keyboard.press('Control+f')
  await page.waitForTimeout(100)
  const second = await page.evaluate(() => {
    const input = document.querySelector('.db-grid-search-input')
    return input ? { focused: document.activeElement === input, start: input.selectionStart, end: input.selectionEnd, length: input.value.length, bars: document.querySelectorAll('.db-grid-search').length, host: window.__hostCtrlF } : null
  })
  await page.evaluate(() => document.removeEventListener('keydown', window.__hostCtrlFProbe, true))
  return [
    cond('首次 Ctrl+F 聚焦', Boolean(first) && first.focused === true, 'true', first ? first.focused : '无输入框'),
    cond('首次 Ctrl+F 全选', Boolean(first) && first.start === 0 && first.end === first.length && first.length > 0, '0..length（length>0）', first ? `${first.start}-${first.end}/${first.length}` : '—'),
    cond('宿主 document 捕获监听未收到 Ctrl+F', Boolean(second) && second.host === 0, '0 次', second ? second.host : '—'),
    cond('再次 Ctrl+F 不重复开条', Boolean(second) && second.bars === 1, '1', second ? second.bars : '—'),
    cond('再次 Ctrl+F 仍聚焦全选', Boolean(second) && second.focused === true && second.start === 0 && second.end === second.length, '聚焦且 0..length', second ? `${second.focused} ${second.start}-${second.end}/${second.length}` : '—'),
  ]
})

await check('GA-08', 'GA08-B13a', 'Esc 关闭查找条 + 回焦网格（清空在 B13b 复核）', async () => {
  await page.keyboard.press('Escape')
  await page.waitForTimeout(200)
  const cls = await focusClass()
  const visible = await page.locator('.db-grid-search').isVisible()
  assert(!visible, 'Esc 应关闭查找条（Ctrl+F 可再打开）')
  assert(cls.includes('db-grid-scroll'), `Esc 后期望焦点回网格，实际 ${cls}`)
  return '查找条关闭，焦点回网格'
})

await check('GA-08', 'GA08-B13b', 'Esc 关闭后 Ctrl+F 可重新打开且保持清空', async () => {
  await page.keyboard.press('Control+f')
  await page.waitForTimeout(200)
  const visible = await page.locator('.db-grid-search').isVisible()
  const cls = await focusClass()
  const value = await searchValue()
  return [
    cond('可重新打开', visible === true, 'true', visible),
    cond('重开后聚焦输入框', cls.includes('db-grid-search-input'), '.db-grid-search-input', cls),
    cond('重开后保持清空', value === '', '空串', JSON.stringify(value)),
  ]
})

await check('GA-08', 'GA08-B13d', 'Esc 四条件 AND：清空 + 关闭 + 回焦 + 可重开', async () => {
  await ensureSearchOpen()
  await page.locator('.db-grid-search-input').fill('林一')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(150)
  const closedCount = await searchBarCount()
  const gridFocusClass = await focusClass()
  await page.keyboard.press('Control+f')
  await page.locator('.db-grid-search-input').waitFor({ timeout: 5000 })
  await page.waitForTimeout(100)
  const reopened = await page.evaluate(() => {
    const input = document.querySelector('.db-grid-search-input')
    return { value: input?.value ?? null, focused: document.activeElement === input, bars: document.querySelectorAll('.db-grid-search').length }
  })
  return [
    cond('清空', reopened.value === '', '空串', JSON.stringify(reopened.value)),
    cond('关闭', closedCount === 0, '0 个 .db-grid-search', `${closedCount} 个`),
    cond('回焦网格', gridFocusClass.includes('db-grid-scroll'), '.db-grid-scroll', gridFocusClass),
    cond('可用 Ctrl+F 重新打开并聚焦', reopened.bars === 1 && reopened.focused === true, '1 条且输入框聚焦', `${reopened.bars} 条 / 聚焦=${reopened.focused}`),
  ]
})

await check('GA-08', 'GA08-B08b', '宿主 capture 阻断 Backspace 时产品必须补偿或降级（不得静默）', async () => {
  await ensureSearchOpen()
  await page.locator('.db-grid-search-input').fill('10001')
  // 关键取证：宿主在最早的 window capture 阶段 preventDefault，但「不阻断传播」。
  // 因此在输入框上再挂一个探针，若它仍收到 keydown 且 defaultPrevented=true，就证明
  // 产品（同节点/根容器的委托监听）依然有机会执行补偿逻辑——这不是「产品无从干预」。
  await page.evaluate(() => {
    window.__hostProbe = { keydown: 0, prevented: 0, beforeinput: 0, inputKeydown: 0, inputPrevented: null }
    window.__hostProbeKey = event => {
      if (event.key !== 'Backspace') return
      window.__hostProbe.keydown += 1
      event.preventDefault()
      window.__hostProbe.prevented += 1
    }
    window.__hostProbeInput = event => {
      if (event.key !== 'Backspace') return
      window.__hostProbe.inputKeydown += 1
      window.__hostProbe.inputPrevented = event.defaultPrevented
    }
    window.__hostProbeBefore = () => { window.__hostProbe.beforeinput += 1 }
    window.addEventListener('keydown', window.__hostProbeKey, true)
    document.querySelector('.db-grid-search-input').addEventListener('keydown', window.__hostProbeInput)
    document.addEventListener('beforeinput', window.__hostProbeBefore, true)
  })
  await page.locator('.db-grid-search-input').focus()
  await page.keyboard.press('Backspace')
  await page.waitForTimeout(150)
  const state = await page.evaluate(() => {
    const notices = [...document.querySelectorAll('.db-workspace-toast, [role="status"]')]
      .filter(node => node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))
      .map(node => (node.textContent || '').trim())
      .filter(text => /退格|Backspace|删除被阻止/.test(text))
    return { ...window.__hostProbe, value: document.querySelector('.db-grid-search-input')?.value ?? null, notices }
  })
  await page.evaluate(() => {
    window.removeEventListener('keydown', window.__hostProbeKey, true)
    document.querySelector('.db-grid-search-input')?.removeEventListener('keydown', window.__hostProbeInput)
    document.removeEventListener('beforeinput', window.__hostProbeBefore, true)
  })
  const compensated = state.value === '1000' || state.notices.length > 0
  return [
    cond('注入生效（宿主 capture 收到 Backspace）', state.keydown > 0, '>0', state.keydown),
    cond('宿主确实 preventDefault', state.prevented > 0, '>0', state.prevented),
    cond(
      '事件仍派发到输入框（产品有干预机会）',
      state.inputKeydown > 0 && state.inputPrevented === true,
      'input 收到 keydown 且 defaultPrevented=true',
      `inputKeydown=${state.inputKeydown} / defaultPrevented=${state.inputPrevented}`,
    ),
    cond('浏览器未派发 beforeinput（默认删除确被吞）', state.beforeinput === 0, '0', state.beforeinput),
    cond(
      '产品补偿：手动删除生效或给出可见提示',
      compensated,
      'value=1000 或可见「退格被阻止」提示',
      `value=${JSON.stringify(state.value)} / 可见提示=${state.notices.length}`,
    ),
  ]
})

await check('GA-08', 'GA08-B08c', '宿主 stopImmediatePropagation 时必须可见降级，不允许静默失败', async () => {
  await ensureSearchOpen()
  await page.locator('.db-grid-search-input').fill('10001')
  await page.evaluate(() => {
    window.__hostProbe = { keydown: 0 }
    window.__hostProbeKey = event => {
      if (event.key !== 'Backspace') return
      window.__hostProbe.keydown += 1
      event.stopImmediatePropagation()
    }
    window.addEventListener('keydown', window.__hostProbeKey, true)
  })
  await page.locator('.db-grid-search-input').focus()
  await page.keyboard.press('Backspace')
  await page.waitForTimeout(150)
  const state = await page.evaluate(() => {
    const hint = document.querySelector('.db-query-result-hint')
    return {
      keydown: window.__hostProbe.keydown,
      value: document.querySelector('.db-grid-search-input')?.value ?? null,
      hintVisible: hint ? hint.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) : false,
      hintText: hint ? (hint.textContent || '').trim() : '',
    }
  })
  await page.evaluate(() => window.removeEventListener('keydown', window.__hostProbeKey, true))
  const injected = [
    cond('注入生效（宿主 capture 收到 Backspace）', state.keydown > 0, '>0', state.keydown),
  ]
  if (summarizeConditions(injected)) return injected
  if (state.value !== '10001') {
    // stopImmediatePropagation 只阻断事件传播、不取消浏览器默认动作，产品仍能正常删除，
    // 此时无需降级提示；必须精确等于「删掉一个字符」后的值，避免任何变化都算过。
    return [...injected, cond('默认删除未被阻断（精确删掉 1）', state.value === '1000', '1000', JSON.stringify(state.value))]
  }
  return [
    ...injected,
    cond('阻断后有可见降级提示', state.hintVisible === true && state.hintText.length > 0, '可见且非空的降级提示', state.hintVisible ? JSON.stringify(state.hintText) : '无提示（静默失败）'),
  ]
})

await check('GA-08', 'GA08-B13c', '宿主 capture preventDefault(Escape) 不阻断产品关闭', async () => {
  await ensureSearchOpen()
  await page.locator('.db-grid-search-input').fill('林一')
  await page.evaluate(() => {
    window.__hostProbe = { keydown: 0, prevented: 0 }
    window.__hostProbeKey = event => {
      if (event.key !== 'Escape') return
      window.__hostProbe.keydown += 1
      event.preventDefault()
      window.__hostProbe.prevented += 1
    }
    window.addEventListener('keydown', window.__hostProbeKey, true)
  })
  await page.locator('.db-grid-search-input').focus()
  await page.keyboard.press('Escape')
  await page.waitForTimeout(150)
  const state = await page.evaluate(() => ({
    ...window.__hostProbe,
    bars: document.querySelectorAll('.db-grid-search').length,
    focus: document.activeElement?.className || '',
  }))
  await page.evaluate(() => window.removeEventListener('keydown', window.__hostProbeKey, true))
  return [
    cond('注入生效（宿主 capture 收到 Escape）', state.keydown > 0, '>0', state.keydown),
    cond('宿主确实 preventDefault', state.prevented > 0, '>0', state.prevented),
    cond('查找条仍被关闭', state.bars === 0, '0 条', state.bars),
    cond('焦点仍回网格', state.focus.includes('db-grid-scroll'), '.db-grid-scroll', state.focus),
  ]
})

/* GA-08 版面关系 R1–R5 */
await check('GA-08', 'GA08-R1', 'hint 右缘 = 查找条右缘 − 8（±1）', async () => {
  await ensureSearchOpen()
  const metrics = await page.evaluate(() => {
    const pick = selector => {
      const node = document.querySelector(selector)
      if (!node) return null
      const box = node.getBoundingClientRect()
      return { right: box.right, left: box.left, width: box.width }
    }
    // 查找条所在行是网格内的 .db-query-result-search-slot（页脚那个同 class 槽位为空、display:none）。
    return {
      slot: pick('.db-query-result-grid > .db-query-result-search-slot'),
      bar: pick('.db-grid-search'),
      hint: pick('.db-grid-search-hint'),
    }
  })
  if (!metrics.slot || !metrics.bar || !metrics.hint) throw new Error('查找条行 / 查找条 / hint 任一不存在')
  const slotContentRight = metrics.slot.right - 8 // 槽位自身 padding 0 8px
  return [
    cond('hint 存在且有宽度', metrics.hint.width > 0, '>0', metrics.hint.width),
    // 设计 §8.4：hint（Esc 清除）必须贴查找条右缘；当前 flex:none 让 margin-left:auto 失效，这条会红。
    cond('hint 右缘贴合查找条内容右缘', Math.abs(metrics.hint.right - slotContentRight) <= 1, `${slotContentRight.toFixed(2)}±1`, metrics.hint.right.toFixed(2)),
    cond('查找条撑满整行', Math.abs(metrics.bar.right - slotContentRight) <= 1, `${slotContentRight.toFixed(2)}±1`, metrics.bar.right.toFixed(2)),
    cond('hint 在查找条右端（margin-left:auto 生效）', Math.abs(metrics.bar.right - metrics.hint.right) <= 1, '与查找条右缘重合', (metrics.bar.right - metrics.hint.right).toFixed(2)),
  ]
})

await check('GA-08', 'GA08-R2', 'field 尺寸 172×20（±1）', async () => {
  await ensureSearchOpen()
  const box = await page.locator('.db-grid-search-field').boundingBox()
  if (!box) throw new Error('查找 field 不存在')
  return [
    cond('field 宽 172', Math.abs(box.width - 172) <= 1, '172±1', box.width),
    cond('field 高 20', Math.abs(box.height - 20) <= 1, '20±1', box.height),
  ]
})

await check('GA-08', 'GA08-R3', '输入/计数/图标均在 field 内', async () => {
  await ensureSearchOpen()
  const metrics = await page.evaluate(() => {
    const field = document.querySelector('.db-grid-search-field')
    if (!field) return null
    const box = field.getBoundingClientRect()
    const inner = selector => {
      const node = field.querySelector(selector)
      if (!node) return null
      const rect = node.getBoundingClientRect()
      return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom }
    }
    return { field: { left: box.left, right: box.right, top: box.top, bottom: box.bottom }, input: inner('input.db-grid-search-input'), count: inner('.db-grid-search-count'), icon: inner('svg.lucide-search') }
  })
  if (!metrics) throw new Error('查找 field 不存在')
  const inside = rect => Boolean(rect)
    && rect.left >= metrics.field.left - 0.5
    && rect.right <= metrics.field.right + 0.5
    && rect.top >= metrics.field.top - 0.5
    && rect.bottom <= metrics.field.bottom + 0.5
  return [
    cond('输入框在 field 内', inside(metrics.input), '完全包含', metrics.input ? JSON.stringify(metrics.input) : '缺失'),
    cond('计数在 field 内', inside(metrics.count), '完全包含', metrics.count ? JSON.stringify(metrics.count) : '缺失'),
    cond('图标在 field 内', inside(metrics.icon), '完全包含', metrics.icon ? JSON.stringify(metrics.icon) : '缺失'),
  ]
})

await check('GA-08', 'GA08-R4', '分母 = .is-cell-match 元素数', async () => {
  await ensureSearchOpen()
  await page.locator('.db-grid-search-input').fill('')
  await page.locator('.db-grid-search-input').fill('林一')
  await page.waitForTimeout(150)
  const info = await page.evaluate(() => ({
    count: (document.querySelector('.db-grid-search-count')?.textContent || '').trim(),
    matched: document.querySelectorAll('td.is-cell-match').length,
  }))
  const parts = info.count.split('/')
  const denominator = Number(parts[1])
  return [
    cond('非空命中（防空集假绿）', info.matched > 0, '>0', info.matched),
    cond('计数句式 n/m', parts.length === 2 && parts.every(part => /^\d+$/.test(part)), 'n/m', info.count),
    cond('分母 = 高亮格数', denominator === info.matched, info.matched, denominator),
  ]
})

await check('GA-08', 'GA08-R5', '查找命中不改变行选中', async () => {
  await ensureSearchOpen()
  // 先把查询清空再选行，避免残留命中把行选中提前改掉。
  await page.locator('.db-grid-search-input').fill('')
  await page.waitForTimeout(100)
  const cell = page.locator('.db-query-result-grid tbody tr').nth(2).locator('td').nth(1)
  await cell.click()
  await page.waitForTimeout(100)
  // 设计出处：spec-v2#L666「Esc 只关查找条，不改网格选中」、#L675「命中只做高亮，不改行选中、不抢焦点」。
  // 该依据已由 09-independent-audit-four-unclosed §C.2 复核，非本套件自定规范。
  const readSelection = () => page.evaluate(() => {
    const rows = [...document.querySelectorAll('.db-query-result-grid tbody tr')]
    const selected = document.querySelector('.db-query-result-grid td.is-cell-selected')
    return {
      row: rows.findIndex(row => row.classList.contains('is-active')),
      col: selected ? Number(selected.getAttribute('data-col')) : -1,
      cellRow: selected ? Number(selected.getAttribute('data-row')) : -1,
    }
  })
  const before = await readSelection()
  await page.locator('.db-grid-search-input').focus()
  await page.keyboard.type('林一', { delay: 40 })
  await page.waitForTimeout(200)
  const after = await readSelection()
  const matched = await page.locator('td.is-cell-match').count()
  return [
    cond('查找前已选中一行', before.row >= 0, '>=0', before.row),
    cond('非空命中（防空集假绿）', matched > 0, '>0', matched),
    cond(
      '行选中不变（设计 spec-v2#L666/L675：命中只做高亮）',
      after.row === before.row,
      `行 ${before.row}`,
      `行 ${after.row}（列 ${before.col}→${after.col}、格行 ${before.cellRow}→${after.cellRow}，仅记录不判定）`,
    ),
  ]
})

/* ---------------------------------------------------------------- GA-09 不可维护 */

await check('GA-09', 'GA09-B16', '不可维护按钮 aria-disabled 在 1440/1024 双档均为 true', async () => {
  await ensureBlockedToggle(1)
  const wide = await toggleState()
  await page.setViewportSize({ width: 1024, height: 900 })
  await page.waitForTimeout(350)
  const narrow = await toggleState()
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.waitForTimeout(350)
  const back = await toggleState()
  return [
    cond('宽档按钮存在', Boolean(wide), '存在 .db-maintenance-toggle', wide ? '存在' : '缺失'),
    cond('宽档 aria-disabled=true', Boolean(wide) && wide.ariaDisabled === 'true', 'true', wide ? wide.ariaDisabled : '—'),
    cond('1024 档 aria-disabled=true', Boolean(narrow) && narrow.ariaDisabled === 'true', 'true', narrow ? narrow.ariaDisabled : '—'),
    cond('还原 1440 后仍为 true', Boolean(back) && back.ariaDisabled === 'true', 'true', back ? back.ariaDisabled : '—'),
  ]
})

await check('GA-09', 'GA09-B17', '原因是宽档完整可见、1024 档收起并保留 title', async () => {
  await ensureBlockedToggle(2)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.waitForTimeout(300)
  const wide = await toggleState()
  await page.setViewportSize({ width: 1024, height: 900 })
  await page.waitForTimeout(300)
  const narrow = await toggleState()
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.waitForTimeout(300)
  return [
    cond('宽档原因可见', Boolean(wide) && wide.reasonVisible === true, 'true', wide ? wide.reasonVisible : '—'),
    cond('宽档原因文本完整', Boolean(wide) && wide.reasonText.includes(BLOCKED_REASON), BLOCKED_REASON, wide ? wide.reasonText : '—'),
    cond('1024 档原因文本收起', Boolean(narrow) && narrow.reasonVisible === false, 'false', narrow ? narrow.reasonVisible : '—'),
    cond('1024 档 title 保留完整原因', Boolean(narrow) && narrow.title === BLOCKED_REASON, BLOCKED_REASON, narrow ? narrow.title : '—'),
    cond('1024 档短词为不可维护', Boolean(narrow) && narrow.label.startsWith('不可维护'), '不可维护', narrow ? narrow.label.slice(0, 12) : '—'),
  ]
})

await check('GA-09', 'GA09-B18', '点击不可维护只出原因提示、不切换维护态', async () => {
  await ensureBlockedToggle(3)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.waitForTimeout(300)
  await page.locator('.db-maintenance-toggle').click({ force: true })
  await page.waitForTimeout(250)
  const after = await toggleState()
  const hint = await page.evaluate(() => {
    const node = document.querySelector('.db-query-result-hint')
    return node ? { visible: node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }), text: (node.textContent || '').trim() } : null
  })
  return [
    cond('点击后仍未开启维护', Boolean(after) && after.ariaPressed !== 'true', "aria-pressed≠'true'", after ? after.ariaPressed : '—'),
    cond('按钮仍显示不可维护', Boolean(after) && after.label.startsWith('不可维护'), '不可维护…', after ? after.label.slice(0, 12) : '—'),
    cond('aria-disabled 仍为 true', Boolean(after) && after.ariaDisabled === 'true', 'true', after ? after.ariaDisabled : '—'),
    cond('页脚出现原因提示', Boolean(hint) && hint.visible === true && hint.text === BLOCKED_REASON, BLOCKED_REASON, hint ? JSON.stringify(hint.text) : '无提示'),
  ]
})

await check('GA-09', 'GA09-R1', '页脚右侧组右缘 = 页脚右缘 − 8（±1）', async () => {
  const metrics = await page.evaluate(() => {
    const foot = document.querySelector('.db-sql-result-foot')
    const actions = document.querySelector('.db-sql-result-foot .db-query-result-actions')
    if (!foot || !actions) return null
    const footBox = foot.getBoundingClientRect()
    const actionsBox = actions.getBoundingClientRect()
    return { gap: footBox.right - actionsBox.right, footRight: footBox.right, actionsRight: actionsBox.right }
  })
  if (!metrics) throw new Error('页脚或右侧组不存在')
  return [
    cond('右侧组右缘贴合页脚−8', Math.abs(metrics.gap - 8) <= 1, '8±1', metrics.gap.toFixed(2)),
  ]
})

/* ---------------------------------------------------------------- GA-L toast 遮挡 */

await check('GA-L', 'GA-L-R1', 'toast 不遮挡查找条与命令条（逐目标 ≤1px²）', async () => {
  await ensureSearchOpen()
  await page.locator('.db-grid-search-input').fill('10001')
  await page.waitForTimeout(150)
  await page.evaluate(() => window.fixture.setRejectActivate(true))
  await page.getByText('MySQL · local', { exact: true }).first().click()
  const toast = page.locator('.db-workspace-toast').first()
  const shown = await toast.waitFor({ timeout: 5000 }).then(() => true).catch(() => false)
  await page.evaluate(() => window.fixture.setRejectActivate(false))
  if (!shown) throw new Error('toast 未出现，无法验证遮挡')
  // 连接点击失败会 reload 工作区，结果面板/查找条可能被收回：取样前再确保一次并等布局稳定。
  await ensureResult()
  await ensureSearchOpen()
  await page.waitForTimeout(300)
  const toastMetrics = await toast.evaluate(node => {
    const box = node.getBoundingClientRect()
    const visible = node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
    return { visible, left: box.left, top: box.top, width: box.width, height: box.height, right: box.right, bottom: box.bottom }
  })
  const toastRect = toastMetrics
  const targets = await page.evaluate(list => list.map(target => {
    const element = document.querySelector(target.selector)
    if (!element) return { ...target, rect: null }
    const box = element.getBoundingClientRect()
    const visible = element.checkVisibility ? element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) : true
    if (!visible || box.width === 0 || box.height === 0) return { ...target, rect: null }
    return { ...target, rect: { left: box.left, top: box.top, width: box.width, height: box.height, right: box.right, bottom: box.bottom } }
  }), TOAST_OCCLUSION_TARGETS)
  const report = summarizeOcclusion(toastRect, targets)
  const conditions = targets
    .filter(target => target.id === 'LA-02.1' || target.id === 'LA-02.6')
    .map(target => {
      const row = report.rows.find(item => item.id === target.id)
      return cond(`${target.label}不相交`, Boolean(row) && row.rect !== null && row.area !== null && row.area <= 1, '≤1px²', row && row.area !== null ? `${row.area}px²` : '缺失')
    })
  return [
    // toast 必须真的可见且有面积，否则「不可见」会让所有相交面积都算 0 而假绿。
    cond('toast 可见且有面积', toastMetrics.visible === true && toastMetrics.width > 0 && toastMetrics.height > 0, '可见且 >0', `${toastMetrics.visible} ${Math.round(toastMetrics.width)}×${Math.round(toastMetrics.height)}`),
    ...conditions,
  ]
})

/* ---------------------------------------------------------------- 收尾与产物 */

await browser.close()
server.closeAllConnections?.()
await new Promise(done => server.close(() => done()))

const failed = items.filter(item => item.status === 'fail')
const naItems = items.filter(item => item.status === 'na')
const passed = items.filter(item => item.status === 'pass')

const regions = {}
for (const item of items) {
  const bucket = regions[item.region] || (regions[item.region] = { pass: 0, fail: 0, na: 0, failing: [], naItems: [] })
  if (item.status === 'fail') { bucket.fail += 1; bucket.failing.push(item.id) }
  else if (item.status === 'na') { bucket.na += 1; bucket.naItems.push(item.id) }
  else bucket.pass += 1
}
for (const [region, bucket] of Object.entries(regions)) {
  // na 不计入 pass：只要存在未执行的维度，本区交互结论就不能写成 pass。
  bucket.status = bucket.fail > 0 ? 'fail' : bucket.na > 0 ? 'na' : 'pass'
  bucket.region = region
}

if (ARG_REGION && !items.some(item => item.region === ARG_REGION)) {
  items.push({
    id: `${ARG_REGION}-NA`, region: ARG_REGION, dimension: 'interaction', channel: 'C',
    name: '本套件无该区行为覆盖', status: 'na', reason: '无覆盖：套件未登记该区断言', actual: '无覆盖',
  })
  regions[ARG_REGION] = { region: ARG_REGION, pass: 0, fail: 0, na: 1, failing: [], naItems: [`${ARG_REGION}-NA`], status: 'na' }
}

const summary = {
  command: 'npm run test:behavior' + (ARG_REGION ? ` -- --region ${ARG_REGION}` : '') + (INCLUDE_B ? ' --include-b' : ''),
  generatedAt: new Date().toISOString(),
  total: items.length,
  pass: passed.length,
  fail: failed.length,
  na: naItems.length,
  // na 明确排除在 pass 之外，避免「没跑」被算成「通过」。
  passPolicy: 'pass 仅计 status=pass；na（无覆盖/无文件/channel=B 未执行）不计入 pass',
  matrix: {
    contract: '交互维必须按 region 引用本结果并带区号；禁止退化成笼统 pass',
    byRegion: regions,
  },
  pageErrors: pageErrors.slice(0, 5),
  items,
}
await writeFile(resolve(OUT, 'behavior.json'), JSON.stringify(summary, null, 2))

console.log(`[behavior] ${summary.command} → ${summary.pass} pass / ${summary.fail} fail / ${summary.na} na（总 ${summary.total}）`)
for (const item of items) {
  const tag = item.status === 'pass' ? 'PASS' : item.status === 'na' ? 'NA  ' : 'FAIL'
  const detail = item.status === 'fail' ? item.reason : item.status === 'na' ? item.reason : (item.actual || '条件全部成立')
  console.log(`${tag}  ${item.id}  ${item.name}  ${detail}`)
}
for (const [region, bucket] of Object.entries(regions)) {
  const failing = bucket.failing.length ? `，红：${bucket.failing.join('、')}` : ''
  const na = bucket.na ? `，na：${bucket.naItems.join('、')}` : ''
  console.log(`[behavior] ${region} 交互维 → ${bucket.status}（${bucket.pass} pass / ${bucket.fail} fail / ${bucket.na} na${failing}${na}）`)
}
process.exitCode = failed.length ? 1 : 0
