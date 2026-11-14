/**
 * GA-10 / GA-11 验收公共方法：真实 Chromium + 真实组件 + 真实 style.css。
 * 只做测量，不改产品代码。
 */
import { mkdir } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'

export const REGIONS_ROOT = resolve('.trae/documents/ui-verification/regions')
export const THEMES = ['light', 'dark']
export const VIEWPORTS = [1440, 1024, 640, 575]

/** 设计稿 token（与 src/client/workspace/parts/theme/theme-tokens.ts 对齐） */
// 与 src/client/workspace/parts/theme/theme-tokens.ts 的 mist-green 实际取值一致（手抄易错，改这里前先核对源文件）。
export const TOKENS = {
  light: { nav: '#EEF2F0', panel: '#FBFCFB', surface: '#FFFFFF', line: '#DCE4DF', tint: '#E8EFEB', accent: '#496C5D', hover: '#E8EEEB', muted: '#596A61', text: '#26352F' },
  dark: { nav: '#242E28', panel: '#202823', surface: '#27312B', line: '#354239', tint: '#2C3B31', accent: '#94B6A2', hover: '#2E3A32', muted: '#A7B6AC', text: '#E0E8E2' },
}

export function hexToRgb(hex) {
  const value = hex.replace('#', '')
  return [parseInt(value.slice(0, 2), 16), parseInt(value.slice(2, 4), 16), parseInt(value.slice(4, 6), 16)]
}

/** 把 getComputedStyle 的 rgb()/rgba() 解析为三通道 */
export function rgbToChannels(css) {
  const match = String(css).match(/rgba?\(([^)]+)\)/)
  if (!match) return null
  return match[1].split(/[,\s/]+/).slice(0, 3).map(Number)
}

export function channelDelta(actual, expectedHex) {
  const a = rgbToChannels(actual)
  if (!a) return null
  const b = hexToRgb(expectedHex)
  return Math.max(...a.map((v, i) => Math.abs(v - b[i])))
}

export function fmt(value, digits = 2) {
  return typeof value === 'number' ? Number(value.toFixed(digits)) : value
}

/** 构造一条验收项 */
export function item(id, name, design, measured, options = {}) {
  const { verdict, diff, evidence, note } = options
  return { id, item: name, design, measured, diff: fmt(diff ?? null), verdict, evidence: evidence ?? null, ...(note ? { note } : {}) }
}

/** 数值偏差判定；tol 为允许偏差 */
export function judgeNumber(measured, design, tol = 0) {
  const values = Object.values(measured).filter(value => typeof value === 'number')
  const diff = values.reduce((acc, value) => Math.max(acc, Math.abs(value - design)), 0)
  return { diff, verdict: diff <= tol ? 'PASS' : 'FAIL' }
}

/** 颜色判定：最大通道差 ≤ tol 视为同色 */
export function judgeColor(measured, expectedHex, tol = 4) {
  const deltas = Object.values(measured).map(value => channelDelta(value, expectedHex)).filter(value => value != null)
  const diff = deltas.reduce((acc, value) => Math.max(acc, value), 0)
  return { diff, verdict: deltas.length > 0 && diff <= tol ? 'PASS' : 'FAIL' }
}

export async function ensureEvidenceDir(region) {
  const dir = resolve(REGIONS_ROOT, region)
  await mkdir(dir, { recursive: true })
  return dir
}

/** 截图并以 ui-verification 为根返回相对路径 */
export async function shot(page, region, name) {
  const dir = await ensureEvidenceDir(region)
  const file = resolve(dir, `${name}.png`)
  await mkdir(dirname(file), { recursive: true })
  await page.screenshot({ path: file })
  return `regions/${region}/${name}.png`
}

export async function settle(page, ms = 180) {
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
  if (ms) await page.waitForTimeout(ms)
}

export async function openFixturePage(browser, baseUrl, { width, height = 900, theme }) {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 1,
    permissions: ['clipboard-read', 'clipboard-write'],
  })
  const page = await context.newPage()
  page.setDefaultTimeout(12000)
  await page.goto(baseUrl)
  await page.waitForSelector('[aria-label="SQL 编辑器"]')
  await page.evaluate(value => window.fixture.setTheme(value), theme)
  await page.evaluate(() => document.fonts.ready)
  await settle(page, 250)
  return page
}

export async function closeFixturePage(page) {
  await page.context().close()
}

export async function runSql(page, sql) {
  const editor = page.locator('[aria-label="SQL 编辑器"]')
  await editor.click()
  await page.keyboard.press('Control+A')
  await page.keyboard.type(sql)
  await page.keyboard.press('Control+Enter')
  await page.waitForTimeout(400)
  // 窄视口（<760）编辑器与结果以「编辑 / 结果」分段切换，默认停在编辑
  const switchToResult = page.locator('button, [role="tab"]').filter({ hasText: /^结果$/ }).first()
  if (await switchToResult.count()) {
    const visible = await page.locator('.db-query-result-grid tbody tr').first().isVisible().catch(() => false)
    if (!visible) {
      await switchToResult.click()
      await page.waitForTimeout(300)
    }
  }
  await page.waitForSelector('.db-query-result-grid tbody tr', { state: 'visible' })
  await settle(page, 300)
}

export async function enableMaintenance(page) {
  await page.locator('button', { hasText: '开启维护' }).first().click()
  await page.waitForSelector('.db-query-result-grid td[data-editable="true"]')
  await settle(page, 200)
}

export function cellRows(page) {
  return page.locator('.db-query-result-grid tbody tr')
}

/** 单元格坐标：第 row 行第 col 列（col 从 0 起，含行号列） */
export function cell(page, row, col) {
  return cellRows(page).nth(row).locator('td').nth(col)
}

/** 等宽/字体读数 */
export const FONT_PROPS = ['fontSize', 'lineHeight', 'fontFamily', 'fontWeight', 'color', 'backgroundColor', 'borderTopColor', 'borderBottomColor', 'borderLeftColor']

export async function readStyle(locator, props = FONT_PROPS) {
  return locator.evaluate((node, keys) => {
    const cs = getComputedStyle(node)
    return Object.fromEntries(keys.map(key => [key, cs[key]]))
  }, props)
}

export async function readBox(locator) {
  const box = await locator.boundingBox()
  return box ? { x: fmt(box.x), y: fmt(box.y), w: fmt(box.width), h: fmt(box.height) } : null
}

export function verdictOf(dimensions) {
  const items = Object.values(dimensions).flatMap(dim => dim.items)
  const failing = items.filter(entry => entry.verdict === 'FAIL')
  return failing.length === 0 ? 'PASS' : 'FAIL'
}
