/**
 * GA-04（SQL 工具栏）/ GA-05（SQL 编辑器）区域验收。
 *
 * 口径：布局 / 颜色 / 功能 / 交互 四维分开判定，任一维红即该区 FAIL。
 * 设计依据：.trae/documents/ui-redesign-main-v2.html（1440）与 ui-redesign-narrow-v2.html（1024/640）。
 * 方法：esbuild 打包真实 DatabaseWorkspace + 真实 src/client/style.css，Playwright 真实键盘/指针驱动。
 *
 * 运行：node scripts/region-ga04-05/index.mjs [--region GA-04|GA-05]
 * 产物：.trae/documents/ui-verification/regions/GA-0x.json + GA-0x.md + GA-0x/*.png
 */
import { launchBrowser } from '../lib/browser.mjs'
import { startFixtureServer } from '../lib/fixture-server.mjs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { UI } from '../lib/ui-contract.mjs'
import { createHash } from 'node:crypto'
import { build } from 'esbuild'

const ROOT = resolve('.')
const OUT = resolve('.trae/documents/ui-verification/regions')
const BUILD = resolve('.tmp/region-ga04-05')
const VIEWPORTS = [[1440, 900], [1024, 768], [640, 800]]
const WIDTHS = VIEWPORTS.map(([width]) => width)
const THEMES = ['light', 'dark']
const TOL = 1 // 布局容差：像素取整误差，超过 1px 判红

/** 设计令牌（main-v2 L10–L14 / L32–L36，与 theme.css 同值）。 */
const TOKEN = {
  light: { panel: '#FFFFFF', surface: '#FFFFFF', nav: '#E8EEF4', text: '#283546', muted: '#5F6B78', placeholder: '#7C8896', placeholderNarrow: '#7C8896', line: '#D7DEE7', lineStrong: '#B9C4D2', accent: '#2563EB', onAccent: '#FFFFFF', warn: '#9A4A08', warnTint: '#F7EDE1', selection: '#EAF1FD', hover: '#EDF2F7' },
  dark: { panel: '#22272F', surface: '#272D36', nav: '#2C323B', text: '#FFFFFF', muted: '#D7DEE8', placeholder: '#C4CEDB', placeholderNarrow: '#C4CEDB', line: '#414954', lineStrong: '#616B79', accent: '#6BAAFF', onAccent: '#131820', warn: '#F0B75E', warnTint: '#453821', selection: '#2F3E56', hover: '#343B46' },
}

const round = value => Math.round(value * 10) / 10
const styleHash = async () => createHash('md5').update(await readFile('src/client/style.css')).digest('hex').toUpperCase()

function parseColor(value) {
  if (!value) return null
  const hex = /^#([0-9a-f]{6})$/i.exec(String(value).trim())
  if (hex) return hexColor(hex[1])
  const match = /rgba?\(([^)]+)\)/.exec(value)
  if (!match) return null
  const parts = match[1].split(/[,\s/]+/).filter(Boolean).map(Number)
  if (parts.length < 3) return null
  return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 }
}
function hexColor(hex) {
  const value = hex.replace('#', '')
  return { r: parseInt(value.slice(0, 2), 16), g: parseInt(value.slice(2, 4), 16), b: parseInt(value.slice(4, 6), 16), a: 1 }
}
/** 颜色判定：按通道最大差值，0 为精确一致。 */
function colorDiff(measured, designHex) {
  const a = parseColor(measured), b = hexColor(designHex)
  if (!a) return { diff: null, pass: false, normalized: String(measured) }
  const diff = Math.max(Math.abs(a.r - b.r), Math.abs(a.g - b.g), Math.abs(a.b - b.b))
  return { diff, pass: diff === 0 && Math.abs(a.a - 1) < 0.01, normalized: `rgb(${a.r},${a.g},${a.b})` }
}
function fmt(value) {
  if (value === null || value === undefined) return '—'
  if (typeof value === 'number') return String(round(value))
  if (typeof value === 'boolean') return value ? '是' : '否'
  return String(value)
}

/* ------------------------------------------------------------------ 夹具与页面 */

const fixtureSource = (await readFile('scripts/region-ga04-05/fixture-entry.tsx', 'utf8'))
const sourceCss = (await readFile('src/client/theme.css', 'utf8'))
  + (await readFile('src/client/style.css', 'utf8')).replace("@import './theme.css';", '')

