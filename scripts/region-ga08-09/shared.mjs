import { mkdir } from 'node:fs/promises'
import { basename, resolve } from 'node:path'

// 设计稿取值来源：ui-redesign-main-v2.html L10-L16（浅色）、L32-L38（深色）。
export const DESIGN = {
  light: {
    bg: '#F6F8FA', panel: '#FFFFFF', surface: '#FFFFFF', nav: '#E8EEF4', hover: '#EDF2F7',
    text: '#283546', muted: '#5F6B78', placeholder: '#7C8896',
    line: '#D7DEE7', lineStrong: '#B9C4D2', accent: '#2563EB', onAccent: '#FFFFFF', tint: '#E6EEFC', warn: '#9A4A08', warnTint: '#F7EDE1',
  },
  dark: {
    bg: '#171C24', panel: '#22272F', surface: '#272D36', nav: '#2C323B', hover: '#343B46',
    text: '#FFFFFF', muted: '#D7DEE8', placeholder: '#C4CEDB',
    line: '#414954', lineStrong: '#616B79', accent: '#6BAAFF', onAccent: '#131820', tint: '#2A3A50', warn: '#F0B75E', warnTint: '#453821',
  },
}

export const VIEWPORTS = [1440, 1024, 640]
export const THEMES = ['light', 'dark']

export function parseColor(value) {
  if (!value) return null
  const text = String(value).trim()
  const hex = text.match(/^#([0-9a-f]{6})$/i)
  if (hex) {
    const n = Number.parseInt(hex[1], 16)
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 }
  }
  const rgb = text.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i)
  if (rgb) return { r: Math.round(Number(rgb[1])), g: Math.round(Number(rgb[2])), b: Math.round(Number(rgb[3])) }
  return null
}

export function sameColor(a, b) {
  const left = parseColor(a)
  const right = parseColor(b)
  if (!left || !right) return false
  return left.r === right.r && left.g === right.g && left.b === right.b
}

export function colorDelta(a, b) {
  const left = parseColor(a)
  const right = parseColor(b)
  if (!left || !right) return null
  return Math.max(Math.abs(left.r - right.r), Math.abs(left.g - right.g), Math.abs(left.b - right.b))
}

export function round(value) {
  return Math.round(Number(value) * 100) / 100
}

export async function shot(page, localDir, relDir, name) {
  await mkdir(localDir, { recursive: true })
  await page.screenshot({ path: resolve(localDir, name), animations: 'disabled' })
  return `${relDir}/${name}`
}

export async function openResultPage(browser, { port, width, theme, cap = 'ok', height = 900 }) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 })
  const errors = []
  page.on('pageerror', error => errors.push(String(error?.message || error)))
  await page.goto(`http://127.0.0.1:${port}/?theme=${theme}&cap=${cap}`)
  await page.getByRole('button', { name: '运行', exact: true }).first().click()
  await page.locator('.db-query-result-summary').waitFor({ timeout: 20000 })
  await page.locator('.db-grid tbody tr').first().waitFor({ timeout: 20000 })
  return { page, errors }
}

/** 每项都记录设计值、各视口/主题实测与差值；任一组合失败即该项失败。 */
export function makeItem({ id, item, design, rows, evidence }) {
  const verdict = rows.some(row => row.ok === false) ? 'FAIL' : rows.every(row => row.ok === null) ? 'N/A' : 'PASS'
  return {
    id, item, design,
    measured: Object.fromEntries(rows.map(row => [row.key, row.value])),
    diff: Object.fromEntries(rows.map(row => [row.key, row.diff ?? null])),
    verdict,
    evidence,
  }
}

export function dimension(items) {
  const verdict = items.some(item => item.verdict === 'FAIL') ? 'FAIL' : items.every(item => item.verdict === 'N/A') ? 'N/A' : 'PASS'
  return { verdict, items }
}

function cellText(value) {
  if (value && typeof value === 'object') return JSON.stringify(value)
  return String(value)
}

export function renderMarkdown(report) {
  const lines = [`# ${report.region} ${report.title}`, '', `> 结论：**${report.regionVerdict}** · 视口 ${report.viewports.join(' / ')} · 主题 ${report.themes.join(' / ')}`, '']
  for (const [key, label] of [['layout', '布局'], ['color', '颜色'], ['function', '功能'], ['interaction', '交互']]) {
    const section = report.dimensions[key]
    lines.push(`## ${label} · ${section.verdict}`, '', '| ID | 项 | 设计依据 | 实测 | 差 | 结论 |', '| --- | --- | --- | --- | --- | --- |')
    for (const item of section.items) {
      const measured = Object.entries(item.measured).map(([name, value]) => `${name}: ${cellText(value)}`).join('<br>')
      const diff = Object.entries(item.diff).map(([name, value]) => `${name}: ${cellText(value)}`).join('<br>')
      lines.push(`| ${item.id} | ${item.item} | ${item.design.source} | ${measured} | ${diff} | ${item.verdict} |`)
    }
    lines.push('')
  }
  lines.push('## 证据', '', ...report.evidence.map(file => `- ${file}`), '', `入口：\`${report.entry}\``, '')
  return lines.join('\n')
}

export const EVIDENCE_ROOT = resolve('.trae/documents/ui-verification/regions')
export const evidenceDir = region => resolve(EVIDENCE_ROOT, region)
export const evidenceRel = region => `regions/${basename(region)}`
