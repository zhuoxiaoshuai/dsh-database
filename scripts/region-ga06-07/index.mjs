import { build } from 'esbuild'
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { launchBrowser } from '../lib/browser.mjs'
import { startFixtureServer } from '../lib/fixture-server.mjs'

const ROOT = resolve('.')
const OUT = resolve(ROOT, '.trae/documents/ui-verification/regions')
const BUILD = resolve(ROOT, '.tmp/region-ga06-07')
const VIEWPORTS = [1440, 1024, 640]
const THEMES = ['light', 'dark']
const HEIGHTS = { 1440: 900, 1024: 800, 640: 800 }

const REGION_META = {
  'GA-06': { title: '结果区头部：页签 / 成功 chip / 右侧动作 / 摘要', design: 'main-v2.html#L221-L232、#L258-L262、#L1238' },
  'GA-07': { title: '结果网格：表头 / 行高 / 列宽 / 选中 / 空态', design: 'main-v2.html#L233-L243、#L258-L262' },
}

const DESIGN = {
  'GA-06': {
    panel: { light: '#FFFFFF', dark: '#22272F' },
    surface: { light: '#FFFFFF', dark: '#272D36' },
    line: { light: '#D7DEE7', dark: '#414954' },
    text: { light: '#283546', dark: '#FFFFFF' },
    muted: { light: '#5F6B78', dark: '#D7DEE8' },
    accent: { light: '#2563EB', dark: '#6BAAFF' },
    ok: { light: '#1F7A45', dark: '#7BDD8A' },
    hover: { light: '#EDF2F7', dark: '#343B46' },
  },
  'GA-07': {
    panel: { light: '#FFFFFF', dark: '#22272F' },
    line: { light: '#D7DEE7', dark: '#414954' },
    lineStrong: { light: '#B9C4D2', dark: '#616B79' },
    text: { light: '#283546', dark: '#FFFFFF' },
    muted: { light: '#5F6B78', dark: '#D7DEE8' },
    placeholder: { light: '#7C8896', dark: '#C4CEDB' },
    accent: { light: '#2563EB', dark: '#6BAAFF' },
    rowSel: { light: '#EAF1FD', dark: '#2F3E56' },
    hover: { light: '#EDF2F7', dark: '#343B46' },
  },
}

const round2 = value => Math.round(value * 100) / 100
const hexRgb = hex => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)]
const rgbHex = rgba => '#' + rgba.slice(0, 3).map(value => value.toString(16).padStart(2, '0')).join('').toUpperCase()

// box-shadow 字符串转 RGBA，用于颜色比对；取第一组颜色与偏移，alpha 视为不透明
function shadowRgba(shadow) {
  if (!shadow || shadow === 'none') return null
  const numbers = (shadow.match(/-?\d+(?:\.\d+)?/g) || []).map(Number)
  return numbers.length >= 3 ? [numbers[0], numbers[1], numbers[2], 255] : null
}

function colorDelta(rgba, hex, alpha = 255) {
  if (!rgba || rgba.length < 4) return Number.POSITIVE_INFINITY
  const target = hexRgb(hex)
  return Math.max(...[0, 1, 2].map(index => Math.abs(rgba[index] - target[index])), Math.abs(rgba[3] - alpha))
}

function numericItem(id, item, designValue, source, values, tol, evidence, note) {
  const measured = {}
  let fail = false
  let maxDiff = 0
  for (const [key, value] of Object.entries(values)) {
    if (!Number.isFinite(value)) { fail = true; measured[key] = null; continue }
    measured[key] = round2(value)
    const diff = Math.abs(value - designValue)
    maxDiff = Math.max(maxDiff, diff)
    if (diff > tol) fail = true
  }
  return { id, item, design: { value: designValue, source }, measured, diff: round2(maxDiff), verdict: fail ? 'FAIL' : 'PASS', evidence, ...(note ? { note } : {}) }
}

function stateItem(id, item, designValue, source, measured, pass, evidence, note) {
  return { id, item, design: { value: designValue, source }, measured, diff: null, verdict: pass ? 'PASS' : 'FAIL', evidence, ...(note ? { note } : {}) }
}

function naItem(id, item, source, measured, evidence, note) {
  return { id, item, design: { value: null, source }, measured, diff: null, verdict: 'N/A', evidence, ...(note ? { note } : {}) }
}

function colorItem(id, item, expected, source, samples, tolerance, evidence, note) {
  const measured = {}
  let fail = false
  let maxDelta = 0
  for (const [key, rgba] of Object.entries(samples)) {
    const theme = key.split(':')[1]
    const hex = expected[theme]
    if (!rgba || !hex) { fail = true; measured[key] = null; continue }
    const delta = colorDelta(rgba, hex)
    maxDelta = Math.max(maxDelta, delta)
    if (delta > tolerance) fail = true
    measured[key] = { hex: rgbHex(rgba), alpha: rgba[3] }
  }
  return { id, item, design: { value: expected, source }, measured, diff: maxDelta, verdict: fail ? 'FAIL' : 'PASS', evidence, ...(note ? { note } : {}) }
}

function dim(items) {
  const fails = items.filter(item => item.verdict === 'FAIL')
  const passes = items.filter(item => item.verdict === 'PASS')
  return { verdict: fails.length ? 'FAIL' : passes.length ? 'PASS' : 'N/A', items, failCount: fails.length, passCount: passes.length, naCount: items.filter(item => item.verdict === 'N/A').length }
}

async function buildFixture() {
  await rm(BUILD, { recursive: true, force: true })
  await mkdir(BUILD, { recursive: true })
  await build({
    entryPoints: [resolve(ROOT, 'scripts/region-ga06-07/fixture.tsx')],
    bundle: true, format: 'esm', outdir: BUILD, entryNames: 'fixture', assetNames: 'fixture', logLevel: 'silent',
  })
  await writeFile(join(BUILD, 'index.html'), `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css">
<style>html,body,#app{height:100%;margin:0}#app>.db-workbench{height:100%;min-height:0;display:flex;overflow:hidden}</style>
</head><body><div id="app"></div><script type="module" src="/fixture.js"></script></body></html>`)
}

async function settle(page, expectedRows) {
  await page.evaluate(() => document.fonts.ready)
  if (expectedRows !== undefined) {
    await page.waitForFunction(count => document.querySelectorAll('tbody tr').length === count, expectedRows, { timeout: 20000 }).catch(() => {})
  }
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
}

async function openScenario(page, scenario, theme) {
  await page.goto(`http://127.0.0.1:${page.__port}/?scenario=${scenario}&theme=${theme}`)
  await page.waitForSelector('.db-query-result-head', { timeout: 20000 })
  await page.waitForFunction(() => typeof window.__setTheme === 'function')
  const expected = scenario === 'large' ? 5000 : scenario === 'empty' ? 0 : 12
  await settle(page, expected)
  if (scenario === 'empty') await page.waitForSelector('.db-grid-empty')
}

async function setTheme(page, theme) {
  await page.evaluate(value => window.__setTheme(value === 'dark'), theme)
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
}

async function samplePixel(page, x, y) {
  const buffer = await page.screenshot()
  return page.evaluate(async ({ data, px, py }) => {
    const image = new Image()
    image.src = 'data:image/png;base64,' + data
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = image.width
    canvas.height = image.height
    const context = canvas.getContext('2d')
    context.drawImage(image, 0, 0)
    return Array.from(context.getImageData(Math.round(px), Math.round(py), 1, 1).data)
  }, { data: buffer.toString('base64'), px: x, py: y })
}

