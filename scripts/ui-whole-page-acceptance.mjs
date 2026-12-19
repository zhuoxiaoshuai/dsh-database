/**
 * 整页组装态验收（S1–S6 场景矩阵）。
 *
 * 与组件级 style-gate 的区别：
 * - 挂载真实 DatabaseWorkspace（不是单个组件），通过新增的 bridge 接缝注入夹具；
 * - 注入的是 src/client/theme.css + src/client/style.css 的原文，避免 style-css.ts 生成副本滞后；
 * - 先出整页截图，再跑层叠断言 LA-01–LA-16 中本场景可机器判定的条目；
 * - 场景切换用同一 bundle 重新 mount，不重新打包。
 *
 * 运行：node scripts/ui-whole-page-acceptance.mjs
 * 产物：artifacts/ui/whole-page/{s1-data..s6-toast}/*.png（36 张）与 summary.json
 */
import { launchBrowser } from './lib/browser.mjs'
import { startFixtureServer } from './lib/fixture-server.mjs'
import { ACTIVATE_FAILURE_TEXT, BENIGN_CONSOLE_ERROR_PATTERNS, clearKeepPass, escClosePass, formatOcclusion, isApprovedConsoleNoise, overlapArea, runtimeFailureItems, summarizeOcclusion, TOAST_OCCLUSION_TARGETS } from './lib/acceptance-shared.mjs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'esbuild'

const outdir = resolve(process.env.UI_WHOLE_PAGE_OUT || 'artifacts/ui/whole-page')
await mkdir(outdir, { recursive: true })

/** 场景 × 宽度 × 主题 = 6 × 3 × 2 = 36 张整页截图。 */
const WIDTHS = [[1440, 900], [1024, 768], [575, 768]]
const SCENES = [
  { id: 's1-data', scene: 'data' },
  { id: 's2-empty', scene: 'empty' },
  { id: 's3-long', scene: 'long' },
  { id: 's4-error', scene: 'error' },
  { id: 's5-running', scene: 'running' },
  { id: 's6-toast', scene: 'toast' },
]
const SQL_TEXT = 'SELECT order_id, customer, amount, status, created_at, channel, note, payload FROM business.records LIMIT 20'

// 真实样式：直接读源文件，绕开 build 生成的 style-css.ts 副本（可能与源文件不同步）。
const sourceCss = await readFile('src/client/theme.css', 'utf8')
  + (await readFile('src/client/style.css', 'utf8')).replace("@import './theme.css';", '')