await mkdir(BUILD, { recursive: true })
await build({
  stdin: {
    resolveDir: ROOT,
    sourcefile: 'region-ga04-05-fixture.tsx',
    loader: 'tsx',
    contents: fixtureSource.replace("'__SOURCE_CSS__'", JSON.stringify(sourceCss)),
  },
  bundle: true,
  format: 'esm',
  outdir: BUILD,
  entryNames: 'fixture',
  assetNames: 'fixture',
})
await writeFile(resolve(BUILD, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>html,body,#app{height:100%;margin:0}</style></head><body><div id="app"></div><script type="module" src="/fixture.js"></script></body></html>')

const server = await startFixtureServer(BUILD)
const browser = await launchBrowser({ headless: true })
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
page.setDefaultTimeout(15000)
const pageErrors = []
page.on('pageerror', error => pageErrors.push(error.message))
page.on('console', message => { if (message.type() === 'error') pageErrors.push(message.text()) })
await page.goto(`http://127.0.0.1:${server.address().port}/`)

/* ------------------------------------------------------------------ 测量原语 */

async function settle() {
  await page.mouse.move(0, 0)
  await page.evaluate(async () => {
    window.fixture.installSourceCss()
    await document.fonts.ready
    delete window.__gaSettle
  })
  await page.waitForFunction(() => {
    const root = document.querySelector('[data-conversation="region-ga04-05"]')
    if (!root) return false
    const toolbar = document.querySelector('.db-sql-toolbar')
    const editor = document.querySelector('.db-editor')
    if (!toolbar || !editor) return false
    const r = root.getBoundingClientRect(), t = toolbar.getBoundingClientRect(), e = editor.getBoundingClientRect()
    const signature = [document.querySelectorAll('*').length, Math.round(r.width), Math.round(r.height), Math.round(t.height), Math.round(e.width), Math.round(e.height), document.body.scrollHeight].join('|')
    const state = window.__gaSettle
    if (!state || state.signature !== signature) { window.__gaSettle = { signature, stable: 0 }; return false }
    state.stable += 1
    return state.stable >= 2
  }, null, { timeout: 10000 })
}

async function remount(width, height) {
  await page.setViewportSize({ width, height })
  await page.evaluate(() => window.fixture.mount())
  await page.locator('[data-conversation="region-ga04-05"]').waitFor()
  await page.locator('.db-sql-toolbar').waitFor()
  await page.locator('[aria-label="SQL 编辑器"]').waitFor()
  await settle()
}
async function setTheme(mode) {
  await page.evaluate(value => window.fixture.setTheme(value), mode)
  await page.waitForFunction(value => document.querySelector('.db-workbench')?.dataset.dbScheme === value, mode)
  await settle()
}
/** 紧凑视图（640 档）执行后会自动切到「结果」页，编辑器不可见；需要编辑器时先切回「编辑」。 */
async function backToEditor() {
  const tab = page.getByRole('tab', { name: '编辑', exact: true })
  if (await tab.count() && await tab.isVisible()) await tab.click()
}
async function focusEditor() {
  await backToEditor()
  await page.locator('.db-editor .cm-content').click()
  await page.keyboard.press('Control+A')
}
async function typeSql(text) {
  await focusEditor()
  await page.keyboard.insertText(text)
  await page.waitForTimeout(120)
}
async function calls() { return page.evaluate(() => window.fixture.calls()) }
async function editorText() { return page.evaluate(() => window.fixture.editorText()) }

/** 基础快照：工具栏 + 编辑器几何/样式。 */
async function snapshot() {
  return page.evaluate(() => {
    const round = value => Math.round(value * 10) / 10
    const rect = element => {
      if (!element) return null
      const box = element.getBoundingClientRect()
      return { x: box.x, y: box.y, w: box.width, h: box.height, right: box.right, bottom: box.bottom }
    }
    const styles = (element, props) => {
      if (!element) return null
      const computed = getComputedStyle(element)
      const out = {}
      for (const prop of props) out[prop] = computed.getPropertyValue(prop)
      return out
    }
    const toolbar = document.querySelector('.db-sql-toolbar')
    const editor = document.querySelector('.db-editor')
    if (!toolbar || !editor) return { missing: true }
    // 几何量测前把内滚归零，避免点击产生的横向滚动把"正文起点"测成负值。
    const scrollHost = editor.querySelector('.cm-scroller')
    if (scrollHost) { scrollHost.scrollLeft = 0; scrollHost.scrollTop = 0 }
    const buttons = [...toolbar.querySelectorAll('button')]
    const byText = text => buttons.find(button => (button.innerText || '').trim() === text)
    const byAria = prefix => buttons.find(button => (button.getAttribute('aria-label') || '').startsWith(prefix))
    const describe = button => button ? {
      rect: rect(button),
      styles: styles(button, ['height', 'min-height', 'width', 'padding-left', 'padding-right', 'background-color', 'color', 'border-top-color', 'border-top-width', 'border-radius', 'font-size', 'font-weight']),
      text: (button.innerText || '').trim(),
      aria: button.getAttribute('aria-label') || '',
    } : null
    const toolbarStyles = styles(toolbar, ['height', 'padding-left', 'padding-right', 'gap', 'background-color', 'border-bottom-color', 'border-bottom-width', 'flex-wrap'])
    const children = [...toolbar.children]
    const rows = [...new Set(children.map(child => Math.round(child.getBoundingClientRect().top)))].sort((a, b) => a - b)
    const separators = [...toolbar.querySelectorAll('*')].filter(element => {
      const box = element.getBoundingClientRect()
      return box.width > 0 && box.width <= 2 && box.height >= 10 && box.height <= 20
    }).map(element => ({ rect: rect(element), background: getComputedStyle(element).backgroundColor }))
    const picker = selector => {
      const input = toolbar.querySelector(selector + ' input') || document.querySelector(selector + ' input')
      const box = input?.closest('.db-search-select')
      if (!input) return null
      return {
        rect: rect(input),
        boxRect: rect(box),
        styles: styles(input, ['height', 'width', 'min-width', 'max-width', 'padding-left', 'padding-right', 'background-color', 'border-top-color', 'border-top-width', 'border-radius', 'font-size', 'font-family', 'text-overflow', 'color']),
        value: input.value,
        svgCount: box ? box.querySelectorAll('svg').length : 0,
        scrollWidth: input.scrollWidth,
        clientWidth: input.clientWidth,
        aria: input.getAttribute('aria-label') || '',
      }
    }
    const editorRect = rect(editor)
    const gutters = editor.querySelector('.cm-gutters')
    const gutterNumbers = [...editor.querySelectorAll('.cm-lineNumbers .cm-gutterElement')]
    const content = editor.querySelector('.cm-content')
    const lines = [...editor.querySelectorAll('.cm-line')]
    const scroller = editor.querySelector('.cm-scroller')
    const firstLine = lines[0]
    return {
      theme: document.querySelector('.db-workbench')?.dataset.dbScheme || '',
      workbench: rect(document.querySelector('[data-conversation="region-ga04-05"]')),
      workspaceWidth: round(document.querySelector('.db-shell-panes')?.getBoundingClientRect().width ?? 0),
      toolbar: { rect: rect(toolbar), styles: toolbarStyles, rows: rows.length, separators, buttonCount: buttons.length },
      actions: {
        run: describe(byText('运行')),
        explain: describe(byText('解释')),
        format: describe(byAria('格式化')),
        save: describe(byAria('保存到查询')),
        clear: describe(byAria('清空查询与结果')),
        keep: describe(byAria('保留上次结果')),
      },
      overflow: {
        menu: toolbar.querySelectorAll('button[aria-haspopup="menu"]').length,
        ellipsis: buttons.filter(button => (button.getAttribute('aria-label') || '').includes('更多')).length,
      },
      pickers: {
        schema: picker('.db-schema-picker'),
        table: picker('.db-table-picker'),
        template: picker('.db-template-toolbar-picker'),
      },
      editor: {
        rect: editorRect,
        rowHeight: rect(document.querySelector('.db-sql-editor-row'))?.h ?? null,
        gutterWidth: gutters ? rect(gutters).w : null,
        gutterStyles: styles(gutters, ['background-color', 'border-right-color', 'border-right-width', 'color', 'font-size']),
        gutterNumber: gutterNumbers[0] ? { rect: rect(gutterNumbers[0]), styles: styles(gutterNumbers[0], ['font-size', 'font-family', 'color', 'line-height', 'padding-right']) } : null,
        gutterCount: gutterNumbers.length,
        content: content ? { rect: rect(content), styles: styles(content, ['padding-top', 'padding-bottom', 'padding-left', 'padding-right']) } : null,
        firstLine: firstLine ? {
          rect: rect(firstLine),
          styles: styles(firstLine, ['font-size', 'font-family', 'line-height', 'color']),
          textLeft: round(rect(firstLine).x - editorRect.x),
        } : null,
        scroller: scroller ? {
          rect: rect(scroller),
          scrollWidth: scroller.scrollWidth,
          clientWidth: scroller.clientWidth,
          scrollHeight: scroller.scrollHeight,
          clientHeight: scroller.clientHeight,
          scrollLeft: scroller.scrollLeft,
          scrollTop: scroller.scrollTop,
          overflowX: getComputedStyle(scroller).overflowX,
          overflowY: getComputedStyle(scroller).overflowY,
        } : null,
        activeLineCount: editor.querySelectorAll('.cm-activeLine').length,
        selectionToken: getComputedStyle(editor).getPropertyValue('--db-selection').trim(),
        textToken: getComputedStyle(editor).getPropertyValue('--db-text').trim(),
        cursor: document.querySelector('.db-editor .cm-cursor') ? {
          rect: rect(document.querySelector('.db-editor .cm-cursor')),
          styles: styles(document.querySelector('.db-editor .cm-cursor'), ['border-left-color', 'border-left-width']),
        } : null,
        text: editor.innerText,
      },
    }
  })
}

/** 打开查找面板 → 输入关键字 → 测面板与高亮 → Esc 关闭。 */
async function measureFindPanel() {
  await page.locator('.db-editor .cm-content').click()
  await page.keyboard.press('Control+Alt+f')
  await page.locator('.cm-panels').waitFor({ timeout: 4000 })
  const input = page.locator('.cm-search input[name="search"]')
  await input.fill('customer_name')
  // CodeMirror 查找面板在 change / keyup 时提交查询，fill 只派发 input，需补一次真实按键。
  await page.keyboard.press('End')
  await page.waitForTimeout(200)
  const panel = await page.evaluate(() => {
    const round = value => Math.round(value * 10) / 10
    const rect = element => { const box = element.getBoundingClientRect(); return { x: box.x, y: box.y, w: box.width, h: box.height, right: box.right, bottom: box.bottom } }
    const styles = (element, props) => { const computed = getComputedStyle(element); const out = {}; for (const prop of props) out[prop] = computed.getPropertyValue(prop); return out }
    const editor = document.querySelector('.db-editor')
    const surface = document.querySelector('.cm-panels')
    const search = document.querySelector('.cm-search')
    const searchInput = document.querySelector('.cm-search input[name="search"]')
    const replaceInput = document.querySelector('.cm-search input[name="replace"]')
    const buttons = [...document.querySelectorAll('.cm-search button.cm-button')]
    const match = document.querySelector('.cm-searchMatch')
    const selected = document.querySelector('.cm-searchMatch-selected')
    const editorRect = rect(editor)
    const surfaceRect = rect(surface)
    // 行数按垂直中心聚类：同一行内输入框 20 高、按钮 19 高，顶边差 0.5px 会被 round 放大成 2 行。
    // 中心差 ≤8 视为同一行（.findbar 契约是单行 26 条，见 main-v2 L441）。
    const centers = [...search.children]
      .filter(child => child.getBoundingClientRect().height > 0)
      .map(child => { const box = child.getBoundingClientRect(); return box.top + box.height / 2 })
      .sort((a, b) => a - b)
    let rows = 0
    let lastCenter = -Infinity
    for (const center of centers) { if (center - lastCenter > 8) { rows += 1; lastCenter = center } }
    return {
      present: true,
      surfaceRect,
      surfaceStyles: styles(surface, ['width', 'height', 'border-top-color', 'border-top-width', 'border-radius', 'background-color', 'box-shadow', 'font-size', 'color']),
      offsetTop: round(surfaceRect.y - editorRect.y),
      offsetRight: round(editorRect.right - surfaceRect.right),
      overflowRight: round(surfaceRect.right - editorRect.right),
      overflowLeft: round(editorRect.x - surfaceRect.x),
      searchRect: rect(search),
      searchStyles: styles(search, ['padding-top', 'padding-bottom', 'padding-left', 'padding-right', 'gap', 'flex-wrap']),
      rows,
      searchInput: searchInput ? { rect: rect(searchInput), styles: styles(searchInput, ['height', 'font-size', 'border-top-color', 'border-top-width', 'background-color']) } : null,
      replaceInput: replaceInput ? { rect: rect(replaceInput), styles: styles(replaceInput, ['height', 'font-size']) } : null,
      buttons: buttons.map(button => ({ text: (button.innerText || '').trim(), rect: rect(button), height: round(rect(button).h), styles: styles(button, ['font-size', 'border-top-color', 'background-color']) })),
      closeButton: buttons.some(button => (button.getAttribute('name') || '') === 'close' || (button.innerText || '').trim() === '关闭'),
      countElement: [...document.querySelectorAll('.cm-search *')].some(element => /^\d+\s*\/\s*\d+$/.test((element.textContent || '').trim())),
      footText: /Ctrl\+F|Esc/.test((search?.innerText || '')),
      texts: search ? (search.innerText || '').replace(/\s+/g, ' ').trim() : '',
      matchCount: document.querySelectorAll('.cm-searchMatch').length,
      selectedCount: document.querySelectorAll('.cm-searchMatch-selected').length,
      matchStyles: match ? styles(match, ['background-color', 'box-shadow']) : null,
      selectedStyles: selected ? styles(selected, ['background-color', 'box-shadow']) : null,
      texts: search ? (search.innerText || '').replace(/\s+/g, ' ').trim() : '',
    }
  })
  return panel
}

async function closeFindPanel() {
  await page.keyboard.press('Escape')
  await page.waitForTimeout(120)
}

async function screenshot(dir, name) {
  await mkdir(dir, { recursive: true })
  const file = resolve(dir, name)
  await page.screenshot({ path: file, animations: 'disabled' })
  return file
}

/* ------------------------------------------------------------------ 断言工具 */

function layoutItem({ id, item, design, source, measured, tol = TOL, note }) {
  const diffs = {}
  let verdict = 'PASS'
  let max = 0
  let missing = false
  for (const width of WIDTHS) {
    const target = design[width]
    const actual = measured[width]
    if (target === null || target === undefined || actual === null || actual === undefined || !Number.isFinite(Number(actual))) { diffs[width] = null; continue }
    const diff = round(Math.abs(Number(actual) - target))
    diffs[width] = diff
    if (diff > max) max = diff
    if (diff > tol) verdict = 'FAIL'
  }
  if (Object.values(measured).every(value => value === null || value === undefined)) { verdict = 'N/A'; missing = true }
  return { id, item, design: { value: design, source }, measured, diff: missing ? null : max, verdict, ...(note ? { note } : {}) }
}

function boolItem({ id, item, design, source, measured, note, details }) {
  const keys = Object.keys(measured).filter(key => measured[key] !== null && measured[key] !== undefined)
  let verdict = 'PASS'
  if (!keys.length) verdict = 'N/A'
  for (const key of keys) if (!measured[key]) verdict = 'FAIL'
  return { id, item, design: { value: design, source }, measured, diff: null, verdict, ...(note ? { note } : {}), ...(details ? { details } : {}) }
}

/** 颜色项：显式给出每个主题的设计令牌名；窄稿覆盖令牌时用 narrowTokenKey。 */
function tokenColorItem({ id, item, tokenKey, narrowTokenKey, measured, source, note }) {
  const report = {}
  let verdict = 'PASS'
  let maxDiff = 0
  let seen = false
  const designOf = (width, theme) => TOKEN[theme][width === 1440 ? tokenKey : (narrowTokenKey || tokenKey)]
  for (const width of WIDTHS) {
    report[width] = {}
    for (const theme of THEMES) {
      const raw = measured?.[width]?.[theme] ?? null
      if (!raw) { report[width][theme] = '—'; continue }
      seen = true
      const expected = designOf(width, theme)
      const result = colorDiff(raw, expected)
      report[width][theme] = `${result.normalized}（设计 ${expected}，差 ${result.diff}）`
      if (!result.pass) verdict = 'FAIL'
      if (result.diff !== null && result.diff > maxDiff) maxDiff = result.diff
    }
  }
  if (!seen) verdict = 'N/A'
  return {
    id, item,
    design: { value: { light: TOKEN.light[tokenKey], dark: TOKEN.dark[tokenKey], ...(narrowTokenKey ? { narrowLight: TOKEN.light[narrowTokenKey], narrowDark: TOKEN.dark[narrowTokenKey] } : {}) }, source },
    measured: report, diff: seen ? maxDiff : null, verdict, ...(note ? { note } : {}),
  }
}

const evidence = []
const pushEvidence = path => { const relative = path.replace(OUT + '\\', '').replace(OUT + '/', '').replaceAll('\\', '/'); if (!evidence.includes(relative)) evidence.push(relative) }

/* ------------------------------------------------------------------ GA-04 采集 */

async function collectBase(regionDir) {
  const snapshots = {}
  const panels = {}
  for (const [width, height] of VIEWPORTS) {
    await remount(width, height)
    // 结果面板默认关闭（用户需求 2026-11-14）：几何采集前先执行一次，保证测的是「结果已出现」的稳态，
    // 与 ui-region-acceptance / ui-region-gate 的 prepare 前提一致；不是放宽判据。
    await page.locator('.db-editor .cm-content').click()
    await page.keyboard.press('Control+Enter')
    await page.locator('.db-query-result-grid tbody tr').first().waitFor({ timeout: 10000 })
    // 紧凑视图（640 档）执行后会自动切到「结果」页；GA-04/05 量的是工具栏与编辑器，切回「编辑」再采集。
    const compactEditor = page.getByRole('tab', { name: '编辑', exact: true })
    if (await compactEditor.count() && await compactEditor.isVisible()) await compactEditor.click()
    await settle()
    snapshots[width] = {}
    panels[width] = {}
    for (const theme of THEMES) {
      await setTheme(theme)
      await page.locator('.db-editor .cm-content').click()
      await page.waitForTimeout(120)
      snapshots[width][theme] = await snapshot()
      pushEvidence(await screenshot(regionDir, `${width}-${theme}.png`))
      panels[width][theme] = await measureFindPanel()
      pushEvidence(await screenshot(regionDir, `${width}-find-${theme}.png`))
      await closeFindPanel()
    }
  }
  return { snapshots, panels }
}

/* ------------------------------------------------------------------ GA-04 功能/交互 */

async function ga04Function(width, height) {
  const out = {}
  // 运行：真实点击，断言 bridge.executeManual 被调用且结果渲染。
  await remount(width, height); await setTheme('light')
  await page.getByRole('button', { name: '运行', exact: true }).click()
  await page.waitForTimeout(700)
  const runCalls = await calls()
  const rows = await page.locator('.db-query-result-grid tbody tr').count()
  out.run = { pass: runCalls.execute.length === 1 && rows > 0, detail: `execute 调用 ${runCalls.execute.length} 次，结果行 ${rows}`, sql: runCalls.execute[0]?.sql?.slice(0, 80) }

  // 解释：断言派发的 SQL 被 EXPLAIN 包裹。
  await remount(width, height); await setTheme('light')
  await page.getByRole('button', { name: '解释', exact: true }).click()
  await page.waitForTimeout(700)
  const explainCalls = await calls()
  const explainSql = explainCalls.execute[0]?.sql || ''
  out.explain = { pass: /explain/i.test(explainSql), detail: `execute=${explainCalls.execute.length}，SQL 前缀 ${explainSql.slice(0, 20)}` }

  // 格式化：真实点击后断言编辑器文本被改写。
  await remount(width, height); await setTheme('light')
  const before = 'select o.customer_name,count(*) as c from business.records o where o.amount>100 group by o.customer_name'
  await typeSql(before)
  await page.getByRole('button', { name: /格式化/ }).click()
  await page.waitForTimeout(800)
  const after = await editorText()
  out.format = { pass: after !== before && after.includes('\n') && after.split('\n').length >= 3, detail: `改前 ${before.length} 字单行，改后 ${after.length} 字 ${after.split('\n').length} 行，首行 ${after.split('\n')[0].slice(0, 40)}` }

  // 保存：打开对话框 → 点保存 → 断言 template-publish 落库 payload。
  await remount(width, height); await setTheme('light')
  await page.getByRole('button', { name: '保存到查询' }).click()
  const dialog = page.locator('[role="dialog"]').filter({ hasText: '保存到查询' })
  await dialog.waitFor({ timeout: 5000 })
  const saveButton = dialog.getByRole('button', { name: '保存', exact: true })
  await page.waitForFunction(() => {
    const node = [...document.querySelectorAll('[role="dialog"]')].find(item => item.textContent?.includes('保存到查询'))
    const button = node ? [...node.querySelectorAll('button')].find(item => (item.textContent || '').trim() === '保存') : null
    return !!button && !button.disabled
  }, null, { timeout: 6000 })
  await saveButton.click()
  await page.waitForTimeout(800)
  const saved = await calls()
  const publish = saved.publish[0]
  out.save = { pass: !!publish && typeof publish.sql === 'string' && publish.sql.trim().length > 0 && !!publish.title, detail: `publish=${saved.publish.length}，标题「${publish?.title || '—'}」，SQL ${(publish?.sql || '').length} 字` }

  // 清空：编辑器清空且结果区收起。
  await remount(width, height); await setTheme('light')
  await page.getByRole('button', { name: '运行', exact: true }).click()
  await page.waitForTimeout(600)
  // 紧凑档执行后自动切到结果页、工具栏随之隐藏；切回「编辑」再操作清空。
  const clearEditorTab = page.getByRole('tab', { name: '编辑', exact: true })
  if (await clearEditorTab.count() && await clearEditorTab.isVisible()) await clearEditorTab.click()
  const clearButton = page.getByRole('button', { name: '清空查询与结果' })
  if (await clearButton.count()) await clearButton.click()
  else {
    // 窄档工具栏走「更多查询操作」溢出菜单，清空项在菜单里。
    await page.getByRole('button', { name: '更多查询操作' }).click()
    await page.getByRole('menuitem', { name: '清空', exact: true }).click()
  }
  await page.waitForTimeout(400)
  const clearedText = await editorText()
  const resultStillVisible = await page.locator('.db-query-result-grid').count()
  out.clear = { pass: !clearedText.trim() && resultStillVisible === 0, detail: `编辑器 "${clearedText}"，结果网格 ${resultStillVisible} 个` }

  // 库 picker：真实选项切换。
  await remount(width, height); await setTheme('light')
  const schemaInput = page.locator('.db-sql-toolbar .db-schema-picker input')
  await schemaInput.click()
  await page.locator('[role="listbox"]').waitFor()
  const schemaOptions = await page.locator('[role="listbox"] [role="option"]').allInnerTexts()
  await page.locator('[role="listbox"] [role="option"]', { hasText: 'analytics' }).click()
  await page.waitForTimeout(400)
  const schemaValue = await schemaInput.inputValue()
  out.schemaPicker = { pass: schemaOptions.includes('analytics') && schemaValue === 'analytics', detail: `选项 ${schemaOptions.join('/')}，选中后 ${schemaValue}` }

  // 表结构 picker：选择后拉起结构面板。
  const tableInput = page.locator('.db-sql-toolbar .db-table-picker input')
  await tableInput.click()
  await page.locator('[role="listbox"]').waitFor()
  await page.locator('[role="listbox"] [role="option"]', { hasText: 'records' }).click()
  await page.waitForTimeout(700)
  const tableValue = await tableInput.inputValue()
  const structure = await page.locator('[aria-label="records 表结构"]').count()
  out.tablePicker = { pass: tableValue === 'records' && structure === 1, detail: `值 ${tableValue}，结构面板 ${structure}` }

  // 模板/查询 picker：选择后把 SQL 插入编辑器。
  await page.locator('.db-sql-toolbar .db-template-toolbar-picker input').click()
  await page.locator('[role="listbox"]').waitFor()
  await page.locator('[role="listbox"] [role="option"]').first().click()
  await page.waitForTimeout(600)
  const inserted = await editorText()
  out.templatePicker = { pass: /COUNT\(\*\)/.test(inserted), detail: `编辑器含模板 SQL：${inserted.includes('COUNT(*)')}` }

  return out
}

async function ga04Interaction(width, height) {
  const out = {}
  // hover：解释按钮底色变为 --db-hover。
  await remount(width, height); await setTheme('light')
  const explain = page.getByRole('button', { name: '解释', exact: true })
  const beforeHover = await explain.evaluate(element => getComputedStyle(element).backgroundColor)
  await explain.hover()
  await page.waitForTimeout(220)
  const afterHover = await explain.evaluate(element => getComputedStyle(element).backgroundColor)
  out.hover = { pass: beforeHover !== afterHover, detail: `hover 前 ${beforeHover} → hover 后 ${afterHover}` }

  // 键盘焦点：运行按钮聚焦后 Tab 能进入下一个控件。
  await page.getByRole('button', { name: '运行', exact: true }).focus()
  await page.keyboard.press('Tab')
  const focused = await page.evaluate(() => {
    const active = document.activeElement
    return { text: (active?.innerText || '').trim(), aria: active?.getAttribute?.('aria-label') || '', inToolbar: !!active?.closest?.('.db-sql-toolbar') }
  })
  out.tab = { pass: focused.inToolbar && (!!focused.text || !!focused.aria), detail: `Tab 后焦点 ${focused.text || focused.aria || '无'}` }

  // picker 键盘：输入过滤 + ArrowDown + Enter 完成选择。
  await remount(width, height); await setTheme('light')
  const schemaInput = page.locator('.db-sql-toolbar .db-schema-picker input')
  await schemaInput.click()
  await schemaInput.fill('ana')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(400)
  const keyboardValue = await schemaInput.inputValue()
  out.pickerKeyboard = { pass: keyboardValue === 'analytics', detail: `键盘选择结果 ${keyboardValue}` }

  // picker Esc：关闭列表且输入框保留。
  await schemaInput.click()
  await page.locator('[role="listbox"]').waitFor()
  await page.keyboard.press('Escape')
  await page.waitForTimeout(200)
  const listboxGone = await page.locator('[role="listbox"]').count()
  out.pickerEscape = { pass: listboxGone === 0, detail: `Esc 后列表 ${listboxGone} 个` }

  // 再次点击可重新展开。
  await schemaInput.click()
  const reopened = await page.locator('[role="listbox"]').waitFor({ timeout: 3000 }).then(() => true).catch(() => false)
  out.pickerReopen = { pass: reopened, detail: reopened ? 'Esc 后再次点击可展开' : 'Esc 后再次点击无法展开' }
  await page.keyboard.press('Escape')

  // 空 SQL：运行/解释/保存/清空全部禁用。
  await remount(width, height); await setTheme('light')
  await focusEditor()
  await page.keyboard.press('Delete')
  await page.waitForTimeout(300)
  const disabled = await page.evaluate(() => {
    const toolbar = document.querySelector('.db-sql-toolbar')
    const buttons = [...toolbar.querySelectorAll('button')]
    const find = test => buttons.find(test)
    return {
      run: !!find(button => (button.innerText || '').trim() === '运行')?.disabled,
      explain: !!find(button => (button.innerText || '').trim() === '解释')?.disabled,
      save: !!find(button => (button.getAttribute('aria-label') || '').startsWith('保存到查询'))?.disabled,
      clear: !!find(button => (button.getAttribute('aria-label') || '').startsWith('清空查询与结果'))?.disabled,
    }
  })
  out.disabled = { pass: disabled.run && disabled.explain && disabled.save && disabled.clear, detail: `禁用状态 ${JSON.stringify(disabled)}` }

  // 五动作在当前视口全部可见、可命中（不被裁切）。
  await remount(width, height); await setTheme('light')
  const hit = await page.evaluate(() => {
    const toolbar = document.querySelector('.db-sql-toolbar')
    const buttons = [...toolbar.querySelectorAll('button')]
    const pick = test => buttons.find(test)
    const targets = [
      pick(button => (button.innerText || '').trim() === '运行'),
      pick(button => (button.innerText || '').trim() === '解释'),
      pick(button => (button.getAttribute('aria-label') || '').startsWith('格式化')),
      pick(button => (button.getAttribute('aria-label') || '').startsWith('保存到查询')),
      pick(button => (button.getAttribute('aria-label') || '').startsWith('清空查询与结果')),
    ]
    const box = toolbar.getBoundingClientRect()
    return targets.map(button => {
      if (!button) return { present: false }
      const r = button.getBoundingClientRect()
      const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
      return {
        present: true,
        visible: r.width > 0 && r.height > 0,
        insideToolbar: r.left >= box.left - 0.5 && r.right <= box.right + 0.5,
        hitSelf: !!hit && (hit === button || button.contains(hit)),
      }
    })
  })
  out.hit = { pass: hit.every(item => item.present && item.visible && item.insideToolbar && item.hitSelf), detail: JSON.stringify(hit) }
  return out
}

/* ------------------------------------------------------------------ GA-05 功能/交互 */

async function ga05Function(width, height) {
  const out = {}
  // 输入：真实键盘输入进入文档。
  await remount(width, height); await setTheme('light')
  // 结果面板默认关闭（用户需求 2026-11-14）：先执行一次回到「结果已出现」的稳态，
  // 否则编辑器占满全高，30 行文档无需滚动，行号/滚动判据失去设计前提。
  await focusEditor()
  await page.keyboard.press('Control+Enter')
  await page.locator('.db-query-result-grid tbody tr').first().waitFor({ timeout: 10000 })
  await page.waitForTimeout(300)
  await focusEditor()
  await page.keyboard.insertText('SELECT 42 AS answer')
  await page.waitForTimeout(200)
  const typed = await editorText()
  out.type = { pass: typed.trim() === 'SELECT 42 AS answer', detail: `文档内容「${typed.trim()}」` }

  // 行号：30 行文档，行号栏同步。
  await focusEditor()
  await page.keyboard.insertText(Array.from({ length: 30 }, (_, i) => `SELECT ${i + 1};`).join('\n'))
  await page.waitForTimeout(300)
  const lineInfo = await page.evaluate(() => {
    const scroller = document.querySelector('.db-editor .cm-scroller')
    scroller.scrollTop = scroller.scrollHeight
    return { scrollTop: scroller.scrollTop }
  })
  await page.waitForTimeout(250)
  const gutterInfo = await page.evaluate(() => {
    // .cm-gutterElement 里还含一个 height:0 的数字宽度量测元素（文本固定为 "99"），必须排除。
    const numbers = [...document.querySelectorAll('.db-editor .cm-lineNumbers .cm-gutterElement')]
      .filter(element => element.getBoundingClientRect().height > 0)
      .map(element => (element.textContent || '').trim())
      .filter(Boolean)
    return { count: numbers.length, last: numbers[numbers.length - 1], max: Math.max(...numbers.map(Number).filter(Number.isFinite)) }
  })
  const docLines = (await editorText()).split('\n').length
  out.lineNumbers = { pass: gutterInfo.max === docLines && lineInfo.scrollTop > 0, detail: `文档 ${docLines} 行；滚到底后可见行号末项 ${gutterInfo.last}（${gutterInfo.count} 个，已排除隐藏量测元素）` }

  // 自动换行：超长单行折行显示，不产生横向滚动。
  await focusEditor()
  await page.keyboard.insertText('SELECT ' + 'customer_name, '.repeat(40) + '1')
  await page.waitForTimeout(300)
  const wrap = await page.evaluate(() => {
    const scroller = document.querySelector('.db-editor .cm-scroller')
    scroller.scrollLeft = 240
    const heights = [...document.querySelectorAll('.db-editor .cm-line')].map(element => element.getBoundingClientRect().height)
    return { scrollLeft: scroller.scrollLeft, scrollWidth: scroller.scrollWidth, clientWidth: scroller.clientWidth, maxLineHeight: Math.max(...heights) }
  })
  await page.waitForTimeout(100)
  out.wrap = { pass: wrap.scrollLeft === 0 && wrap.scrollWidth <= wrap.clientWidth + 1 && wrap.maxLineHeight > 30, detail: `scrollWidth ${wrap.scrollWidth} / client ${wrap.clientWidth}，scrollLeft 回弹到 ${wrap.scrollLeft}，最长行高 ${wrap.maxLineHeight}px` }

  // 纵向滚动：60 行。
  await focusEditor()
  await page.keyboard.insertText(Array.from({ length: 60 }, (_, i) => `SELECT ${i + 1};`).join('\n'))
  await page.waitForTimeout(300)
  const vscroll = await page.evaluate(() => {
    const scroller = document.querySelector('.db-editor .cm-scroller')
    scroller.scrollTop = 300
    return { top: scroller.scrollTop, scrollHeight: scroller.scrollHeight, clientHeight: scroller.clientHeight }
  })
  await page.waitForTimeout(100)
  out.vScroll = { pass: vscroll.top > 0 && vscroll.scrollHeight > vscroll.clientHeight + 10, detail: `scrollHeight ${vscroll.scrollHeight} / client ${vscroll.clientHeight}，scrollTop ${vscroll.top}` }

  // Tab 缩进 / Shift+Tab 反缩进。Ctrl+A 后 Home 只落到末行行首，必须 Ctrl+Home 回到文档首行。
  await remount(width, height); await setTheme('light')
  await focusEditor()
  await page.keyboard.press('Control+Home')
  await page.keyboard.press('Tab')
  await page.waitForTimeout(150)
  const indented = await editorText()
  await page.keyboard.press('Shift+Tab')
  await page.waitForTimeout(150)
  const outdented = await editorText()
  const indentedFirst = indented.split('\n')[0]
  const outdentedFirst = outdented.split('\n')[0]
  out.tabIndent = { pass: indentedFirst.startsWith('  ') && !outdentedFirst.startsWith('  '), detail: `Tab 后首行 ${JSON.stringify(indentedFirst.slice(0, 8))}，Shift+Tab 后 ${JSON.stringify(outdentedFirst.slice(0, 8))}` }

  // 查找：Ctrl+F 真实按键打开面板 → 聚焦 → 键入 → 计数/高亮变化 → Esc 关闭回焦；Ctrl+Alt+F 兼容保留。
  await remount(width, height); await setTheme('light')
  const expectedHits = (await editorText()).match(/customer_name/g)?.length ?? 0
  await page.locator('.db-editor .cm-content').click()
  await page.keyboard.press('Control+f')
  await page.locator('.cm-panels').waitFor({ timeout: 4000 }).catch(() => {})
  const ctrlFPanel = await page.locator('.cm-panels').count()
  const ctrlFFocused = await page.locator('.cm-search input[name="search"]').evaluate(node => node === document.activeElement).catch(() => false)
  // 面板挂载时已全选输入框，真实键入覆盖原值，等待计数分母变为文档实际命中数。
  await page.keyboard.type('customer_name')
  await page.waitForFunction(expected => {
    const node = document.querySelector('.db-editor .db-cm-search-count')
    const total = Number(((node?.textContent || '').split('/')[1] || '').trim() || 0)
    return total === expected
  }, expectedHits, { timeout: 3000 }).catch(() => {})
  const ctrlFCount = (await page.locator('.db-editor .db-cm-search-count').innerText().catch(() => '')).trim()
  const ctrlFMatches = await page.locator('.db-editor .cm-searchMatch').count()
  await page.keyboard.press('Escape')
  await page.waitForTimeout(200)
  const ctrlFClosed = await page.locator('.db-editor .cm-search').count() === 0
  const ctrlFRefocused = await page.evaluate(() => Boolean(document.activeElement?.closest?.('.db-editor .cm-content')))
  out.ctrlF = {
    pass: ctrlFPanel > 0 && ctrlFFocused && ctrlFMatches === expectedHits && ctrlFClosed && ctrlFRefocused,
    detail: `Ctrl+F 面板=${ctrlFPanel} 聚焦=${ctrlFFocused} 计数=${ctrlFCount || '无'} 高亮=${ctrlFMatches}/${expectedHits} Esc关闭=${ctrlFClosed} 回焦=${ctrlFRefocused}`,
  }
  await page.locator('.db-editor .cm-content').click()
  await page.keyboard.press('Control+Alt+f')
  await page.locator('.cm-panels').waitFor()
  await page.locator('.cm-search input[name="search"]').fill('customer_name')
  await page.keyboard.press('End')
  await page.waitForTimeout(250)
  const findCount = await page.locator('.cm-searchMatch').count()
  out.find = { pass: findCount === expectedHits, detail: `文档出现 ${expectedHits} 处，命中高亮 ${findCount} 处` }
  await page.keyboard.press('Escape')
  await page.waitForTimeout(150)
  const closed = await page.locator('.cm-panels').count()
  out.escape = { pass: closed === 0, detail: `Esc 后面板 ${closed} 个` }

  // 替换：窄档（编辑区 ≤900）按设计隐藏替换控件（main-v2 L1838–1842 @container db-find），
  // 功能段统一在宽档验证；布局段仍按各档原样测（见 buildGa05）。
  let replaceBand = width
  const containerWidth = () => page.evaluate(() => document.querySelector('.db-editor')?.clientWidth ?? 0)
  if (await containerWidth() <= 900) {
    await remount(1440, 900); await setTheme('light')
    replaceBand = 1440
  }
  const bandWidth = await containerWidth()
  // Ctrl+Alt+R 是设计注明的替换入口（main-v2 L759）；CM6 无「替换开关」控件，
  // 替换框在宽档常驻，先等可见再填，避免对 display:none 的元素调用 fill。
  await page.locator('.db-editor .cm-content').click()
  await page.keyboard.press('Control+Alt+r')
  await page.locator('.cm-panels').waitFor()
  await page.locator('.cm-search input[name="replace"]').waitFor({ state: 'visible', timeout: 4000 })
  await page.locator('.cm-search input[name="search"]').fill('customer_name')
  await page.locator('.cm-search input[name="replace"]').fill('buyer_name')
  await page.keyboard.press('End')
  await page.waitForTimeout(250)
  let blocked = ''
  try {
    await page.locator('.cm-search button[name="replaceAll"]').click({ timeout: 3000 })
  } catch (error) {
    blocked = '「全部替换」按钮被遮挡，无法真实点击'
  }
  await page.waitForTimeout(300)
  const replaced = await editorText()
  const buyerCount = (replaced.match(/buyer_name/g) || []).length
  out.replace = {
    pass: !blocked && bandWidth > 900 && buyerCount === expectedHits && !replaced.includes('customer_name'),
    detail: `${blocked || `替换后 buyer_name ${buyerCount} 处（原 ${expectedHits} 处），残留 customer_name ${replaced.includes('customer_name')}`}；执行档 ${replaceBand}（编辑区 ${bandWidth}px）`,
  }
  await page.keyboard.press('Escape')

  // Ctrl+Enter 从编辑器执行。
  await remount(width, height); await setTheme('light')
  await page.locator('.db-editor .cm-content').click()
  await page.keyboard.press('Control+Enter')
  await page.waitForTimeout(700)
  const runCalls = await calls()
  out.ctrlEnter = { pass: runCalls.execute.length === 1, detail: `执行派发 ${runCalls.execute.length} 次` }

  // 清空后 Ctrl+Z 可撤销（编辑器真实编辑事务）。
  // 紧凑档执行后自动切到结果页、工具栏隐藏；切回「编辑」再清空。
  const undoEditorTab = page.getByRole('tab', { name: '编辑', exact: true })
  if (await undoEditorTab.count() && await undoEditorTab.isVisible()) await undoEditorTab.click()
  await page.getByRole('button', { name: '清空查询与结果' }).click()
  await page.waitForTimeout(300)
  const afterClear = await editorText()
  await page.locator('.db-editor .cm-content').click()
  await page.keyboard.press('Control+z')
  await page.waitForTimeout(300)
  const afterUndo = await editorText()
  out.undo = { pass: !afterClear.trim() && afterUndo.trim().length > 0, detail: `清空后 ${afterClear.length} 字，Ctrl+Z 后 ${afterUndo.length} 字` }
  return out
}

async function ga05Interaction(width, height) {
  const out = {}
  await remount(width, height); await setTheme('light')
  // 点击定位光标。
  const thirdLine = page.locator('.db-editor .cm-line').nth(2)
  const lineBox = await thirdLine.boundingBox()
  await page.mouse.click(lineBox.x + Math.min(60, lineBox.width / 2), lineBox.y + lineBox.height / 2)
  await page.waitForTimeout(200)
  const caret = await page.evaluate(() => {
    const cursor = document.querySelector('.db-editor .cm-cursor')
    if (!cursor) return null
    const box = cursor.getBoundingClientRect()
    return { top: box.y, height: box.height }
  })
  const caretOk = caret && Math.abs(caret.top - (lineBox.y + 1)) <= 6
  out.clickCaret = { pass: !!caretOk, detail: caret ? `光标 top ${round(caret.top)}，第三行 top ${round(lineBox.y)}` : '未渲染光标' }

  // 选区：键盘 Shift+右箭头产生选区层，颜色取 --db-selection。
  await page.keyboard.press('Home')
  for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+ArrowRight')
  await page.waitForTimeout(200)
  const selection = await page.evaluate(() => {
    const layer = document.querySelector('.db-editor .cm-selectionLayer .cm-selectionBackground') || document.querySelector('.db-editor .cm-selectionBackground')
    const editor = document.querySelector('.db-editor')
    return { present: !!layer, background: layer ? getComputedStyle(layer).backgroundColor : null, token: getComputedStyle(editor).getPropertyValue('--db-selection').trim() }
  })
  out.selection = { pass: selection.present && !!selection.background, detail: `选区层 ${selection.present}，背景 ${selection.background}，token ${selection.token}` }

  // 焦点与轮廓。
  const focus = await page.evaluate(() => {
    const active = document.activeElement
    const cm = document.querySelector('.db-editor .cm-editor')
    return { inEditor: !!active?.closest?.('.db-editor'), outline: cm ? getComputedStyle(cm).outlineStyle : null, cursorPresent: !!document.querySelector('.db-editor .cm-cursor') }
  })
  out.focus = { pass: focus.inEditor && focus.cursorPresent, detail: `焦点在编辑器 ${focus.inEditor}，光标可见 ${focus.cursorPresent}，outline ${focus.outline}` }

  // 查找面板上一个/下一个按钮真实移动选中命中。
  await page.locator('.db-editor .cm-content').click()
  await page.keyboard.press('Control+Alt+f')
  await page.locator('.cm-panels').waitFor()
  await page.locator('.cm-search input[name="search"]').fill('customer_name')
  await page.keyboard.press('End')
  await page.waitForTimeout(250)
  const positionOf = () => page.evaluate(() => {
    const selected = document.querySelector('.cm-searchMatch-selected')
    if (!selected) return null
    const box = selected.getBoundingClientRect()
    return [Math.round(box.x), Math.round(box.y)]
  })
  const first = await positionOf()
  let nextBlocked = ''
  try {
    // 首次点击「下一个」= 从无选中落到第一处命中；再点一次才验证"移动"。
    await page.locator('.cm-search button[name="next"]').click({ timeout: 3000 })
    if (!first) { await page.waitForTimeout(200); await page.locator('.cm-search button[name="next"]').click({ timeout: 3000 }) }
  } catch (error) {
    nextBlocked = '「下一个」按钮被左侧面板/分栏遮挡，无法真实点击'
  }
  await page.waitForTimeout(200)
  const second = await positionOf()
  let third = second
  if (!nextBlocked) {
    try {
      await page.locator('.cm-search button[name="next"]').click({ timeout: 3000 })
      await page.waitForTimeout(200)
      third = await positionOf()
    } catch (error) {
      nextBlocked = '「下一个」按钮被左侧面板/分栏遮挡，无法真实点击'
    }
  }
  const before = first || second
  out.findNext = { pass: !nextBlocked && !!before && !!third && (before[0] !== third[0] || before[1] !== third[1]), detail: nextBlocked || `选中命中 ${JSON.stringify(before)} → ${JSON.stringify(third)}` }
  await page.keyboard.press('Escape')

  // 面板吞键：焦点在输入框时 Esc 关面板。
  await page.locator('.db-editor .cm-content').click()
  await page.keyboard.press('Control+Alt+f')
  await page.locator('.cm-panels').waitFor()
  await page.locator('.cm-search input[name="search"]').focus()
  await page.keyboard.press('Escape')
  await page.waitForTimeout(200)
  const scopeClosed = await page.locator('.cm-panels').count()
  out.escScope = { pass: scopeClosed === 0, detail: `输入框聚焦时 Esc 后面板 ${scopeClosed} 个` }
  return out
}

/* ------------------------------------------------------------------ 报告组装 */

let regionLabel = 'GA-04'

function buildGa04(base, fn, interaction) {
  const { snapshots, panels } = base
  const at = (picker, prop) => Object.fromEntries(WIDTHS.map(width => [width, snapshots[width].light?.pickers?.[picker]?.[prop] ?? snapshots[width].light?.pickers?.[picker]?.styles?.[prop] ?? null]))
  const action = (name, prop) => Object.fromEntries(WIDTHS.map(width => {
    const item = snapshots[width].light?.actions?.[name]
    if (!item) return [width, null]
    if (prop === 'height') return [width, round(item.rect.h)]
    if (prop === 'width') return [width, round(item.rect.w)]
    return [width, prop in item.styles ? item.styles[prop] : (item[prop] ?? null)]
  }))
  const design = (main, narrow) => ({ 1440: main, 1024: narrow, 640: narrow })
  const source = viewport => viewport === 1440 ? 'main-v2.html#L143' : 'narrow-v2.html#L120'

  const layout = []
  const toolbarHeight = Object.fromEntries(WIDTHS.map(width => [width, round(snapshots[width].light?.toolbar?.rect?.h ?? 0)]))
  layout.push(layoutItem({ id: 'GA-04-L01', item: '命令条高度', design: design(UI.control.toolbar, UI.control.toolbarNarrow), source: '契约：scripts/lib/ui-contract.mjs', measured: toolbarHeight }))
  const padding = Object.fromEntries(WIDTHS.map(width => [width, parseFloat(snapshots[width].light?.toolbar?.styles?.['padding-left'] || '0')]))
  layout.push(layoutItem({ id: 'GA-04-L02', item: '命令条水平内边距', design: design(10, 8), source: 'design/mockup-2026-12-10/workbench.html .cmd padding:0 10px / 窄档 padding-inline:8px', measured: padding }))
  const gap = Object.fromEntries(WIDTHS.map(width => [width, parseFloat(snapshots[width].light?.toolbar?.styles?.gap || '0')]))
  layout.push(layoutItem({ id: 'GA-04-L03', item: '控件间距', design: design(6, 6), source: 'design/mockup-2026-12-10/workbench.html .cmd gap:6px（两档同值）', measured: gap }))
  const actionHeight = action('explain', 'height')
  layout.push(layoutItem({ id: 'GA-04-L04', item: '文本动作高度', design: design(UI.control.action, UI.control.inline), source: '契约：scripts/lib/ui-contract.mjs', measured: actionHeight }))
  const labelVisible = Object.fromEntries(WIDTHS.map(width => [width, !!(snapshots[width].light?.actions?.format?.text && snapshots[width].light?.actions?.save?.text && snapshots[width].light?.actions?.clear?.text)]))
  layout.push(boolItem({ id: 'GA-04-L05', item: '格式化/保存/清空 文本标签可见（设计为文本按钮）', design: '三个动作显示文字标签', source: 'main-v2.html#L723–728 / narrow-v2.html#L456–460', measured: labelVisible, note: '实测为纯图标按钮（仅 aria-label），设计稿为文本按钮。' }))
  const formatWidth = action('format', 'width')
  layout.push(layoutItem({ id: 'GA-04-L06', item: '格式化按钮宽度（主稿文本按钮）', design: { 1440: 58, 1024: null, 640: null }, source: 'main-v2.html#L144（文本按钮 padding 0 8 + 12px 三字）', measured: formatWidth, note: '设计值按主稿文本按钮估算；窄稿（narrow-v2 L458–460）未定义「格式化」，故 1024/640 不参与判定。实测 24–25px 图标按钮。' }))
  const separatorCount = Object.fromEntries(WIDTHS.map(width => [width, snapshots[width].light?.toolbar?.separators?.length ?? 0]))
  layout.push(layoutItem({ id: 'GA-04-L07', item: '分组分隔线数量', design: design(2, 2), source: 'main-v2.html#L155 / narrow-v2.html#L126', measured: separatorCount, note: '设计在动作组之间有两处分隔线。' }))
  const pickerHeight = Object.fromEntries(WIDTHS.map(width => [width, round(snapshots[width].light?.pickers?.schema?.rect?.h ?? 0)]))
  layout.push(layoutItem({ id: 'GA-04-L08', item: 'picker 高度', design: design(UI.control.picker, UI.control.inline), source: '契约：scripts/lib/ui-contract.mjs', measured: pickerHeight }))
  const pickerPadding = Object.fromEntries(WIDTHS.map(width => [width, parseFloat(snapshots[width].light?.pickers?.schema?.styles?.['padding-left'] || '0')]))
  layout.push(layoutItem({ id: 'GA-04-L09', item: 'picker 水平内边距', design: design(6, 5), source: 'main-v2.html#L158 / narrow-v2.html#L132', measured: pickerPadding }))
  const pickerMax = Object.fromEntries(WIDTHS.map(width => [width, parseFloat(snapshots[width].light?.pickers?.schema?.styles?.['max-width'] || '0')]))
  layout.push(layoutItem({ id: 'GA-04-L10', item: 'picker 值宽度上限', design: design(96, 82), source: 'main-v2.html#L162 / narrow-v2.html#L135', measured: pickerMax }))
  const pickerFont = Object.fromEntries(WIDTHS.map(width => [width, parseFloat(snapshots[width].light?.pickers?.schema?.styles?.['font-size'] || '0')]))
  layout.push(layoutItem({ id: 'GA-04-L11', item: 'picker 字号', design: design(11, 12), source: 'main-v2.html#L162 / narrow-v2.html#L135', measured: pickerFont }))
  const caretCount = Object.fromEntries(WIDTHS.map(width => [width, snapshots[width].light?.pickers?.schema?.svgCount ?? 0]))
  layout.push(layoutItem({ id: 'GA-04-L12', item: 'picker 图标 + caret 数量（设计：主稿 2 个 svg；窄稿 1 个 caret）', design: design(2, 1), source: 'main-v2.html#L157–164 / narrow-v2.html#L132–137', measured: caretCount, note: '实测 picker 内无任何 svg（无库/表图标、无展开 caret）。' }))
  const rows = Object.fromEntries(WIDTHS.map(width => [width, snapshots[width].light?.toolbar?.rows ?? 0]))
  layout.push(layoutItem({ id: 'GA-04-L13', item: '命令条行数（设计单行）', design: design(1, 1), source: 'main-v2.html#L143 / narrow-v2.html#L120', measured: rows, tol: 0 }))

  const color = []
  const colorAt = getter => Object.fromEntries(WIDTHS.map(width => [width, Object.fromEntries(THEMES.map(theme => [theme, getter(snapshots[width][theme])]))]))
  color.push(tokenColorItem({ id: 'GA-04-C01', item: '命令条底色', tokenKey: 'panel', source: 'main-v2.html#L143', measured: colorAt(snap => snap?.toolbar?.styles?.['background-color']) }))
  color.push(tokenColorItem({ id: 'GA-04-C02', item: '运行按钮底色', tokenKey: 'accent', source: 'main-v2.html#L147', measured: colorAt(snap => snap?.actions?.run?.styles?.['background-color']) }))
  color.push(tokenColorItem({ id: 'GA-04-C03', item: '运行按钮文字色', tokenKey: 'onAccent', source: 'main-v2.html#L147', measured: colorAt(snap => snap?.actions?.run?.styles?.color) }))
  color.push(tokenColorItem({ id: 'GA-04-C04', item: '解释按钮文字色', tokenKey: 'muted', source: 'main-v2.html#L149', measured: colorAt(snap => snap?.actions?.explain?.styles?.color) }))
  color.push(tokenColorItem({ id: 'GA-04-C05', item: 'picker 底色', tokenKey: 'surface', source: 'main-v2.html#L159', measured: colorAt(snap => snap?.pickers?.schema?.styles?.['background-color']) }))
  color.push(tokenColorItem({ id: 'GA-04-C06', item: 'picker 边框色', tokenKey: 'line', source: 'main-v2.html#L158', measured: colorAt(snap => snap?.pickers?.schema?.styles?.['border-top-color']) }))
  color.push(tokenColorItem({ id: 'GA-04-C07', item: 'picker 值文字色', tokenKey: 'text', source: 'main-v2.html#L159', measured: colorAt(snap => snap?.pickers?.schema?.styles?.color) }))
  color.push(tokenColorItem({ id: 'GA-04-C08', item: '分隔线颜色', tokenKey: 'line', source: 'main-v2.html#L155', measured: colorAt(snap => snap?.toolbar?.separators?.[0]?.background ?? null), note: '元素缺失，颜色不可测。' }))

  const fnItems = []
  const fnAt = name => Object.fromEntries(WIDTHS.map(width => [width, fn[width]?.[name]?.pass ?? null]))
  const fnDetail = name => Object.fromEntries(WIDTHS.map(width => [width, fn[width]?.[name]?.detail ?? '—']))
  fnItems.push(boolItem({ id: 'GA-04-F01', item: '运行派发执行并渲染结果', design: '点击「运行」调用 bridge.executeManual 并显示结果', source: 'main-v2.html#L723（运行按钮）', measured: fnAt('run'), details: fnDetail('run') }))
  fnItems.push(boolItem({ id: 'GA-04-F02', item: '解释派发 EXPLAIN', design: '点击「解释」派发带 EXPLAIN 的 SQL', source: 'main-v2.html#L725（解释按钮）', measured: fnAt('explain'), details: fnDetail('explain') }))
  fnItems.push(boolItem({ id: 'GA-04-F03', item: '格式化改写编辑器内容', design: '点击「格式化」后正文被规范化', source: 'main-v2.html#L726（格式化按钮）', measured: fnAt('format'), details: fnDetail('format') }))
  fnItems.push(boolItem({ id: 'GA-04-F04', item: '保存打开对话框并落库', design: '保存触发 template-publish 且携带当前 SQL', source: 'main-v2.html#L727（保存按钮）', measured: fnAt('save'), details: fnDetail('save') }))
  fnItems.push(boolItem({ id: 'GA-04-F05', item: '清空清空正文与结果', design: '点击「清空」后编辑器为空、结果收起', source: 'main-v2.html#L728（清空按钮）', measured: fnAt('clear'), details: fnDetail('clear') }))
  fnItems.push(boolItem({ id: 'GA-04-F06', item: '库 picker 可切换并生效', design: '选择数据库后 picker 值与上下文同步', source: 'main-v2.html#L733–735', measured: fnAt('schemaPicker'), details: fnDetail('schemaPicker') }))
  fnItems.push(boolItem({ id: 'GA-04-F07', item: '表结构 picker 拉起结构面板', design: '选择表后显示表结构', source: 'main-v2.html#L736–738', measured: fnAt('tablePicker'), details: fnDetail('tablePicker') }))
  fnItems.push(boolItem({ id: 'GA-04-F08', item: '模板/查询 picker 插入 SQL', design: '选择模板后 SQL 插入编辑器', source: 'main-v2.html#L157–164（picker 语义）', measured: fnAt('templatePicker'), details: fnDetail('templatePicker') }))
  fnItems.push(boolItem({ id: 'GA-04-F09', item: '溢出/更多项', design: '设计稿命令条无溢出入口（五动作平铺）', source: 'main-v2.html#L722–731', measured: Object.fromEntries(WIDTHS.map(width => [width, (snapshots[width].light?.overflow?.menu ?? 0) === 0])), note: '实测无「更多」入口，与设计一致；五动作在 640 仍需保持可命中（见 I07）。' }))

  const iaItems = []
  const iaAt = name => Object.fromEntries(WIDTHS.map(width => [width, interaction[width]?.[name]?.pass ?? null]))
  const iaDetail = name => Object.fromEntries(WIDTHS.map(width => [width, interaction[width]?.[name]?.detail ?? '—']))
  iaItems.push(boolItem({ id: 'GA-04-I01', item: 'hover 反馈', design: '动作 hover 底色变为 --db-hover', source: 'main-v2.html#L150', measured: iaAt('hover'), details: iaDetail('hover') }))
  iaItems.push(boolItem({ id: 'GA-04-I02', item: '键盘 Tab 进入工具栏控件', design: '动作可键盘聚焦', source: 'main-v2.html#L144（原生 button）', measured: iaAt('tab'), details: iaDetail('tab') }))
  iaItems.push(boolItem({ id: 'GA-04-I03', item: 'picker 键盘选择', design: 'ArrowDown + Enter 完成选择', source: 'main-v2.html#L740（picker 交互）', measured: iaAt('pickerKeyboard'), details: iaDetail('pickerKeyboard') }))
  iaItems.push(boolItem({ id: 'GA-04-I04', item: 'picker Esc 关闭', design: 'Esc 关闭候选且不丢失输入', source: 'narrow-v2.html#L464（picker）', measured: iaAt('pickerEscape'), details: iaDetail('pickerEscape') }))
  iaItems.push(boolItem({ id: 'GA-04-I05', item: 'picker 关闭后可再次展开', design: '二次点击仍可展开', source: 'main-v2.html#L157–164', measured: iaAt('pickerReopen'), details: iaDetail('pickerReopen') }))
  iaItems.push(boolItem({ id: 'GA-04-I06', item: '空 SQL 时动作禁用', design: '运行/解释/保存/清空在空 SQL 下禁用', source: 'main-v2.html#L201（disabled 样式）', measured: iaAt('disabled'), details: iaDetail('disabled') }))
  iaItems.push(boolItem({ id: 'GA-04-I07', item: '五动作在当前视口可命中', design: '动作不被裁切、可点击', source: 'narrow-v2.html#L456–460', measured: iaAt('hit'), details: iaDetail('hit') }))

  return {
    region: 'GA-04',
    title: 'SQL 工具栏（运行/解释/格式化/保存/清空 + 三种 picker + 分隔线/溢出）',
    viewports: WIDTHS,
    themes: THEMES,
    dimensions: {
      layout: { verdict: dimensionVerdict(layout), items: layout },
      color: { verdict: dimensionVerdict(color), items: color },
      function: { verdict: dimensionVerdict(fnItems), items: fnItems },
      interaction: { verdict: dimensionVerdict(iaItems), items: iaItems },
    },
    evidences: Object.fromEntries(WIDTHS.map(width => [width, { light: `GA-04/${width}-light.png`, dark: `GA-04/${width}-dark.png` }])),
    findPanel: panels,
    notes: {
      workspaceWidth: Object.fromEntries(WIDTHS.map(width => [width, snapshots[width].light?.workspaceWidth ?? null])),
      details: Object.fromEntries(WIDTHS.map(width => [width, { function: fn[width], interaction: interaction[width], find: panels[width]?.light }])),
      pageErrors,
    },
  }
}

function buildGa05(base, fn, interaction) {
  const { snapshots, panels } = base
  const design = (main, narrow) => ({ 1440: main, 1024: narrow, 640: narrow })
  const layout = []
  // 浏览器返回 "20.4px" 这类带单位字符串，必须 parseFloat，不能 Number。
  const num = (width, getter, fallback = null) => {
    const value = getter(snapshots[width].light)
    if (value === null || value === undefined) return fallback
    const parsed = parseFloat(String(value))
    return Number.isFinite(parsed) ? round(parsed) : fallback
  }
  const per = getter => Object.fromEntries(WIDTHS.map(width => [width, num(width, getter)]))
  const perPanel = (getter, theme = 'light') => Object.fromEntries(WIDTHS.map(width => {
    const value = getter(panels[width]?.[theme] || {})
    if (value === null || value === undefined) return [width, null]
    const parsed = parseFloat(String(value))
    return [width, Number.isFinite(parsed) ? round(parsed) : null]
  }))
  const perPanelFlag = (getter, theme = 'light') => Object.fromEntries(WIDTHS.map(width => {
    const panel = panels[width]?.[theme]
    return [width, panel ? Boolean(getter(panel)) : null]
  }))

  layout.push(layoutItem({ id: 'GA-05-L01', item: '行号栏宽度', design: design(38, 38), source: 'main-v2.html#L214 / narrow-v2.html#L165（两稿 .gutter 均 38）；navicat 真机约 35 逻辑 px（52 物理 @150%），口径未闭环，仅参考不参与判定', measured: per(snap => snap?.editor?.gutterWidth) }))
  layout.push(layoutItem({ id: 'GA-05-L02', item: '正文起点（相对编辑区左边）', design: design(48, 48), source: 'main-v2.html#L214,L216（38 + padding 10）/ narrow-v2.html#L165,L167（38 + 10）', measured: per(snap => snap?.editor?.firstLine?.textLeft) }))
  layout.push(layoutItem({ id: 'GA-05-L03', item: '正文行高', design: design(20, 20), source: 'main-v2.html#L216 / narrow-v2.html#L167（.code line-height:20px）', measured: per(snap => snap?.editor?.firstLine?.styles?.['line-height']) }))
  layout.push(layoutItem({ id: 'GA-05-L04', item: '正文字号', design: design(12, 12), source: 'main-v2.html#L216 / narrow-v2.html#L167（.code font-size:12px）', measured: per(snap => snap?.editor?.firstLine?.styles?.['font-size']) }))
  layout.push(layoutItem({ id: 'GA-05-L05', item: '编辑区高度（默认布局）', design: design(252, 186), source: 'main-v2.html#L213 / narrow-v2.html#L164（.editor{height}）', measured: per(snap => snap?.editor?.rect?.h), note: '设计固定 252/186；实测由上下分栏 flex 比例决定（可拖拽）。' }))
  // L06/L07 判据作废：旧 .cm-find 右上浮层已在 v4.3 删除（narrow-v2 L298–299、spec-v2 L724），
  // 新契约是 main-v2 L441–446 的 .findbar 26px 整行条 —— 宽度随编辑区、位置由布局决定，均无固定设计值。
  const voided = Object.fromEntries(WIDTHS.map(width => [width, null]))
  layout.push(layoutItem({ id: 'GA-05-L06', item: '查找面板宽度', design: voided, source: '判据作废（留痕）：旧 .cm-find 右上浮层已在 v4.3 删除（narrow-v2.html#L298–299、spec-v2 L724）；新契约 main-v2.html#L441–446 .findbar 26px 整行条，宽度随编辑区无固定设计值，断言待重写', measured: voided }))
  layout.push(layoutItem({ id: 'GA-05-L07', item: '查找面板距顶', design: voided, source: '判据作废（留痕）：同上；整行条贴编辑器底部，距顶由布局决定无固定设计值，断言待重写', measured: voided }))
  layout.push(layoutItem({ id: 'GA-05-L08', item: '查找面板距右', design: design(0, 0), source: 'main-v2.html#L441（.findbar 整行条，padding 0 8px，左右缘贴编辑区 → 距右 0）', measured: perPanel(panel => panel.offsetRight) }))
  layout.push(layoutItem({ id: 'GA-05-L09', item: '查找输入高度', design: design(20, 20), source: 'main-v2.html#L443（.fb-field{height:20px}，整行条内输入框同高）', measured: perPanel(panel => panel.searchInput?.rect?.h) }))
  layout.push(layoutItem({ id: 'GA-05-L10', item: '查找按钮高度', design: design(19, 19), source: 'main-v2.html#L448（.fb-btn 19×19）/ L483（.fb-act{height:19px}）', measured: perPanel(panel => panel.buttons?.[0]?.height) }))
  layout.push(layoutItem({ id: 'GA-05-L11', item: '查找条行数（设计单行 26px）', design: design(1, 1), source: 'main-v2.html#L441（.findbar{height:26px;display:flex;align-items:center} 单行条）/ L480（.cm-findbar{flex:none}）', measured: perPanel(panel => panel.rows), tol: 0 }))
  layout.push(boolItem({ id: 'GA-05-L12', item: '查找命中计数（设计「1 / 2」）', design: '面板内显示 当前/总数', source: 'main-v2.html#L447（.fb-count{min-width:34px;text-align:right}）；示例「1 / 2」见 main-v2.html#L850（.cm-findbar 内 .fb-count）', measured: perPanelFlag(panel => panel.countElement), note: '计数由 editor.tsx syncSearchPanel 注入 .db-cm-search-count（CM 原生不渲染）。' }))
  layout.push(boolItem({
    id: 'GA-05-L13', item: '面板快捷键提示行（窄档按设计隐藏）',
    design: '宽档条尾显示查找/下一个/Esc 提示；窄档隐藏',
    source: 'main-v2.html#L452（.fb-hint{margin-left:auto}）/ L858（提示文案）；窄档隐藏见 L1838–1842 @container db-find',
    measured: { ...perPanelFlag(panel => panel.footText), 1024: null, 640: null },
    note: '实测条尾提示为「Ctrl+F 查找 · Enter 下一个 · Esc 清空」；1024/640 按设计不显示。',
  }))
  layout.push(layoutItem({ id: 'GA-05-L14', item: '查找条超出编辑区右边的量', design: design(0, 0), source: 'main-v2.html#L441（.findbar{position:relative;flex:none}，整行随编辑器、不脱离文档流）/ L480', measured: perPanel(panel => Math.max(0, panel.overflowRight ?? 0)), tol: 0 }))
  layout.push(layoutItem({ id: 'GA-05-L15', item: '查找条超出编辑区左边的量', design: design(0, 0), source: 'main-v2.html#L441（.findbar{position:relative;flex:none}）/ L480；窄档隐藏替换区见 L1838–1842 @container db-find', measured: perPanel(panel => Math.max(0, panel.overflowLeft ?? 0)), tol: 0 }))
  layout.push(boolItem({ id: 'GA-05-L16', item: '当前行高亮', design: '设计未定义活动行高亮（L425–426 的 .cur 为当前查找命中）', source: 'main-v2.html#L425–426', measured: Object.fromEntries(WIDTHS.map(width => [width, null])), note: '设计稿未定义活动行高亮，判定 N/A；实测无 .cm-activeLine。' }))

  const color = []
  const colorAt = getter => Object.fromEntries(WIDTHS.map(width => [width, Object.fromEntries(THEMES.map(theme => [theme, getter(snapshots[width][theme], width, theme)]))]))
  const panelColorAt = getter => Object.fromEntries(WIDTHS.map(width => [width, Object.fromEntries(THEMES.map(theme => [theme, getter(panels[width]?.[theme] || {})]))]))
  color.push(tokenColorItem({ id: 'GA-05-C01', item: '正文颜色', tokenKey: 'text', source: 'main-v2.html#L212', measured: colorAt(snap => snap?.editor?.firstLine?.styles?.color) }))
  color.push(tokenColorItem({ id: 'GA-05-C02', item: '行号颜色', tokenKey: 'placeholder', narrowTokenKey: 'placeholderNarrow', source: 'main-v2.html#L12（--db-placeholder #7C8896）/ 深色 #C4CEDB（2026-11-18 提亮）', measured: colorAt(snap => snap?.editor?.gutterNumber?.styles?.color) }))
  color.push(tokenColorItem({ id: 'GA-05-C03', item: '行号栏底色', tokenKey: 'panel', source: 'main-v2.html#L210', measured: colorAt(snap => snap?.editor?.gutterStyles?.['background-color']) }))
  color.push(tokenColorItem({ id: 'GA-05-C04', item: '查找命中底色', tokenKey: 'warnTint', source: 'main-v2.html#L425', measured: panelColorAt(panel => panel.matchStyles?.['background-color']) }))
  color.push(tokenColorItem({ id: 'GA-05-C05', item: '查找面板底色', tokenKey: 'panel', source: 'main-v2.html#L431', measured: panelColorAt(panel => panel.surfaceStyles?.['background-color']) }))
  color.push(tokenColorItem({ id: 'GA-05-C06', item: '查找面板边框色', tokenKey: 'lineStrong', source: 'main-v2.html#L431', measured: panelColorAt(panel => panel.surfaceStyles?.['border-top-color']) }))
  // 设计：主稿 18px；窄稿 --db-shadow 为 light 20px / dark 24px（narrow-v2 L19/L38）。
  // box-shadow 计算值形如 "rgba(...) 0px 6px 22px 0px"：第 3 个长度才是模糊半径。
  const shadowBlur = value => {
    const pixels = String(value || '').match(/(\d+(?:\.\d+)?)px/g) || []
    return pixels.length >= 3 ? parseFloat(pixels[2]) : null
  }
  const shadowDesign = { 1440: { light: 18, dark: 18 }, 1024: { light: 20, dark: 24 }, 640: { light: 20, dark: 24 } }
  color.push(boolItem({
    id: 'GA-05-C07', item: '查找面板阴影模糊半径', design: '1440: 18px；1024/640: light 20px / dark 24px', source: 'main-v2.html#L431–432 / narrow-v2.html#L19,L38,L251',
    measured: Object.fromEntries(WIDTHS.map(width => [width, THEMES.map(theme => shadowBlur(panels[width]?.[theme]?.surfaceStyles?.['box-shadow'])).every((blur, index) => blur === shadowDesign[width][THEMES[index]])])),
    details: Object.fromEntries(WIDTHS.map(width => [width, THEMES.map(theme => `${theme}: 模糊 ${shadowBlur(panels[width]?.[theme]?.surfaceStyles?.['box-shadow'])}px（设计 ${shadowDesign[width][theme]}px）`).join('；')])),
    note: '实测使用产品 --db-shadow（0 6px 22px），与设计稿的 18/20/24px 不一致。',
  }))
  color.push(tokenColorItem({ id: 'GA-05-C08', item: '选区颜色', tokenKey: 'selection', source: 'theme.css#L2（设计稿未定义选区色，按 token 校验）', measured: colorAt(snap => snap?.editor?.selectionToken) }))
  color.push(tokenColorItem({ id: 'GA-05-C09', item: '光标颜色', tokenKey: 'text', source: 'main-v2.html#L212（正文色，设计未单列光标）', measured: colorAt(snap => snap?.editor?.cursor?.styles?.['border-left-color']) }))

  const fnItems = []
  const fnAt = name => Object.fromEntries(WIDTHS.map(width => [width, fn[width]?.[name]?.pass ?? null]))
  const fnDetail = name => Object.fromEntries(WIDTHS.map(width => [width, fn[width]?.[name]?.detail ?? '—']))
  fnItems.push(boolItem({ id: 'GA-05-F01', item: '键盘输入进入文档', design: '真实键入后文档更新', source: 'main-v2.html#L745–758（编辑器）', measured: fnAt('type'), details: fnDetail('type') }))
  fnItems.push(boolItem({ id: 'GA-05-F02', item: '行号随行数增长', design: '30 行文档行号到 30', source: 'main-v2.html#L745（gutter）', measured: fnAt('lineNumbers'), details: fnDetail('lineNumbers') }))
  fnItems.push(boolItem({ id: 'GA-05-F03', item: '自动换行（无横向滚动）', design: '超长单行折行显示，不产生横向滚动', source: '用户需求（2026-11-24）：SQL 编辑器取消横向滚动改为自动换行', measured: fnAt('wrap'), details: fnDetail('wrap') }))
  fnItems.push(boolItem({ id: 'GA-05-F04', item: '纵向滚动', design: '超出一屏可纵向滚动', source: 'narrow-v2.html#L145（overflow:hidden + 内滚）', measured: fnAt('vScroll') }))
  fnItems.push(boolItem({ id: 'GA-05-F05', item: 'Tab / Shift+Tab 缩进', design: 'Tab 缩进、Shift+Tab 反缩进（编辑器通用能力）', source: 'main-v2.html#L208–212（编辑器区域；设计未显式定义缩进键）', measured: fnAt('tabIndent'), details: fnDetail('tabIndent') }))
  fnItems.push(boolItem({ id: 'GA-05-F06', item: 'Ctrl+Alt+F 打开查找并高亮', design: '设计注明用 Ctrl+Alt+F', source: 'main-v2.html#L759', measured: fnAt('find'), details: fnDetail('find') }))
  fnItems.push(boolItem({ id: 'GA-05-F07', item: 'Ctrl+Alt+R 替换真实生效', design: '全部替换改写文档', source: 'main-v2.html#L759,L768–772', measured: fnAt('replace'), details: fnDetail('replace') }))
  fnItems.push(boolItem({ id: 'GA-05-F08', item: 'Esc 关闭查找面板', design: 'Esc 关闭', source: 'main-v2.html#L773（cmf-foot Esc 关闭）', measured: fnAt('escape'), details: fnDetail('escape') }))
  fnItems.push(boolItem({ id: 'GA-05-F09', item: 'Ctrl+Enter 从编辑器执行', design: '编辑器内执行快捷键', source: 'main-v2.html#L745–758（编辑器语义）', measured: fnAt('ctrlEnter'), details: fnDetail('ctrlEnter') }))
  fnItems.push(boolItem({ id: 'GA-05-F10', item: '清空后可 Ctrl+Z 撤销', design: '清空作为可撤销编辑', source: 'main-v2.html#L728（清空语义）', measured: fnAt('undo'), details: fnDetail('undo') }))
  fnItems.push(boolItem({ id: 'GA-05-F11', item: 'Ctrl+F 打开编辑器查找并聚焦输入框', design: 'Ctrl+F 与 Ctrl+Alt+F 都能打开查找', source: '真机 CDP 实测（偏差 D14，推翻设计 L759 旧口径）', measured: fnAt('ctrlF'), details: fnDetail('ctrlF'), note: '宿主不消费 Ctrl+F，产品已接入 CodeMirror searchKeymap 的 Mod-f。' }))

  const iaItems = []
  const iaAt = name => Object.fromEntries(WIDTHS.map(width => [width, interaction[width]?.[name]?.pass ?? null]))
  const iaDetail = name => Object.fromEntries(WIDTHS.map(width => [width, interaction[width]?.[name]?.detail ?? '—']))
  iaItems.push(boolItem({ id: 'GA-05-I01', item: '指针点击定位光标', design: '点击行内位置后光标落在该行', source: 'main-v2.html#L745–758', measured: iaAt('clickCaret'), details: iaDetail('clickCaret') }))
  iaItems.push(boolItem({ id: 'GA-05-I02', item: '键盘选区生成高亮层', design: 'Shift+方向键产生选区', source: 'main-v2.html#L745–758', measured: iaAt('selection'), details: iaDetail('selection') }))
  iaItems.push(boolItem({ id: 'GA-05-I03', item: '焦点进入编辑器且光标可见', design: '编辑区可聚焦、无外框干扰', source: 'main-v2.html#L745', measured: iaAt('focus'), details: iaDetail('focus') }))
  iaItems.push(boolItem({ id: 'GA-05-I04', item: '查找「下一个」真实移动命中', design: '上/下一个切换选中命中', source: 'main-v2.html#L763–764', measured: iaAt('findNext'), details: iaDetail('findNext') }))
  iaItems.push(boolItem({ id: 'GA-05-I05', item: '输入框内 Esc 作用域关闭', design: '面板输入框 Esc 关闭面板', source: 'main-v2.html#L773', measured: iaAt('escScope'), details: iaDetail('escScope') }))

  return {
    region: 'GA-05',
    title: 'SQL 编辑器（行号/正文/选区/光标/滚动/缩进 + 查找替换面板）',
    viewports: WIDTHS,
    themes: THEMES,
    dimensions: {
      layout: { verdict: dimensionVerdict(layout), items: layout },
      color: { verdict: dimensionVerdict(color), items: color },
      function: { verdict: dimensionVerdict(fnItems), items: fnItems },
      interaction: { verdict: dimensionVerdict(iaItems), items: iaItems },
    },
    evidences: Object.fromEntries(WIDTHS.map(width => [width, { light: `GA-05/${width}-light.png`, dark: `GA-05/${width}-dark.png`, find: `GA-05/${width}-find-light.png` }])),
    findPanel: panels,
    notes: {
      workspaceWidth: Object.fromEntries(WIDTHS.map(width => [width, snapshots[width].light?.workspaceWidth ?? null])),
      details: Object.fromEntries(WIDTHS.map(width => [width, { function: fn[width], interaction: interaction[width], find: panels[width]?.light }])),
      pageErrors,
    },
  }
}

function dimensionVerdict(items) {
  if (!items.length) return 'N/A'
  if (items.some(item => item.verdict === 'FAIL')) return 'FAIL'
  if (items.every(item => item.verdict === 'N/A')) return 'N/A'
  return 'PASS'
}

function marker(verdict) { return verdict === 'PASS' ? 'PASS' : verdict === 'FAIL' ? 'FAIL' : 'N/A' }

function markdown(report, generatedAt, hash) {
  const lines = []
  lines.push(`# ${report.region} · ${report.title}`, '')
  lines.push(`- 生成时间：${generatedAt}`)
  lines.push(`- 视口：${report.viewports.map(width => width + 'px').join(' / ')}；主题：light / dark；DPI 1`)
  lines.push(`- 样式快照：\`src/client/style.css\` MD5 ${hash}`)
  if (report.notes.styleChangedDuringRun) lines.push(`- 运行期样式变更：${report.notes.styleChangedDuringRun}（本次实测只对上述快照有效）`)
  lines.push(`- 设计依据：\`.trae/documents/ui-redesign-main-v2.html\`（1440）、\`ui-redesign-narrow-v2.html\`（1024/640）`)
  lines.push(`- 布局容差：±${TOL}px；颜色按通道精确比对（差 0 才算一致）`)
  lines.push(`- 实测工作区宽度：${Object.entries(report.notes.workspaceWidth || {}).map(([width, value]) => `${width}px 视口 → ${value}px`).join('；')}`)
  lines.push(`- **区域判定：${report.regionVerdict}**`, '')
  lines.push('| 维度 | 判定 |', '| --- | --- |')
  for (const dimension of ['layout', 'color', 'function', 'interaction']) {
    lines.push(`| ${dimension} | ${report.dimensions[dimension].verdict} |`)
  }
  lines.push('')
  for (const [dimension, label] of [['layout', '布局'], ['color', '颜色'], ['function', '功能'], ['interaction', '交互']]) {
    lines.push(`## ${label}（${report.dimensions[dimension].verdict}）`, '')
    lines.push('| 编号 | 项目 | 设计 | 实测 | 差值 | 判定 |', '| --- | --- | --- | --- | --- | --- |')
    for (const item of report.dimensions[dimension].items) {
      const design = typeof item.design.value === 'object' && item.design.value !== null
        ? Object.entries(item.design.value).map(([key, value]) => `${key}${typeof value === 'number' ? 'px' : ''}: ${fmt(value)}`).join('；')
        : fmt(item.design.value)
      const nestedThemes = dimension === 'color' && Object.values(item.measured).every(value => value && typeof value === 'object')
      const measured = nestedThemes
        ? Object.entries(item.measured).map(([width, themes]) => `${width}: ${Object.entries(themes).map(([theme, value]) => `${theme}=${value}`).join(' / ')}`).join('；')
        : Object.entries(item.measured).map(([key, value]) => `${key}: ${fmt(value)}`).join('；')
      lines.push(`| ${item.id} | ${item.item} | ${design}<br><sub>${item.design.source}</sub> | ${measured} | ${item.diff === null ? '—' : item.diff} | ${marker(item.verdict)} |`)
    }
    const reds = report.dimensions[dimension].items.filter(item => item.verdict === 'FAIL')
    if (reds.length) {
      lines.push('', '**红项说明**', '')
      for (const item of reds) {
        const detail = item.details ? Object.entries(item.details).map(([key, value]) => `${key}: ${value}`).join('；') : ''
        lines.push(`- ${item.id} ${item.item}：设计 ${JSON.stringify(item.design.value)}（${item.design.source}），实测 ${JSON.stringify(item.measured)}，差值 ${item.diff}${item.note ? `；${item.note}` : ''}${detail ? `；实测细节 ${detail}` : ''}`)
      }
    }
    lines.push('')
  }
  lines.push('## 证据', '')
  for (const width of report.viewports) {
    // 卡片与本目录下的 GA-xx/ 同级，链接直接用相对路径。
    lines.push(`- ${width}px：${Object.entries(report.evidences[width]).map(([theme, path]) => `[${theme}](${path})`).join(' · ')}`)
  }
  lines.push('', '## 备注', '')
  lines.push(`- 功能/交互细节见 JSON 的 \`notes.details\`。`)
  lines.push(`- 页面运行期错误：${report.notes.pageErrors.length ? report.notes.pageErrors.slice(0, 5).join(' | ') : '无'}`)
  return lines.join('\n')
}

function finalize(report, generatedAt, hash) {
  const verdicts = ['layout', 'color', 'function', 'interaction'].map(dimension => report.dimensions[dimension].verdict)
  report.regionVerdict = verdicts.includes('FAIL') ? 'FAIL' : verdicts.every(value => value === 'N/A') ? 'N/A' : 'PASS'
  report.generatedAt = generatedAt
  report.styleHash = hash
  report.entry = 'node scripts/region-ga04-05/index.mjs --region ' + report.region
  report.evidence = evidence.filter(path => path.startsWith(report.region + '/'))
  report.tolerance = { layout: TOL, color: 'exact-RGB-0' }
  return report
}

/* ------------------------------------------------------------------ 主流程 */

const argRegion = process.argv.includes('--region') ? process.argv[process.argv.indexOf('--region') + 1] : null
const targets = argRegion ? [argRegion] : ['GA-04', 'GA-05']
const generatedAt = new Date().toISOString()
const hashBefore = await styleHash()

for (const target of targets) {
  if (!['GA-04', 'GA-05'].includes(target)) { console.error('未知区域：' + target); process.exitCode = 2; continue }
  regionLabel = target
  evidence.length = 0
  const regionDir = resolve(OUT, target)
  await mkdir(regionDir, { recursive: true })
  console.log(`[${target}] 采集 3 视口 × 2 主题…`)
  const base = await collectBase(regionDir)
  console.log(`[${target}] 功能与交互…`)
  const fn = {}, interaction = {}
  for (const [width, height] of VIEWPORTS) {
    fn[width] = target === 'GA-04' ? await ga04Function(width, height) : await ga05Function(width, height)
    interaction[width] = target === 'GA-04' ? await ga04Interaction(width, height) : await ga05Interaction(width, height)
  }
  const report = finalize(target === 'GA-04' ? buildGa04(base, fn, interaction) : buildGa05(base, fn, interaction), generatedAt, hashBefore)
  // style.css 可能与另一会话并发修改；如实记录本次实测对应的快照与运行期变更。
  const hashNow = await styleHash()
  if (hashNow !== hashBefore) report.notes.styleChangedDuringRun = `${hashBefore} → ${hashNow}`
  await writeFile(resolve(OUT, target + '.json'), JSON.stringify(report, null, 2) + '\n')
  await writeFile(resolve(OUT, target + '.md'), markdown(report, generatedAt, hashBefore) + '\n')
  console.log(`[${target}] ${report.regionVerdict} → ${resolve(OUT, target + '.json')}`)
  // 页面运行时异常决定退出码：报告里有错误就不能退出 0。
  const runtimeErrors = report.notes?.pageErrors?.length ?? 0
  if (runtimeErrors) console.warn(`[${target}] 页面运行时错误 ${runtimeErrors} 条，验收不通过。`)
  if (report.regionVerdict === 'FAIL' || runtimeErrors > 0) process.exitCode = 1
}

const hashAfter = await styleHash()
if (hashAfter !== hashBefore) console.warn(`警告：src/client/style.css 在运行期间被修改（${hashBefore} → ${hashAfter}），本次实测只对快照 ${hashBefore} 有效。`)

await browser.close()
server.close()