function readHeaderInPage() {
  const rgba = window.__rgba
  const box = element => {
    const rect = element.getBoundingClientRect()
    return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, right: rect.right, bottom: rect.bottom }
  }
  const head = document.querySelector('.db-query-result-head')
  const headStyle = getComputedStyle(head)
  const tabs = [...document.querySelectorAll('.db-query-result-tabs > button')]
  const active = tabs.find(tab => tab.getAttribute('aria-selected') === 'true')
  const chip = document.querySelector('.db-query-result-status')
  const chipStyle = chip ? getComputedStyle(chip) : null
  const headButtons = [...head.querySelectorAll('button')].filter(button => !button.closest('.db-query-result-tabs'))
  const foot = document.querySelector('.db-query-result-foot')
  const footButtons = foot ? [...foot.querySelectorAll('button')] : []
  return {
    head: {
      box: box(head),
      height: head.getBoundingClientRect().height,
      paddingLeft: parseFloat(headStyle.paddingLeft),
      gap: Number.isFinite(parseFloat(headStyle.gap)) ? parseFloat(headStyle.gap) : 0,
      background: rgba(headStyle.backgroundColor),
      borderBottomWidth: parseFloat(headStyle.borderBottomWidth),
      borderBottomColor: rgba(headStyle.borderBottomColor),
    },
    tabs: tabs.map(tab => {
      const style = getComputedStyle(tab)
      const after = getComputedStyle(tab, '::after')
      return {
        label: tab.textContent.trim(),
        selected: tab.getAttribute('aria-selected') === 'true',
        box: box(tab),
        fontSize: parseFloat(style.fontSize),
        fontWeight: Number(style.fontWeight),
        color: rgba(style.color),
        background: rgba(style.backgroundColor),
        paddingLeft: parseFloat(style.paddingLeft),
        paddingRight: parseFloat(style.paddingRight),
        after: {
          content: after.content,
          height: parseFloat(after.height),
          bottom: parseFloat(after.bottom),
          width: parseFloat(after.width),
          color: rgba(after.backgroundColor),
        },
      }
    }),
    tabsGap: (() => {
      const element = document.querySelector('.db-query-result-tabs')
      if (!element) return null
      const style = getComputedStyle(element)
      return { gap: Number.isFinite(parseFloat(style.gap)) ? parseFloat(style.gap) : 0, height: element.getBoundingClientRect().height }
    })(),
    chip: chip ? {
      box: box(chip),
      fontSize: parseFloat(chipStyle.fontSize),
      color: rgba(chipStyle.color),
      paddingLeft: parseFloat(chipStyle.paddingLeft),
      paddingRight: parseFloat(chipStyle.paddingRight),
      gap: Number.isFinite(parseFloat(chipStyle.gap)) ? parseFloat(chipStyle.gap) : 0,
      text: chip.textContent.trim(),
    } : null,
    headButtons: headButtons.map(button => ({ label: button.getAttribute('aria-label') || button.textContent.trim(), box: box(button) })),
    footButtons: footButtons.map(button => ({ label: button.getAttribute('aria-label') || button.textContent.trim(), box: box(button) })),
    footBox: foot ? box(foot) : null,
    frameVisible: !!document.querySelector('.db-query-result-body'),
  }
}

function readGridInPage() {
  const rgba = window.__rgba
  const box = element => {
    const rect = element.getBoundingClientRect()
    return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, right: rect.right, bottom: rect.bottom }
  }
  const scroll = document.querySelector('.db-grid-scroll')
  const table = document.querySelector('table.db-grid')
  const headRow = table.querySelector('thead tr')
  const ths = [...table.querySelectorAll('thead th')]
  const firstRow = table.querySelector('tbody tr')
  const tds = firstRow ? [...firstRow.querySelectorAll('td')] : []
  const cell = (selector) => {
    const td = table.querySelector(selector)
    if (!td) return null
    const textNode = td.querySelector('.db-cell-text')
    const style = getComputedStyle(td)
    return {
      box: box(td),
      text: textNode ? textNode.textContent : td.textContent,
      title: td.getAttribute('title'),
      textLength: textNode ? textNode.textContent.length : 0,
      textEndsEllipsis: !!textNode && textNode.textContent.endsWith('…'),
      scrollWidth: td.scrollWidth,
      clientWidth: td.clientWidth,
      textScrollWidth: textNode ? textNode.scrollWidth : 0,
      textClientWidth: textNode ? textNode.clientWidth : 0,
      whiteSpace: style.whiteSpace,
      textOverflow: style.textOverflow,
      overflow: style.overflow,
    }
  }
  const rownum = table.querySelector('.db-row-number')
  return {
    scroll: { box: box(scroll), scrollWidth: scroll.scrollWidth, scrollHeight: scroll.scrollHeight },
    table: { width: table.getBoundingClientRect().width, height: table.getBoundingClientRect().height, boxShadow: getComputedStyle(table).boxShadow, styleWidth: table.style.width },
    headRowHeight: headRow.getBoundingClientRect().height,
    ths: ths.map(th => {
      const style = getComputedStyle(th)
      const index = th.dataset.col
      return {
        col: index === undefined ? null : Number(index),
        text: th.textContent.trim(),
        box: box(th),
        background: rgba(style.backgroundColor),
        color: rgba(style.color),
        fontWeight: Number(style.fontWeight),
        fontSize: parseFloat(style.fontSize),
        letterSpacing: style.letterSpacing,
        textAlign: style.textAlign,
        borderBottomWidth: parseFloat(style.borderBottomWidth),
        borderBottomColor: rgba(style.borderBottomColor),
        borderRightWidth: parseFloat(style.borderRightWidth),
        borderRightColor: rgba(style.borderRightColor),
        whiteSpace: style.whiteSpace,
        overflow: style.overflow,
        textOverflow: style.textOverflow,
      }
    }),
    tds: tds.map(td => {
      const style = getComputedStyle(td)
      const index = td.dataset.col
      return {
        col: index === undefined ? null : Number(index),
        box: box(td),
        paddingLeft: parseFloat(style.paddingLeft),
        paddingRight: parseFloat(style.paddingRight),
        color: rgba(style.color),
        textAlign: style.textAlign,
        fontVariantNumeric: style.fontVariantNumeric,
        borderBottomWidth: parseFloat(style.borderBottomWidth),
        borderBottomColor: rgba(style.borderBottomColor),
        borderRightWidth: parseFloat(style.borderRightWidth),
        borderRightColor: rgba(style.borderRightColor),
      }
    }),
    rowNumber: rownum ? {
      box: box(rownum),
      width: rownum.getBoundingClientRect().width,
      color: rgba(getComputedStyle(rownum).color),
      textAlign: getComputedStyle(rownum).textAlign,
      borderRightWidth: parseFloat(getComputedStyle(rownum).borderRightWidth),
      borderRightColor: rgba(getComputedStyle(rownum).borderRightColor),
    } : null,
    longCell: cell('td[data-row="0"][data-col="5"]'),
    firstCell: cell('td[data-row="0"][data-col="1"]'),
    containerWidth: scroll.getBoundingClientRect().width,
    columnWidths: ths.filter(th => th.dataset.col !== undefined).map(th => Number(th.getBoundingClientRect().width)),
  }
}

async function readHeader(page) { return page.evaluate(readHeaderInPage) }
async function readGrid(page) { return page.evaluate(readGridInPage) }

async function readSelectedState(page) {
  return page.evaluate(() => {
    const rgba = window.__rgba
    const row = document.querySelector('tbody tr.is-active')
    if (!row) return null
    const td = row.querySelector('td[data-col="0"]')
    const rownum = row.querySelector('.db-row-number')
    return {
      rowClass: row.className,
      cellBackground: rgba(getComputedStyle(td).backgroundColor),
      rownumShadow: getComputedStyle(rownum).boxShadow,
      rownumColor: rgba(getComputedStyle(rownum).color),
      cellBox: (() => { const r = td.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height } })(),
    }
  })
}

async function readGrip(page, col) {
  return page.evaluate(index => {
    const rgba = window.__rgba
    const th = document.querySelector(`th[data-col="${index}"]`)
    const grip = th.querySelector('.db-object-column-resizer')
    const style = getComputedStyle(grip)
    const after = getComputedStyle(grip, '::after')
    const thRect = th.getBoundingClientRect()
    const rect = grip.getBoundingClientRect()
    return {
      className: grip.className,
      box: { x: rect.x, y: rect.y, width: rect.width, height: rect.height, right: rect.right },
      thRight: thRect.right,
      thWidth: thRect.width,
      background: rgba(style.backgroundColor),
      cursor: style.cursor,
      after: {
        width: parseFloat(after.width),
        right: parseFloat(after.right),
        top: parseFloat(after.top),
        bottom: parseFloat(after.bottom),
        color: rgba(after.backgroundColor),
        height: parseFloat(after.height),
      },
    }
  }, col)
}

async function readColumnWidths(page) {
  return page.evaluate(() => {
    const table = document.querySelector('table.db-grid')
    return {
      tableWidth: table.getBoundingClientRect().width,
      widths: [...table.querySelectorAll('thead th[data-col]')].map(th => ({ col: Number(th.dataset.col), width: Math.round(th.getBoundingClientRect().width) })),
    }
  })
}