await build({
  stdin: {
    resolveDir: resolve('.'),
    sourcefile: 'ui-whole-page-fixture.tsx',
    loader: 'tsx',
    contents: `
      import React from 'react'
      import { createRoot } from 'react-dom/client'
      import { DatabaseWorkspace } from './src/client/workspace/shell/database-workspace.tsx'
      import { setWorkbenchTheme } from './src/client/workspace/parts/theme/workbench-theme.ts'

      const SOURCE_CSS = ${JSON.stringify(sourceCss)}
      const ACTIVATE_FAILURE_TEXT = ${JSON.stringify(ACTIVATE_FAILURE_TEXT)}

      const connection = { id: 'fixture-mysql', generation: 'g1', name: 'MySQL · local', dialect: 'mysql', environment: 'sit', database: 'business', version: '8.4', live: true, health: 'ready', workbench: { schema: 'business', queryTabs: [{ id: 'query', name: '查询 1', sql: 'SELECT order_id, customer, amount, status, created_at, channel, note, payload FROM business.records LIMIT 20' }], activeTabId: 'query' } }
      const columns = ['order_id', 'customer', 'amount', 'status', 'created_at', 'channel', 'note', 'payload']
      const statuses = ['待支付', '已支付', '已发货', '已完成']
      const shortRows = () => Array.from({ length: 20 }, (_, i) => [
        String(10001 + i),
        ['林一', '陈二', '赵三', '钱四', '孙五'][i % 5],
        (99.5 + i * 37.25).toFixed(2),
        statuses[i % 4],
        '2026-11-' + String((i % 28) + 1).padStart(2, '0') + ' 09:' + String(i % 60).padStart(2, '0') + ':00',
        i % 2 ? 'web' : 'app',
        i === 3 ? '这是一段用于验证超长文本换行与截断策略的备注内容，长度超过普通单元格宽度，需要观察省略号与预览条行为。'.repeat(3) : '正常备注',
        JSON.stringify({ orderId: 10001 + i, channel: i % 2 ? 'web' : 'app', tags: ['fixture', 'long'] }),
      ])
      // S3 超长文本：首行单值 >= 2000 字符，其余数据列各 200 字符。
      const longRows = () => shortRows().map((row, index) => index === 0
        ? row.map((value, column) => column === 6 ? '超长文本'.repeat(550) : (column >= 1 && column <= 5 ? '长'.repeat(200) : value))
        : row)

      let scene = 'data'
      // 真实派发计数：用于断言「重新执行 / 仅重试此条 / 停止」是否真的触发了一次新的执行。
      let executeCalls = 0
      const currentResult = () => scene === 'empty'
        ? { columns, rows: [], truncated: false, elapsedMs: 12 }
        : { columns, rows: scene === 'long' ? longRows() : shortRows(), truncated: false, elapsedMs: 23 }
      // S4 报错：抛错走真实 onStatus(failed) 路径，文案模拟数据库返回。
      // 三个入参对齐 WorkspaceBridge 契约（connection, sql, signal）；signal 必须真实生效，
      // 否则点「停止」后夹具仍挂着不 resolve，会把自己的夹具缺陷误报成产品不退出执行态。
      const runResult = (connection, sql, signal) => {
        executeCalls += 1
        window.__executeCalls = executeCalls
        if (scene === 'error') return Promise.reject(new Error("ERROR 1146 (42S02): Table 'business.records' doesn't exist；夹具注入的报错文案，用于观察报错态呈现。"))
        // S5 执行中：保持挂起，直到用户点「停止」触发 abort 才以 AbortError 结束。
        if (scene === 'running') return new Promise((_, reject) => {
          const fail = () => reject(Object.assign(new Error('已停止本次执行'), { name: 'AbortError' }))
          if (signal?.aborted) fail()
          else signal?.addEventListener('abort', fail, { once: true })
        })
        return Promise.resolve(currentResult())
      }
      const bridge = {
        mode: 'host', conversationId: 'whole-page', connections: [connection], tables: () => [],
        execute: runResult,
        executeManual: runResult,
        listWorkspace: async () => ({ connections: [connection], folders: [], lastActiveId: connection.id, passwordStorage: true, revision: 1 }),
        templates: async () => ({ items: [] }),
        activate: async () => { if (window.__rejectActivate) throw new Error(ACTIVATE_FAILURE_TEXT) },
        catalog: async (_connection, input) => {
          if (input.kind === 'schemas') return { items: [{ name: 'business' }], more: false, collectedAt: '', source: 'live' }
          if (input.kind === 'tables') return { items: [{ name: 'records', type: 'BASE TABLE' }, { name: 'payments', type: 'BASE TABLE' }], more: false, collectedAt: '', source: 'live' }
          if (input.kind === 'table') return {
            columns: columns.map(name => ({ name, type: name === 'amount' ? 'DECIMAL(20,4)' : 'VARCHAR(80)', comment: 'fixture column' })),
            primaryKeys: ['order_id'],
            indexes: { status: 'actual', values: [{ name: 'PRIMARY', unique: true, type: 'BTREE', columns: ['order_id'] }] },
            constraints: { status: 'actual', values: [] },
            collectedAt: '', source: 'live',
          }
          return { items: [], more: false, collectedAt: '', source: 'live' }
        },
        browse: async () => ({ ...result, generatedSql: 'SELECT * FROM business.records LIMIT 20', warning: '' }),
        maintenance: async () => ({
          source: 'table', canEnable: true, canInsert: true, canUpdate: true, canDelete: true,
          primaryKeys: ['order_id'], resultPrimaryKeys: ['order_id'], identityColumns: [],
          columns: columns.map(name => ({ resultColumn: name, sourceColumn: name, editable: name !== 'order_id' })),
        }),
      }

      // DatabaseWorkspace 每次渲染都会把 data-database-workspace 样式重置成生成的旧副本；
      // 把源样式单独追加到 head 末尾，同级选择器下后者胜出。
      let sourceStyle
      function installSourceCss() {
        if (!sourceStyle) { sourceStyle = document.createElement('style'); sourceStyle.dataset.uiWholePageSourceCss = 'true' }
        sourceStyle.textContent = SOURCE_CSS
        document.head.appendChild(sourceStyle)
      }

      let root
      /** 场景切换：卸载后以同一 bridge 重新挂载，避免为每个场景重新打包。 */
      function mount(name) {
        scene = name
        if (root) { root.unmount(); root = null }
        const container = document.getElementById('app')
        container.innerHTML = ''
        root = createRoot(container)
        root.render(React.createElement(DatabaseWorkspace, { conversationId: 'whole-page', bridge }))
        requestAnimationFrame(() => requestAnimationFrame(installSourceCss))
      }

      window.fixture = {
        setTheme: mode => setWorkbenchTheme({ paletteId: 'mist-green', mode }),
        installSourceCss,
        mount,
        setRejectActivate: value => { window.__rejectActivate = value },
        calls: () => executeCalls,
      }

      mount('data')
    `,
  },
  bundle: true,
  format: 'esm',
  outdir,
  entryNames: 'fixture',
  assetNames: 'fixture',
})
await writeFile(resolve(outdir, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="icon" href="data:,"><style>html,body,#app{height:100%;margin:0}</style></head><body><div id="app"></div><script type="module" src="/fixture.js"></script></body></html>')

const browser = await launchBrowser({ headless: true })
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
page.setDefaultTimeout(10000)
const pageErrors = []
const runtimeDiagnostics = []
const recordRuntimeIssue = (kind, text, step = 'boot', url = '') => {
  pageErrors.push(text)
  runtimeDiagnostics.push({ kind, text, step, url, approved: kind === 'console.error' && isApprovedConsoleNoise(text, BENIGN_CONSOLE_ERROR_PATTERNS) })
}
page.on('pageerror', error => recordRuntimeIssue('pageerror', error.message))
page.on('console', async message => {
  if (message.type() !== 'error') return
  const step = await page.evaluate(() => window.__step || 'boot').catch(() => 'boot')
  const url = message.location().url
  const parts = []
  for (const arg of message.args()) {
    try {
      const text = await arg.evaluate(value => typeof value === 'string' ? value : (value && value.stack) || (value === undefined ? '' : String(value)))
      if (text) parts.push(text)
    } catch { /* 句柄不可序列化时退回文本 */ }
  }
  recordRuntimeIssue('console.error', `[${step}] ${parts.join(' | ') || message.text()}`, step, url)
})
const mark = name => page.evaluate(value => { window.__step = value }, name)

/** 等待字体、动画和布局稳定；同时把源样式重新压到 head 末尾。 */
async function settle() {
  await page.mouse.move(0, 0)
  await page.evaluate(async () => {
    window.fixture.installSourceCss()
    await document.fonts.ready
    delete window.__wholePageSettle
  })
  await page.waitForFunction(() => {
    const root = document.querySelector('[data-conversation="whole-page"]')
    if (!root) return false
    const r = root.getBoundingClientRect()
    const signature = [document.querySelectorAll('*').length, Math.round(r.width), Math.round(r.height), document.body.scrollHeight].join('|')
    const state = window.__wholePageSettle
    if (!state || state.signature !== signature) { window.__wholePageSettle = { signature, stable: 0 }; return false }
    state.stable += 1
    return state.stable >= 2
  }, null, { timeout: 8000 })
}

async function setTheme(mode) {
  await page.evaluate(value => window.fixture.setTheme(value), mode)
  await page.waitForFunction(value => document.querySelector('.db-workbench')?.dataset.dbScheme === value, mode)
  await settle()
}

async function shot(dir, width, mode) {
  await mkdir(dir, { recursive: true })
  const file = resolve(dir, width + '-' + mode + '.png')
  await page.screenshot({ path: file, animations: 'disabled' })
  return file
}

/** 同一场景在 3 个宽度 × 2 个主题下各截一张整页图。 */
async function captureMatrix(sceneId) {
  const dir = resolve(outdir, sceneId)
  const files = []
  for (const [width, height] of WIDTHS) {
    await page.setViewportSize({ width, height })
    // 断点 ≤640 时工作区切成「编辑 / 结果」双页签，截图前切到结果页才能看到结果态。
    if (width <= 640) {
      await page.getByRole('tab', { name: '结果' }).click({ timeout: 2000 }).catch(() => {})
    }
    await setTheme('light')
    files.push(await shot(dir, width, 'light'))
    await setTheme('dark')
    files.push(await shot(dir, width, 'dark'))
    if (width <= 640) {
      await page.getByRole('tab', { name: '编辑' }).click({ timeout: 2000 }).catch(() => {})
    }
  }
  await page.setViewportSize({ width: 1024, height: 768 })
  await setTheme('light')
  return files
}

/** 以指定场景重新挂载真实 DatabaseWorkspace（复用同一个 bundle，不重新打包）。 */
async function remountScene(scene) {
  await page.setViewportSize({ width: 1024, height: 768 })
  await mark('remount:' + scene)
  await page.evaluate(name => window.fixture.mount(name), scene)
  await page.locator('[data-conversation="whole-page"]').waitFor()
  await page.getByText('MySQL · local', { exact: true }).first().waitFor()
  await page.locator('[aria-label="SQL 编辑器"]').waitFor()
  await settle()
}

/** 真实键入 SQL 并 Ctrl+Enter 执行。 */
async function runSql() {
  const editor = page.locator('[aria-label="SQL 编辑器"]')
  await editor.click()
  await page.keyboard.press('Control+A')
  // 分块键入：连续逐字输入超过 50 个字符时，React 18 dev 的 nestedPassiveUpdateCount
  // 会因「每次按键都经 useEffect 回写父级 tabs」而累积到阈值，误报
  // "Maximum update depth exceeded"（每 51 键一条，非死循环）。每块 ≤50 字符并
  // 留一次干净的 passive flush，可保持逐字输入语义同时消除该 dev 噪声。
  for (let index = 0; index < SQL_TEXT.length; index += 50) {
    await page.keyboard.type(SQL_TEXT.slice(index, index + 50))
    await page.waitForTimeout(250)
  }
  await page.keyboard.press('Control+Enter')
}

/** 驱动单个场景到目标状态，并给出该场景的结构性判定。 */
async function driveScene(scene) {
  if (scene === 'toast') {
    await runSql()
    await page.locator('.db-query-result-grid tbody tr').nth(4).waitFor()
    await page.evaluate(() => window.fixture.setRejectActivate(true))
    await page.getByText('MySQL · local', { exact: true }).first().click()
    const shown = await page.locator('.db-workspace-toast').waitFor({ timeout: 4000 }).then(() => true).catch(() => false)
    await page.evaluate(() => window.fixture.setRejectActivate(false))
    await settle()
    return { status: shown ? 'pass' : 'fail', detail: shown ? '工作区 toast 可见（插件为单值 state，同屏第二条需宿主通知，留通道 B）' : '未触发工作区 toast' }
  }
  if (scene === 'running') {
    await runSql()
    const stopping = await page.getByRole('button', { name: '停止' }).waitFor({ timeout: 4000 }).then(() => true).catch(() => false)
    if (!stopping) {
      await settle()
      return { status: 'fail', detail: '执行中未出现「停止」按钮' }
    }
    const callsBefore = await page.evaluate(() => window.fixture.calls())
    // 真实点击停止：断言从「执行中」转为终态，而不是停在中间态。
    await page.getByRole('button', { name: '停止' }).click()
    await page.waitForTimeout(1200)
    const stopGone = await page.getByRole('button', { name: '停止' }).count() === 0
    const runBack = await page.getByRole('button', { name: '运行' }).first().isVisible().catch(() => false)
    const body = await page.evaluate(() => document.body.innerText)
    const stillRunning = body.includes('执行中')
    await settle()
    const pass = stopGone && runBack && !stillRunning
    return {
      status: pass ? 'pass' : 'fail',
      detail: pass
        ? `点击停止后回到「运行」，无残留「执行中」（派发 ${callsBefore} 次）`
        : `停止后 stopGone=${stopGone} runBack=${runBack} 仍有执行中=${stillRunning}`,
      extra: { callsBefore, stopGone, runBack, stillRunning },
    }
  }
  if (scene === 'empty') {
    await runSql()
    await page.locator('.db-query-result-frame').waitFor({ timeout: 5000 }).catch(() => {})
    await page.waitForTimeout(800)
    const rows = await page.locator('.db-query-result-grid tbody tr').count()
    const emptyState = await page.locator('.db-query-result-grid .db-grid-empty').count()
    // 真实点击「重新执行」：断言重新派发（计数 +1）且结果仍为 0 行。
    const callsBefore = await page.evaluate(() => window.fixture.calls())
    const retry = page.getByRole('button', { name: '重新执行' }).first()
    const retryVisible = await retry.isVisible().catch(() => false)
    if (retryVisible) await retry.click()
    await page.waitForTimeout(1200)
    const callsAfter = await page.evaluate(() => window.fixture.calls())
    const rowsAfter = await page.locator('.db-query-result-grid tbody tr').count()
    await settle()
    const pass = rows === 0 && retryVisible && callsAfter > callsBefore && rowsAfter === 0
    return {
      status: pass ? 'pass' : 'fail',
      detail: pass
        ? `0 行空态 + 「重新执行」真实重跑（派发 ${callsBefore}→${callsAfter}，仍 0 行）`
        : `0 行场景失败：rows=${rows} 重试可见=${retryVisible} 派发 ${callsBefore}→${callsAfter} rowsAfter=${rowsAfter}`,
      extra: { rows, emptyState, callsBefore, callsAfter, rowsAfter },
    }
  }
  if (scene === 'error') {
    await runSql()
    await page.waitForTimeout(1200)
    const text = await page.evaluate(() => document.body.innerText)
    const matched = /1146|doesn't exist|失败/.test(text)
    // 真实点击「仅重试此条」：断言只重试该条（派发 +1）且错误回执仍为 1 条。
    const callsBefore = await page.evaluate(() => window.fixture.calls())
    const retry = page.getByRole('button', { name: '仅重试此条' }).first()
    const retryVisible = await retry.isVisible().catch(() => false)
    if (retryVisible) await retry.click()
    await page.waitForTimeout(1200)
    const callsAfter = await page.evaluate(() => window.fixture.calls())
    const bodyAfter = await page.evaluate(() => document.body.innerText)
    const singleReceipt = bodyAfter.includes('1 · 失败')
    await settle()
    const pass = matched && retryVisible && callsAfter - callsBefore === 1 && singleReceipt
    return {
      status: pass ? 'pass' : 'fail',
      detail: pass
        ? `报错回执可见；点击「仅重试此条」派发 ${callsBefore}→${callsAfter}，仍只有 1 条失败`
        : `报错重试失败：matched=${matched} 重试可见=${retryVisible} 派发 ${callsBefore}→${callsAfter} 单条回执=${singleReceipt}`,
      extra: { callsBefore, callsAfter, retryVisible, singleReceipt },
    }
  }
  await runSql()
  await page.locator('.db-query-result-grid tbody tr').nth(4).waitFor()
  if (scene === 'long') {
    const facts = await page.evaluate(() => {
      const cell = document.querySelector('.db-query-result-grid td[data-row="0"][data-col="6"]')
      if (!cell) return null
      return { text: (cell.textContent || '').length, title: (cell.getAttribute('title') || '').length }
    })
    await settle()
    // 实现策略：单元格按 GRID_CELL_LIMIT 截断显示，超长值通过 title 携带完整文本（上限 2000）。
    const ok = !!facts && facts.text <= 160 && facts.title >= 2000
    return { status: ok ? 'pass' : 'fail', detail: facts ? `显示截断为 ${facts.text} 字符，title 携带 ${facts.title} 字符完整值` : '未找到超长单元格', extra: facts || {} }
  }
  await settle()
  return { status: 'pass', detail: '有数据场景正常渲染' }
}

const rectOf = (selector, index = 0) => page.evaluate(({ selector, index }) => {
  const nodes = [...document.querySelectorAll(selector)]
  const element = nodes[index]
  if (!element) return null
  const r = element.getBoundingClientRect()
  const shown = element.checkVisibility ? element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) : true
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height, shown: shown && r.width > 0 && r.height > 0 }
}, { selector, index })