async function runHeaderInteractions(page) {
  const result = { errors: [] }
  const tabs = page.locator('.db-query-result-tabs > button')
  const bodyText = async () => (await page.locator('.db-query-result-body').innerText()).trim()
  try {
    await tabs.filter({ hasText: '消息' }).click()
    await settle(page)
    result.messageText = (await bodyText()).slice(0, 120)
    await tabs.filter({ hasText: '摘要' }).click()
    await settle(page)
    result.summaryText = (await bodyText()).replace(/\s+/g, ' ').slice(0, 200)
    result.summaryValues = await page.evaluate(() => [...document.querySelectorAll('.db-result-summary-pane dd')].map(node => node.textContent.trim()))
    await page.screenshot({ path: join(OUT, 'GA-06', `${page.__width}-light-summary.png`), clip: await page.locator('.db-query-result-frame').boundingBox() })
    result.underlineAfterSummary = await page.evaluate(() => {
      const active = document.querySelector('.db-query-result-tabs > button[aria-selected="true"]')
      const after = getComputedStyle(active, '::after')
      const rect = active.getBoundingClientRect()
      const head = document.querySelector('.db-query-result-head').getBoundingClientRect()
      return { label: active.textContent.trim(), height: parseFloat(after.height), color: window.__rgba(after.backgroundColor), tabBottom: rect.bottom, headContentBottom: head.bottom - 1 }
    })
    await tabs.filter({ hasText: '结果' }).click()
    await settle(page)
    result.gridBack = await page.locator('table.db-grid').count()
  } catch (error) {
    result.errors.push('tabs: ' + error.message)
  }
  try {
    await page.getByRole('tab', { name: '结果', exact: true }).focus()
    await page.keyboard.press('Tab')
    // 因页签顺序裁决（消息→摘要→结果）同步口径：末项「结果」按 Tab 应离开 tablist，落到结果区第一个可聚焦元素。
    result.keyboardFocus = await page.evaluate(() => {
      const active = document.activeElement
      const style = getComputedStyle(active)
      return {
        label: active?.getAttribute('aria-label') || active?.textContent?.trim(),
        inTabs: !!active?.closest('.db-query-result-tabs'),
        inResult: !!active?.closest('.db-query-result-frame'),
        outlineWidth: parseFloat(style.outlineWidth),
        outlineStyle: style.outlineStyle,
        outlineColor: window.__rgba(style.outlineColor),
      }
    })
    // 同一口径的镜像：Shift+Tab 从结果区回到 tablist 的末项页签。
    await page.keyboard.press('Shift+Tab')
    result.keyboardBack = await page.evaluate(() => {
      const active = document.activeElement
      return { label: active?.textContent?.trim(), inTabs: !!active?.closest('.db-query-result-tabs') }
    })
    await page.getByRole('tab', { name: '消息', exact: true }).focus()
    await page.keyboard.press('Enter')
    await settle(page)
    result.keyboardSelected = await page.evaluate(() => document.querySelector('.db-query-result-tabs > button[aria-selected="true"]')?.textContent.trim())
    await tabs.filter({ hasText: '结果' }).click()
    await settle(page)
  } catch (error) {
    result.errors.push('keyboard: ' + error.message)
  }
  try {
    const hoverTarget = page.getByRole('tab', { name: '消息', exact: true })
    await hoverTarget.hover()
    await page.waitForTimeout(160)
    result.tabHover = await page.evaluate(() => {
      const tab = [...document.querySelectorAll('.db-query-result-tabs > button')].find(node => node.textContent.trim() === '消息')
      const style = getComputedStyle(tab)
      const rect = tab.getBoundingClientRect()
      return { background: window.__rgba(style.backgroundColor), color: window.__rgba(style.color), box: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } }
    })
    const box = result.tabHover.box
    result.tabHover.pixel = await samplePixel(page, box.x + 3, box.y + box.height / 2)
    await page.mouse.move(5, 5)
  } catch (error) {
    result.errors.push('hover: ' + error.message)
  }
  try {
    await page.locator('td[data-row="0"][data-col="1"]').click()
    await page.locator('.db-grid-scroll').press('Control+c')
    result.copied = await page.evaluate(() => navigator.clipboard.readText())
  } catch (error) {
    result.errors.push('copy: ' + error.message)
  }
  try {
    const [csvDownload] = await Promise.all([
      page.waitForEvent('download', { timeout: 15000 }),
      page.getByRole('button', { name: 'CSV', exact: true }).click(),
    ])
    result.csv = { filename: csvDownload.suggestedFilename(), content: await readFile(await csvDownload.path(), 'utf8') }
  } catch (error) {
    result.errors.push('csv: ' + error.message)
  }
  try {
    const [jsonDownload] = await Promise.all([
      page.waitForEvent('download', { timeout: 15000 }),
      page.getByRole('button', { name: 'JSON', exact: true }).click(),
    ])
    result.json = { filename: jsonDownload.suggestedFilename(), content: await readFile(await jsonDownload.path(), 'utf8') }
  } catch (error) {
    result.errors.push('json: ' + error.message)
  }
  try {
    result.frameBefore = await page.locator('.db-query-result-frame').boundingBox()
    await page.getByRole('button', { name: '收起结果', exact: true }).click()
    await settle(page)
    result.frameCollapsed = await page.locator('.db-query-result-frame').count() === 0 ? null : await page.locator('.db-query-result-frame').boundingBox()
    result.editorCollapsed = await page.locator('.cm-editor').first().boundingBox()
    await page.getByRole('button', { name: '展开结果', exact: true }).click()
    await settle(page)
    result.frameRestored = await page.locator('.db-query-result-frame').boundingBox()
  } catch (error) {
    result.errors.push('collapse: ' + error.message)
  }
  return result
}

async function runGridInteractions(page) {
  const result = { errors: [] }
  try {
    await page.getByRole('button', { name: '选中第 3 行', exact: true }).click()
    await settle(page)
    result.selected = await readSelectedState(page)
    if (result.selected) {
      const cell = result.selected.cellBox
      result.selected.pixel = await samplePixel(page, cell.x + cell.width - 8, cell.y + cell.height / 2)
    }
    const hoverRow = page.locator('tbody tr').nth(4)
    await hoverRow.hover()
    await page.waitForTimeout(160)
    const hoverCell = await hoverRow.locator('td[data-col="1"]').boundingBox()
    result.hoverPixel = await samplePixel(page, hoverCell.x + 3, hoverCell.y + hoverCell.height / 2)
    result.hoverCell = await page.evaluate(() => {
      const row = document.querySelectorAll('tbody tr')[4]
      const td = row.querySelector('td[data-col="1"]')
      return { background: window.__rgba(getComputedStyle(td).backgroundColor), rowBackground: window.__rgba(getComputedStyle(row).backgroundColor) }
    })
    await page.mouse.move(5, 5)
  } catch (error) {
    result.errors.push('select: ' + error.message)
  }
  try {
    const grip = page.locator('th[data-col="1"] .db-object-column-resizer')
    result.gripBase = await readGrip(page, 1)
    await grip.hover()
    await page.waitForTimeout(160)
    result.gripHover = await readGrip(page, 1)
    const base = result.gripBase.box
    await page.mouse.move(base.x + base.width / 2, base.y + base.height / 2)
    await page.mouse.down()
    await page.mouse.move(base.x + base.width / 2 + 40, base.y + base.height / 2, { steps: 12 })
    await page.waitForTimeout(220)
    result.gripDragging = await readGrip(page, 1)
    result.widthsDuring = await readColumnWidths(page)
    const gridBox = await page.locator('.db-grid-scroll').boundingBox()
    await page.screenshot({ path: join(OUT, 'GA-07', `${page.__width}-light-dragging.png`), clip: gridBox })
    await page.mouse.up()
    await settle(page)
    result.widthsAfter = await readColumnWidths(page)
    await grip.dblclick()
    await settle(page)
    result.widthsReset = await readColumnWidths(page)
  } catch (error) {
    result.errors.push('drag: ' + error.message)
  }
  try {
    result.rowCount = await page.locator('tbody tr').count()
    result.gridBox = await page.locator('.db-grid-scroll').boundingBox()
  } catch (error) {
    result.errors.push('count: ' + error.message)
  }
  return result
}

async function readEmpty(page) {
  return page.evaluate(() => {
    const rgba = window.__rgba
    const scroll = document.querySelector('.db-grid-scroll')
    const empty = document.querySelector('.db-grid-empty')
    const button = document.querySelector('.db-grid-empty-retry')
    const scrollRect = scroll.getBoundingClientRect()
    const emptyRect = empty.getBoundingClientRect()
    const buttonStyle = button ? getComputedStyle(button) : null
    const headHeight = 27
    const bodyCenter = scrollRect.top + headHeight + (scrollRect.height - headHeight) / 2
    return {
      offset: Math.round((emptyRect.top + emptyRect.height / 2 - bodyCenter) * 100) / 100,
      emptyHeight: emptyRect.height,
      scrollHeight: scrollRect.height,
      button: button ? {
        exists: true,
        height: button.getBoundingClientRect().height,
        width: button.getBoundingClientRect().width,
        fontSize: parseFloat(buttonStyle.fontSize),
        borderWidth: parseFloat(buttonStyle.borderWidth),
        borderColor: rgba(buttonStyle.borderColor),
        background: rgba(buttonStyle.backgroundColor),
        color: rgba(buttonStyle.color),
        text: button.textContent.trim(),
      } : { exists: false },
    }
  })
}

async function readLargeScroll(page) {
  return page.evaluate(async () => {
    const scroll = document.querySelector('.db-grid-scroll')
    const rows = document.querySelectorAll('tbody tr').length
    const start = performance.now()
    scroll.scrollTop = scroll.scrollHeight
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
    const bottomMs = performance.now() - start
    const top = scroll.scrollTop
    const max = scroll.scrollHeight - scroll.clientHeight
    const back = performance.now()
    scroll.scrollTop = 0
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
    const topMs = performance.now() - back
    return { rows, bottomMs: Math.round(bottomMs * 100) / 100, topMs: Math.round(topMs * 100) / 100, reached: top, max, totalHeight: scroll.scrollHeight }
  })
}

function buildGa06(collected) {
  const widths = VIEWPORTS
  const headerAt = (width, theme) => collected.header[`${width}:${theme}`]
  const light = width => headerAt(width, 'light')
  const tabsOf = width => light(width).tabs
  const layout = [
    numericItem('GA-06-L01', '结果头高度', 25, 'main-v2.html#L223 + #L24（--h-rsub:25）', Object.fromEntries(widths.map(width => [width, light(width).head.height])), 1, 'regions/GA-06/1440-light-head.png'),
    numericItem('GA-06-L02', '页签高度', 24, 'main-v2.html#L223（25 高 - 1px 底线）', Object.fromEntries(widths.map(width => [width, tabsOf(width)[0]?.box.height])), 1, 'regions/GA-06/1440-light-head.png'),
    stateItem('GA-06-L03', '页签左右内边距', '10 / 10', 'main-v2.html#L225（padding:0 10px）', Object.fromEntries(widths.map(width => [width, tabsOf(width).map(tab => `${tab.paddingLeft} / ${tab.paddingRight}`).join(' , ')])), widths.every(width => tabsOf(width).every(tab => tab.paddingLeft === 10 && tab.paddingRight === 10)), 'regions/GA-06/1440-light-head.png'),
    numericItem('GA-06-L04', '页签间距', 0, 'main-v2.html#L224（.rtabs 无 gap）', Object.fromEntries(widths.map(width => [width, light(width).tabsGap?.gap])), 0, 'regions/GA-06/1440-light-head.png'),
    numericItem('GA-06-L05', '页签字号', 12, 'main-v2.html#L225（font-size:12px）', Object.fromEntries(widths.map(width => [width, tabsOf(width)[0]?.fontSize])), 0.01, 'regions/GA-06/1440-light-head.png'),
    numericItem('GA-06-L06', '激活页签字重', 600, 'main-v2.html#L227（font-weight:600）', Object.fromEntries(widths.map(width => [width, tabsOf(width).find(tab => tab.selected)?.fontWeight])), 0, 'regions/GA-06/1440-light-head.png'),
    stateItem('GA-06-L07', '激活下划线 2px 贴底', 'height 2 / bottom 0', 'main-v2.html#L228（height:2px;bottom:0）', Object.fromEntries(widths.map(width => { const active = tabsOf(width).find(tab => tab.selected); return [width, { height: active?.after.height, bottom: active?.after.bottom }] })), widths.every(width => { const active = tabsOf(width).find(tab => tab.selected); return active?.after.height === 2 && active?.after.bottom === 0 }), 'regions/GA-06/1440-light-head.png'),
    numericItem('GA-06-L08', '结果头左内边距', 0, 'main-v2.html#L223（.res-head 无 padding）', Object.fromEntries(widths.map(width => [width, light(width).head.paddingLeft])), 0.5, 'regions/GA-06/1440-light-head.png', '实现额外加了 10px，使第一个页签文字相对设计右移 10px。'),
    stateItem('GA-06-L09', '成功 chip 规格', '12px / padding 6 / gap 4', 'main-v2.html#L232', Object.fromEntries(widths.map(width => { const chip = light(width).chip; return [width, chip ? { fontSize: chip.fontSize, padding: `${chip.paddingLeft}/${chip.paddingRight}`, gap: chip.gap } : null] })), widths.every(width => { const chip = light(width).chip; return chip && chip.fontSize === 12 && chip.paddingLeft === 6 && chip.paddingRight === 6 && chip.gap === 4 }), 'regions/GA-06/1440-light-head.png'),
    numericItem('GA-06-L10', 'chip 与末页签间距', 0, 'main-v2.html#L223 + #L232（.res-head 无 gap）', Object.fromEntries(widths.map(width => { const data = light(width); const last = data.tabs[data.tabs.length - 1]; return [width, data.chip.box.x - (last.box.x + last.box.width)] })), 0.5, 'regions/GA-06/1440-light-head.png', '实现头部 gap:4px，使 chip 相对设计右移 4px。'),
    // 定序裁决（2026-11-15 修订）：动作组按设计 main-v2#L873-880 不含删除项，删除入口只在结果页签的 × 上。
    // 主项沿用设计 spec-v2#L511「收起结果 / 复制 / 导出 CSV / 导出 JSON」顺序；按 aria-label 序列精确比对，不做集合比对。
    // 窄档 CSV/JSON 可收进「更多导出」（D3），故白名单允许该菜单项出现，但数量必须等于白名单命中数、且显式排除「删除」。
    stateItem('GA-06-L11', '右侧动作序列精确匹配 4 个 23×23 图标（不含删除）', '收起结果 → 复制 → CSV → JSON（按 aria-label 精确判序）；并显式断言不含「删除结果」', 'spec-v2#L511（收起结果/复制/CSV/JSON 顺序）+ main-v2#L873-880（动作组不含删除项）', Object.fromEntries(widths.map(width => [width, { headActions: light(width).headButtons.map(button => button.label), footActions: light(width).footButtons.map(button => button.label), sizes: light(width).headButtons.map(button => `${Math.round(button.box.width)}x${Math.round(button.box.height)}`), footBox: light(width).footBox }])), widths.every(width => { const buttons = light(width).headButtons; const main = ['收起', '复制', 'CSV', 'JSON']; const optional = ['更多导出']; const allowed = [...main, ...optional]; const norm = label => String(label || '').replace(/结果$/, ''); const labels = buttons.map(button => norm(button.label)); const hits = allowed.filter(label => labels.includes(label)); return labels.length === hits.length && main.every((label, index) => labels[index] === label) && !labels.includes('删除') && buttons.every(button => !!button.label && Math.round(button.box.width) === 23 && Math.round(button.box.height) === 23) }), 'regions/GA-06/1440-light-head.png', '判序依据：主项取设计 spec-v2#L511 顺序；数量不硬编码，按白名单命中数比对；「删除结果」不在白名单内并单独断言不存在。集合比对会漏掉动作串位，已驳回。'),
    stateItem('GA-06-L12', '页签顺序', '消息 → 摘要 → 结果', 'main-v2.html#L782-L784', Object.fromEntries(widths.map(width => [width, tabsOf(width).map(tab => tab.label).join(' → ')])), widths.every(width => tabsOf(width).map(tab => tab.label).join('|') === '消息|摘要|结果'), 'regions/GA-06/1440-light-head.png', '设计稿标记顺序为消息→摘要→结果；任务口径仅列出三个页签未强调顺序，按设计稿判红，留 Leader 裁决。'),
    stateItem('GA-06-L13', '摘要页签存在', '存在（新增需求）', 'main-v2.html#L783 + #L1238', Object.fromEntries(widths.map(width => [width, tabsOf(width).some(tab => tab.label === '摘要')])), widths.every(width => tabsOf(width).some(tab => tab.label === '摘要')), 'regions/GA-06/1440-light-head.png'),
  ]

  const color = [
    colorItem('GA-06-C01', '结果头底色', DESIGN['GA-06'].panel, 'main-v2.html#L223（background:var(--db-panel)）', Object.fromEntries(widths.flatMap(width => THEMES.map(theme => [`${width}:${theme}`, headerAt(width, theme).head.background]))), 2, 'regions/GA-06/1440-light-head.png'),
    colorItem('GA-06-C02', '结果头下边线', DESIGN['GA-06'].line, 'main-v2.html#L223（border-bottom:1px solid var(--db-line)）', Object.fromEntries(widths.flatMap(width => THEMES.map(theme => [`${width}:${theme}`, headerAt(width, theme).head.borderBottomColor]))), 2, 'regions/GA-06/1440-light-head.png'),
    colorItem('GA-06-C03', '未激活页签文字色', DESIGN['GA-06'].muted, 'main-v2.html#L225（color:var(--db-muted)）', Object.fromEntries(widths.flatMap(width => THEMES.map(theme => { const tab = headerAt(width, theme).tabs.find(item => !item.selected); return [`${width}:${theme}`, tab?.color] }))), 2, 'regions/GA-06/1440-light-head.png'),
    colorItem('GA-06-C04', '激活页签文字色', DESIGN['GA-06'].text, 'main-v2.html#L227（.rtab.active color:var(--db-text)）', Object.fromEntries(widths.flatMap(width => THEMES.map(theme => [`${width}:${theme}`, headerAt(width, theme).tabs.find(item => item.selected)?.color]))), 2, 'regions/GA-06/1440-light-head.png'),
    colorItem('GA-06-C05', '激活下划线颜色', DESIGN['GA-06'].accent, 'main-v2.html#L228（background:var(--db-accent)）', Object.fromEntries(widths.flatMap(width => THEMES.map(theme => [`${width}:${theme}`, headerAt(width, theme).tabs.find(item => item.selected)?.after.color]))), 2, 'regions/GA-06/1440-light-head.png'),
    colorItem('GA-06-C06', '成功 chip 文字色', DESIGN['GA-06'].ok, 'main-v2.html#L232（color:var(--db-ok)）', Object.fromEntries(widths.flatMap(width => THEMES.map(theme => [`${width}:${theme}`, headerAt(width, theme).chip?.color]))), 2, 'regions/GA-06/1440-light-head.png'),
    colorItem('GA-06-C07', '页签 hover 底色', DESIGN['GA-06'].hover, 'main-v2.html#L226（.rtab:hover background:var(--db-hover)）', Object.fromEntries(widths.map(width => [`${width}:light`, collected.interactions[width]?.tabHover?.pixel])), 2, 'regions/GA-06/1440-light-head.png', '实现无 hover 规则，悬停底色保持透明。'),
    colorItem('GA-06-C08', '激活页签底色', DESIGN['GA-06'].surface, 'main-v2.html#L227（background:var(--db-surface)）', Object.fromEntries(widths.flatMap(width => THEMES.map(theme => {
      const data = headerAt(width, theme)
      const tab = data.tabs.find(item => item.selected)
      // 透明按钮底叠在结果头底面上，按最终可见色判定
      return [`${width}:${theme}`, tab && tab.background[3] === 0 ? data.head.background : tab?.background]
    }))), 2, 'regions/GA-06/1440-light-head.png', '实现为透明，叠在结果头底面上。'),
  ]

  const functionItems = [
    stateItem('GA-06-F01', '复制写入系统剪贴板', 'Ctrl+C 复制选中单元格', 'main-v2.html#L789（复制结果入口）+ 任务口径', Object.fromEntries(widths.map(width => [width, collected.interactions[width]?.copied ?? null])), widths.every(width => collected.interactions[width]?.copied === 'ORD-20261112-8801'), 'regions/GA-06/1440-light-head.png', '剪贴板内容来自真实 navigator.clipboard.readText()。'),
    stateItem('GA-06-F02', 'CSV 真实下载', 'query-loaded-12.csv，表头 + 12 行', 'main-v2.html#L790（导出 CSV）+ 任务口径', Object.fromEntries(widths.map(width => { const csv = collected.interactions[width]?.csv; return [width, csv ? { filename: csv.filename, lines: csv.content.split(/\r?\n/).filter(Boolean).length, header: csv.content.split(/\r?\n/)[0] } : null] })), widths.every(width => { const csv = collected.interactions[width]?.csv; if (!csv) return false; const rows = csv.content.replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean); return csv.filename === 'query-loaded-12.csv' && rows.length === 13 && rows[0] === '"id","order_no","customer_name","amount","status","remark"' }), 'regions/GA-06/1440-light-head.png', '导出为 RFC4180 引号包裹并带 UTF-8 BOM，按 12 行数据校验。'),
    stateItem('GA-06-F03', 'JSON 真实下载', 'query-loaded-12.json，可解析 12 行', 'main-v2.html#L791（导出 JSON）+ 任务口径', Object.fromEntries(widths.map(width => { const json = collected.interactions[width]?.json; if (!json) return [width, null]; try { const parsed = JSON.parse(json.content); return [width, { filename: json.filename, rows: parsed.rows?.length, columns: parsed.columns?.length }] } catch (error) { return [width, { filename: json.filename, error: error.message }] } })), widths.every(width => { const json = collected.interactions[width]?.json; if (!json) return false; try { const parsed = JSON.parse(json.content); return json.filename === 'query-loaded-12.json' && Array.isArray(parsed.rows) && parsed.rows.length === 12 && parsed.columns?.length === 6 } catch { return false } }), 'regions/GA-06/1440-light-head.png', '导出结构为 { truncated, columns, rows }。'),
    stateItem('GA-06-F04', '摘要页签取数来源', '12 行 / 37 ms / 3 影响行', 'main-v2.html#L1238（页签形态新增）+ 任务口径：只用本次执行已有数据', Object.fromEntries(widths.map(width => [width, collected.interactions[width]?.summaryValues])), widths.every(width => JSON.stringify(collected.interactions[width]?.summaryValues) === JSON.stringify(['12', '37 ms', '3'])), 'regions/GA-06/1440-light-head.png'),
    stateItem('GA-06-F05', '收起结果区真折叠', '折叠后结果区不可见，展开后高度还原', 'main-v2.html#L788（收起结果区）+ 任务口径', Object.fromEntries(widths.map(width => { const data = collected.interactions[width]; return [width, data ? { before: data.frameBefore ? Math.round(data.frameBefore.height) : null, collapsed: data.frameCollapsed ? Math.round(data.frameCollapsed.height) : 0, restored: data.frameRestored ? Math.round(data.frameRestored.height) : null, editorAfterCollapse: data.editorCollapsed ? Math.round(data.editorCollapsed.height) : null } : null] })), widths.every(width => { const data = collected.interactions[width]; return data && data.frameBefore && (data.frameCollapsed === null || data.frameCollapsed.height < 2) && data.frameRestored && Math.abs(data.frameRestored.height - data.frameBefore.height) <= 2 }), 'regions/GA-06/1440-light-head.png', '收起入口在分隔条（aria-label=收起结果），不在结果头。'),
  ]

  const interaction = [
    stateItem('GA-06-I01', '页签点击切换内容', '消息页显示执行消息、摘要页显示本次执行统计、结果页显示网格', 'main-v2.html#L782-L784', Object.fromEntries(widths.map(width => { const data = collected.interactions[width]; return [width, { message: data?.messageText?.includes('Fixture message'), summary: data?.summaryText?.includes('返回行数'), gridBack: data?.gridBack }] })), widths.every(width => { const data = collected.interactions[width]; return data?.messageText?.includes('Fixture message') && data?.summaryText?.includes('返回行数') && data?.gridBack === 1 }), 'regions/GA-06/1440-light-head.png'),
    stateItem('GA-06-I02', '页签键盘可达与激活', 'Tab 从末项「结果」离开 tablist 进入结果区首个可聚焦元素；Shift+Tab 镜像回到 tablist 末项；Enter 激活页签', 'main-v2.html#L781（role=tablist/tab）+ 任务口径键盘要求', Object.fromEntries(widths.map(width => [width, {...collected.interactions[width]?.keyboardFocus, back: collected.interactions[width]?.keyboardBack, selected: collected.interactions[width]?.keyboardSelected}])), widths.every(width => { const data = collected.interactions[width]; return data?.keyboardFocus && data.keyboardFocus.inTabs === false && data.keyboardFocus.inResult === true && data.keyboardBack?.inTabs === true && data.keyboardBack?.label === '结果' && data?.keyboardSelected === '消息' }), 'regions/GA-06/1440-light-head.png', '因页签顺序裁决（消息→摘要→结果）同步口径：末项为「结果」，离开后 Shift+Tab 镜像回到该末项；原口径「Tab 落到『消息』」只适用于「结果」为首项的旧顺序。'),
    stateItem('GA-06-I03', '页签 hover 反馈', '悬停底色 --db-hover，文字转正文色', 'main-v2.html#L226', Object.fromEntries(widths.map(width => [width, collected.interactions[width]?.tabHover ? { background: collected.interactions[width].tabHover.background, pixel: collected.interactions[width].tabHover.pixel, color: collected.interactions[width].tabHover.color } : null])), widths.every(width => { const hover = collected.interactions[width]?.tabHover; return hover && colorDelta(hover.background, DESIGN['GA-06'].hover.light) <= 2 }), 'regions/GA-06/1440-light-head.png'),
    stateItem('GA-06-I04', '下划线随选中页签移动', '摘要激活时下划线在摘要、且贴住头部底线', 'main-v2.html#L228', Object.fromEntries(widths.map(width => [width, collected.interactions[width]?.underlineAfterSummary])), widths.every(width => { const data = collected.interactions[width]?.underlineAfterSummary; return data?.label === '摘要' && data.height === 2 && Math.abs(data.tabBottom - data.headContentBottom) <= 1 }), 'regions/GA-06/1440-light-head.png'),
    stateItem('GA-06-I05', '页签指针命中区连续', '相邻页签命中区无空隙、可逐一点击', 'main-v2.html#L224-L225', Object.fromEntries(widths.map(width => [width, tabsOf(width).map((tab, index) => index ? Math.round(tab.box.x - (tabsOf(width)[index - 1].box.x + tabsOf(width)[index - 1].box.width)) : null)])), widths.every(width => tabsOf(width).every((tab, index) => !index || Math.abs(tab.box.x - (tabsOf(width)[index - 1].box.x + tabsOf(width)[index - 1].box.width)) <= 1)), 'regions/GA-06/1440-light-head.png'),
  ]

  return { layout, color, function: functionItems, interaction }
}