// 相交面积定义统一在 scripts/lib/acceptance-shared.mjs，禁止本地另写一份。
const fmt = rect => rect ? `[${Math.round(rect.left)},${Math.round(rect.top)} ${Math.round(rect.width)}×${Math.round(rect.height)}]` : 'null'

/** LA-02：逐目标取矩形；缺失/不可见记 null（该页无此容器时不算失败，但结论里必须写明）。 */
async function occlusionTargets() {
  return page.evaluate(targets => targets.map(target => {
    const element = document.querySelector(target.selector)
    if (!element) return { ...target, rect: null }
    const r = element.getBoundingClientRect()
    const shown = element.checkVisibility ? element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) : true
    if (!shown || r.width === 0 || r.height === 0) return { ...target, rect: null }
    return { ...target, rect: { left: r.left, top: r.top, width: r.width, height: r.height, right: r.right, bottom: r.bottom } }
  }), TOAST_OCCLUSION_TARGETS)
}

const checks = []
const screenshots = []
function record(id, status, detail, extra = {}) {
  checks.push({ id, status, detail, ...extra })
}

/** 相交类约束：任一矩形缺失即跳过并写明原因。 */
async function assertNoOverlap(id, aSelector, bSelector, reason) {
  const a = await rectOf(aSelector)
  const b = await rectOf(bSelector)
  if (!a || !b || !a.shown || !b.shown) return record(id, 'skip', reason || `${aSelector} 或 ${bSelector} 不可见`, { a, b })
  const area = overlapArea(a, b)
  record(id, area > 1 ? 'fail' : 'pass', area > 1 ? `相交面积 ${Math.round(area)}px²` : '不相交', { a, b })
}