function buildGa07(collected) {
  const widths = VIEWPORTS
  const gridAt = (width, theme) => collected.grid[`${width}:${theme}`]
  const light = width => gridAt(width, 'light')
  const th = (width, col) => light(width).ths.find(item => item.col === col)
  const td = (width, col) => light(width).tds.find(item => item.col === col)
  const dataCells = width => light(width).tds.filter(item => item.col !== null)

  const layout = [
    numericItem('GA-07-L01', '表头高（含 1px 线）', 27, 'main-v2.html#L235 + #L24（--h-rhead:27）', Object.fromEntries(widths.map(width => [width, light(width).headRowHeight])), 1, 'regions/GA-07/1440-light-grid.png'),
    numericItem('GA-07-L02', '数据行高', 23, 'main-v2.html#L238 + #L25（--row-grid:23）', Object.fromEntries(widths.map(width => [width, dataCells(width)[0]?.box.height])), 1, 'regions/GA-07/1440-light-grid.png'),
    stateItem('GA-07-L03', '行号列宽', '36（表头与单元格一致）', 'main-v2.html#L798（col 36px）', Object.fromEntries(widths.map(width => { const data = light(width); return [width, { th: data.rowNumber?.width, td: data.rowNumber?.box.width }] })), widths.every(width => Math.abs((light(width).rowNumber?.width ?? 0) - 36) <= 0.5 && Math.abs((light(width).rowNumber?.box.width ?? 0) - 36) <= 0.5), 'regions/GA-07/1440-light-grid.png'),
    numericItem('GA-07-L04', '单元格左内边距', 8, 'main-v2.html#L238（padding:0 8px）；任务口径写 7，设计稿 CSS 为 8', Object.fromEntries(widths.map(width => [width, dataCells(width)[0]?.paddingLeft])), 0.5, 'regions/GA-07/1440-light-grid.png', '1440/1024 实测 8，与设计 CSS 一致；640 触发 @container(max-width:950px) 覆盖为 12，相对设计偏 +4。'),
    stateItem('GA-07-L05', '横线厚度与竖线', '横线 1px，数据列无竖线', 'main-v2.html#L238 + #L239', Object.fromEntries(widths.map(width => [width, { bottom: dataCells(width)[0]?.borderBottomWidth, right: dataCells(width).map(cell => cell.borderRightWidth), rownumRight: light(width).rowNumber?.borderRightWidth }])), widths.every(width => dataCells(width).every(cell => cell.borderBottomWidth === 1 && cell.borderRightWidth === 0) && light(width).rowNumber?.borderRightWidth === 1), 'regions/GA-07/1440-light-grid.png'),
    stateItem('GA-07-L06', '列宽与表宽规则', '表宽 = 36 + Σ列宽；列宽 ≥ 88，不铺满容器', 'main-v2.html#L234 + #L798（table-layout:fixed，示例列宽 36+128+108+90+88+90+90+274=904）', Object.fromEntries(widths.map(width => { const data = light(width); const sum = data.columnWidths.reduce((total, value) => total + value, 0); return [width, { table: Math.round(data.table.width), rowNumberPlusColumns: Math.round(36 + sum), columns: data.columnWidths.map(value => Math.round(value)), container: Math.round(data.containerWidth), minColumn: Math.round(Math.min(...data.columnWidths)) }] })), widths.every(width => { const data = light(width); const sum = data.columnWidths.reduce((total, value) => total + value, 0); return Math.abs(data.table.width - (36 + sum)) <= 1 && Math.min(...data.columnWidths) >= 88 }), 'regions/GA-07/1440-light-grid.png'),
    stateItem('GA-07-L07', '表头不折行/不被按钮撑高', '表头 27px 内单行显示', 'main-v2.html#L235-L236', Object.fromEntries(widths.map(width => [width, { height: light(width).headRowHeight, whiteSpace: th(width, 1)?.whiteSpace, overflow: th(width, 1)?.overflow }])), widths.every(width => Math.abs(light(width).headRowHeight - 27) <= 1 && th(width, 1)?.whiteSpace === 'nowrap'), 'regions/GA-07/1440-light-grid.png'),
    naItem('GA-07-L08', '空态垂直居中偏差', '设计稿未定义（无空态规则）', Object.fromEntries(widths.map(width => [width, collected.empty[`${width}:light`]?.offset])), 'regions/GA-07/1440-light-empty.png', '以网格 body（滚动区去掉 27px 表头）中心为基准，偏差越小越接近居中。'),
    naItem('GA-07-L09', '空态重跑按钮形态', '设计稿未定义（无空态规则）', Object.fromEntries(widths.map(width => [width, collected.empty[`${width}:light`]?.button])), 'regions/GA-07/1440-light-empty.png'),
  ]

  const color = [
    colorItem('GA-07-C01', '表头底色', DESIGN['GA-07'].panel, 'main-v2.html#L236（background:var(--db-panel)）', Object.fromEntries(widths.flatMap(width => THEMES.map(theme => [`${width}:${theme}`, th(width, 1) ? gridAt(width, theme).ths.find(item => item.col === 1)?.background : null]))), 2, 'regions/GA-07/1440-light-grid.png'),
    colorItem('GA-07-C02', '表头文字色', DESIGN['GA-07'].muted, 'main-v2.html#L236（color:var(--db-muted)）', Object.fromEntries(widths.flatMap(width => THEMES.map(theme => [`${width}:${theme}`, gridAt(width, theme).ths.find(item => item.col === 1)?.color]))), 2, 'regions/GA-07/1440-light-grid.png'),
    colorItem('GA-07-C03', '表头下边线', DESIGN['GA-07'].lineStrong, 'main-v2.html#L236（border-bottom:1px solid var(--db-line-strong)）', Object.fromEntries(widths.flatMap(width => THEMES.map(theme => { const cell = gridAt(width, theme).ths.find(item => item.col === 1); return [`${width}:${theme}`, cell?.borderBottomColor] }))), 2, 'regions/GA-07/1440-light-grid.png'),
    colorItem('GA-07-C04', '单元格横线', DESIGN['GA-07'].line, 'main-v2.html#L238（border-bottom:1px solid var(--db-line)）', Object.fromEntries(widths.flatMap(width => THEMES.map(theme => [`${width}:${theme}`, gridAt(width, theme).tds.find(item => item.col === 1)?.borderBottomColor]))), 2, 'regions/GA-07/1440-light-grid.png'),
    colorItem('GA-07-C05', '行号文字色', DESIGN['GA-07'].placeholder, 'main-v2.html#L239（color:var(--db-placeholder)）', Object.fromEntries(widths.flatMap(width => THEMES.map(theme => [`${width}:${theme}`, gridAt(width, theme).rowNumber?.color]))), 2, 'regions/GA-07/1440-light-grid.png'),
    colorItem('GA-07-C06', '行号列竖线', DESIGN['GA-07'].line, 'main-v2.html#L239（border-right:1px solid var(--db-line)）', Object.fromEntries(widths.flatMap(width => THEMES.map(theme => [`${width}:${theme}`, gridAt(width, theme).rowNumber?.borderRightColor]))), 2, 'regions/GA-07/1440-light-grid.png'),
    colorItem('GA-07-C07', '选中整行底色', DESIGN['GA-07'].rowSel, 'main-v2.html#L241（background:var(--db-row-sel)）', Object.fromEntries(widths.map(width => [`${width}:light`, collected.interactions[width]?.selected?.pixel])), 2, 'regions/GA-07/1440-light-selected.png'),
    colorItem('GA-07-C08', '行 hover 底色', DESIGN['GA-07'].hover, 'main-v2.html#L240（tr:hover td background:var(--db-hover)）', Object.fromEntries(widths.map(width => [`${width}:light`, collected.interactions[width]?.hoverPixel])), 2, 'regions/GA-07/1440-light-grid.png'),
    stateItem('GA-07-C09', '网格右缘竖线', 'table box-shadow 1px --db-line-strong', 'main-v2.html#L234（box-shadow:1px 0 0 var(--db-line-strong)）', Object.fromEntries(widths.flatMap(width => THEMES.map(theme => [`${width}:${theme}`, gridAt(width, theme).table.boxShadow]))), widths.every(width => THEMES.every(theme => colorDelta(shadowRgba(gridAt(width, theme).table.boxShadow), DESIGN['GA-07'].lineStrong[theme]) <= 2)), 'regions/GA-07/1440-light-grid.png'),
    colorItem('GA-07-C10', '列宽手柄常驻线', DESIGN['GA-07'].lineStrong, 'main-v2.html#L258-L260（7px 热区 / 1px --db-line-strong）', Object.fromEntries(widths.flatMap(width => THEMES.map(theme => [`${width}:${theme}`, collected.grip[`${width}:${theme}`]?.after.color]))), 2, 'regions/GA-07/1440-light-grid.png'),
    colorItem('GA-07-C11', '手柄 hover 变主色', DESIGN['GA-07'].accent, '任务口径（hover 变主色）+ main-v2.html#L262（激活用 --db-accent）', Object.fromEntries(widths.map(width => [`${width}:light`, collected.interactions[width]?.gripHover?.after.color])), 2, 'regions/GA-07/1440-light-grid.png', 'hover 态在 light 下取证；深色下同一规则读取 --db-accent。'),
    stateItem('GA-07-C12', '手柄拖拽态', '2px 主色线贯通全高 + accent 14% 透明底', 'main-v2.html#L261-L262（.col-grip.on）', Object.fromEntries(widths.map(width => { const light = collected.interactions[width]?.gripDragging; const dark = collected.dragDark[width]; return [width, { light: light ? { lineWidth: light.after.width, lineTop: light.after.top, lineBottom: light.after.bottom, lineColor: light.after.color, background: light.background } : null, dark: dark ? { lineWidth: dark.after.width, lineTop: dark.after.top, lineBottom: dark.after.bottom, lineColor: dark.after.color, background: dark.background } : null }] })), widths.every(width => { const light = collected.interactions[width]?.gripDragging; const dark = collected.dragDark[width]; return light && dark && light.after.width === 2 && light.after.top === 0 && light.after.bottom === 0 && light.background[3] > 0 && light.background[3] < 255 && dark.background[3] > 0 && dark.background[3] < 255 }), 'regions/GA-07/1440-light-dragging.png', '实现只加宽 2px 线并保留上下 6px 内缩，底色用不透明 --db-tint（深色 --db-tint 同样不透明）。'),
  ]

  const functionItems = [
    stateItem('GA-07-F01', '空态重跑按钮真实触发', '点击后重跑次数 +1 且网格恢复数据', '任务口径（空态重跑）', Object.fromEntries(widths.map(width => [width, collected.emptyRetry[width] ?? null])), widths.every(width => collected.emptyRetry[width]?.count === 1 && collected.emptyRetry[width]?.rows === 12), 'regions/GA-07/1440-light-empty.png'),
    stateItem('GA-07-F02', '单元格复制写入剪贴板', 'Ctrl+C 后剪贴板为该单元格文本', '任务口径（复制能力）', Object.fromEntries(widths.map(width => [width, collected.interactions[width]?.copied ?? null])), widths.every(width => collected.interactions[width]?.copied === 'ORD-20261112-8801'), 'regions/GA-07/1440-light-grid.png'),
    naItem('GA-07-F03', '大数据量滚动', '设计稿未定义性能阈值', Object.fromEntries(widths.map(width => [width, collected.large[width] ?? null])), 'regions/GA-07/1440-light-large.png', '仅记录 5000 行滚到底/回顶耗时与行数，不设通过阈值。'),
  ]

  const interaction = [
    stateItem('GA-07-I01', '列宽拖拽 1:1', '拖动 +40px，列宽 +40±1，表宽同步 +40', 'main-v2.html#L258-L262 + 任务口径', Object.fromEntries(widths.map(width => { const data = collected.interactions[width]; const before = data?.widthsDuring ? null : null; const dragBefore = data?.gripBase?.thWidth; const dragAfter = data?.widthsAfter?.widths.find(item => item.col === 1)?.width; return [width, { before: dragBefore, during: data?.gripDragging?.thWidth, after: dragAfter, table: data?.widthsAfter?.tableWidth, tableBefore: data?.gripBase ? data.widthsReset?.tableWidth : null }] })), widths.every(width => { const data = collected.interactions[width]; const after = data?.widthsAfter?.widths.find(item => item.col === 1)?.width; return data?.gripBase && after !== undefined && Math.abs(after - (data.gripBase.thWidth + 40)) <= 1 }), 'regions/GA-07/1440-light-dragging.png'),
    stateItem('GA-07-I02', '双击复原列宽', '双击手柄后恢复默认内容测量宽度', 'main-v2.html#L258（双击恢复自适应）+ 任务口径', Object.fromEntries(widths.map(width => { const data = collected.interactions[width]; return [width, { reset: data?.widthsReset?.widths.find(item => item.col === 1)?.width, base: data?.gripBase?.thWidth, table: data?.widthsReset?.tableWidth }] })), widths.every(width => { const data = collected.interactions[width]; const reset = data?.widthsReset?.widths.find(item => item.col === 1)?.width; return reset !== undefined && Math.abs(reset - data.gripBase.thWidth) <= 1 }), 'regions/GA-07/1440-light-grid.png'),
    stateItem('GA-07-I03', '拖拽只改目标列', '其它列宽保持不变', 'main-v2.html#L258 + 任务口径', Object.fromEntries(widths.map(width => { const data = collected.interactions[width]; const after = data?.widthsAfter?.widths ?? []; const base = data?.widthsReset?.widths ?? []; return [width, { changed: after.filter(item => item.col !== 1).map(item => ({ col: item.col, width: item.width })) }] })), widths.every(width => { const data = collected.interactions[width]; const after = data?.widthsAfter?.widths ?? []; const reset = data?.widthsReset?.widths ?? []; return after.filter(item => item.col !== 1).every(item => reset.find(other => other.col === item.col)?.width === item.width) }), 'regions/GA-07/1440-light-dragging.png'),
    stateItem('GA-07-I04', '选中整行视觉', '行底 --db-row-sel，行号 2px 主色内嵌竖条 + 正文色', 'main-v2.html#L241-L243', Object.fromEntries(widths.map(width => [width, collected.interactions[width]?.selected ? { background: collected.interactions[width].selected.cellBackground, shadow: collected.interactions[width].selected.rownumShadow, rownumColor: collected.interactions[width].selected.rownumColor } : null])), widths.every(width => { const selected = collected.interactions[width]?.selected; return selected && colorDelta(selected.cellBackground, DESIGN['GA-07'].rowSel.light) <= 2 && selected.rownumShadow !== 'none' && selected.rownumShadow.includes('inset') }), 'regions/GA-07/1440-light-selected.png'),
    stateItem('GA-07-I05', '行 hover 反馈', '悬停行底色 --db-hover', 'main-v2.html#L240', Object.fromEntries(widths.map(width => [width, collected.interactions[width]?.hoverPixel])), widths.every(width => colorDelta(collected.interactions[width]?.hoverPixel, DESIGN['GA-07'].hover.light) <= 2), 'regions/GA-07/1440-light-grid.png'),
    stateItem('GA-07-I06', '超长文本截断与 title', '显示截断（80 字 + …），title 为完整值', 'main-v2.html#L238（overflow hidden + ellipsis）+ 任务口径', Object.fromEntries(widths.map(width => [width, light(width).longCell ? { textLength: light(width).longCell.textLength, endsWithEllipsis: light(width).longCell.textEndsEllipsis, titleLength: light(width).longCell.title?.length, titleFull: light(width).longCell.title?.length === collected.longTextLength } : null])), widths.every(width => { const cell = light(width).longCell; return cell?.textEndsEllipsis && cell.title?.length === collected.longTextLength }), 'regions/GA-07/1440-light-grid.png', `title 覆盖完整 ${collected.longTextLength} 字；文本层截断为 80 字 + 省略号。`),
    stateItem('GA-07-I07', '手柄命中区不遮挡表头操作', '7px 热区，列名按钮仍可点击', 'main-v2.html#L259 + #L196', Object.fromEntries(widths.map(width => [width, light(width).ths.filter(item => item.col !== null).map(item => ({ col: item.col, width: Math.round(item.box.width), overflow: item.overflow }))])), widths.every(width => Math.abs((collected.interactions[width]?.gripBase?.box.width ?? 0) - 7) <= 0.5 && light(width).ths.filter(item => item.col !== null).length === 6), 'regions/GA-07/1440-light-grid.png'),
    naItem('GA-07-I08', '手柄键盘可操作', '设计稿同样为 span role=separator，未定义键盘操作', Object.fromEntries(widths.map(width => [width, '不可聚焦（无 tabindex）'])), 'regions/GA-07/1440-light-grid.png'),
  ]

  return { layout, color, function: functionItems, interaction }
}

function markdown(region, payload) {
  const dimensionTitles = { layout: '布局', color: '颜色', function: '功能', interaction: '交互' }
  const lines = [
    `# ${payload.region} · ${payload.title}`,
    '',
    `- 视口：${payload.viewports.join(' / ')}；主题：${payload.themes.join(' / ')}；DPI：1`,
    `- 设计依据：${REGION_META[region].design}`,
    `- 口径说明：${payload.notes.designBasis}`,
    `- 运行：\`${payload.entry}\``,
    `- 结论：**${payload.regionVerdict}**（四维矩阵，不做总体通过率）`,
    '',
    '| 维度 | 结论 | PASS | FAIL | N/A |',
    '| --- | --- | --- | --- | --- |',
  ]
  for (const [key, title] of Object.entries(dimensionTitles)) {
    const data = payload.dimensions[key]
    lines.push(`| ${title} | ${data.verdict} | ${data.passCount} | ${data.failCount} | ${data.naCount} |`)
  }
  lines.push('')
  for (const [key, title] of Object.entries(dimensionTitles)) {
    const data = payload.dimensions[key]
    lines.push(`## ${title}（${data.verdict}）`, '', '| ID | 项目 | 设计值（来源） | 实测 | 差值 | 结论 |', '| --- | --- | --- | --- | --- | --- |')
    for (const item of data.items) {
      const design = item.design.value === null ? '未定义' : typeof item.design.value === 'object' ? Object.entries(item.design.value).map(([theme, value]) => `${theme}:${value}`).join(' / ') : item.design.value
      const measured = JSON.stringify(item.measured)
      lines.push(`| ${item.id} | ${item.item} | ${design}（${item.design.source}） | \`${measured}\` | ${item.diff ?? '—'} | **${item.verdict}** |`)
    }
    lines.push('')
    const reds = data.items.filter(item => item.verdict === 'FAIL')
    if (reds.length) {
      lines.push(`### ${title}红项明细`, '')
      for (const item of reds) {
        lines.push(`- **${item.id} ${item.item}**：设计 ${item.design.value === null ? '未定义' : JSON.stringify(item.design.value)}（${item.design.source}），实测 \`${JSON.stringify(item.measured)}\`，证据 \`${item.evidence}\`${item.note ? '。' + item.note : ''}`)
      }
      lines.push('')
    }
  }
  lines.push('## 证据', '')
  for (const file of payload.evidence) lines.push(`- \`${file}\``)
  if (payload.notes?.pageErrors?.length) {
    lines.push('', '## 运行时错误', '')
    for (const error of payload.notes.pageErrors) lines.push(`- ${error}`)
  }
  lines.push('')
  return lines.join('\n')
}