let fixtureServer
try {
  fixtureServer = await startFixtureServer(outdir)
  await page.goto(`http://127.0.0.1:${fixtureServer.address().port}/`)
  await mark('boot')

  await page.locator('[data-conversation="whole-page"]').waitFor()
  await page.getByText('MySQL · local', { exact: true }).first().waitFor()
  await page.locator('[aria-label="SQL 编辑器"]').waitFor()

  // 写入固定 SQL 并执行，得到「有数据」结果。
  await runSql()
  await page.locator('.db-data-grid tbody tr').nth(4).waitFor()
  await settle()
  await mark('screenshots')
  screenshots.push(...await captureMatrix('s1-data'))

  // 以下断言统一在 1024×768 light 档执行（窄档更能暴露挤压/遮挡）。
  await page.setViewportSize({ width: 1024, height: 768 })
  await setTheme('light')
  await settle()

  // —— 交互行为基线（真实按键/真实输入）：为 06 号文档提供证据，几何断言不能替代 ——
  const cell = page.locator('.db-query-result-grid td[data-row="0"][data-col="1"]').first()
  if (await cell.count()) {
    await cell.click()
    await page.keyboard.press('Control+f')
    const findInput = page.getByLabel('在当前结果中查找')
    const focused = await findInput.evaluate(node => node === document.activeElement).catch(() => false)
    record('BHV-01', focused ? 'pass' : 'fail', focused ? 'Ctrl+F 后焦点进入查找框' : 'Ctrl+F 后焦点未进入查找框')
    await page.keyboard.type('1000')
    const typed = await findInput.inputValue().catch(() => '')
    record('BHV-02', typed === '1000' ? 'pass' : 'fail', '逐字输入后值=' + JSON.stringify(typed))
    for (let index = 0; index < 4; index++) await page.keyboard.press('Backspace')
    const erased = await findInput.inputValue().catch(() => '')
    record('BHV-03', erased === '' ? 'pass' : 'fail', '退格 4 次后值=' + JSON.stringify(erased))
    await page.keyboard.type('10')
    const count = await page.locator('.db-grid-search-count').innerText().catch(() => '')
    const denominator = Number(count.split('/')[1])
    const matches = await page.locator('.db-query-result-grid .is-cell-match').count()
    record('BHV-04', /\d+\/\d+/.test(count) && denominator === matches ? 'pass' : 'fail', `命中计数=${JSON.stringify(count)} 分母=${denominator} 命中格=${matches}`)
    await page.keyboard.press('Escape')
    await page.waitForTimeout(250)
    // B13a：Esc 必须清空 + 关闭 + 焦点回网格 + Ctrl+F 可重开（AND，旧 OR 判据已废弃）。
    const visibleAfterEsc = await page.locator('.db-query-result-search-slot .db-grid-search').isVisible().catch(() => false)
    const cleared = await findInput.inputValue().catch(() => null)
    const onGrid = await page.evaluate(() => !!document.activeElement?.closest('.db-grid-scroll'))
    await page.keyboard.press('Control+f')
    await page.waitForTimeout(200)
    const reopened = await page.locator('.db-grid-search-input').isVisible().catch(() => false)
    record('BHV-05a', escClosePass({ visible: visibleAfterEsc, value: cleared, onGrid, reopened }) ? 'pass' : 'fail', `Esc 关闭=${!visibleAfterEsc} 值=${JSON.stringify(cleared)} 焦点回网格=${onGrid} 重开=${reopened}`)
    // B13b：条尾「Esc 清除」提示已按用户 2026-11-15 裁决删除（清除按钮随之退役）；
    // 改为守护替代形态：条内无 .db-grid-search-hint，关闭钮常驻且在条尾。
    const hintCount = await page.locator('.db-grid-search-hint').count()
    const closeVisible = await page.locator('.db-grid-search > button[aria-label="关闭查找"]').first().isVisible().catch(() => false)
    const barVisible = await page.locator('.db-query-result-search-slot .db-grid-search').isVisible().catch(() => false)
    record('BHV-05b', barVisible && closeVisible && hintCount === 0 ? 'pass' : 'fail', `提示元素=${hintCount} 关闭钮可见=${closeVisible} 查找条可见=${barVisible}`)
    if (await page.locator('.db-grid-search-input').isVisible().catch(() => false)) await page.keyboard.press('Escape')
    await settle()
  } else {
    record('BHV-01', 'skip', '未找到结果单元格，行为探针未执行')
  }

  // —— 单条 toast：通过 activate 拒绝触发真实运行时 toast ——
  await mark('toast')
  // 先打开网格查找条：toast 与查找条会在结果区底部同屏，是真机上被压住的区域之一。
  const toastCell = page.locator('.db-query-result-grid td').first()
  if (await toastCell.count()) {
    await toastCell.click()
    await page.keyboard.press('Control+f')
    await page.keyboard.type('10')
    await page.waitForTimeout(200)
  }
  await page.evaluate(() => window.fixture.setRejectActivate(true))
  await page.getByText('MySQL · local', { exact: true }).first().click()
  let toastVisible = true
  await page.locator('.db-workspace-toast').waitFor({ timeout: 4000 }).catch(() => { toastVisible = false })
  if (!toastVisible) {
    for (const [id, other] of [['LA-02', '.db-sql-toolbar'], ['LA-03', '.db-query-result-head'], ['LA-05', '.db-query-result-actions'], ['LA-16', '.db-overlay .db-primary']]) {
      record(id, 'skip', '未能触发工作区 toast（点击连接根节点未走 activate 拒绝路径）')
    }
  } else {
    await settle()
    // LA-02：对一组可遮挡目标全不相交（命令条 / 结果页脚 / 连接状态栏 / 结果网格可视区 / 编辑器可视区）。
    const toastRect = await rectOf('.db-workspace-toast')
    const occlusion = summarizeOcclusion(toastRect, await occlusionTargets())
    const viewport = page.viewportSize()
    record(
      'LA-02',
      occlusion.pass ? 'pass' : 'fail',
      `[视口 ${viewport.width}×${viewport.height}] ${formatOcclusion(occlusion.rows)}${occlusion.legacyMissed ? '（原判据遗漏：旧判据只覆盖命令条）' : ''}`,
      { targets: occlusion.rows, viewport },
    )
    await assertNoOverlap('LA-03', '.db-workspace-toast', '.db-query-result-head')
    await assertNoOverlap('LA-05', '.db-workspace-toast', '.db-query-result-actions')

    // LA-16：toast 仍在时打开新建连接对话框（模态 z=50 < toast z=60）。
    await mark('dialog')
    await page.getByRole('button', { name: '新建连接', exact: true }).click()
    await page.locator('.db-overlay .db-dialog').waitFor()
    // 第一步是「选择连接类型」，先选中 MySQL 才会出现主按钮。
    await page.locator('.db-connection-pick-card').filter({ hasText: /MySQL/i }).first().click()
    await page.locator('.db-overlay .db-primary').waitFor()
    await settle()
    await assertNoOverlap('LA-16', '.db-workspace-toast', '.db-overlay .db-primary')
    await page.keyboard.press('Escape')
    await page.locator('.db-overlay').waitFor({ state: 'detached', timeout: 4000 }).catch(async () => {
      await page.locator('.db-dialog .db-icon-button').first().click().catch(() => {})
      await page.locator('.db-overlay').waitFor({ state: 'detached', timeout: 4000 }).catch(() => {})
    })
    await page.getByRole('button', { name: '关闭提示' }).click().catch(() => {})
    await settle()
  }
  await page.evaluate(() => window.fixture.setRejectActivate(false))

  // —— LA-07：搜索提示条不覆盖树首行 ——
  await mark('search')
  const search = page.getByLabel('搜索连接或对象')
  await search.fill('zzz-无命中')
  await page.locator('.db-conn-search-notice').waitFor({ timeout: 4000 }).catch(() => {})
  await settle()
  const notice = await rectOf('.db-conn-search-notice')
  const firstRow = await page.evaluate(() => {
    const row = [...document.querySelectorAll('[data-connection-id]')].find(element => {
      const r = element.getBoundingClientRect()
      const visible = element.checkVisibility ? element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) : true
      return visible && r.width > 0 && r.height > 0
    })
    if (!row) return null
    const r = row.getBoundingClientRect()
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height, shown: true }
  })
  if (!notice || !notice.shown) record('LA-07', 'skip', '搜索提示条未出现或高度为 0（当前索引无命中项）', { notice })
  else if (!firstRow) record('LA-07', 'skip', '搜索后没有可见的树行', { notice })
  else record('LA-07', overlapArea(notice, firstRow) > 1 ? 'fail' : 'pass', overlapArea(notice, firstRow) > 1 ? `相交面积 ${Math.round(overlapArea(notice, firstRow))}px²` : '不相交', { notice, firstRow })
  await search.fill('')
  await settle()

  // —— LA-12：下拉菜单不被滚动容器/视口裁切 ——
  const overflowButton = page.getByRole('button', { name: /^更多 .* 操作$/ }).first()
  const hasOverflow = await overflowButton.count() > 0
  if (!hasOverflow) {
    record('LA-12', 'skip', '本场景未找到连接「更多操作」触发器')
  } else {
    await overflowButton.click()
    const menu = page.locator('.db-operation-menu, .db-menu, .db-context-menu, .db-dropdown').first()
    const menuShown = await menu.waitFor({ timeout: 4000 }).then(() => true).catch(() => false)
    const facts = !menuShown ? null : await page.evaluate(() => {
      const el = document.querySelector('.db-operation-menu') || document.querySelector('.db-menu') || document.querySelector('.db-context-menu') || document.querySelector('.db-dropdown')
      if (!el) return null
      const r = el.getBoundingClientRect()
      let node = el.parentElement
      let clipper = null
      while (node && node !== document.documentElement) {
        const style = getComputedStyle(node)
        if (style.overflow !== 'visible' || style.overflowX !== 'visible' || style.overflowY !== 'visible') { clipper = node; break }
        node = node.parentElement
      }
      const bounds = clipper ? clipper.getBoundingClientRect() : { left: 0, top: 0, right: innerWidth, bottom: innerHeight }
      return { menu: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }, bounds, clipper: clipper ? clipper.className : 'viewport' }
    })
    if (!facts) record('LA-12', 'skip', '菜单未渲染')
    else {
      const clipped = facts.menu.left < facts.bounds.left - 1 || facts.menu.top < facts.bounds.top - 1 || facts.menu.right > facts.bounds.right + 1 || facts.menu.bottom > facts.bounds.bottom + 1
      record('LA-12', clipped ? 'fail' : 'pass', clipped ? `菜单越出裁切祖先 ${facts.clipper}` : `未越出裁切祖先 ${facts.clipper}`, facts)
    }
    await page.keyboard.press('Escape')
    await settle()
  }

  // —— LA-14：分隔条按钮命中区 ——
  const gutterFacts = await page.evaluate(() => {
    const gutter = document.querySelector('.db-object-sidebar .db-pane-gutter-x')
    if (!gutter) return null
    const g = gutter.getBoundingClientRect()
    const buttons = [...gutter.querySelectorAll('button.db-pane-gutter-btn')]
    const describe = el => el ? (el.getAttribute('aria-label') || el.className || el.tagName) : null
    const centers = buttons.map(button => {
      const r = button.getBoundingClientRect()
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
      return { rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }, hit: describe(hit), ok: hit === button || button.contains(hit) }
    })
    return {
      gutter: { left: g.left, top: g.top, right: g.right, bottom: g.bottom, width: g.width, height: g.height },
      edges: { left: describe(document.elementFromPoint(g.left + 1, g.top + g.height / 2)), right: describe(document.elementFromPoint(g.right - 1, g.top + g.height / 2)) },
      centers,
    }
  })
  if (!gutterFacts || !gutterFacts.centers.length) record('LA-14', 'skip', '未找到分隔条按钮')
  else {
    const overlapping = gutterFacts.centers.some((a, i) => gutterFacts.centers.some((b, j) => j > i && overlapArea(a.rect, b.rect) > 1))
    const edgesOnButton = /db-pane-gutter-btn/.test(gutterFacts.edges.left || '') || /db-pane-gutter-btn/.test(gutterFacts.edges.right || '')
    const centersMiss = gutterFacts.centers.some(item => !item.ok)
    const ok = !overlapping && !edgesOnButton && !centersMiss
    record('LA-14', ok ? 'pass' : 'fail', ok ? '按钮互不重叠、命中区收敛在 gutter 内' : `overlap=${overlapping} edgesOnButton=${edgesOnButton} centersMiss=${centersMiss}`, gutterFacts)
  }

  // —— LA-11：关键区域不越出 .db-workbench ——
  const boundsFacts = await page.evaluate(() => {
    const root = document.querySelector('[data-conversation="whole-page"]')
    const r = root.getBoundingClientRect()
    const selectors = ['.db-shell', '.db-object-sidebar', '.db-shell-pane', '.db-sql-toolbar', '.db-query-result-frame', '.db-query-result-foot', '.db-grid-scroll']
    return {
      root: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height },
      items: selectors.flatMap(selector => [...document.querySelectorAll(selector)].map(element => {
        const b = element.getBoundingClientRect()
        return { selector, rect: { left: b.left, top: b.top, right: b.right, bottom: b.bottom, width: b.width, height: b.height }, shown: element.checkVisibility ? element.checkVisibility() : b.width > 0 }
      })).filter(item => item.shown),
    }
  })
  const outside = boundsFacts.items.filter(item => item.rect.right > boundsFacts.root.right + 1 || item.rect.bottom > boundsFacts.root.bottom + 1 || item.rect.left < boundsFacts.root.left - 1 || item.rect.top < boundsFacts.root.top - 1)
  record('LA-11', outside.length ? 'fail' : 'pass', outside.length ? outside.map(item => `${item.selector} ${fmt(item.rect)}`).join('；') : `${boundsFacts.items.length} 个关键区域均在边界内`, { root: boundsFacts.root, outside })

  // —— LA-15：滚动到底后吸顶表头仍可命中（临时缩短视口触发滚动，宽度仍为 1024） ——
  await page.setViewportSize({ width: 1024, height: 560 })
  await settle()
  const stickyFacts = await page.evaluate(async () => {
    const scroller = document.querySelector('.db-query-result-grid .db-grid-scroll') || document.querySelector('.db-grid-scroll')
    const table = document.querySelector('.db-query-result-grid .db-data-grid') || document.querySelector('.db-data-grid')
    if (!scroller || !table) return null
    const scrollable = scroller.scrollHeight > scroller.clientHeight + 1
    scroller.scrollTop = scroller.scrollHeight
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
    const th = table.querySelector('thead th')
    if (!th) return null
    const r = th.getBoundingClientRect()
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
    return { scrollable, rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }, hit: hit ? (hit.tagName + '.' + String(hit.className)) : null, ok: hit === th || th.contains(hit), scrolled: scroller.scrollTop, scrollHeight: scroller.scrollHeight, clientHeight: scroller.clientHeight }
  })
  if (!stickyFacts) record('LA-15', 'skip', '未找到结果网格或表头')
  else if (!stickyFacts.scrollable) record('LA-15', 'skip', `网格不可滚动（scrollHeight=${stickyFacts.scrollHeight}, clientHeight=${stickyFacts.clientHeight}），吸顶未触发`, stickyFacts)
  else record('LA-15', stickyFacts.ok ? 'pass' : 'fail', stickyFacts.ok ? `滚动 ${Math.round(stickyFacts.scrolled)}px 后表头仍命中` : `表头中心被 ${stickyFacts.hit} 覆盖`, stickyFacts)
  await page.evaluate(() => { const scroller = document.querySelector('.db-grid-scroll'); if (scroller) scroller.scrollTop = 0 })
  await page.setViewportSize({ width: 1024, height: 768 })
  await settle()

  // —— LA-08：结果页脚动作组与文本 ——
  const footFacts = await page.evaluate(() => {
    const summary = document.querySelector('.db-query-result-summary')
    const actions = document.querySelector('.db-query-result-actions')
    if (!summary || !actions) return null
    const toRect = element => { const r = element.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height } }
    return { summary: toRect(summary), actions: toRect(actions) }
  })
  if (!footFacts) record('LA-08', 'skip', '结果页脚没有同时出现摘要文本与动作组')
  else {
    const area = overlapArea(footFacts.summary, footFacts.actions)
    const sameRow = Math.min(footFacts.summary.bottom, footFacts.actions.bottom) - Math.max(footFacts.summary.top, footFacts.actions.top) > 0
    const gap = sameRow ? Math.max(footFacts.actions.left, footFacts.summary.left) - Math.min(footFacts.actions.right, footFacts.summary.right) : 0
    const ok = area <= 1 && (!sameRow || gap >= 8)
    record('LA-08', ok ? 'pass' : 'fail', ok ? (sameRow ? `同行间距 ${Math.round(gap)}px` : '换行后不相交') : `相交面积 ${Math.round(area)}px²，同行间距 ${Math.round(gap)}px`, footFacts)
  }

  // —— 第二阶段：S2–S6 场景矩阵（6 场景 × 3 宽度 × 2 主题 = 36 张整页截图） ——
  await mark('scenes')
  for (const entry of SCENES.filter(item => item.id !== 's1-data')) {
    await remountScene(entry.scene)
    const facts = await driveScene(entry.scene)
    record(entry.id.toUpperCase(), facts.status, facts.detail, facts.extra || {})
    screenshots.push(...await captureMatrix(entry.id))
  }

  // 本场景无法机器判定的层：显式跳过并写明原因，不静默算通过。
  record('LA-01', 'skip', '.db-task-strip 不在 DatabaseWorkspace DOM 内（页签条由宿主渲染，属宿主域）')
  record('LA-04', 'skip', 'SQL 整页无 .db-shell-status（状态栏只在 source-workspace 渲染）')
  record('LA-06', 'skip', '插件 toast 是单值 state，无法同屏产生两条；第二条来自宿主通知')
  record('LA-09', 'skip', 'SQL 整页无 .db-command-hint（命令提示条只在 source/kafka 工作区渲染）')
  record('LA-10', 'skip', 'SQL 整页既无状态栏也无命令提示条')
  // 575 宽：实现的双页签断点是「分栏宽度 < 480」（execution-workbench.tsx L32），
  // 不是页面宽度 575。分栏足够宽时本就不该出双页签，按实测分栏宽判定，避免把旧口径当产品缺陷。
  await page.setViewportSize({ width: 575, height: 768 })
  await settle()
  const split = await page.evaluate(() => {
    const node = document.querySelector('.db-sql-split')
    if (!node) return null
    const box = node.getBoundingClientRect()
    return { width: box.width }
  })
  const compactTab = await page.getByRole('tab', { name: '编辑' }).isVisible().catch(() => false)
  if (split && split.width < 480) {
    record('LA-13', compactTab ? 'pass' : 'fail', compactTab
      ? `575 宽 split=${Math.round(split.width)}<480：出现「编辑 / 结果」双页签`
      : `575 宽 split=${Math.round(split.width)}<480 但未出现双页签`)
  } else {
    record('LA-13', 'skip', `575 宽 split=${split ? Math.round(split.width) : '?'}≥480：按实现断点不进入双页签（旧口径 640 作废）`)
  }
  await page.setViewportSize({ width: 1024, height: 768 })
  await settle()
} catch (error) {
  record('RUN', 'fail', `验收流程中断：${error instanceof Error ? error.message : String(error)}`)
} finally {
  try { await browser.close() } finally {
    if (fixtureServer) await new Promise(resolveClose => fixtureServer.close(resolveClose))
  }
}

// 页面运行异常与未批准 console.error 必须进入失败项和退出码，不能只留在诊断字段。
checks.push(...runtimeFailureItems(runtimeDiagnostics).map(item => ({ ...item, detail: item.reason })))
const failed = checks.filter(item => item.status === 'fail')
const summary = {
  status: failed.length ? 'FAIL' : 'PAGE_PASS',
  stage: 'phase-2: S1–S6 场景矩阵（6 × 3 宽度 × 2 主题）',
  viewport: { widths: WIDTHS.map(([width]) => width), themes: ['light', 'dark'] },
  screenshots,
  checks,
  counts: { pass: checks.filter(item => item.status === 'pass').length, fail: failed.length, skip: checks.filter(item => item.status === 'skip').length },
  pageErrors,
  runtimeDiagnostics,
}
await writeFile(resolve(outdir, 'summary.json'), JSON.stringify(summary, null, 2))
console.log(JSON.stringify({ status: summary.status, counts: summary.counts, screenshots, pageErrors }, null, 2))
for (const item of checks) console.log(`${item.status.toUpperCase().padEnd(4)} ${item.id} ${item.detail}`)
if (failed.length) process.exitCode = 1