async function main() {
  const args = process.argv.slice(2)
  const regionIndex = args.indexOf('--region')
  const regionArg = regionIndex >= 0 ? args[regionIndex + 1] : 'all'
  const regions = regionArg === 'all' ? Object.keys(REGION_META) : [String(regionArg).toUpperCase()]
  for (const region of regions) if (!REGION_META[region]) throw new Error(`未知区域：${region}，只支持 GA-06 / GA-07 / all`)

  await buildFixture()
  for (const region of regions) await mkdir(join(OUT, region), { recursive: true })

  const server = await startFixtureServer(BUILD)
  const port = server.address().port
  const browser = await launchBrowser({ headless: true })
  const pageErrors = []
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, permissions: ['clipboard-read', 'clipboard-write'], acceptDownloads: true })
  await context.addInitScript(() => {
    window.__rgba = color => {
      try {
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = 1
        const context = canvas.getContext('2d')
        context.clearRect(0, 0, 1, 1)
        context.fillStyle = '#000'
        context.fillStyle = color
        context.fillRect(0, 0, 1, 1)
        return Array.from(context.getImageData(0, 0, 1, 1).data)
      } catch { return null }
    }
  })
  const page = await context.newPage()
  page.__port = port
  page.on('pageerror', error => pageErrors.push(error.message))

  const collected = { header: {}, grid: {}, grip: {}, dragDark: {}, empty: {}, emptyRetry: {}, interactions: {}, large: {} }
  try {
    for (const width of VIEWPORTS) {
      page.__width = width
      await page.setViewportSize({ width, height: HEIGHTS[width] })
      for (const theme of THEMES) {
        await openScenario(page, 'normal', theme)
        collected.header[`${width}:${theme}`] = await readHeader(page)
        collected.grid[`${width}:${theme}`] = await readGrid(page)
        collected.grip[`${width}:${theme}`] = await readGrip(page, 1)
        collected.longTextLength = (await page.locator('#long-text').textContent()).length
        await page.screenshot({ path: join(OUT, 'GA-06', `${width}-${theme}-head.png`), clip: await page.locator('.db-query-result-head').boundingBox() })
        await page.screenshot({ path: join(OUT, 'GA-06', `${width}-${theme}-foot.png`), clip: await page.locator('.db-query-result-foot').boundingBox() })
        await page.screenshot({ path: join(OUT, 'GA-07', `${width}-${theme}-grid.png`), clip: await page.locator('.db-grid-scroll').boundingBox() })
        if (theme === 'dark') {
          const grip = page.locator('th[data-col="1"] .db-object-column-resizer')
          const gripBox = await grip.boundingBox()
          await page.mouse.move(gripBox.x + gripBox.width / 2, gripBox.y + gripBox.height / 2)
          await page.mouse.down()
          await page.waitForTimeout(220)
          collected.dragDark[width] = await readGrip(page, 1)
          await page.mouse.up()
          await page.mouse.move(5, 5)
          await settle(page)
        }
      }

      await openScenario(page, 'normal', 'light')
      const interactions = await runHeaderInteractions(page)
      const gridInteractions = await runGridInteractions(page)
      Object.assign(interactions, gridInteractions)
      collected.interactions[width] = interactions
      await page.getByRole('button', { name: '选中第 3 行', exact: true }).click()
      await settle(page)
      await page.screenshot({ path: join(OUT, 'GA-07', `${width}-light-selected.png`), clip: await page.locator('.db-grid-scroll').boundingBox() })

      for (const theme of THEMES) {
        await openScenario(page, 'empty', theme)
        collected.empty[`${width}:${theme}`] = await readEmpty(page)
        await page.screenshot({ path: join(OUT, 'GA-07', `${width}-${theme}-empty.png`), clip: await page.locator('.db-grid-scroll').boundingBox() })
      }
      await openScenario(page, 'empty', 'light')
      await page.getByRole('button', { name: '重新执行', exact: true }).click()
      await settle(page, 12)
      collected.emptyRetry[width] = {
        count: Number(await page.locator('#retry-count').textContent()),
        rows: await page.locator('tbody tr').count(),
      }

      await openScenario(page, 'large', 'light')
      collected.large[width] = await readLargeScroll(page)
      await page.screenshot({ path: join(OUT, 'GA-07', `${width}-light-large.png`) })
    }

    const payloads = {}
    for (const region of regions) {
      const built = region === 'GA-06' ? buildGa06(collected) : buildGa07(collected)
      const dimensions = {
        layout: dim(built.layout),
        color: dim(built.color),
        function: dim(built.function),
        interaction: dim(built.interaction),
      }
      const regionVerdict = Object.values(dimensions).every(data => data.verdict === 'PASS') ? 'PASS' : 'FAIL'
      const files = (await readdir(join(OUT, region))).filter(file => file.endsWith('.png')).sort().map(file => `regions/${region}/${file}`)
      payloads[region] = {
        region,
        title: REGION_META[region].title,
        viewports: VIEWPORTS,
        themes: THEMES,
        dimensions,
        regionVerdict,
        evidence: files,
        entry: `node scripts/region-ga06-07/index.mjs --region ${region}`,
        notes: { pageErrors, design: REGION_META[region].design, dpi: 1, designBasis: '以 main-v2 为主口径（与任务明细给定的 24/12/600 一致）；narrow-v2 的 11/10px 窄版刻度未作为本区判定基准' },
      }
      await writeFile(join(OUT, `${region}.json`), JSON.stringify(payloads[region], null, 2))
      await writeFile(join(OUT, `${region}.md`), markdown(region, payloads[region]))
      console.log(`${region} ${regionVerdict} · layout=${dimensions.layout.verdict} color=${dimensions.color.verdict} function=${dimensions.function.verdict} interaction=${dimensions.interaction.verdict}`)
      for (const [key, data] of Object.entries(dimensions)) {
        for (const item of data.items.filter(entry => entry.verdict === 'FAIL')) console.log(`  FAIL ${item.id} ${item.item} :: ${JSON.stringify(item.measured).slice(0, 260)}`)
      }
    }
    const failed = regions.some(region => payloads[region].regionVerdict !== 'PASS')
    // 页面运行时异常决定退出码：报告里有错误就不能退出 0。
    const runtimeErrors = regions.reduce((total, region) => total + (payloads[region].notes?.pageErrors?.length ?? 0), 0)
    if (runtimeErrors) console.warn(`[region-ga06-07] 页面运行时错误 ${runtimeErrors} 条，验收不通过。`)
    process.exitCode = failed || runtimeErrors > 0 ? 1 : 0
  } finally {
    await context.close().catch(() => {})
    await browser.close().catch(() => {})
    await new Promise(done => server.close(done))
  }
}

await main()
